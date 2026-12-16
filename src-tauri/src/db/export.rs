use std::collections::HashSet;
use std::fmt::Write as _;
use std::io::{BufWriter, Write};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};

pub const EXPORT_BATCH_ROWS: i64 = 1_000;
pub const EXPORT_MAX_ROWS: i64 = 5_000_000;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvExportOptions {
    pub delimiter: String,
    pub quote: String,
    pub header: bool,
    pub null_text: String,
    pub line_ending: String,
    pub bom: bool,
    #[serde(default = "escape_formulas_default")]
    pub escape_formulas: bool,
}

fn escape_formulas_default() -> bool {
    true
}

pub use super::masking::MaskMode;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnMask {
    pub column: String,
    pub mode: MaskMode,
    pub text: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableExportRequest {
    pub job_id: String,
    pub schema: String,
    pub table: String,
    pub filter: Option<String>,
    pub allow_raw_filter: bool,
    pub order_by: Option<String>,
    pub order_desc: bool,
    pub path: String,
    pub options: CsvExportOptions,
    pub masks: Vec<ColumnMask>,
    pub max_rows: Option<i64>,
    #[serde(default)]
    pub format: super::export_formats::FileFormat,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableExportOutcome {
    pub rows: i64,
    pub path: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableExportProgress {
    pub job_id: String,
    pub rows: i64,
}

pub fn validate_csv_options(options: &CsvExportOptions) -> Result<(), String> {
    if options.delimiter.chars().count() != 1 {
        return Err("Trennzeichen muss genau ein Zeichen sein.".to_string());
    }
    if options.quote.chars().count() != 1 {
        return Err("Quote-Zeichen muss genau ein Zeichen sein.".to_string());
    }
    if options.delimiter == options.quote {
        return Err("Trennzeichen und Quote-Zeichen müssen sich unterscheiden.".to_string());
    }
    if options.delimiter == "\r" || options.delimiter == "\n" {
        return Err("Trennzeichen darf kein Zeilenumbruch sein.".to_string());
    }
    if options.line_ending != "\n" && options.line_ending != "\r\n" {
        return Err("Zeilenende muss LF oder CRLF sein.".to_string());
    }
    Ok(())
}

pub fn effective_max_rows(requested: Option<i64>) -> i64 {
    match requested {
        Some(value) if value > 0 => value.min(EXPORT_MAX_ROWS),
        _ => EXPORT_MAX_ROWS,
    }
}

pub fn value_text(value: &serde_json::Value) -> Option<String> {
    match value {
        serde_json::Value::Null => None,
        serde_json::Value::String(text) => Some(text.clone()),
        other => Some(other.to_string()),
    }
}

fn formula_like(text: &str) -> bool {
    if !text.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        return false;
    }
    !(text
        .bytes()
        .all(|byte| byte.is_ascii_digit() || matches!(byte, b'+' | b'-' | b'.' | b'e' | b'E'))
        && text.parse::<f64>().is_ok())
}

fn starts_with_ws(text: &str) -> bool {
    match text.as_bytes().first() {
        None => false,
        Some(&b) if b < 0x80 => b.is_ascii_whitespace(),
        _ => text.chars().next().is_some_and(char::is_whitespace),
    }
}

fn ends_with_ws(text: &str) -> bool {
    match text.as_bytes().last() {
        None => false,
        Some(&b) if b < 0x80 => b.is_ascii_whitespace(),
        _ => text.chars().next_back().is_some_and(char::is_whitespace),
    }
}

fn push_csv_field(out: &mut String, text: Option<&str>, options: &CsvExportOptions) {
    let escape_formula = text.is_some_and(|value| options.escape_formulas && formula_like(value));
    let raw = text.unwrap_or(options.null_text.as_str());
    let delim_bytes = options.delimiter.as_bytes();
    let quote_bytes = options.quote.as_bytes();
    let (has_special, has_quote) = if delim_bytes.len() == 1 && quote_bytes.len() == 1 {
        let d = delim_bytes[0];
        let q = quote_bytes[0];
        let mut special = false;
        let mut quoted = false;
        for &b in raw.as_bytes() {
            if b == q {
                special = true;
                quoted = true;
                break;
            }
            if b == d || b == b'\n' || b == b'\r' {
                special = true;
            }
        }
        (special, quoted)
    } else {
        let quoted = raw.contains(&options.quote);
        let special =
            quoted || raw.contains(&options.delimiter) || raw.contains('\n') || raw.contains('\r');
        (special, quoted)
    };
    let needs_quote = if escape_formula {
        has_special || ends_with_ws(raw)
    } else {
        text.is_some_and(|value| value.is_empty() || value == options.null_text)
            || has_special
            || starts_with_ws(raw)
            || ends_with_ws(raw)
    };
    if !needs_quote {
        if escape_formula {
            out.push('\'');
        }
        out.push_str(raw);
        return;
    }
    let quote = options.quote.as_str();
    out.push_str(quote);
    if escape_formula {
        out.push('\'');
    }
    if has_quote {
        let mut first = true;
        for part in raw.split(quote) {
            if !first {
                out.push_str(quote);
                out.push_str(quote);
            }
            first = false;
            out.push_str(part);
        }
    } else {
        out.push_str(raw);
    }
    out.push_str(quote);
}

#[cfg(test)]
pub fn csv_field(text: Option<&str>, options: &CsvExportOptions) -> String {
    let mut out = String::with_capacity(text.map_or(options.null_text.len(), str::len) + 4);
    push_csv_field(&mut out, text, options);
    out
}

pub fn csv_line(fields: &[Option<String>], options: &CsvExportOptions) -> String {
    let capacity = fields
        .iter()
        .map(|field| field.as_deref().map_or(options.null_text.len(), str::len) + 3)
        .sum();
    let mut out = String::with_capacity(capacity);
    for (index, field) in fields.iter().enumerate() {
        if index > 0 {
            out.push_str(&options.delimiter);
        }
        push_csv_field(&mut out, field.as_deref(), options);
    }
    out
}

fn push_csv_value(
    out: &mut String,
    num_buf: &mut String,
    column: &str,
    value: &serde_json::Value,
    masks: &[ColumnMask],
    options: &CsvExportOptions,
) {
    if !masks.is_empty() {
        if let Some(mask) = masks.iter().find(|mask| mask.column == column) {
            let text = super::masking::mask_value(column, value, mask.mode, mask.text.as_deref());
            push_csv_field(out, text.as_deref(), options);
            return;
        }
    }
    match value {
        serde_json::Value::Null => push_csv_field(out, None, options),
        serde_json::Value::String(text) => push_csv_field(out, Some(text.as_str()), options),
        serde_json::Value::Bool(flag) => {
            push_csv_field(out, Some(if *flag { "true" } else { "false" }), options)
        }
        serde_json::Value::Number(num) => {
            num_buf.clear();
            let _ = write!(num_buf, "{num}");
            push_csv_field(out, Some(num_buf.as_str()), options);
        }
        other => {
            let text = other.to_string();
            push_csv_field(out, Some(text.as_str()), options);
        }
    }
}

pub fn csv_row_line(
    columns: &[String],
    row: &serde_json::Value,
    masks: &[ColumnMask],
    options: &CsvExportOptions,
) -> String {
    let mut out = String::with_capacity(columns.len() * 16);
    let mut num_buf = String::with_capacity(32);
    for (index, column) in columns.iter().enumerate() {
        if index > 0 {
            out.push_str(&options.delimiter);
        }
        let value = row.get(column).unwrap_or(&serde_json::Value::Null);
        push_csv_value(&mut out, &mut num_buf, column, value, masks, options);
    }
    out
}

pub struct CsvFileWriter {
    path: PathBuf,
    writer: Option<BufWriter<tempfile::NamedTempFile>>,
    options: CsvExportOptions,
    wrote_line: bool,
    line_buf: String,
    num_buf: String,
}

impl CsvFileWriter {
    pub fn create(path: &str, options: &CsvExportOptions) -> Result<Self, String> {
        let path = PathBuf::from(path);
        let parent = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or_else(|| std::path::Path::new("."));
        let file = tempfile::NamedTempFile::new_in(parent)
            .map_err(|e| format!("Datei kann nicht geschrieben werden: {e}"))?;
        let mut writer = Self {
            path,
            writer: Some(BufWriter::with_capacity(64 * 1024, file)),
            options: options.clone(),
            wrote_line: false,
            line_buf: String::with_capacity(256),
            num_buf: String::with_capacity(32),
        };
        if options.bom {
            writer.write_raw("\u{feff}")?;
        }
        Ok(writer)
    }

    fn write_raw(&mut self, text: &str) -> Result<(), String> {
        let writer = self
            .writer
            .as_mut()
            .ok_or_else(|| "Exportdatei ist bereits geschlossen.".to_string())?;
        writer
            .write_all(text.as_bytes())
            .map_err(|e| format!("Schreibfehler: {e}"))
    }

    #[cfg(test)]
    pub fn write_line(&mut self, line: &str) -> Result<(), String> {
        let writer = self
            .writer
            .as_mut()
            .ok_or_else(|| "Exportdatei ist bereits geschlossen.".to_string())?;
        if self.wrote_line {
            writer
                .write_all(self.options.line_ending.as_bytes())
                .map_err(|e| format!("Schreibfehler: {e}"))?;
        }
        writer
            .write_all(line.as_bytes())
            .map_err(|e| format!("Schreibfehler: {e}"))?;
        self.wrote_line = true;
        Ok(())
    }

    pub fn write_row(
        &mut self,
        columns: &[String],
        row: &serde_json::Value,
        masks: &[ColumnMask],
        options: &CsvExportOptions,
    ) -> Result<(), String> {
        self.line_buf.clear();
        if self.wrote_line {
            self.line_buf.push_str(&self.options.line_ending);
        }
        for (index, column) in columns.iter().enumerate() {
            if index > 0 {
                self.line_buf.push_str(&options.delimiter);
            }
            let value = row.get(column).unwrap_or(&serde_json::Value::Null);
            push_csv_value(
                &mut self.line_buf,
                &mut self.num_buf,
                column,
                value,
                masks,
                options,
            );
        }
        let writer = self
            .writer
            .as_mut()
            .ok_or_else(|| "Exportdatei ist bereits geschlossen.".to_string())?;
        writer
            .write_all(self.line_buf.as_bytes())
            .map_err(|e| format!("Schreibfehler: {e}"))?;
        self.wrote_line = true;
        Ok(())
    }

    pub fn write_header(&mut self, columns: &[String]) -> Result<(), String> {
        if !self.options.header {
            return Ok(());
        }
        self.line_buf.clear();
        if self.wrote_line {
            self.line_buf.push_str(&self.options.line_ending);
        }
        for (index, column) in columns.iter().enumerate() {
            if index > 0 {
                self.line_buf.push_str(&self.options.delimiter);
            }
            push_csv_field(&mut self.line_buf, Some(column.as_str()), &self.options);
        }
        let writer = self
            .writer
            .as_mut()
            .ok_or_else(|| "Exportdatei ist bereits geschlossen.".to_string())?;
        writer
            .write_all(self.line_buf.as_bytes())
            .map_err(|e| format!("Schreibfehler: {e}"))?;
        self.wrote_line = true;
        Ok(())
    }

    pub fn finish(mut self) -> Result<(), String> {
        if let Some(mut writer) = self.writer.take() {
            writer.flush().map_err(|e| format!("Schreibfehler: {e}"))?;
            writer
                .get_ref()
                .as_file()
                .sync_all()
                .map_err(|e| format!("Schreibfehler: {e}"))?;
            let file = writer
                .into_inner()
                .map_err(|e| format!("Schreibfehler: {e}"))?;
            file.persist(&self.path)
                .map_err(|e| format!("Exportdatei kann nicht ersetzt werden: {e}"))?;
        }
        Ok(())
    }

    pub fn abort(mut self) {
        self.writer.take();
    }
}

fn cancel_registry() -> &'static Mutex<HashSet<String>> {
    static REGISTRY: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashSet::new()))
}

pub fn request_cancel(job_id: &str) {
    if let Ok(mut set) = cancel_registry().lock() {
        set.insert(job_id.to_string());
    }
}

pub fn is_cancelled(job_id: &str) -> bool {
    cancel_registry()
        .lock()
        .map(|set| set.contains(job_id))
        .unwrap_or(false)
}

pub fn clear_cancel(job_id: &str) {
    if let Ok(mut set) = cancel_registry().lock() {
        set.remove(job_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn options() -> CsvExportOptions {
        CsvExportOptions {
            delimiter: ",".to_string(),
            quote: "\"".to_string(),
            header: true,
            null_text: String::new(),
            line_ending: "\n".to_string(),
            bom: false,
            escape_formulas: true,
        }
    }

    #[test]
    fn csv_fields_defuse_spreadsheet_formulas() {
        let opts = options();
        assert_eq!(csv_field(Some("=HYPERLINK(1)"), &opts), "'=HYPERLINK(1)");
        assert_eq!(csv_field(Some("@SUM(A1)"), &opts), "'@SUM(A1)");
        assert_eq!(csv_field(Some("-x"), &opts), "'-x");
        assert_eq!(csv_field(Some("-5"), &opts), "-5");
        assert_eq!(csv_field(Some("+1.5e3"), &opts), "+1.5e3");
        assert_eq!(csv_field(Some("-inf"), &opts), "'-inf");
        let raw = CsvExportOptions {
            escape_formulas: false,
            ..options()
        };
        assert_eq!(csv_field(Some("=1+1"), &raw), "=1+1");
    }

    #[test]
    fn export_publishes_only_after_success() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("export.csv");
        fs::write(&path, b"sentinel").unwrap();
        for abort in [false, true] {
            let mut writer = CsvFileWriter::create(path.to_str().unwrap(), &options()).unwrap();
            writer.write_line("replacement").unwrap();
            assert_eq!(fs::read(&path).unwrap(), b"sentinel");
            if abort {
                writer.abort();
            } else {
                drop(writer);
            }
            assert_eq!(fs::read(&path).unwrap(), b"sentinel");
            assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
        }
        let mut writer = CsvFileWriter::create(path.to_str().unwrap(), &options()).unwrap();
        writer.write_line("replacement").unwrap();
        writer.finish().unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"replacement");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn failed_publish_and_new_target_abort_clean_up() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("export.csv");
        let mut writer = CsvFileWriter::create(path.to_str().unwrap(), &options()).unwrap();
        writer.write_line("data").unwrap();
        writer.abort();
        assert!(!path.exists());
        fs::create_dir(&path).unwrap();
        let mut writer = CsvFileWriter::create(path.to_str().unwrap(), &options()).unwrap();
        writer.write_line("data").unwrap();
        assert!(writer.finish().is_err());
        assert!(path.is_dir());
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn flush_failure_preserves_destination_and_removes_temporary_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("export.csv");
        fs::write(&path, "sentinel").unwrap();
        let mut writer = CsvFileWriter::create(path.to_str().unwrap(), &options()).unwrap();
        let temporary = tempfile::NamedTempFile::new_in(directory.path()).unwrap();
        let failing_file = tempfile::NamedTempFile::from_parts(
            fs::OpenOptions::new()
                .write(true)
                .open("/dev/full")
                .unwrap(),
            temporary.into_temp_path(),
        );
        writer.writer = Some(BufWriter::new(failing_file));
        writer.write_line("data").unwrap();
        assert!(writer.finish().is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "sentinel");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn plain_values_are_not_quoted() {
        assert_eq!(csv_field(Some("abc"), &options()), "abc");
    }

    #[test]
    fn delimiter_quote_and_newline_force_quoting() {
        let opts = options();
        assert_eq!(csv_field(Some("a,b"), &opts), "\"a,b\"");
        assert_eq!(csv_field(Some("a\"b"), &opts), "\"a\"\"b\"");
        assert_eq!(csv_field(Some("a\nb"), &opts), "\"a\nb\"");
        assert_eq!(csv_field(Some(" a "), &opts), "\" a \"");
    }

    #[test]
    fn empty_strings_and_null_text_values_are_quoted() {
        let mut opts = options();
        assert_eq!(csv_field(Some(""), &opts), "\"\"");
        assert_eq!(csv_field(None, &opts), "");
        opts.null_text = "NULL".to_string();
        assert_eq!(csv_field(Some("NULL"), &opts), "\"NULL\"");
        assert_eq!(csv_field(Some(""), &opts), "\"\"");
        assert_eq!(csv_field(None, &opts), "NULL");
        let row = serde_json::json!({ "a": "", "b": null });
        let columns = vec!["a".to_string(), "b".to_string()];
        assert_eq!(csv_row_line(&columns, &row, &[], &options()), "\"\",");
    }

    #[test]
    fn null_uses_null_text() {
        let mut opts = options();
        opts.null_text = "NULL".to_string();
        assert_eq!(csv_field(None, &opts), "NULL");
    }

    #[test]
    fn row_line_serializes_json_values() {
        let columns = vec!["id".to_string(), "name".to_string(), "meta".to_string()];
        let row = serde_json::json!({ "id": 1, "name": "a;b", "meta": null });
        let line = csv_row_line(&columns, &row, &[], &options());
        assert_eq!(line, "1,a;b,");
    }

    #[test]
    fn masks_replace_values_in_output() {
        let columns = vec!["id".to_string(), "email".to_string(), "token".to_string()];
        let row = serde_json::json!({ "id": 7, "email": "a@b.de", "token": "secret" });
        let masks = vec![
            ColumnMask {
                column: "email".to_string(),
                mode: MaskMode::Text,
                text: Some("***".to_string()),
            },
            ColumnMask {
                column: "token".to_string(),
                mode: MaskMode::Null,
                text: None,
            },
        ];
        let mut opts = options();
        opts.null_text = "NULL".to_string();
        let line = csv_row_line(&columns, &row, &masks, &opts);
        assert_eq!(line, "7,***,NULL");
    }

    #[test]
    fn options_are_validated() {
        let mut opts = options();
        opts.delimiter = ";;".to_string();
        assert!(validate_csv_options(&opts).is_err());
        let mut same = options();
        same.quote = ",".to_string();
        assert!(validate_csv_options(&same).is_err());
        assert!(validate_csv_options(&options()).is_ok());
    }

    #[test]
    fn max_rows_is_capped() {
        assert_eq!(effective_max_rows(None), EXPORT_MAX_ROWS);
        assert_eq!(effective_max_rows(Some(0)), EXPORT_MAX_ROWS);
        assert_eq!(effective_max_rows(Some(42)), 42);
        assert_eq!(effective_max_rows(Some(i64::MAX)), EXPORT_MAX_ROWS);
    }
}
