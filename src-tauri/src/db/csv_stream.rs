use serde::Deserialize;
use std::fs::File;
use std::io::{BufReader, Read};
use std::iter::Peekable;

pub const MAX_FILE_BYTES: u64 = 1024 * 1024 * 1024;
const MAX_RECORD_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CsvFileSource {
    pub path: String,
    #[serde(default)]
    pub delimiter: String,
    #[serde(default)]
    pub quote: String,
    #[serde(default)]
    pub has_header: bool,
    #[serde(default)]
    pub empty_as_null: bool,
    #[serde(default)]
    pub null_text: Option<String>,
    pub indices: Vec<usize>,
    #[serde(default)]
    pub format: super::import_source::ImportFormat,
    #[serde(default)]
    pub sheet: Option<String>,
    #[serde(default)]
    pub skip_rows: usize,
    #[serde(default)]
    pub keys: Vec<String>,
}

const SAMPLE_BYTES: u64 = 2 * 1024 * 1024;
const CHUNK_BYTES: usize = 64 * 1024;

const CP1252_HIGH: [char; 32] = [
    '\u{20ac}', '\u{81}', '\u{201a}', '\u{192}', '\u{201e}', '\u{2026}', '\u{2020}', '\u{2021}',
    '\u{2c6}', '\u{2030}', '\u{160}', '\u{2039}', '\u{152}', '\u{8d}', '\u{17d}', '\u{8f}',
    '\u{90}', '\u{2018}', '\u{2019}', '\u{201c}', '\u{201d}', '\u{2022}', '\u{2013}', '\u{2014}',
    '\u{2dc}', '\u{2122}', '\u{161}', '\u{203a}', '\u{153}', '\u{9d}', '\u{17e}', '\u{178}',
];

fn cp1252_char(byte: u8) -> char {
    match byte {
        0x80..=0x9f => CP1252_HIGH[(byte - 0x80) as usize],
        _ => byte as char,
    }
}

fn is_windows_1252(sample: &[u8], partial: bool) -> bool {
    match std::str::from_utf8(sample) {
        Ok(_) => false,
        Err(error) => !partial || error.error_len().is_some(),
    }
}

fn detect_encoding(sample: &[u8], partial: bool) -> (&'static encoding_rs::Encoding, usize) {
    if let Some((encoding, bom)) = encoding_rs::Encoding::for_bom(sample) {
        if encoding == encoding_rs::UTF_8 && is_windows_1252(&sample[bom..], partial) {
            return (encoding_rs::WINDOWS_1252, bom);
        }
        return (encoding, bom);
    }
    match sample {
        [0, second, ..] if *second != 0 => (encoding_rs::UTF_16BE, 0),
        [first, 0, ..] if *first != 0 => (encoding_rs::UTF_16LE, 0),
        _ if is_windows_1252(sample, partial) => (encoding_rs::WINDOWS_1252, 0),
        _ => (encoding_rs::UTF_8, 0),
    }
}

fn read_sample(path: &str) -> Result<(Vec<u8>, bool), String> {
    let file = File::open(path).map_err(|error| error.to_string())?;
    let metadata = file.metadata().map_err(|error| error.to_string())?;
    if !metadata.is_file() || metadata.len() > MAX_FILE_BYTES {
        return Err("CSV-Vorschau benötigt eine reguläre Datei bis 1 GiB.".into());
    }
    let mut bytes = Vec::new();
    file.take(SAMPLE_BYTES)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    let partial = metadata.len() > bytes.len() as u64;
    Ok((bytes, partial))
}

pub(crate) fn duckdb_encoding(path: &str) -> Result<(String, Option<&'static str>), String> {
    let file =
        File::open(path).map_err(|error| format!("Datei kann nicht gelesen werden: {error}"))?;
    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mut sample = Vec::new();
    file.take(SAMPLE_BYTES)
        .read_to_end(&mut sample)
        .map_err(|error| format!("Datei kann nicht gelesen werden: {error}"))?;
    let (encoding, _) = detect_encoding(&sample, size > sample.len() as u64);
    if encoding == encoding_rs::UTF_16BE {
        return Ok((utf8_copy(path, true)?, None));
    }
    if encoding == encoding_rs::UTF_16LE {
        return Ok((path.to_string(), Some("utf-16")));
    }
    if encoding == encoding_rs::UTF_8 {
        return Ok((path.to_string(), None));
    }
    if sample.iter().any(|byte| (0x80..=0x9f).contains(byte)) {
        return Ok((utf8_copy(path, false)?, None));
    }
    Ok((path.to_string(), Some("latin-1")))
}

fn utf8_copy(path: &str, utf16_be: bool) -> Result<String, String> {
    use std::hash::{Hash, Hasher};
    use std::io::Write;
    let failed = |error: std::io::Error| format!("Datei kann nicht umkodiert werden: {error}");
    let meta = std::fs::metadata(path).map_err(failed)?;
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    (path, meta.len(), meta.modified().ok()).hash(&mut hasher);
    let target = std::env::temp_dir().join(format!("l8db-utf8-{:016x}.csv", hasher.finish()));
    let target_text = target.to_string_lossy().into_owned();
    if target.exists() {
        return Ok(target_text);
    }
    let partial = target.with_extension("part");
    let mut writer = std::io::BufWriter::new(File::create(&partial).map_err(failed)?);
    let mut bytes = BufReader::new(File::open(path).map_err(failed)?).bytes();
    let mut error = None;
    let mut next = || match bytes.next()? {
        Ok(byte) => Some(byte),
        Err(e) => {
            error = Some(e);
            None
        }
    };
    let mut buffer = [0u8; 4];
    let mut write = |ch: char| writer.write_all(ch.encode_utf8(&mut buffer).as_bytes());
    if utf16_be {
        let units = std::iter::from_fn(|| Some(u16::from_be_bytes([next()?, next()?])));
        for (index, unit) in char::decode_utf16(units).enumerate() {
            let ch = unit.unwrap_or(char::REPLACEMENT_CHARACTER);
            if index > 0 || ch != '\u{feff}' {
                write(ch).map_err(failed)?;
            }
        }
    } else {
        while let Some(byte) = next() {
            write(cp1252_char(byte)).map_err(failed)?;
        }
    }
    if let Some(e) = error {
        drop(writer);
        if let Err(cleanup) = std::fs::remove_file(&partial) {
            log::warn!("Teildatei {} nicht entfernt: {cleanup}", partial.display());
        }
        return Err(failed(e));
    }
    writer.flush().map_err(failed)?;
    drop(writer);
    std::fs::rename(&partial, &target).map_err(failed)?;
    Ok(target_text)
}

pub fn preview(path: &str) -> Result<serde_json::Value, String> {
    let (bytes, partial) = read_sample(path)?;
    let (encoding, bom) = detect_encoding(&bytes, partial);
    let mut decoder = encoding.new_decoder_without_bom_handling();
    let mut text = String::with_capacity(
        decoder
            .max_utf8_buffer_length(bytes.len() - bom)
            .ok_or("CSV-Vorschau ist zu groß.")?,
    );
    let _ = decoder.decode_to_string(&bytes[bom..], &mut text, !partial);
    let encoding = encoding.name().to_ascii_lowercase();
    Ok(serde_json::json!({ "text": text, "partial": partial, "encoding": encoding }))
}

struct TextChars {
    reader: File,
    encoding: &'static encoding_rs::Encoding,
    decoder: encoding_rs::Decoder,
    bytes: Vec<u8>,
    text: String,
    position: usize,
    consumed: u64,
    may_switch: bool,
    eof: bool,
    error: Option<String>,
}

impl TextChars {
    fn open(path: &str) -> Result<Self, String> {
        let (sample, partial) = read_sample(path)?;
        let (encoding, bom) = detect_encoding(&sample, partial);
        let mut reader = File::open(path).map_err(|error| error.to_string())?;
        std::io::copy(&mut (&mut reader).take(bom as u64), &mut std::io::sink())
            .map_err(|error| error.to_string())?;
        Ok(Self {
            reader,
            encoding,
            decoder: encoding.new_decoder_without_bom_handling(),
            bytes: Vec::with_capacity(CHUNK_BYTES + 4),
            text: String::new(),
            position: 0,
            consumed: bom as u64,
            may_switch: true,
            eof: false,
            error: None,
        })
    }

    fn refill(&mut self) -> Result<bool, String> {
        if let Some(error) = &self.error {
            return Err(error.clone());
        }
        self.text.clear();
        self.position = 0;
        while self.text.is_empty() {
            if self.eof {
                return Ok(false);
            }
            let start = self.bytes.len();
            self.bytes.resize(start + CHUNK_BYTES, 0);
            let read = loop {
                match self.reader.read(&mut self.bytes[start..]) {
                    Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
                    result => break result.map_err(|error| error.to_string())?,
                }
            };
            self.bytes.truncate(start + read);
            self.consumed += read as u64;
            if self.consumed > MAX_FILE_BYTES {
                return Err("CSV-Datei überschreitet 1 GiB.".into());
            }
            self.eof = read == 0;
            if let Err(error) = self.decode() {
                self.error = Some(error.clone());
                if self.text.is_empty() {
                    return Err(error);
                }
            }
        }
        Ok(true)
    }

    fn decode(&mut self) -> Result<(), String> {
        if self.encoding == encoding_rs::UTF_8 {
            let (text, malformed) = match std::str::from_utf8(&self.bytes) {
                Ok(text) => (text, false),
                Err(error) => (
                    std::str::from_utf8(&self.bytes[..error.valid_up_to()])
                        .map_err(|error| error.to_string())?,
                    error.error_len().is_some() || self.eof,
                ),
            };
            let valid = text.len();
            self.may_switch = self.may_switch && text.is_ascii();
            self.text.push_str(text);
            self.bytes.drain(..valid);
            if !malformed {
                return Ok(());
            }
            if !self.may_switch {
                return Err("CSV-Datei ist kein gültiges UTF-8.".into());
            }
            self.encoding = encoding_rs::WINDOWS_1252;
            self.decoder = self.encoding.new_decoder_without_bom_handling();
        }
        let needed = self
            .decoder
            .max_utf8_buffer_length_without_replacement(self.bytes.len())
            .ok_or("CSV-Puffer ist zu groß.")?;
        self.text.reserve(needed);
        let (result, read) = self.decoder.decode_to_string_without_replacement(
            &self.bytes,
            &mut self.text,
            self.eof,
        );
        self.bytes.drain(..read);
        match result {
            encoding_rs::DecoderResult::Malformed(..) => Err(format!(
                "CSV-Datei ist kein gültiges {}.",
                self.encoding.name()
            )),
            _ => Ok(()),
        }
    }
}

impl Iterator for TextChars {
    type Item = Result<char, String>;

    fn next(&mut self) -> Option<Self::Item> {
        if self.position >= self.text.len() {
            match self.refill() {
                Ok(true) => {}
                Ok(false) => return None,
                Err(error) => return Some(Err(error)),
            }
        }
        let character = self.text[self.position..].chars().next()?;
        self.position += character.len_utf8();
        Some(Ok(character))
    }
}

pub struct CsvRows {
    characters: Peekable<TextChars>,
    source: CsvFileSource,
    record: usize,
    line: usize,
    done: bool,
    cancel: tokio_util::sync::CancellationToken,
    record_line: usize,
}

impl CsvRows {
    pub fn open(source: &CsvFileSource) -> Result<Self, String> {
        Self::open_cancellable(source, tokio_util::sync::CancellationToken::new())
    }

    pub fn open_cancellable(
        source: &CsvFileSource,
        cancel: tokio_util::sync::CancellationToken,
    ) -> Result<Self, String> {
        if cancel.is_cancelled() {
            return Err("Dateiprüfung abgebrochen.".into());
        }
        if source.delimiter.chars().count() != 1
            || source.quote.chars().count() != 1
            || source.delimiter == source.quote
            || source.delimiter.contains(['\r', '\n'])
            || source.quote.contains(['\r', '\n'])
        {
            return Err("Streaming benötigt verschiedene einzelne Trenn- und Quote-Zeichen ohne Zeilenumbruch.".into());
        }
        let file = File::open(&source.path).map_err(|error| error.to_string())?;
        if !file
            .metadata()
            .map_err(|error| error.to_string())?
            .is_file()
        {
            return Err("Import benötigt eine reguläre Datei.".into());
        }
        if file.metadata().map_err(|error| error.to_string())?.len() > MAX_FILE_BYTES {
            return Err("CSV-Datei überschreitet 1 GiB.".into());
        }
        Ok(Self {
            characters: TextChars::open(&source.path)?.peekable(),
            source: source.clone(),
            record: 0,
            line: 1,
            done: false,
            cancel,
            record_line: 1,
        })
    }

    fn character(&mut self) -> Result<Option<char>, String> {
        if self.cancel.is_cancelled() {
            return Err("Dateiprüfung abgebrochen.".into());
        }
        self.characters.next().transpose()
    }

    pub(crate) fn next_record(&mut self) -> Result<Option<(usize, Vec<Option<String>>)>, String> {
        self.record()
            .map(|row| row.map(|values| (self.record_line, values)))
    }

    fn record(&mut self) -> Result<Option<Vec<Option<String>>>, String> {
        let mut values = Vec::new();
        let mut field = String::new();
        let mut quoted = false;
        let mut in_quotes = false;
        let mut started = false;
        let mut size = 0;
        let mut start_line = self.line;
        loop {
            let next = self.character()?;
            let Some(character) = next else {
                if in_quotes {
                    return Err(format!(
                        "Nicht geschlossenes Anführungszeichen ab Zeile {start_line}."
                    ));
                }
                if values.is_empty() && !started {
                    return Ok(None);
                }
                values.push(self.field(field, quoted));
                self.record_line = start_line;
                return Ok(Some(values));
            };
            size += character.len_utf8();
            if size > MAX_RECORD_BYTES {
                return Err(format!(
                    "CSV-Datensatz ab Zeile {start_line} überschreitet 1 MiB."
                ));
            }
            if in_quotes {
                if self.source.quote.starts_with(character) {
                    if matches!(self.characters.peek(), Some(Ok(next)) if *next == character) {
                        self.character()?;
                        size += character.len_utf8();
                        field.push(character);
                    } else {
                        in_quotes = false;
                    }
                } else {
                    field.push(character);
                    if character == '\n'
                        || (character == '\r' && !matches!(self.characters.peek(), Some(Ok('\n'))))
                    {
                        self.line += 1;
                    }
                }
                continue;
            }
            if self.source.quote.starts_with(character) && !started {
                quoted = true;
                in_quotes = true;
                started = true;
                continue;
            }
            if self.source.delimiter.starts_with(character) {
                let text = std::mem::take(&mut field);
                values.push(self.field(text, quoted));
                quoted = false;
                started = false;
                continue;
            }
            if character == '\r' || character == '\n' {
                if character == '\r' && matches!(self.characters.peek(), Some(Ok('\n'))) {
                    self.character()?;
                }
                self.line += 1;
                if values.is_empty() && !started {
                    size = 0;
                    start_line = self.line;
                    continue;
                }
                values.push(self.field(field, quoted));
                self.record_line = start_line;
                return Ok(Some(values));
            }
            field.push(character);
            started = true;
        }
    }

    fn field(&self, text: String, quoted: bool) -> Option<String> {
        let null_text = self
            .source
            .null_text
            .as_deref()
            .filter(|value| !value.is_empty());
        if !quoted
            && ((text.is_empty() && self.source.empty_as_null) || null_text == Some(text.as_str()))
        {
            None
        } else {
            Some(text)
        }
    }
}

impl Iterator for CsvRows {
    type Item = Result<Vec<Option<String>>, String>;
    fn next(&mut self) -> Option<Self::Item> {
        if self.done {
            return None;
        }
        loop {
            match self.record() {
                Ok(Some(row)) => {
                    self.record += 1;
                    if self.source.has_header && self.record == 1 {
                        continue;
                    }
                    let mapped = self
                        .source
                        .indices
                        .iter()
                        .map(|index| {
                            row.get(*index).cloned().ok_or_else(|| {
                                format!(
                                    "Datensatz {}: CSV-Spalte {} fehlt.",
                                    self.record,
                                    index + 1
                                )
                            })
                        })
                        .collect();
                    return Some(mapped);
                }
                Ok(None) => {
                    self.done = true;
                    return None;
                }
                Err(error) => {
                    self.done = true;
                    return Some(Err(error));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn preview_stops_at_a_valid_utf8_boundary() {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        file.write_all(&vec![b'a'; 2 * 1024 * 1024 - 1]).unwrap();
        file.write_all("😀".as_bytes()).unwrap();
        let result = preview(file.path().to_str().unwrap()).unwrap();
        assert_eq!(result["partial"], true);
        assert_eq!(result["text"].as_str().unwrap().len(), 2 * 1024 * 1024 - 1);
    }

    #[test]
    fn windows_1252_files_and_null_text_are_understood() {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        file.write_all(b"name;preis\nM\xfcller \x80;NULL\n\"NULL\";1\n")
            .unwrap();
        let path = file.path().to_str().unwrap();
        let result = preview(path).unwrap();
        assert_eq!(result["encoding"], "windows-1252");
        assert!(result["text"].as_str().unwrap().contains("Müller €"));
        let source = CsvFileSource {
            path: path.into(),
            delimiter: ";".into(),
            quote: "\"".into(),
            has_header: true,
            null_text: Some("NULL".into()),
            indices: vec![0, 1],
            ..Default::default()
        };
        assert_eq!(
            CsvRows::open(&source)
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap(),
            vec![
                vec![Some("Müller €".into()), None],
                vec![Some("NULL".into()), Some("1".into())],
            ]
        );
    }

    #[test]
    fn csv_stream_accepts_unicode_options_across_buffers() {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        let value = format!("{}😀¦x", "a".repeat(8186));
        write!(file, "a¦b\n„{value}„¦„„\n").unwrap();
        let source = CsvFileSource {
            path: file.path().to_str().unwrap().into(),
            delimiter: "¦".into(),
            quote: "„".into(),
            has_header: true,
            empty_as_null: true,
            indices: vec![0, 1],
            ..Default::default()
        };
        assert_eq!(
            CsvRows::open(&source)
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap(),
            vec![vec![Some(value), Some(String::new())]]
        );
    }

    #[test]
    fn csv_stream_preserves_quotes_multiline_and_empty_records() {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        write!(file, "v\r\n\r\n\"\"\r\n\"a\n\"\"b\"\"\"\r\n").unwrap();
        let source = CsvFileSource {
            path: file.path().to_str().unwrap().into(),
            delimiter: ",".into(),
            quote: "\"".into(),
            has_header: true,
            empty_as_null: true,
            indices: vec![0],
            ..Default::default()
        };
        let rows = CsvRows::open(&source)
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(
            rows,
            vec![vec![Some("".into())], vec![Some("a\n\"b\"".into())]]
        );
        write!(file, "\"unfinished").unwrap();
        assert!(CsvRows::open(&source)
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap_err()
            .contains("Anführungszeichen"));
    }

    fn source(path: &std::path::Path) -> CsvFileSource {
        CsvFileSource {
            path: path.to_str().unwrap().into(),
            delimiter: ";".into(),
            quote: "\"".into(),
            has_header: true,
            indices: vec![0, 1],
            ..Default::default()
        }
    }

    #[test]
    fn utf16_files_with_and_without_bom_are_decoded() {
        let text = "name;stadt\nMüller;\"Köln\n😀\"\nBerg;Ulm\n";
        let cases: [(&str, bool, fn(u16) -> [u8; 2]); 3] = [
            ("utf-16le", true, u16::to_le_bytes),
            ("utf-16be", true, u16::to_be_bytes),
            ("utf-16le", false, u16::to_le_bytes),
        ];
        for (label, bom, encode) in cases {
            let mut file = tempfile::NamedTempFile::new().unwrap();
            let units = bom.then_some(0xfeff).into_iter().chain(text.encode_utf16());
            file.write_all(&units.flat_map(encode).collect::<Vec<_>>())
                .unwrap();
            let result = preview(file.path().to_str().unwrap()).unwrap();
            assert_eq!(result["encoding"], label);
            assert_eq!(result["text"], text);
            let mut rows = CsvRows::open(&source(file.path())).unwrap();
            assert_eq!(
                rows.next_record().unwrap(),
                Some((1, vec![Some("name".into()), Some("stadt".into())]))
            );
            assert_eq!(
                rows.next_record().unwrap(),
                Some((2, vec![Some("Müller".into()), Some("Köln\n😀".into())]))
            );
            assert_eq!(
                rows.next_record().unwrap(),
                Some((4, vec![Some("Berg".into()), Some("Ulm".into())]))
            );
            assert_eq!(rows.next_record().unwrap(), None);
        }
        let mut file = tempfile::NamedTempFile::new().unwrap();
        file.write_all(&[0xff, 0xfe, b'a', 0, 0x00, 0xd8]).unwrap();
        let error = CsvRows::open(&source(file.path()))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap_err();
        assert!(error.contains("UTF-16LE"), "{error}");
    }

    #[test]
    fn late_windows_1252_bytes_switch_only_after_ascii_text() {
        let padding = format!("id;name\n{}", "1;a\n".repeat(SAMPLE_BYTES as usize / 4 + 1));
        let mut file = tempfile::NamedTempFile::new().unwrap();
        file.write_all(padding.as_bytes()).unwrap();
        file.write_all(b"2;M\xfcller \x80\n").unwrap();
        let rows = CsvRows::open(&source(file.path()))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(rows.len(), SAMPLE_BYTES as usize / 4 + 2);
        assert_eq!(
            rows.last().unwrap(),
            &vec![Some("2".into()), Some("Müller €".into())]
        );
        let mut file = tempfile::NamedTempFile::new().unwrap();
        file.write_all(b"\xef\xbb\xbfid;name\n2;M\xfcller\n")
            .unwrap();
        assert_eq!(
            CsvRows::open(&source(file.path()))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap(),
            vec![vec![Some("2".into()), Some("Müller".into())]]
        );
        let mut file = tempfile::NamedTempFile::new().unwrap();
        file.write_all("id;name\n1;Köln\n".as_bytes()).unwrap();
        file.write_all(padding.as_bytes()).unwrap();
        file.write_all(b"2;M\xfcller\n").unwrap();
        let mut rows = CsvRows::open(&source(file.path())).unwrap();
        let mut last = 0;
        let error = loop {
            match rows.next_record() {
                Ok(Some((line, _))) => last = line,
                Ok(None) => panic!("invalid UTF-8 was accepted"),
                Err(error) => break error,
            }
        };
        assert!(error.contains("UTF-8"), "{error}");
        assert_eq!(last, padding.lines().count() + 2);
        assert!(rows.next_record().is_err());
    }

    #[test]
    fn performance_streams_large_files_in_bounded_memory() {
        let rows = 200_000;
        let mut text = String::from("id;name;day;note\n");
        for i in 0..rows {
            text.push_str(&format!("{i};Müller {i};2024-01-01;\"text, mit Komma\"\n"));
        }
        let mut utf16 = vec![0xff, 0xfe];
        utf16.extend(text.encode_utf16().flat_map(u16::to_le_bytes));
        for (label, bytes, budget) in [
            ("utf-8", text.clone().into_bytes(), 1200.0),
            (
                "windows-1252",
                encoding_rs::WINDOWS_1252.encode(&text).0.into_owned(),
                1200.0,
            ),
            ("utf-16le", utf16, 1500.0),
        ] {
            let mut file = tempfile::NamedTempFile::new().unwrap();
            file.write_all(&bytes).unwrap();
            let source = CsvFileSource {
                indices: vec![0, 1, 3],
                ..source(file.path())
            };
            let mut times = Vec::new();
            for run in 0..7 {
                let start = std::time::Instant::now();
                let mut count = 0;
                for row in CsvRows::open(&source).unwrap() {
                    let row = row.unwrap();
                    assert_eq!(row[2].as_deref(), Some("text, mit Komma"));
                    count += 1;
                }
                assert_eq!(count, rows);
                if run >= 2 {
                    times.push(start.elapsed().as_secs_f64() * 1000.0);
                }
            }
            let mut characters = TextChars::open(source.path.as_str()).unwrap();
            assert_eq!(
                characters.by_ref().map(Result::unwrap).count(),
                text.chars().count()
            );
            assert!(characters.bytes.capacity() <= CHUNK_BYTES + 4);
            assert!(characters.text.capacity() <= 4 * CHUNK_BYTES);
            times.sort_by(f64::total_cmp);
            eprintln!(
                "csv-stream {label} rows={rows} bytes={} median_ms={:.1} p95_ms={:.1} buffer_bytes={} db_requests=0",
                bytes.len(),
                times[2],
                times[4],
                characters.bytes.capacity() + characters.text.capacity()
            );
            assert!(times[2] < budget);
            assert!(times[4] < budget * 1.5);
        }
    }
}
