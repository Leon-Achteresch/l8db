use std::fmt::Write as _;

const MAX_SAFE_I64: i64 = 9_007_199_254_740_991;
const MIN_SAFE_I64: i64 = -9_007_199_254_740_991;
const MAX_SAFE_U64: u64 = 9_007_199_254_740_991;
const HEX_LOWER: &[u8; 16] = b"0123456789abcdef";
const HEX_UPPER: &[u8; 16] = b"0123456789ABCDEF";

pub(crate) fn json_len(value: &impl serde::Serialize) -> Result<usize, String> {
    struct Count(usize);
    impl std::io::Write for Count {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0 += bytes.len();
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let mut count = Count(0);
    serde_json::to_writer(&mut count, value).map_err(|error| error.to_string())?;
    Ok(count.0)
}

pub(crate) fn push_json_string(out: &mut String, s: &str) {
    out.reserve(s.len() + 2);
    out.push('"');
    let bytes = s.as_bytes();
    let mut start = 0;
    for (index, &byte) in bytes.iter().enumerate() {
        if byte < 0x20 || byte == b'"' || byte == b'\\' {
            if index > start {
                out.push_str(&s[start..index]);
            }
            match byte {
                b'"' => out.push_str("\\\""),
                b'\\' => out.push_str("\\\\"),
                0x08 => out.push_str("\\b"),
                0x0c => out.push_str("\\f"),
                b'\n' => out.push_str("\\n"),
                b'\r' => out.push_str("\\r"),
                b'\t' => out.push_str("\\t"),
                other => {
                    out.push_str("\\u00");
                    out.push(HEX_LOWER[(other >> 4) as usize] as char);
                    out.push(HEX_LOWER[(other & 0x0f) as usize] as char);
                }
            }
            start = index + 1;
        }
    }
    if start < bytes.len() {
        out.push_str(&s[start..]);
    }
    out.push('"');
}

pub(crate) fn push_u64_digits(out: &mut String, mut value: u64) {
    let mut buf = [0u8; 20];
    let mut pos = buf.len();
    loop {
        pos -= 1;
        buf[pos] = b'0' + (value % 10) as u8;
        value /= 10;
        if value == 0 {
            break;
        }
    }
    if let Ok(text) = std::str::from_utf8(&buf[pos..]) {
        out.push_str(text);
    }
}

pub(crate) fn push_i64_digits(out: &mut String, value: i64) {
    if value < 0 {
        out.push('-');
        push_u64_digits(out, value.unsigned_abs());
    } else {
        push_u64_digits(out, value as u64);
    }
}

pub(crate) fn push_json_i64_exact(out: &mut String, value: i64) {
    if (MIN_SAFE_I64..=MAX_SAFE_I64).contains(&value) {
        push_i64_digits(out, value);
    } else {
        out.push('"');
        push_i64_digits(out, value);
        out.push('"');
    }
}

pub(crate) fn push_json_u64_exact(out: &mut String, value: u64) {
    if value <= MAX_SAFE_U64 {
        push_u64_digits(out, value);
    } else {
        out.push('"');
        push_u64_digits(out, value);
        out.push('"');
    }
}

pub(crate) fn push_json_f64(out: &mut String, value: f64) {
    if let Some(number) = serde_json::Number::from_f64(value) {
        let _ = write!(out, "{number}");
    } else {
        push_json_string(out, &value.to_string());
    }
}

fn push_json_hex_with_prefix(out: &mut String, prefix: &str, alphabet: &[u8; 16], bytes: &[u8]) {
    out.reserve(bytes.len() * 2 + prefix.len() + 2);
    out.push('"');
    out.push_str(prefix);
    let mut chunk = [0u8; 128];
    for slice in bytes.chunks(64) {
        let mut cursor = 0;
        for &byte in slice {
            chunk[cursor] = alphabet[(byte >> 4) as usize];
            chunk[cursor + 1] = alphabet[(byte & 0x0f) as usize];
            cursor += 2;
        }
        if let Ok(text) = std::str::from_utf8(&chunk[..cursor]) {
            out.push_str(text);
        }
    }
    out.push('"');
}

pub(crate) fn push_json_hex_blob(out: &mut String, bytes: &[u8]) {
    push_json_hex_with_prefix(out, "\\\\x", HEX_LOWER, bytes);
}

pub(crate) fn push_json_hex_0x(out: &mut String, bytes: &[u8]) {
    push_json_hex_with_prefix(out, "0x", HEX_UPPER, bytes);
}

pub(crate) fn preencode_keys(columns: &[String]) -> Vec<String> {
    columns
        .iter()
        .enumerate()
        .map(|(index, column)| {
            let mut key = String::with_capacity(column.len() + 4);
            if index > 0 {
                key.push(',');
            }
            push_json_string(&mut key, column);
            key.push(':');
            key
        })
        .collect()
}

pub(crate) fn write_columns_header(out: &mut String, columns: &[String]) {
    out.push_str("{\"columns\":[");
    for (index, column) in columns.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        push_json_string(out, column);
    }
    out.push_str("],\"rows\":[");
}

pub(crate) fn write_table_data_footer(out: &mut String) {
    out.push_str("]}");
}

pub(crate) fn write_query_result_footer(
    out: &mut String,
    rows_affected: Option<u64>,
    execution_time_ms: u64,
    truncated: bool,
) {
    out.push_str("],\"rows_affected\":");
    match rows_affected {
        Some(count) => push_u64_digits(out, count),
        None => out.push_str("null"),
    }
    out.push_str(",\"execution_time_ms\":");
    push_u64_digits(out, execution_time_ms);
    out.push_str(",\"truncated\":");
    out.push_str(if truncated { "true" } else { "false" });
    out.push('}');
}

pub(crate) fn push_json_value(out: &mut String, value: &serde_json::Value) {
    match value {
        serde_json::Value::Null => out.push_str("null"),
        serde_json::Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        serde_json::Value::Number(n) => {
            let _ = write!(out, "{n}");
        }
        serde_json::Value::String(s) => push_json_string(out, s),
        serde_json::Value::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                push_json_value(out, item);
            }
            out.push(']');
        }
        serde_json::Value::Object(map) => {
            out.push('{');
            for (index, (k, v)) in map.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                push_json_string(out, k);
                out.push(':');
                push_json_value(out, v);
            }
            out.push('}');
        }
    }
}

pub(crate) fn serialize_grid_table_json(
    display_columns: &[String],
    row_columns: &[String],
    rows: &[Vec<serde_json::Value>],
) -> String {
    let encoded_keys = preencode_keys(row_columns);
    let mut out = String::with_capacity(64 + rows.len() * row_columns.len().max(1) * 18);
    write_columns_header(&mut out, display_columns);
    for (row_index, values) in rows.iter().enumerate() {
        if row_index > 0 {
            out.push(',');
        }
        out.push('{');
        for (key, value) in encoded_keys.iter().zip(values.iter()) {
            out.push_str(key);
            push_json_value(&mut out, value);
        }
        out.push('}');
    }
    write_table_data_footer(&mut out);
    out
}

pub(crate) fn serialize_grid_query_json(
    columns: &[String],
    rows: &[Vec<serde_json::Value>],
    rows_affected: Option<u64>,
    execution_time_ms: u64,
    cap: Option<usize>,
    already_truncated: bool,
) -> super::RawQueryResult {
    let limit = cap.unwrap_or(rows.len());
    let truncated = already_truncated || cap.is_some_and(|c| rows.len() > c);
    let emit_count = rows.len().min(limit);
    let encoded_keys = preencode_keys(columns);
    let mut out = String::with_capacity(64 + emit_count * columns.len().max(1) * 18);
    write_columns_header(&mut out, columns);
    for (row_index, values) in rows.iter().take(emit_count).enumerate() {
        if row_index > 0 {
            out.push(',');
        }
        out.push('{');
        for (key, value) in encoded_keys.iter().zip(values.iter()) {
            out.push_str(key);
            push_json_value(&mut out, value);
        }
        out.push('}');
    }
    write_query_result_footer(&mut out, rows_affected, execution_time_ms, truncated);
    super::RawQueryResult {
        json: out,
        row_count: emit_count as u64,
        rows_affected,
        truncated,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn json_string_matches_serde_json() {
        for sample in [
            "",
            "hello world",
            "quote\"slash\\line\n\r\t\x08\x0c\x00\x1f",
            "ümlaut 🚀 日本語",
        ] {
            let mut out = String::new();
            push_json_string(&mut out, sample);
            assert_eq!(out, serde_json::to_string(sample).unwrap());
        }
    }

    #[test]
    fn exact_numbers_and_blobs_match_serde() {
        let mut out = String::new();
        push_json_i64_exact(&mut out, 42);
        assert_eq!(out, "42");
        out.clear();
        push_json_i64_exact(&mut out, -9_007_199_254_740_991);
        assert_eq!(out, "-9007199254740991");
        out.clear();
        push_json_i64_exact(&mut out, 9_007_199_254_740_992);
        assert_eq!(out, "\"9007199254740992\"");
        out.clear();
        push_json_i64_exact(&mut out, i64::MIN);
        assert_eq!(out, format!("\"{}\"", i64::MIN));
        out.clear();
        push_json_u64_exact(&mut out, 9_007_199_254_740_992);
        assert_eq!(out, "\"9007199254740992\"");
        out.clear();
        push_json_f64(&mut out, 0.5);
        assert_eq!(out, serde_json::to_string(&json!(0.5)).unwrap());
        out.clear();
        push_json_hex_blob(&mut out, &[0x0a, 0xff, 0x00]);
        assert_eq!(out, "\"\\\\x0aff00\"");
        out.clear();
        push_json_hex_0x(&mut out, &[0x0a, 0xff, 0x00]);
        assert_eq!(out, "\"0x0AFF00\"");
    }
}
