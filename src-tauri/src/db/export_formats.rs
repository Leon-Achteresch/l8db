use std::borrow::Cow;
use std::fmt::Write as _;
use std::io::{BufWriter, Write};
use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use super::export::{ColumnMask, CsvExportOptions, CsvFileWriter, MaskMode};

pub const PARQUET_ROW_GROUP_ROWS: usize = 50_000;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FileFormat {
    #[default]
    Csv,
    Xml,
    Html,
    Parquet,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RowsExportRequest {
    pub path: String,
    pub format: FileFormat,
    pub columns: Vec<String>,
    #[serde(default)]
    pub column_types: Vec<String>,
    pub rows: Vec<serde_json::Value>,
    #[serde(default)]
    pub masks: Vec<ColumnMask>,
    #[serde(default)]
    pub title: Option<String>,
}

pub struct AtomicFile {
    path: PathBuf,
    writer: Option<BufWriter<tempfile::NamedTempFile>>,
}

impl AtomicFile {
    pub fn create(path: &str) -> Result<Self, String> {
        let path = PathBuf::from(path);
        let parent = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or_else(|| std::path::Path::new("."));
        let file = tempfile::NamedTempFile::new_in(parent)
            .map_err(|e| format!("Datei kann nicht geschrieben werden: {e}"))?;
        Ok(Self {
            path,
            writer: Some(BufWriter::with_capacity(64 * 1024, file)),
        })
    }

    pub fn write(&mut self, text: &str) -> Result<(), String> {
        self.writer
            .as_mut()
            .ok_or_else(|| "Exportdatei ist bereits geschlossen.".to_string())?
            .write_all(text.as_bytes())
            .map_err(|e| format!("Schreibfehler: {e}"))
    }

    fn take(&mut self) -> Result<BufWriter<tempfile::NamedTempFile>, String> {
        self.writer
            .take()
            .ok_or_else(|| "Exportdatei ist bereits geschlossen.".to_string())
    }

    fn publish(path: &PathBuf, writer: BufWriter<tempfile::NamedTempFile>) -> Result<(), String> {
        let file = writer
            .into_inner()
            .map_err(|e| format!("Schreibfehler: {e}"))?;
        file.as_file()
            .sync_all()
            .map_err(|e| format!("Schreibfehler: {e}"))?;
        file.persist(path)
            .map_err(|e| format!("Exportdatei kann nicht ersetzt werden: {e}"))?;
        Ok(())
    }

    pub fn finish(mut self) -> Result<(), String> {
        let writer = self.take()?;
        Self::publish(&self.path, writer)
    }
}

fn push_escaped_xml(out: &mut String, text: &str) {
    let bytes = text.as_bytes();
    let needs = bytes.iter().position(|&b| {
        matches!(b, b'&' | b'<' | b'>' | b'"' | b'\'')
            || (b < 0x20 && !matches!(b, b'\t' | b'\n' | b'\r'))
            || b == 0xEF
    });
    let Some(first) = needs else {
        out.push_str(text);
        return;
    };
    out.reserve(text.len() + 8);
    out.push_str(&text[..first]);
    let mut chunk_start = first;
    for (rel, ch) in text[first..].char_indices() {
        let replacement = match ch {
            '&' => "&amp;",
            '<' => "&lt;",
            '>' => "&gt;",
            '"' => "&quot;",
            '\'' => "&apos;",
            '\t' | '\n' | '\r' => continue,
            c if (c as u32) < 0x20 || c == '\u{FFFE}' || c == '\u{FFFF}' => "\u{FFFD}",
            _ => continue,
        };
        let pos = first + rel;
        if pos > chunk_start {
            out.push_str(&text[chunk_start..pos]);
        }
        out.push_str(replacement);
        chunk_start = pos + ch.len_utf8();
    }
    if chunk_start < text.len() {
        out.push_str(&text[chunk_start..]);
    }
}

pub fn escape_xml(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    push_escaped_xml(&mut out, text);
    out
}

fn push_escaped_html(out: &mut String, text: &str) {
    let bytes = text.as_bytes();
    let needs = bytes
        .iter()
        .position(|&b| matches!(b, b'&' | b'<' | b'>' | b'"' | b'\''));
    let Some(first) = needs else {
        out.push_str(text);
        return;
    };
    out.reserve(text.len() + 8);
    out.push_str(&text[..first]);
    let mut chunk_start = first;
    for (idx, &b) in bytes.iter().enumerate().skip(first) {
        let replacement = match b {
            b'&' => "&amp;",
            b'<' => "&lt;",
            b'>' => "&gt;",
            b'"' => "&quot;",
            b'\'' => "&#39;",
            _ => continue,
        };
        if idx > chunk_start {
            out.push_str(&text[chunk_start..idx]);
        }
        out.push_str(replacement);
        chunk_start = idx + 1;
    }
    if chunk_start < text.len() {
        out.push_str(&text[chunk_start..]);
    }
}

pub fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    push_escaped_html(&mut out, text);
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParquetKind {
    Bool,
    Int64,
    Double,
    Date,
    Timestamp { utc: bool },
    Text,
}

pub fn parquet_kind_for_type(data_type: &str) -> ParquetKind {
    let lower = super::import::base_type(data_type);
    let base = lower.split('(').next().unwrap_or("").trim().to_string();
    if lower.ends_with("[]") || lower.starts_with("array") {
        return ParquetKind::Text;
    }
    match base.as_str() {
        "bit" if lower != "bit" && lower.replace(' ', "") != "bit(1)" => ParquetKind::Text,
        "bool" | "boolean" | "bit" => ParquetKind::Bool,
        "smallint" | "integer" | "int" | "bigint" | "int2" | "int4" | "int8" | "tinyint"
        | "mediumint" | "smallserial" | "serial" | "bigserial" | "int16" | "int32" | "int64"
        | "int8_t" | "uint8" | "uint16" | "uint32" => ParquetKind::Int64,
        "real" | "float" | "float4" | "float8" | "double" | "double precision" | "binary_float"
        | "binary_double" | "float32" | "float64" => ParquetKind::Double,
        "date" => ParquetKind::Date,
        _ if base.starts_with("timestamp") || base.starts_with("datetime") => {
            ParquetKind::Timestamp {
                utc: lower.contains("with time zone")
                    || base == "timestamptz"
                    || base.contains("offset"),
            }
        }
        _ => ParquetKind::Text,
    }
}

pub fn infer_parquet_kind<'a>(values: impl Iterator<Item = &'a serde_json::Value>) -> ParquetKind {
    let mut kind: Option<ParquetKind> = None;
    for value in values {
        let next = match value {
            serde_json::Value::Null => continue,
            serde_json::Value::Bool(_) => ParquetKind::Bool,
            serde_json::Value::Number(number) if number.is_i64() => ParquetKind::Int64,
            serde_json::Value::Number(_) => ParquetKind::Double,
            _ => return ParquetKind::Text,
        };
        kind = Some(match (kind, next) {
            (None, next) => next,
            (Some(current), next) if current == next => current,
            (Some(ParquetKind::Int64), ParquetKind::Double)
            | (Some(ParquetKind::Double), ParquetKind::Int64) => ParquetKind::Double,
            _ => return ParquetKind::Text,
        });
    }
    kind.unwrap_or(ParquetKind::Text)
}

fn parse_timestamp(text: &str) -> Option<i64> {
    if let Ok(moment) = chrono::DateTime::parse_from_rfc3339(text) {
        return Some(moment.timestamp_micros());
    }
    let normalized: Cow<'_, str> = if text.as_bytes().contains(&b' ') {
        Cow::Owned(text.replace(' ', "T"))
    } else {
        Cow::Borrowed(text)
    };
    if let Ok(moment) = chrono::DateTime::parse_from_str(&normalized, "%Y-%m-%dT%H:%M:%S%.f%#z") {
        return Some(moment.timestamp_micros());
    }
    for format in ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%dT%H:%M"] {
        if let Ok(moment) = chrono::NaiveDateTime::parse_from_str(&normalized, format) {
            return Some(moment.and_utc().timestamp_micros());
        }
    }
    chrono::NaiveDate::parse_from_str(text, "%Y-%m-%d")
        .ok()
        .map(|date| {
            date.and_time(chrono::NaiveTime::MIN)
                .and_utc()
                .timestamp_micros()
        })
}

fn without_era(text: &str) -> Option<(&str, i64)> {
    use chrono::Datelike;
    let Some(rest) = text.strip_suffix(" BC") else {
        return Some((text, 0));
    };
    let common = chrono::NaiveDate::parse_from_str(rest.get(..10)?, "%Y-%m-%d").ok()?;
    let before = common.with_year(1 - common.year())?;
    Some((rest, (before - common).num_days()))
}

enum ParquetColumnBuffer {
    Bool {
        values: Vec<bool>,
        levels: Vec<i16>,
    },
    Int64 {
        values: Vec<i64>,
        levels: Vec<i16>,
    },
    Double {
        values: Vec<f64>,
        levels: Vec<i16>,
    },
    Date {
        values: Vec<i32>,
        levels: Vec<i16>,
    },
    Timestamp {
        values: Vec<i64>,
        levels: Vec<i16>,
    },
    Text {
        values: Vec<parquet::data_type::ByteArray>,
        levels: Vec<i16>,
    },
}

impl ParquetColumnBuffer {
    fn for_kind(kind: ParquetKind) -> Self {
        match kind {
            ParquetKind::Bool => Self::Bool {
                values: Vec::new(),
                levels: Vec::new(),
            },
            ParquetKind::Int64 => Self::Int64 {
                values: Vec::new(),
                levels: Vec::new(),
            },
            ParquetKind::Double => Self::Double {
                values: Vec::new(),
                levels: Vec::new(),
            },
            ParquetKind::Date => Self::Date {
                values: Vec::new(),
                levels: Vec::new(),
            },
            ParquetKind::Timestamp { .. } => Self::Timestamp {
                values: Vec::new(),
                levels: Vec::new(),
            },
            ParquetKind::Text => Self::Text {
                values: Vec::new(),
                levels: Vec::new(),
            },
        }
    }

    fn push_value(
        &mut self,
        kind: ParquetKind,
        column: &str,
        value: &serde_json::Value,
    ) -> Result<(), String> {
        let mismatch = || {
            format!(
                "Spalte {column}: Wert {} passt nicht zum Parquet-Typ {kind:?}.",
                value
            )
        };
        if value.is_null() {
            match self {
                Self::Bool { levels, .. }
                | Self::Int64 { levels, .. }
                | Self::Double { levels, .. }
                | Self::Date { levels, .. }
                | Self::Timestamp { levels, .. }
                | Self::Text { levels, .. } => levels.push(0),
            }
            return Ok(());
        }
        match self {
            Self::Bool { values, levels } => {
                let parsed = match value {
                    serde_json::Value::Bool(flag) => *flag,
                    serde_json::Value::String(text) => {
                        let trimmed = text.trim();
                        if trimmed.eq_ignore_ascii_case("true")
                            || trimmed.eq_ignore_ascii_case("t")
                            || trimmed == "1"
                        {
                            true
                        } else if trimmed.eq_ignore_ascii_case("false")
                            || trimmed.eq_ignore_ascii_case("f")
                            || trimmed == "0"
                        {
                            false
                        } else {
                            return Err(mismatch());
                        }
                    }
                    other => match other.to_string().trim().to_ascii_lowercase().as_str() {
                        "true" | "t" | "1" => true,
                        "false" | "f" | "0" => false,
                        _ => return Err(mismatch()),
                    },
                };
                values.push(parsed);
                levels.push(1);
            }
            Self::Int64 { values, levels } => {
                let parsed = match value {
                    serde_json::Value::Number(num) => num.as_i64(),
                    serde_json::Value::String(text) => text.trim().parse::<i64>().ok(),
                    _ => super::export::value_text(value)
                        .and_then(|text| text.trim().parse::<i64>().ok()),
                }
                .ok_or_else(mismatch)?;
                values.push(parsed);
                levels.push(1);
            }
            Self::Double { values, levels } => {
                let parsed = match value {
                    serde_json::Value::Number(num) => num.as_f64(),
                    serde_json::Value::String(text) => text.trim().parse::<f64>().ok(),
                    _ => super::export::value_text(value)
                        .and_then(|text| text.trim().parse::<f64>().ok()),
                }
                .ok_or_else(mismatch)?;
                values.push(parsed);
                levels.push(1);
            }
            Self::Date { values, levels } => {
                let owned;
                let text = match value {
                    serde_json::Value::String(s) => s.as_str(),
                    _ => {
                        owned = super::export::value_text(value).unwrap_or_default();
                        owned.as_str()
                    }
                };
                let days = match text.trim() {
                    "infinity" => i32::MAX,
                    "-infinity" => i32::MIN,
                    trimmed => {
                        let (plain, shift) = without_era(trimmed).ok_or_else(mismatch)?;
                        let date = chrono::NaiveDate::parse_from_str(
                            plain.get(..10).unwrap_or(""),
                            "%Y-%m-%d",
                        )
                        .map_err(|_| mismatch())?;
                        let epoch = chrono::DateTime::UNIX_EPOCH.date_naive();
                        ((date - epoch).num_days() + shift) as i32
                    }
                };
                values.push(days);
                levels.push(1);
            }
            Self::Timestamp { values, levels } => {
                let owned;
                let text = match value {
                    serde_json::Value::String(s) => s.as_str(),
                    _ => {
                        owned = super::export::value_text(value).unwrap_or_default();
                        owned.as_str()
                    }
                };
                let micros = match text.trim() {
                    "infinity" => i64::MAX,
                    "-infinity" => i64::MIN,
                    trimmed => {
                        let (plain, shift) = without_era(trimmed).ok_or_else(mismatch)?;
                        let micros = parse_timestamp(plain).ok_or_else(mismatch)?;
                        micros + shift * 86_400_000_000
                    }
                };
                values.push(micros);
                levels.push(1);
            }
            Self::Text { values, levels } => {
                let bytes = match value {
                    serde_json::Value::String(text) => text.as_bytes().to_vec(),
                    other => other.to_string().into_bytes(),
                };
                values.push(parquet::data_type::ByteArray::from(bytes));
                levels.push(1);
            }
        }
        Ok(())
    }

    fn truncate_to(&mut self, rows: usize) {
        match self {
            Self::Bool { values, levels } => {
                if levels.len() > rows {
                    let removed_non_null = levels.drain(rows..).filter(|&l| l != 0).count();
                    values.truncate(values.len().saturating_sub(removed_non_null));
                }
            }
            Self::Int64 { values, levels } | Self::Timestamp { values, levels } => {
                if levels.len() > rows {
                    let removed_non_null = levels.drain(rows..).filter(|&l| l != 0).count();
                    values.truncate(values.len().saturating_sub(removed_non_null));
                }
            }
            Self::Double { values, levels } => {
                if levels.len() > rows {
                    let removed_non_null = levels.drain(rows..).filter(|&l| l != 0).count();
                    values.truncate(values.len().saturating_sub(removed_non_null));
                }
            }
            Self::Date { values, levels } => {
                if levels.len() > rows {
                    let removed_non_null = levels.drain(rows..).filter(|&l| l != 0).count();
                    values.truncate(values.len().saturating_sub(removed_non_null));
                }
            }
            Self::Text { values, levels } => {
                if levels.len() > rows {
                    let removed_non_null = levels.drain(rows..).filter(|&l| l != 0).count();
                    values.truncate(values.len().saturating_sub(removed_non_null));
                }
            }
        }
    }

    fn clear(&mut self) {
        match self {
            Self::Bool { values, levels } => {
                values.clear();
                levels.clear();
            }
            Self::Int64 { values, levels } | Self::Timestamp { values, levels } => {
                values.clear();
                levels.clear();
            }
            Self::Double { values, levels } => {
                values.clear();
                levels.clear();
            }
            Self::Date { values, levels } => {
                values.clear();
                levels.clear();
            }
            Self::Text { values, levels } => {
                values.clear();
                levels.clear();
            }
        }
    }
}

pub struct ParquetSink {
    path: PathBuf,
    columns: Vec<String>,
    kinds: Vec<ParquetKind>,
    buffers: Vec<ParquetColumnBuffer>,
    buffered_rows: usize,
    writer: Option<parquet::file::writer::SerializedFileWriter<BufWriter<tempfile::NamedTempFile>>>,
}

fn parquet_error(error: parquet::errors::ParquetError) -> String {
    format!("Parquet: {error}")
}

impl ParquetSink {
    pub fn create(path: &str, columns: &[String], kinds: Vec<ParquetKind>) -> Result<Self, String> {
        use parquet::basic::{LogicalType, Repetition, TimeUnit, Type as Physical};
        use parquet::schema::types::Type;
        if columns.is_empty() {
            return Err("Keine Spalten für den Export vorhanden.".into());
        }
        let mut file = AtomicFile::create(path)?;
        let fields = columns
            .iter()
            .zip(&kinds)
            .map(|(name, kind)| {
                let (physical, logical) = match kind {
                    ParquetKind::Bool => (Physical::BOOLEAN, None),
                    ParquetKind::Int64 => (Physical::INT64, Some(LogicalType::integer(64, true))),
                    ParquetKind::Double => (Physical::DOUBLE, None),
                    ParquetKind::Date => (Physical::INT32, Some(LogicalType::Date)),
                    ParquetKind::Timestamp { utc } => (
                        Physical::INT64,
                        Some(LogicalType::timestamp(*utc, TimeUnit::MICROS)),
                    ),
                    ParquetKind::Text => (Physical::BYTE_ARRAY, Some(LogicalType::String)),
                };
                Type::primitive_type_builder(name, physical)
                    .with_repetition(Repetition::OPTIONAL)
                    .with_logical_type(logical)
                    .build()
                    .map(Arc::new)
                    .map_err(parquet_error)
            })
            .collect::<Result<Vec<_>, _>>()?;
        let schema = Type::group_type_builder("schema")
            .with_fields(fields)
            .build()
            .map_err(parquet_error)?;
        let properties = parquet::file::properties::WriterProperties::builder()
            .set_compression(parquet::basic::Compression::SNAPPY)
            .build();
        let writer = parquet::file::writer::SerializedFileWriter::new(
            file.take()?,
            Arc::new(schema),
            Arc::new(properties),
        )
        .map_err(parquet_error)?;
        let buffers = kinds
            .iter()
            .copied()
            .map(ParquetColumnBuffer::for_kind)
            .collect();
        Ok(Self {
            path: file.path.clone(),
            columns: columns.to_vec(),
            kinds,
            buffers,
            buffered_rows: 0,
            writer: Some(writer),
        })
    }

    #[cfg(test)]
    pub fn write_values(&mut self, values: &[serde_json::Value]) -> Result<(), String> {
        let prev = self.buffered_rows;
        for (index, value) in values.iter().enumerate() {
            if let Err(err) =
                self.buffers[index].push_value(self.kinds[index], &self.columns[index], value)
            {
                for buf in &mut self.buffers[..index] {
                    buf.truncate_to(prev);
                }
                return Err(err);
            }
        }
        self.buffered_rows += 1;
        if self.buffered_rows >= PARQUET_ROW_GROUP_ROWS {
            self.flush()?;
        }
        Ok(())
    }

    pub fn write_row_masked(
        &mut self,
        columns: &[String],
        row: &serde_json::Value,
        masks: &[ColumnMask],
    ) -> Result<(), String> {
        let prev = self.buffered_rows;
        for (index, column) in columns.iter().enumerate() {
            let raw = row.get(column).unwrap_or(&serde_json::Value::Null);
            let res = if masks.is_empty() {
                self.buffers[index].push_value(self.kinds[index], &self.columns[index], raw)
            } else if let Some(mask) = masks
                .iter()
                .find(|mask| &mask.column == column && mask.mode != MaskMode::Shuffle)
            {
                let masked =
                    super::masking::mask_value(column, raw, mask.mode, mask.text.as_deref())
                        .map_or(serde_json::Value::Null, serde_json::Value::String);
                self.buffers[index].push_value(self.kinds[index], &self.columns[index], &masked)
            } else {
                self.buffers[index].push_value(self.kinds[index], &self.columns[index], raw)
            };
            if let Err(err) = res {
                for buf in &mut self.buffers[..index] {
                    buf.truncate_to(prev);
                }
                return Err(err);
            }
        }
        self.buffered_rows += 1;
        if self.buffered_rows >= PARQUET_ROW_GROUP_ROWS {
            self.flush()?;
        }
        Ok(())
    }

    fn flush(&mut self) -> Result<(), String> {
        use parquet::data_type::{BoolType, ByteArrayType, DoubleType, Int32Type, Int64Type};
        if self.buffered_rows == 0 {
            return Ok(());
        }
        let writer = self
            .writer
            .as_mut()
            .ok_or("Parquet-Datei ist bereits geschlossen.")?;
        let mut group = writer.next_row_group().map_err(parquet_error)?;
        let mut index = 0;
        while let Some(mut column) = group.next_column().map_err(parquet_error)? {
            match &self.buffers[index] {
                ParquetColumnBuffer::Bool { values, levels } => {
                    column
                        .typed::<BoolType>()
                        .write_batch(values, Some(levels), None)
                        .map_err(parquet_error)?;
                }
                ParquetColumnBuffer::Int64 { values, levels }
                | ParquetColumnBuffer::Timestamp { values, levels } => {
                    column
                        .typed::<Int64Type>()
                        .write_batch(values, Some(levels), None)
                        .map_err(parquet_error)?;
                }
                ParquetColumnBuffer::Double { values, levels } => {
                    column
                        .typed::<DoubleType>()
                        .write_batch(values, Some(levels), None)
                        .map_err(parquet_error)?;
                }
                ParquetColumnBuffer::Date { values, levels } => {
                    column
                        .typed::<Int32Type>()
                        .write_batch(values, Some(levels), None)
                        .map_err(parquet_error)?;
                }
                ParquetColumnBuffer::Text { values, levels } => {
                    column
                        .typed::<ByteArrayType>()
                        .write_batch(values, Some(levels), None)
                        .map_err(parquet_error)?;
                }
            }
            column.close().map_err(parquet_error)?;
            self.buffers[index].clear();
            index += 1;
        }
        group.close().map_err(parquet_error)?;
        self.buffered_rows = 0;
        Ok(())
    }

    pub fn finish(mut self) -> Result<(), String> {
        self.flush()?;
        let writer = self
            .writer
            .take()
            .ok_or("Parquet-Datei ist bereits geschlossen.")?;
        let inner = writer.into_inner().map_err(parquet_error)?;
        AtomicFile::publish(&self.path, inner)
    }
}

fn cell_text<'a>(
    column: &str,
    value: &'a serde_json::Value,
    masks: &[ColumnMask],
    num_buf: &'a mut String,
) -> Option<Cow<'a, str>> {
    if !masks.is_empty() {
        if let Some(mask) = masks.iter().find(|mask| mask.column == column) {
            return super::masking::mask_value(column, value, mask.mode, mask.text.as_deref())
                .map(Cow::Owned);
        }
    }
    match value {
        serde_json::Value::Null => None,
        serde_json::Value::String(text) => Some(Cow::Borrowed(text.as_str())),
        serde_json::Value::Bool(flag) => Some(Cow::Borrowed(if *flag { "true" } else { "false" })),
        serde_json::Value::Number(num) => {
            num_buf.clear();
            let _ = write!(num_buf, "{num}");
            Some(Cow::Borrowed(num_buf.as_str()))
        }
        other => Some(Cow::Owned(other.to_string())),
    }
}

pub enum RowSink {
    Csv(CsvFileWriter),
    Xml {
        file: AtomicFile,
        col_prefixes: Vec<String>,
        line_buf: String,
        num_buf: String,
    },
    Html {
        file: AtomicFile,
        line_buf: String,
        num_buf: String,
    },
    Parquet(Box<ParquetSink>),
}

pub struct SinkSpec<'a> {
    pub format: FileFormat,
    pub path: &'a str,
    pub columns: &'a [String],
    pub kinds: Vec<ParquetKind>,
    pub csv: Option<&'a CsvExportOptions>,
    pub title: Option<&'a str>,
}

const HTML_HEAD: &str = "<!DOCTYPE html>\n<html lang=\"de\">\n<head>\n<meta charset=\"utf-8\">\n";

impl RowSink {
    pub fn create(spec: SinkSpec<'_>) -> Result<Self, String> {
        match spec.format {
            FileFormat::Csv => {
                let options = spec.csv.ok_or("CSV-Optionen fehlen.")?;
                let mut writer = CsvFileWriter::create(spec.path, options)?;
                writer.write_header(spec.columns)?;
                Ok(RowSink::Csv(writer))
            }
            FileFormat::Xml => {
                let mut file = AtomicFile::create(spec.path)?;
                file.write("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<rows>\n")?;
                let col_prefixes = spec
                    .columns
                    .iter()
                    .map(|column| {
                        let mut prefix = String::with_capacity(column.len() + 20);
                        prefix.push_str("    <column name=\"");
                        push_escaped_xml(&mut prefix, column);
                        prefix
                    })
                    .collect();
                Ok(RowSink::Xml {
                    file,
                    col_prefixes,
                    line_buf: String::with_capacity(spec.columns.len() * 48 + 16),
                    num_buf: String::with_capacity(32),
                })
            }
            FileFormat::Html => {
                let mut file = AtomicFile::create(spec.path)?;
                let title = escape_html(spec.title.unwrap_or("Export"));
                let mut head = format!(
                    "{HTML_HEAD}<title>{title}</title>\n</head>\n<body style=\"margin:24px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#1f2328;\">\n<table style=\"border-collapse:collapse;font-size:13px;\">\n<thead>\n<tr>"
                );
                for column in spec.columns {
                    head.push_str(&format!(
                        "<th style=\"border:1px solid #d0d7de;background:#f6f8fa;padding:4px 8px;text-align:left;\">{}</th>",
                        escape_html(column)
                    ));
                }
                head.push_str("</tr>\n</thead>\n<tbody>\n");
                file.write(&head)?;
                Ok(RowSink::Html {
                    file,
                    line_buf: String::with_capacity(spec.columns.len() * 96 + 12),
                    num_buf: String::with_capacity(32),
                })
            }
            FileFormat::Parquet => Ok(RowSink::Parquet(Box::new(ParquetSink::create(
                spec.path,
                spec.columns,
                spec.kinds,
            )?))),
        }
    }

    pub fn write_row(
        &mut self,
        columns: &[String],
        row: &serde_json::Value,
        masks: &[ColumnMask],
        csv: Option<&CsvExportOptions>,
    ) -> Result<(), String> {
        match self {
            RowSink::Csv(writer) => {
                let options = csv.ok_or("CSV-Optionen fehlen.")?;
                writer.write_row(columns, row, masks, options)
            }
            RowSink::Xml {
                file,
                col_prefixes,
                line_buf,
                num_buf,
            } => {
                line_buf.clear();
                line_buf.push_str("  <row>\n");
                for (index, column) in columns.iter().enumerate() {
                    let raw = row.get(column).unwrap_or(&serde_json::Value::Null);
                    if let Some(prefix) = col_prefixes.get(index) {
                        line_buf.push_str(prefix);
                    } else {
                        line_buf.push_str("    <column name=\"");
                        push_escaped_xml(line_buf, column);
                    }
                    match cell_text(column, raw, masks, num_buf) {
                        Some(text) => {
                            line_buf.push_str("\">");
                            push_escaped_xml(line_buf, &text);
                            line_buf.push_str("</column>\n");
                        }
                        None => line_buf.push_str("\" null=\"true\"/>\n"),
                    }
                }
                line_buf.push_str("  </row>\n");
                file.write(line_buf)
            }
            RowSink::Html {
                file,
                line_buf,
                num_buf,
            } => {
                line_buf.clear();
                line_buf.push_str("<tr>");
                for column in columns {
                    let raw = row.get(column).unwrap_or(&serde_json::Value::Null);
                    match cell_text(column, raw, masks, num_buf) {
                        Some(text) => {
                            line_buf.push_str("<td style=\"border:1px solid #d0d7de;padding:4px 8px;vertical-align:top;white-space:pre-wrap;\">");
                            push_escaped_html(line_buf, &text);
                            line_buf.push_str("</td>");
                        }
                        None => line_buf.push_str(
                            "<td style=\"border:1px solid #d0d7de;padding:4px 8px;color:#8c959f;font-style:italic;\">NULL</td>",
                        ),
                    }
                }
                line_buf.push_str("</tr>\n");
                file.write(line_buf)
            }
            RowSink::Parquet(sink) => sink.write_row_masked(columns, row, masks),
        }
    }

    pub fn finish(self) -> Result<(), String> {
        match self {
            RowSink::Csv(writer) => writer.finish(),
            RowSink::Xml { mut file, .. } => {
                file.write("</rows>\n")?;
                file.finish()
            }
            RowSink::Html { mut file, .. } => {
                file.write("</tbody>\n</table>\n</body>\n</html>\n")?;
                file.finish()
            }
            RowSink::Parquet(sink) => sink.finish(),
        }
    }

    pub fn abort(self) {
        if let RowSink::Csv(writer) = self {
            writer.abort();
        }
    }
}

pub fn parquet_kinds(
    columns: &[String],
    column_types: &[String],
    rows: &[serde_json::Value],
    masks: &[ColumnMask],
) -> Vec<ParquetKind> {
    columns
        .iter()
        .enumerate()
        .map(|(index, column)| {
            if masks.iter().any(|mask| {
                &mask.column == column
                    && matches!(
                        mask.mode,
                        MaskMode::Text | MaskMode::Hash | MaskMode::Partial | MaskMode::Fake
                    )
            }) {
                return ParquetKind::Text;
            }
            match column_types.get(index).filter(|kind| !kind.is_empty()) {
                Some(data_type) => parquet_kind_for_type(data_type),
                None => infer_parquet_kind(rows.iter().filter_map(|row| row.get(column))),
            }
        })
        .collect()
}

pub fn write_rows_file(request: &RowsExportRequest) -> Result<u64, String> {
    if request.format == FileFormat::Csv {
        return Err("CSV-Export aus geladenen Zeilen erfolgt im Frontend.".into());
    }
    let kinds = if request.format == FileFormat::Parquet {
        parquet_kinds(
            &request.columns,
            &request.column_types,
            &request.rows,
            &request.masks,
        )
    } else {
        Vec::new()
    };
    let mut sink = RowSink::create(SinkSpec {
        format: request.format,
        path: &request.path,
        columns: &request.columns,
        kinds,
        csv: None,
        title: request.title.as_deref(),
    })?;
    let mut rows = std::borrow::Cow::Borrowed(&request.rows);
    for mask in request
        .masks
        .iter()
        .filter(|mask| mask.mode == MaskMode::Shuffle)
    {
        super::masking::shuffle_column(rows.to_mut(), &mask.column, 0);
    }
    for row in rows.iter() {
        if let Err(error) = sink.write_row(&request.columns, row, &request.masks, None) {
            sink.abort();
            return Err(error);
        }
    }
    sink.finish()?;
    Ok(request.rows.len() as u64)
}

#[cfg(test)]
pub mod tests {
    use super::*;

    fn crc32(bytes: &[u8]) -> u32 {
        let mut crc = 0xffff_ffffu32;
        for byte in bytes {
            crc ^= u32::from(*byte);
            for _ in 0..8 {
                crc = if crc & 1 == 1 {
                    0xedb8_8320 ^ (crc >> 1)
                } else {
                    crc >> 1
                };
            }
        }
        !crc
    }

    fn stored_zip(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut central = Vec::new();
        for (name, content) in entries {
            let offset = out.len() as u32;
            let crc = crc32(content.as_bytes());
            let size = content.len() as u32;
            let header = |signature: u32, central_entry: bool| {
                let mut bytes = signature.to_le_bytes().to_vec();
                if central_entry {
                    bytes.extend(20u16.to_le_bytes());
                }
                bytes.extend(20u16.to_le_bytes());
                bytes.extend(0u16.to_le_bytes());
                bytes.extend(0u16.to_le_bytes());
                bytes.extend(0u32.to_le_bytes());
                bytes.extend(crc.to_le_bytes());
                bytes.extend(size.to_le_bytes());
                bytes.extend(size.to_le_bytes());
                bytes.extend((name.len() as u16).to_le_bytes());
                bytes.extend(0u16.to_le_bytes());
                if central_entry {
                    bytes.extend([0u8; 6]);
                    bytes.extend(0u32.to_le_bytes());
                    bytes.extend(offset.to_le_bytes());
                }
                bytes.extend(name.as_bytes());
                bytes
            };
            out.extend(header(0x0403_4b50, false));
            out.extend(content.as_bytes());
            central.extend(header(0x0201_4b50, true));
        }
        let start = out.len() as u32;
        out.extend(&central);
        out.extend(0x0605_4b50u32.to_le_bytes());
        out.extend([0u8; 4]);
        out.extend((entries.len() as u16).to_le_bytes());
        out.extend((entries.len() as u16).to_le_bytes());
        out.extend((central.len() as u32).to_le_bytes());
        out.extend(start.to_le_bytes());
        out.extend(0u16.to_le_bytes());
        out
    }

    pub fn minimal_xlsx() -> Vec<u8> {
        stored_zip(&[
            ("[Content_Types].xml", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/><Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/></Types>"),
            ("_rels/.rels", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>"),
            ("xl/workbook.xml", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><sheets><sheet name=\"Daten\" sheetId=\"1\" r:id=\"rId1\"/></sheets></workbook>"),
            ("xl/_rels/workbook.xml.rels", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/></Relationships>"),
            ("xl/worksheets/sheet1.xml", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData><row r=\"1\"><c r=\"A1\" t=\"inlineStr\"><is><t>id</t></is></c><c r=\"B1\" t=\"inlineStr\"><is><t>name</t></is></c></row><row r=\"2\"><c r=\"A2\"><v>1</v></c><c r=\"B2\" t=\"inlineStr\"><is><t>x</t></is></c></row><row r=\"3\"><c r=\"A3\"><v>2.5</v></c><c r=\"B3\" t=\"inlineStr\"><is><t></t></is></c></row></sheetData></worksheet>"),
        ])
    }

    fn request(format: FileFormat, path: &std::path::Path) -> RowsExportRequest {
        RowsExportRequest {
            path: path.to_str().unwrap().into(),
            format,
            columns: vec!["id".into(), "name".into(), "secret".into()],
            column_types: vec![],
            rows: vec![
                serde_json::json!({"id": 1, "name": "<a & \"b\">\u{1}", "secret": "x"}),
                serde_json::json!({"id": 2, "name": null, "secret": "y"}),
            ],
            masks: vec![ColumnMask {
                column: "secret".into(),
                mode: MaskMode::Text,
                text: Some("***".into()),
            }],
            title: Some("t<1>".into()),
        }
    }

    #[test]
    fn xml_escapes_values_and_marks_nulls() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("rows.xml");
        write_rows_file(&request(FileFormat::Xml, &path)).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.starts_with("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<rows>"));
        assert!(
            text.contains("<column name=\"name\">&lt;a &amp; &quot;b&quot;&gt;\u{FFFD}</column>")
        );
        assert!(text.contains("<column name=\"name\" null=\"true\"/>"));
        assert!(text.contains("<column name=\"secret\">***</column>"));
        assert!(text.trim_end().ends_with("</rows>"));
    }

    #[test]
    fn html_is_standalone_and_escaped() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("rows.html");
        write_rows_file(&request(FileFormat::Html, &path)).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.starts_with("<!DOCTYPE html>"));
        assert!(text.contains("<title>t&lt;1&gt;</title>"));
        assert!(text.contains("&lt;a &amp; &quot;b&quot;&gt;"));
        assert!(text.contains(">NULL</td>"));
        assert!(text.trim_end().ends_with("</html>"));
    }

    #[test]
    fn parquet_types_follow_database_types_and_values() {
        assert_eq!(parquet_kind_for_type("bigint"), ParquetKind::Int64);
        assert_eq!(parquet_kind_for_type("numeric(10,2)"), ParquetKind::Text);
        assert_eq!(
            parquet_kind_for_type("double precision"),
            ParquetKind::Double
        );
        assert_eq!(
            parquet_kind_for_type("timestamp with time zone"),
            ParquetKind::Timestamp { utc: true }
        );
        assert_eq!(parquet_kind_for_type("date"), ParquetKind::Date);
        assert_eq!(parquet_kind_for_type("integer[]"), ParquetKind::Text);
        assert_eq!(parquet_kind_for_type("bit(8)"), ParquetKind::Text);
        assert_eq!(parquet_kind_for_type("bit(1)"), ParquetKind::Bool);
        assert_eq!(parquet_kind_for_type("bit"), ParquetKind::Bool);
        assert_eq!(parquet_kind_for_type("Nullable(Int64)"), ParquetKind::Int64);
        let date = |text: &str| {
            let mut buf = ParquetColumnBuffer::for_kind(ParquetKind::Date);
            buf.push_value(ParquetKind::Date, "d", &serde_json::json!(text))?;
            match buf {
                ParquetColumnBuffer::Date { values, .. } => {
                    Ok::<_, String>(values.first().copied())
                }
                _ => Ok(None),
            }
        };
        assert_eq!(date("infinity"), Ok(Some(i32::MAX)));
        assert_eq!(date("-infinity"), Ok(Some(i32::MIN)));
        assert_eq!(date("0001-01-01 BC"), Ok(Some(-719_528)));
        let mut ts_buf = ParquetColumnBuffer::for_kind(ParquetKind::Timestamp { utc: false });
        ts_buf
            .push_value(
                ParquetKind::Timestamp { utc: false },
                "t",
                &serde_json::json!("infinity"),
            )
            .unwrap();
        let stamp = match ts_buf {
            ParquetColumnBuffer::Timestamp { values, .. } => values.first().copied(),
            _ => None,
        };
        assert_eq!(stamp, Some(i64::MAX));
        let values = [
            serde_json::json!(1),
            serde_json::json!(2.5),
            serde_json::Value::Null,
        ];
        assert_eq!(infer_parquet_kind(values.iter()), ParquetKind::Double);
        let values = [serde_json::json!(true), serde_json::json!("x")];
        assert_eq!(infer_parquet_kind(values.iter()), ParquetKind::Text);
    }

    #[test]
    fn parquet_typed_columns_round_trip() {
        use parquet::file::reader::FileReader;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("rows.parquet");
        let mut sink = ParquetSink::create(
            path.to_str().unwrap(),
            &["d".into(), "ts".into(), "n".into()],
            vec![
                ParquetKind::Date,
                ParquetKind::Timestamp { utc: true },
                ParquetKind::Int64,
            ],
        )
        .unwrap();
        sink.write_values(&[
            serde_json::json!("2024-01-02"),
            serde_json::json!("2024-01-02T03:04:05.5+01:00"),
            serde_json::json!("7"),
        ])
        .unwrap();
        assert!(sink
            .write_values(&[
                serde_json::Value::Null,
                serde_json::Value::Null,
                serde_json::json!("x")
            ])
            .is_err());
        sink.finish().unwrap();
        let reader = parquet::file::serialized_reader::SerializedFileReader::new(
            std::fs::File::open(&path).unwrap(),
        )
        .unwrap();
        assert_eq!(reader.metadata().file_metadata().num_rows(), 1);
        let row = reader.into_iter().next().unwrap().unwrap();
        let text = row.to_string();
        assert!(text.contains("2024-01-02"), "{text}");
        assert!(text.contains("n: 7"), "{text}");
    }

    fn masked_request(format: FileFormat, path: &std::path::Path) -> RowsExportRequest {
        let mode_columns = [
            ("t", MaskMode::Text, Some("***")),
            ("n", MaskMode::Null, None),
            ("h", MaskMode::Hash, None),
            ("p", MaskMode::Partial, None),
            ("f", MaskMode::Fake, None),
            ("s", MaskMode::Shuffle, None),
            ("si", MaskMode::Shuffle, None),
            ("hi", MaskMode::Hash, None),
        ];
        let mut columns = vec!["id".to_string()];
        columns.extend(mode_columns.iter().map(|(name, _, _)| name.to_string()));
        let rows = (0..40)
            .map(|i| {
                let text = format!("secret{i:02}@example.de");
                let mut row = serde_json::json!({ "id": i, "si": i * 10, "hi": i });
                for (name, _, _) in &mode_columns[..6] {
                    row[*name] = serde_json::json!(text);
                }
                if i == 3 {
                    row["h"] = serde_json::Value::Null;
                }
                row
            })
            .collect();
        RowsExportRequest {
            path: path.to_str().unwrap().into(),
            format,
            column_types: vec![
                "integer".into(),
                "text".into(),
                "text".into(),
                "text".into(),
                "text".into(),
                "text".into(),
                "text".into(),
                "bigint".into(),
                "integer".into(),
            ],
            columns,
            rows,
            masks: mode_columns
                .iter()
                .map(|(column, mode, text)| ColumnMask {
                    column: column.to_string(),
                    mode: *mode,
                    text: text.map(String::from),
                })
                .collect(),
            title: None,
        }
    }

    fn assert_masked_rows(request: &RowsExportRequest, rows: &[Vec<Option<String>>]) {
        assert_eq!(rows.len(), request.rows.len());
        let mut shuffled_texts = Vec::new();
        let mut shuffled_ints = Vec::new();
        let mut moved = false;
        for (source, row) in request.rows.iter().zip(rows) {
            let id = source["id"].as_i64().unwrap();
            let original = source["t"].as_str().unwrap();
            assert_eq!(row[0].as_deref(), Some(id.to_string().as_str()));
            assert_eq!(row[1].as_deref(), Some("***"));
            assert_eq!(row[2], None);
            if id == 3 {
                assert_eq!(row[3], None);
            } else {
                assert_eq!(
                    row[3].as_deref(),
                    Some(super::super::masking::hash_text(original).as_str())
                );
            }
            assert_eq!(
                row[4].as_deref(),
                Some(super::super::masking::partial_text(original).as_str())
            );
            let fake = row[5].clone().unwrap();
            assert!(!fake.is_empty() && fake != original, "{fake}");
            let shuffled = row[6].clone().unwrap();
            moved |= shuffled != original;
            shuffled_texts.push(shuffled);
            let shuffled_int: i64 = row[7].as_deref().unwrap().parse().unwrap();
            moved |= shuffled_int != id * 10;
            shuffled_ints.push(shuffled_int);
            assert_eq!(
                row[8].as_deref(),
                Some(super::super::masking::hash_text(&id.to_string()).as_str())
            );
        }
        assert!(moved, "shuffle left every value in its original row");
        shuffled_texts.sort();
        let mut expected: Vec<String> = request
            .rows
            .iter()
            .map(|row| row["s"].as_str().unwrap().to_string())
            .collect();
        expected.sort();
        assert_eq!(shuffled_texts, expected);
        shuffled_ints.sort();
        assert_eq!(shuffled_ints, (0..40).map(|i| i * 10).collect::<Vec<_>>());
    }

    fn xml_rows(text: &str, columns: &[String]) -> Vec<Vec<Option<String>>> {
        text.split("<row>")
            .skip(1)
            .map(|chunk| {
                columns
                    .iter()
                    .map(|column| {
                        let open = format!("<column name=\"{column}\">");
                        chunk.find(&open).map(|start| {
                            let rest = &chunk[start + open.len()..];
                            rest[..rest.find("</column>").unwrap()].to_string()
                        })
                    })
                    .collect()
            })
            .collect()
    }

    fn html_rows(text: &str) -> Vec<Vec<Option<String>>> {
        text.split("<tr>")
            .skip(2)
            .map(|chunk| {
                chunk
                    .split("<td ")
                    .skip(1)
                    .map(|cell| {
                        let content =
                            &cell[cell.find('>').unwrap() + 1..cell.find("</td>").unwrap()];
                        (!cell.contains("font-style:italic")).then(|| content.to_string())
                    })
                    .collect()
            })
            .collect()
    }

    #[test]
    fn xml_export_applies_every_mask_mode() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("rows.xml");
        let request = masked_request(FileFormat::Xml, &path);
        write_rows_file(&request).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert_masked_rows(&request, &xml_rows(&text, &request.columns));
    }

    #[test]
    fn html_export_applies_every_mask_mode() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("rows.html");
        let request = masked_request(FileFormat::Html, &path);
        write_rows_file(&request).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert_masked_rows(&request, &html_rows(&text));
    }

    #[test]
    fn parquet_export_applies_every_mask_mode() {
        use parquet::record::Field;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("rows.parquet");
        let request = masked_request(FileFormat::Parquet, &path);
        write_rows_file(&request).unwrap();
        let reader = parquet::file::serialized_reader::SerializedFileReader::new(
            std::fs::File::open(&path).unwrap(),
        )
        .unwrap();
        let rows: Vec<Vec<Option<String>>> = reader
            .into_iter()
            .map(|row| {
                row.unwrap()
                    .get_column_iter()
                    .map(|(_, field)| match field {
                        Field::Null => None,
                        Field::Str(text) => Some(text.clone()),
                        Field::Int(value) => Some(value.to_string()),
                        Field::Long(value) => Some(value.to_string()),
                        other => panic!("unexpected field {other:?}"),
                    })
                    .collect()
            })
            .collect();
        assert_masked_rows(&request, &rows);
    }

    #[test]
    fn failed_export_keeps_existing_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("rows.parquet");
        std::fs::write(&path, "sentinel").unwrap();
        let mut failing = request(FileFormat::Parquet, &path);
        failing.column_types = vec!["integer".into(), "text".into(), "text".into()];
        failing.rows[1]["id"] = serde_json::json!("abc");
        assert!(write_rows_file(&failing).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "sentinel");
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn csv_and_parquet_export_stay_fast_on_large_tables() {
        let directory = tempfile::tempdir().unwrap();
        let columns: Vec<String> = vec![
            "id".into(),
            "score".into(),
            "active".into(),
            "label".into(),
            "email".into(),
            "created".into(),
            "notes".into(),
            "amount".into(),
        ];
        let kinds = vec![
            ParquetKind::Int64,
            ParquetKind::Double,
            ParquetKind::Bool,
            ParquetKind::Text,
            ParquetKind::Text,
            ParquetKind::Date,
            ParquetKind::Text,
            ParquetKind::Int64,
        ];
        let rows: Vec<serde_json::Value> = (0..10_000i64)
            .map(|i| {
                serde_json::json!({
                    "id": i,
                    "score": (i as f64) * 0.25,
                    "active": i % 2 == 0,
                    "label": format!("item_{i}"),
                    "email": format!("user{i}@example.com"),
                    "created": "2024-06-15",
                    "notes": if i % 5 == 0 { serde_json::Value::Null } else { serde_json::json!("plain text value") },
                    "amount": i * 100
                })
            })
            .collect();

        let csv_path = directory.path().join("perf.csv");
        let csv_opts = CsvExportOptions {
            delimiter: ",".into(),
            quote: "\"".into(),
            header: true,
            null_text: String::new(),
            line_ending: "\n".into(),
            bom: false,
            escape_formulas: true,
        };
        let csv_start = std::time::Instant::now();
        let mut csv_writer = CsvFileWriter::create(csv_path.to_str().unwrap(), &csv_opts).unwrap();
        csv_writer.write_header(&columns).unwrap();
        for row in &rows {
            csv_writer.write_row(&columns, row, &[], &csv_opts).unwrap();
        }
        csv_writer.finish().unwrap();
        let csv_ms = csv_start.elapsed().as_secs_f64() * 1000.0;

        let parquet_path = directory.path().join("perf.parquet");
        let pq_start = std::time::Instant::now();
        let mut pq_sink =
            ParquetSink::create(parquet_path.to_str().unwrap(), &columns, kinds).unwrap();
        for row in &rows {
            pq_sink.write_row_masked(&columns, row, &[]).unwrap();
        }
        pq_sink.finish().unwrap();
        let pq_ms = pq_start.elapsed().as_secs_f64() * 1000.0;

        eprintln!(
            "export perf (10000 x 8): csv {:.2} ms ({} bytes), parquet {:.2} ms ({} bytes)",
            csv_ms,
            std::fs::metadata(&csv_path).unwrap().len(),
            pq_ms,
            std::fs::metadata(&parquet_path).unwrap().len(),
        );
        assert!(csv_ms < 2000.0, "csv export took {csv_ms:.1} ms");
        assert!(pq_ms < 4000.0, "parquet export took {pq_ms:.1} ms");
    }
}
