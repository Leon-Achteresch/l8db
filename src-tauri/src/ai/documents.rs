use quick_xml::events::Event;
use quick_xml::Reader;
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::process::Stdio;
use std::time::Duration;

pub const MAX_FILE_BYTES: usize = 25_000_000;
pub const MAX_TEXT_BYTES: usize = 200_000;
const MAX_XML_BYTES: u64 = 50_000_000;
const MAX_WORKER_OUTPUT: u64 = 8_000_000;
const WORKER_TIMEOUT: Duration = Duration::from_secs(60);
const SKIPPED: &[&str] = &["tabs", "tracked-changes", "annotation"];

pub const TEXT_EXTENSIONS: &[&str] = &[
    "txt",
    "md",
    "markdown",
    "sql",
    "log",
    "xml",
    "html",
    "htm",
    "yaml",
    "yml",
    "toml",
    "ini",
    "cfg",
    "conf",
    "properties",
    "pks",
    "pkb",
    "pck",
    "pls",
    "prc",
    "fnc",
    "trg",
    "tps",
    "tpb",
    "sh",
    "ps1",
    "bat",
    "py",
    "js",
    "ts",
    "java",
    "cs",
    "go",
    "rs",
];

#[derive(Debug, Deserialize, Serialize)]
pub struct Extracted {
    pub format: String,
    pub text: String,
    pub pages: Option<usize>,
    pub truncated: bool,
}

fn extension(name: &str) -> String {
    name.rsplit_once('.')
        .map(|(_, extension)| extension.to_ascii_lowercase())
        .unwrap_or_default()
}

pub fn extract(name: &str, bytes: &[u8]) -> Result<Extracted, String> {
    if bytes.len() > MAX_FILE_BYTES {
        return Err("Dokument ist zu groß (max. 25 MB)".into());
    }
    let format = extension(name);
    let (text, pages) = match format.as_str() {
        "pdf" => pdf(bytes)?,
        "docx" => (
            office(bytes, |entry| entry == "word/document.xml", true)?,
            None,
        ),
        "pptx" => {
            let slides = office_entries(bytes, |entry| {
                entry.starts_with("ppt/slides/slide") && entry.ends_with(".xml")
            })?;
            let count = slides.len();
            (
                office(
                    bytes,
                    |entry| slides.iter().any(|slide| slide == entry),
                    true,
                )?,
                Some(count),
            )
        }
        "odt" | "odp" => (office(bytes, |entry| entry == "content.xml", false)?, None),
        extension if TEXT_EXTENSIONS.contains(&extension) => (decode(bytes)?, None),
        _ => return Err("Dateityp wird nicht unterstützt".into()),
    };
    let text = text.trim();
    if text.is_empty() {
        return Err("Kein Text gefunden. Gescannte Seiten als Bild anhängen.".into());
    }
    let mut end = text.len().min(MAX_TEXT_BYTES);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    Ok(Extracted {
        format,
        truncated: end < text.len(),
        text: text[..end].to_string(),
        pages,
    })
}

pub fn serve() -> i32 {
    let name = std::env::var("L8DB_DOCUMENT_NAME").unwrap_or_default();
    let mut bytes = Vec::new();
    if std::io::stdin()
        .take(MAX_FILE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .is_err()
    {
        return 1;
    }
    let result = std::thread::Builder::new()
        .stack_size(64 << 20)
        .spawn(move || extract(&name, &bytes))
        .ok()
        .and_then(|handle| handle.join().ok())
        .unwrap_or_else(|| Err("Dokument konnte nicht gelesen werden".into()));
    match serde_json::to_string(&result) {
        Ok(line) => {
            println!("\n{line}");
            0
        }
        Err(_) => 1,
    }
}

fn worker(name: &str) -> Result<tokio::process::Command, String> {
    let exe = std::env::current_exe().map_err(|_| "Dokumentleser nicht gefunden".to_string())?;
    let mut command = crate::process::command(&exe);
    command.env_clear().env("L8DB_DOCUMENT_NAME", name);
    #[cfg(windows)]
    if let Some(root) = std::env::var_os("SystemRoot") {
        command.env("SystemRoot", root);
    }
    #[cfg(target_os = "linux")]
    if let Some(path) = std::env::var_os("LD_LIBRARY_PATH") {
        command.env("LD_LIBRARY_PATH", path);
    }
    if cfg!(test) {
        command.env("L8DB_DOCUMENT_WORKER", "1").args([
            "ai::documents::tests::worker_entry",
            "--exact",
            "--ignored",
            "--nocapture",
            "--test-threads=1",
        ]);
    } else {
        command.arg("--ai-document");
    }
    Ok(command)
}

pub async fn extract_isolated(name: &str, bytes: &[u8]) -> Result<Extracted, String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let failed = || "Dokument konnte nicht gelesen werden".to_string();
    if bytes.len() > MAX_FILE_BYTES {
        return Err("Dokument ist zu groß (max. 25 MB)".into());
    }
    let mut child = worker(name)?
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| failed())?;
    let (Some(mut input), Some(output)) = (child.stdin.take(), child.stdout.take()) else {
        return Err(failed());
    };
    let write = async move {
        if let Err(error) = input.write_all(bytes).await {
            log::warn!("Dokument-Worker: Eingabe konnte nicht übergeben werden: {error}");
        }
    };
    let read = async move {
        let mut buffer = Vec::new();
        output
            .take(MAX_WORKER_OUTPUT)
            .read_to_end(&mut buffer)
            .await
            .map(|_| buffer)
    };
    let buffer = tokio::time::timeout(WORKER_TIMEOUT, async { tokio::join!(write, read).1 })
        .await
        .map_err(|_| "Dokument konnte nicht rechtzeitig gelesen werden".to_string())?
        .map_err(|_| failed())?;
    String::from_utf8_lossy(&buffer)
        .lines()
        .rev()
        .find_map(|line| serde_json::from_str::<Result<Extracted, String>>(line).ok())
        .ok_or_else(failed)?
}

fn decode(bytes: &[u8]) -> Result<String, String> {
    if let Some((encoding, bom)) = encoding_rs::Encoding::for_bom(bytes) {
        return Ok(encoding
            .decode_without_bom_handling(&bytes[bom..])
            .0
            .into_owned());
    }
    if bytes.contains(&0) {
        return Err("Datei ist keine Textdatei".into());
    }
    Ok(match std::str::from_utf8(bytes) {
        Ok(text) => text.to_string(),
        Err(_) => encoding_rs::WINDOWS_1252.decode(bytes).0.into_owned(),
    })
}

fn pdf(bytes: &[u8]) -> Result<(String, Option<usize>), String> {
    let unreadable = || "PDF konnte nicht gelesen werden".to_string();
    let mut document = std::panic::catch_unwind(|| pdf_extract::Document::load_mem(bytes))
        .map_err(|_| unreadable())?
        .map_err(|_| unreadable())?;
    if document.is_encrypted() && document.decrypt("").is_err() {
        return Err("Verschlüsselte PDFs werden nicht unterstützt".into());
    }
    let pages = document.get_pages();
    let mut text = String::new();
    let mut readable = 0;
    for &number in pages.keys() {
        if text.len() > MAX_TEXT_BYTES {
            break;
        }
        let mut page = String::new();
        let read = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            pdf_extract::output_doc_page(
                &document,
                &mut pdf_extract::PlainTextOutput::new(&mut page),
                number,
            )
        }));
        let content = match read {
            Ok(Ok(())) => {
                readable += 1;
                page.trim().to_string()
            }
            _ => "[nicht lesbar]".to_string(),
        };
        if content.is_empty() {
            continue;
        }
        if !text.is_empty() {
            text.push_str("\n\n");
        }
        text.push_str(&format!("[Seite {number}]\n{content}"));
    }
    if readable == 0 {
        return Err(unreadable());
    }
    Ok((text, Some(pages.len())))
}

fn archive(bytes: &[u8]) -> Result<zip::ZipArchive<std::io::Cursor<&[u8]>>, String> {
    zip::ZipArchive::new(std::io::Cursor::new(bytes))
        .map_err(|_| "Dokument ist beschädigt".to_string())
}

fn office_entries(bytes: &[u8], wanted: impl Fn(&str) -> bool) -> Result<Vec<String>, String> {
    let mut entries: Vec<String> = archive(bytes)?
        .file_names()
        .filter_map(Result::ok)
        .filter(|entry| wanted(entry))
        .map(|entry| entry.into_owned())
        .collect();
    entries.sort_by_key(|entry| {
        let digits: String = entry.chars().filter(char::is_ascii_digit).collect();
        (digits.parse::<u64>().unwrap_or(0), entry.clone())
    });
    Ok(entries)
}

fn office(bytes: &[u8], wanted: impl Fn(&str) -> bool, ooxml: bool) -> Result<String, String> {
    let mut zip = archive(bytes)?;
    let mut parts = Vec::new();
    let mut total = 0;
    for entry in office_entries(bytes, wanted)? {
        if total > MAX_TEXT_BYTES {
            break;
        }
        let file = zip
            .by_name(&entry)
            .map_err(|_| "Dokument ist beschädigt".to_string())?;
        let mut xml = String::new();
        file.take(MAX_XML_BYTES)
            .read_to_string(&mut xml)
            .map_err(|_| "Dokument ist beschädigt".to_string())?;
        let part = xml_text(&xml, ooxml)?;
        total += part.len() + 2;
        parts.push(part);
    }
    if parts.is_empty() {
        return Err("Dokument ist beschädigt".into());
    }
    Ok(parts.join("\n\n"))
}

fn xml_text(xml: &str, ooxml: bool) -> Result<String, String> {
    let mut reader = Reader::from_str(xml);
    let mut text = String::new();
    let mut inside = 0usize;
    let mut skipped = 0usize;
    while text.len() <= MAX_TEXT_BYTES {
        let event = reader
            .read_event()
            .map_err(|_| "Dokument ist beschädigt".to_string())?;
        let capture = skipped == 0 && (!ooxml || inside > 0);
        match event {
            Event::Start(element) => match element.local_name().as_ref() {
                name if SKIPPED.contains(&name) => skipped += 1,
                _ if skipped > 0 => {}
                "t" if ooxml => inside += 1,
                name => mark(&mut text, name, ooxml),
            },
            Event::Empty(element) if skipped == 0 => {
                mark(&mut text, element.local_name().as_ref(), ooxml)
            }
            Event::End(element) => match element.local_name().as_ref() {
                name if SKIPPED.contains(&name) => skipped = skipped.saturating_sub(1),
                _ if skipped > 0 => {}
                "t" if ooxml => inside = inside.saturating_sub(1),
                "p" | "h" | "tr" | "table-row" => text.push('\n'),
                "tc" | "table-cell" => text.push('\t'),
                _ => {}
            },
            Event::Text(content) if capture => text.push_str(&content.xml10_content()),
            Event::CData(content) if capture => text.push_str(&content.into_inner()),
            Event::GeneralRef(reference) if capture => {
                let raw = format!("&{};", reference.xml10_content());
                text.push_str(
                    &quick_xml::escape::unescape(&raw)
                        .map(|resolved| resolved.into_owned())
                        .unwrap_or(raw),
                );
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(text)
}

fn mark(text: &mut String, name: &str, ooxml: bool) {
    match name {
        "tab" => text.push('\t'),
        "br" | "cr" | "line-break" => text.push('\n'),
        "s" if !ooxml => text.push(' '),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::time::Instant;

    fn zipped(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut bytes = Vec::new();
        {
            let mut zip = zip::ZipWriter::new(std::io::Cursor::new(&mut bytes));
            for (name, content) in entries {
                zip.start_file(*name, zip::write::SimpleFileOptions::default())
                    .unwrap();
                zip.write_all(content.as_bytes()).unwrap();
            }
            zip.finish().unwrap();
        }
        bytes
    }

    fn pdf_fixture(pages: &[&str]) -> Vec<u8> {
        use pdf_extract::content::{Content, Operation};
        use pdf_extract::{Dictionary, Document, Object, Stream};
        let mut document = Document::with_version("1.5");
        let pages_id = document.new_object_id();
        let mut font = Dictionary::new();
        font.set("Type", "Font");
        font.set("Subtype", "Type1");
        font.set("BaseFont", "Helvetica");
        let font_id = document.add_object(font);
        let mut fonts = Dictionary::new();
        fonts.set("F1", font_id);
        let mut resources = Dictionary::new();
        resources.set("Font", fonts);
        let resources_id = document.add_object(resources);
        let form_id = document.new_object_id();
        let mut forms = Dictionary::new();
        forms.set("X", form_id);
        let mut form_resources = Dictionary::new();
        form_resources.set("XObject", forms.clone());
        let mut form = Dictionary::new();
        form.set("Type", "XObject");
        form.set("Subtype", "Form");
        form.set("BBox", vec![0.into(), 0.into(), 10.into(), 10.into()]);
        form.set("Resources", form_resources);
        let draw = Content {
            operations: vec![Operation::new("Do", vec!["X".into()])],
        };
        document.objects.insert(
            form_id,
            Object::Stream(Stream::new(form, draw.encode().unwrap())),
        );
        let mut kids = Vec::new();
        for text in pages {
            let operations = match *text {
                "!missing" => vec![Operation::new("Do", vec!["Fehlt".into()])],
                "!loop" => vec![Operation::new("Do", vec!["X".into()])],
                _ => vec![
                    Operation::new("BT", vec![]),
                    Operation::new("Tf", vec!["F1".into(), 12.into()]),
                    Operation::new("Td", vec![72.into(), 720.into()]),
                    Operation::new("Tj", vec![Object::string_literal(*text)]),
                    Operation::new("ET", vec![]),
                ],
            };
            let content = Content { operations };
            let content_id =
                document.add_object(Stream::new(Dictionary::new(), content.encode().unwrap()));
            let mut page = Dictionary::new();
            page.set("Type", "Page");
            page.set("Parent", pages_id);
            page.set("Contents", content_id);
            if *text == "!loop" {
                let mut own = Dictionary::new();
                own.set("XObject", forms.clone());
                page.set("Resources", own);
            }
            kids.push(Object::Reference(document.add_object(page)));
        }
        let mut tree = Dictionary::new();
        tree.set("Type", "Pages");
        tree.set("Count", kids.len() as i64);
        tree.set("Kids", kids);
        tree.set("Resources", resources_id);
        tree.set("MediaBox", vec![0.into(), 0.into(), 595.into(), 842.into()]);
        document.objects.insert(pages_id, Object::Dictionary(tree));
        let mut catalog = Dictionary::new();
        catalog.set("Type", "Catalog");
        catalog.set("Pages", pages_id);
        let catalog_id = document.add_object(catalog);
        document.trailer.set("Root", catalog_id);
        let mut bytes = Vec::new();
        document.save_to(&mut bytes).unwrap();
        bytes
    }

    #[test]
    fn pdf_text_keeps_page_numbers() {
        let extracted = extract(
            "Spezifikation.PDF",
            &pdf_fixture(&["Kunden Tabelle", "Auftrag Status"]),
        )
        .unwrap();
        assert_eq!(extracted.format, "pdf");
        assert_eq!(extracted.pages, Some(2));
        assert!(
            extracted.text.starts_with("[Seite 1]"),
            "{}",
            extracted.text
        );
        assert!(extracted.text.contains("Kunden Tabelle"));
        assert!(extracted.text.contains("[Seite 2]\nAuftrag Status"));
        assert!(extract("kaputt.pdf", b"%PDF-1.4 kaputt").is_err());
    }

    #[test]
    fn unreadable_pdf_pages_are_marked_instead_of_ending_the_document() {
        let extracted = extract("teil.pdf", &pdf_fixture(&["Eins", "!missing", "Drei"])).unwrap();
        assert_eq!(extracted.pages, Some(3));
        assert!(
            extracted
                .text
                .contains("[Seite 2]\n[nicht lesbar]\n\n[Seite 3]\nDrei"),
            "{}",
            extracted.text
        );
        assert!(extract("leer.pdf", &pdf_fixture(&["!missing"])).is_err());
    }

    #[test]
    #[ignore]
    fn worker_entry() {
        if std::env::var_os("L8DB_DOCUMENT_WORKER").is_some() {
            std::process::exit(serve());
        }
    }

    #[tokio::test]
    async fn isolated_worker_survives_documents_that_crash_the_parser() {
        let started = Instant::now();
        let note = extract_isolated("notiz.md", "Grüße".as_bytes())
            .await
            .unwrap();
        assert_eq!(note.text, "Grüße");
        let spoken = started.elapsed();
        assert_eq!(
            extract_isolated("kaputt.pdf", b"%PDF-1.4 kaputt")
                .await
                .unwrap_err(),
            "PDF konnte nicht gelesen werden"
        );
        assert_eq!(
            extract_isolated("schleife.pdf", &pdf_fixture(&["!loop"]))
                .await
                .unwrap_err(),
            "Dokument konnte nicht gelesen werden"
        );
        assert!(extract_isolated("x.pdf", &vec![0; MAX_FILE_BYTES + 1])
            .await
            .is_err());
        println!(
            "performance ai-document-worker: first {} ms, three runs {} ms",
            spoken.as_millis(),
            started.elapsed().as_millis()
        );
    }

    #[test]
    fn office_documents_keep_paragraphs_tables_and_slide_order() {
        let docx = zipped(&[(
            "word/document.xml",
            r#"<w:document xmlns:w="w"><w:body><w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>Kunde &amp; Auftrag</w:t></w:r></w:p><w:p><w:r><w:instrText>PAGE</w:instrText><w:t xml:space="preserve">Zeile </w:t><w:tab/><w:t>2</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>"#,
        )]);
        let text = extract("bericht.docx", &docx).unwrap().text;
        assert!(text.starts_with("Kunde & Auftrag\nZeile \t2"), "{text:?}");
        assert!(!text.contains("PAGE"));
        assert!(text.ends_with("2\nA\n\tB"), "{text:?}");
        let slide = |text: &str| {
            format!(
                r#"<p:sld xmlns:a="a" xmlns:p="p"><a:p><a:r><a:t>{text}</a:t></a:r><a:br><a:rPr/></a:br><a:r><a:t>!</a:t></a:r></a:p></p:sld>"#
            )
        };
        let pptx = zipped(&[
            ("ppt/slides/slide10.xml", &slide("Zehn")),
            ("ppt/slides/slide2.xml", &slide("Zwei")),
            ("ppt/slides/_rels/slide2.xml.rels", "<Relationships/>"),
        ]);
        let deck = extract("folien.pptx", &pptx).unwrap();
        assert_eq!(deck.pages, Some(2));
        assert_eq!(deck.text, "Zwei\n!\n\n\nZehn\n!");
        let odt = zipped(&[(
            "content.xml",
            r#"<office:document-content xmlns:office="o" xmlns:text="t"><office:body><text:tracked-changes><text:changed-region><text:deletion><text:p>Geheim</text:p></text:deletion></text:changed-region></text:tracked-changes><text:h>Titel</text:h><text:p>Hallo<office:annotation><text:p>Kommentar</text:p></office:annotation><text:s/><text:span>Welt</text:span></text:p></office:body></office:document-content>"#,
        )]);
        assert_eq!(
            extract("notiz.odt", &odt).unwrap().text,
            "Titel\nHallo Welt"
        );
        assert!(extract("leer.docx", &zipped(&[("other.xml", "<a/>")])).is_err());
        assert!(extract("kaputt.docx", b"PK nope").is_err());
    }

    #[test]
    fn text_files_decode_boms_and_legacy_windows_text() {
        assert_eq!(
            extract("a.sql", "SELECT 1;".as_bytes()).unwrap().text,
            "SELECT 1;"
        );
        let mut utf16 = vec![0xff, 0xfe];
        utf16.extend("Grüße".encode_utf16().flat_map(u16::to_le_bytes));
        assert_eq!(extract("b.txt", &utf16).unwrap().text, "Grüße");
        assert_eq!(extract("c.log", b"Gr\xfc\xdfe").unwrap().text, "Grüße");
        assert!(extract("d.txt", b"bin\0ary").is_err());
        assert!(extract("e.exe", b"MZ").is_err());
        assert!(extract("f.md", b"   \n ").is_err());
    }

    #[test]
    fn large_documents_are_bounded_and_fast() {
        let paragraphs =
            "<w:p><w:r><w:t>Zeile mit Ümlaut und etwas Inhalt für den Test</w:t></w:r></w:p>"
                .repeat(100_000);
        let docx = zipped(&[(
            "word/document.xml",
            &format!(r#"<w:document xmlns:w="w"><w:body>{paragraphs}</w:body></w:document>"#),
        )]);
        let text = "ä".repeat(MAX_FILE_BYTES / 2 - 1);
        let lines: Vec<String> = (0..600)
            .map(|index| format!("Kapitel {index} Spezifikation Auftrag Kunde Status"))
            .collect();
        let pdf = pdf_fixture(&lines.iter().map(String::as_str).collect::<Vec<_>>());
        let measure = |name: &str, bytes: &[u8]| {
            let mut samples = Vec::new();
            let mut last = None;
            for _ in 0..7 {
                let start = Instant::now();
                last = Some(extract(name, bytes).unwrap());
                samples.push(start.elapsed().as_secs_f64() * 1000.0);
            }
            samples.sort_by(f64::total_cmp);
            (
                last.unwrap(),
                samples[samples.len() / 2],
                samples[samples.len() - 1],
            )
        };
        let (document, docx_median, docx_p95) = measure("gross.docx", &docx);
        let (plain, text_median, text_p95) = measure("gross.txt", text.as_bytes());
        let (pages, pdf_median, pdf_p95) = measure("gross.pdf", &pdf);
        eprintln!(
            "performance ai-documents: docx {} KB median {docx_median:.1} ms p95 {docx_p95:.1} ms, text {} MB median {text_median:.1} ms p95 {text_p95:.1} ms, pdf {} pages median {pdf_median:.1} ms p95 {pdf_p95:.1} ms, max retained text {} KB",
            docx.len() / 1024,
            text.len() / 1_000_000,
            lines.len(),
            MAX_TEXT_BYTES / 1000
        );
        assert!(document.truncated && plain.truncated);
        assert!(document.text.len() <= MAX_TEXT_BYTES && plain.text.len() <= MAX_TEXT_BYTES);
        assert!(pages.text.len() <= MAX_TEXT_BYTES);
        assert_eq!(pages.pages, Some(lines.len()));
        assert!(pages.text.contains("[Seite 600]\nKapitel 599"));
        assert!(plain.text.chars().all(|character| character == 'ä'));
        assert!(docx_p95 < 1_000.0, "{docx_p95} ms");
        assert!(text_p95 < 1_000.0, "{text_p95} ms");
        assert!(pdf_p95 < 3_000.0, "{pdf_p95} ms");
        assert!(extract("zu-gross.txt", &vec![b'a'; MAX_FILE_BYTES + 1]).is_err());
    }
}
