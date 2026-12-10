use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Mutex, OnceLock};

use async_trait::async_trait;
use serde::Serialize;
use serde_json::{json, Map, Value};

use super::filter_expr::{self, Cmp, Expr, LikePart, Literal};
use super::http_api::{self, text};
use super::{
    validate_table_filter, ColumnInfo, DatabaseAdapter, DetailedColumnInfo, QueryResult, TableData,
    TableInfo,
};

const SQL_WORDS: [&str; 14] = [
    "SELECT", "SHOW", "WITH", "EXPLAIN", "DROP", "CREATE", "DELETE", "INSERT", "UPDATE", "ALTER",
    "IMPORT", "FROM", "OPTION", "GRANT",
];
const INFLUXQL_SHOW: [&str; 7] = [
    "MEASUREMENTS",
    "TAG",
    "FIELD",
    "SERIES",
    "RETENTION",
    "DATABASES",
    "MEASUREMENT",
];

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Version {
    V2,
    V3,
}

pub struct InfluxAdapter {
    base: String,
    token: String,
    insecure: bool,
    client: &'static reqwest::Client,
    database: Option<String>,
    org: Option<(&'static str, String)>,
    forced: Option<Version>,
    range: Option<i64>,
}

#[derive(Serialize)]
pub struct BucketCatalog {
    databases: Vec<String>,
    bucket_retention: BTreeMap<String, BucketRetention>,
}

#[derive(Serialize)]
struct BucketRetention {
    org_id: String,
    bucket_id: String,
    seconds: u64,
}

fn catalog_org_id<'a>(buckets: &'a [Value], org: Option<&(&str, String)>) -> Option<&'a str> {
    let (selector, value) = org?;
    let mut ids = buckets
        .iter()
        .filter_map(|bucket| bucket["orgID"].as_str().filter(|id| !id.is_empty()));
    if *selector == "orgID" {
        return ids.find(|id| *id == value.as_str());
    }
    let first = ids.next()?;
    ids.all(|id| id == first).then_some(first)
}

fn expiration_seconds(bucket: &Value) -> Option<u64> {
    let [rule] = bucket["retentionRules"].as_array()?.as_slice() else {
        return None;
    };
    if rule["type"].as_str() != Some("expire") {
        return None;
    }
    rule["everySeconds"]
        .as_u64()
        .filter(|seconds| *seconds <= 9_007_199_254_740_991)
}

fn bucket_catalog(reply: http_api::Reply, org: Option<&(&str, String)>) -> BucketCatalog {
    let confirmed = reply
        .header("x-influxdb-build")
        .is_some_and(|build| build.eq_ignore_ascii_case("oss"))
        && reply
            .header("x-influxdb-version")
            .is_some_and(|version| version.trim_start_matches('v').starts_with("2."));
    let body = reply.json().unwrap_or(Value::Null);
    let buckets = body["buckets"].as_array().map_or(&[][..], Vec::as_slice);
    let org_id = if confirmed {
        catalog_org_id(buckets, org)
    } else {
        None
    };
    let mut names = HashSet::new();
    let mut duplicates = HashSet::new();
    let mut bucket_retention = BTreeMap::new();
    for bucket in buckets {
        let Some(name) = bucket["name"].as_str().filter(|name| !name.is_empty()) else {
            continue;
        };
        if !names.insert(name) {
            duplicates.insert(name);
        }
        let Some(org_id) = org_id.filter(|id| bucket["orgID"].as_str() == Some(*id)) else {
            continue;
        };
        let Some(bucket_id) = bucket["id"].as_str().filter(|id| !id.is_empty()) else {
            continue;
        };
        if let Some(seconds) = expiration_seconds(bucket) {
            bucket_retention.insert(
                name.to_string(),
                BucketRetention {
                    org_id: org_id.to_string(),
                    bucket_id: bucket_id.to_string(),
                    seconds,
                },
            );
        }
    }
    for name in duplicates {
        bucket_retention.remove(name);
    }
    let mut databases = names.into_iter().map(str::to_string).collect::<Vec<_>>();
    databases.sort_by(|a, b| (a.starts_with('_'), a).cmp(&(b.starts_with('_'), b)));
    BucketCatalog {
        databases,
        bucket_retention,
    }
}

fn versions() -> &'static Mutex<HashMap<String, Version>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Version>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

fn orgs() -> &'static Mutex<HashMap<String, String>> {
    static CACHE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

fn parse_range(value: &str) -> Result<Option<i64>, String> {
    let value = value.trim().trim_start_matches('-').to_ascii_lowercase();
    if matches!(value.as_str(), "all" | "0" | "none") {
        return Ok(None);
    }
    let digits: String = value.chars().take_while(char::is_ascii_digit).collect();
    let unit = &value[digits.len()..];
    let amount: i64 = digits
        .parse()
        .map_err(|_| format!("Ungültiger Zeitraum '{value}', z. B. 1h, 7d oder all"))?;
    let factor = match unit {
        "s" => 1,
        "m" => 60,
        "h" | "" => 3600,
        "d" => 86_400,
        "w" => 604_800,
        _ => {
            return Err(format!(
                "Ungültige Zeiteinheit '{unit}', erlaubt: s, m, h, d, w"
            ))
        }
    };
    Ok(Some(amount * factor))
}

fn quote(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}

fn lit(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

fn flux_string(value: &str) -> String {
    format!(
        "\"{}\"",
        value
            .replace('\\', "\\\\")
            .replace('"', "\\\"")
            .replace("${", "\\${")
    )
}

fn flux_regex(pattern: &str, escape: Option<char>, insensitive: bool) -> String {
    let mut out = String::from(if insensitive { "/(?i)^" } else { "/^" });
    for part in filter_expr::like_parts(pattern, escape) {
        match part {
            LikePart::Any => out.push_str(".*"),
            LikePart::One => out.push('.'),
            LikePart::Text(t) => {
                for c in t.chars() {
                    if "\\.+*?()|[]{}^$/".contains(c) {
                        out.push('\\');
                    }
                    out.push(c);
                }
            }
        }
    }
    out.push_str("$/");
    out
}

fn flux_literal(field: &str, value: &Literal) -> String {
    match value {
        Literal::Text(t) if field == "_time" => format!("time(v: {})", flux_string(t)),
        Literal::Text(t) => flux_string(t),
        Literal::Number(n) => n.clone(),
        Literal::Bool(b) => b.to_string(),
        Literal::Null => "\"\"".into(),
    }
}

fn flux_field(field: &str) -> String {
    format!("r[{}]", flux_string(field))
}

fn to_flux(expr: &Expr) -> String {
    match expr {
        Expr::And(parts) => format!(
            "({})",
            parts.iter().map(to_flux).collect::<Vec<_>>().join(" and ")
        ),
        Expr::Or(parts) => format!(
            "({})",
            parts.iter().map(to_flux).collect::<Vec<_>>().join(" or ")
        ),
        Expr::Not(inner) => format!("not ({})", to_flux(inner)),
        Expr::IsNull(field) | Expr::Compare(field, Cmp::Eq, Literal::Null) => {
            format!("not exists {}", flux_field(field))
        }
        Expr::Compare(field, Cmp::Ne, Literal::Null) => format!("exists {}", flux_field(field)),
        Expr::Compare(field, op, value) => {
            let op = match op {
                Cmp::Eq => "==",
                Cmp::Ne => "!=",
                Cmp::Lt => "<",
                Cmp::Le => "<=",
                Cmp::Gt => ">",
                Cmp::Ge => ">=",
            };
            format!("{} {op} {}", flux_field(field), flux_literal(field, value))
        }
        Expr::In(field, values) => format!(
            "({})",
            values
                .iter()
                .map(|v| format!("{} == {}", flux_field(field), flux_literal(field, v)))
                .collect::<Vec<_>>()
                .join(" or ")
        ),
        Expr::Like {
            field,
            pattern,
            escape,
            insensitive,
        } => format!(
            "{} =~ {}",
            flux_field(field),
            flux_regex(pattern, *escape, *insensitive)
        ),
    }
}

fn csv_records(input: &str) -> Vec<Vec<String>> {
    let mut records = Vec::new();
    let mut record = Vec::new();
    let mut field = String::new();
    let mut quoted = false;
    let mut chars = input.chars().peekable();
    let mut touched = false;
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    field.push('"');
                    chars.next();
                } else {
                    quoted = false;
                }
            } else {
                field.push(c);
            }
            continue;
        }
        match c {
            '"' => {
                quoted = true;
                touched = true;
            }
            ',' => {
                record.push(std::mem::take(&mut field));
                touched = true;
            }
            '\r' => {}
            '\n' => {
                if touched || !field.is_empty() {
                    record.push(std::mem::take(&mut field));
                }
                records.push(std::mem::take(&mut record));
                touched = false;
            }
            other => {
                field.push(other);
                touched = true;
            }
        }
    }
    if touched || !field.is_empty() {
        record.push(field);
    }
    if !record.is_empty() {
        records.push(record);
    }
    records
}

fn typed(value: &str, datatype: &str) -> Value {
    if value.is_empty() && datatype != "string" {
        return Value::Null;
    }
    match datatype {
        "long" | "unsignedLong" => value
            .parse::<i64>()
            .map(Value::from)
            .unwrap_or_else(|_| Value::String(value.into())),
        "double" => value
            .parse::<f64>()
            .ok()
            .and_then(serde_json::Number::from_f64)
            .map(Value::Number)
            .unwrap_or_else(|| Value::String(value.into())),
        "boolean" => Value::Bool(value == "true"),
        t if t.starts_with("dateTime") => Value::String(nanos(value)),
        _ => Value::String(value.into()),
    }
}

fn nanos(value: &str) -> String {
    let Some(base) = value.strip_suffix('Z') else {
        return value.to_string();
    };
    let (head, fraction) = base.split_once('.').unwrap_or((base, ""));
    if fraction.len() > 9 || !fraction.chars().all(|c| c.is_ascii_digit()) {
        return value.to_string();
    }
    format!("{head}.{fraction:0<9}Z")
}

type Table = (Vec<String>, Vec<Map<String, Value>>);

fn parse_flux_csv(body: &str) -> Result<Table, String> {
    let mut columns: Vec<String> = Vec::new();
    let mut rows = Vec::new();
    let mut header: Option<Vec<String>> = None;
    let mut types: Vec<String> = Vec::new();
    for record in csv_records(body) {
        if record.is_empty() || record.iter().all(String::is_empty) {
            header = None;
            types.clear();
            continue;
        }
        if record[0] == "#datatype" {
            types = record.clone();
            header = None;
            continue;
        }
        if record[0].starts_with('#') {
            continue;
        }
        let Some(names) = &header else {
            if record.iter().any(|c| c == "error") && record.iter().any(|c| c == "reference") {
                header = Some(record);
                continue;
            }
            for name in record.iter().skip(1) {
                if !matches!(name.as_str(), "result" | "table") && !columns.contains(name) {
                    columns.push(name.clone());
                }
            }
            header = Some(record);
            continue;
        };
        if names.iter().any(|c| c == "error") && names.iter().any(|c| c == "reference") {
            let at = names.iter().position(|c| c == "error").unwrap_or(1);
            return Err(format!(
                "Flux-Fehler: {}",
                record.get(at).cloned().unwrap_or_default()
            ));
        }
        let mut row = Map::new();
        for (i, name) in names.iter().enumerate().skip(1) {
            if matches!(name.as_str(), "result" | "table") {
                continue;
            }
            let raw = record.get(i).map(String::as_str).unwrap_or("");
            let datatype = types.get(i).map(String::as_str).unwrap_or("string");
            row.insert(name.clone(), typed(raw, datatype));
        }
        rows.push(row);
    }
    Ok((columns, rows))
}

fn objects(base: Vec<String>, objects: Vec<Map<String, Value>>) -> (Vec<String>, Vec<Value>) {
    let mut columns = base;
    for object in &objects {
        for key in object.keys() {
            if !columns.contains(key) {
                columns.push(key.clone());
            }
        }
    }
    let rows = objects
        .into_iter()
        .map(|mut object| {
            Value::Object(
                columns
                    .iter()
                    .map(|c| (c.clone(), object.remove(c).unwrap_or(Value::Null)))
                    .collect(),
            )
        })
        .collect();
    (columns, rows)
}

fn first_word(statement: &str) -> String {
    statement
        .trim_start()
        .split(|c: char| c.is_whitespace() || c == ',' || c == '(')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase()
}

pub fn is_line_protocol(statement: &str) -> bool {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        regex::Regex::new(r#"^[^\s,#"(=]+(,[^\s]+)?\s+[^\s=]+=\S.*$"#).expect("regex")
    });
    let lines: Vec<&str> = statement
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .collect();
    !lines.is_empty()
        && lines.iter().all(|line| {
            re.is_match(line)
                && !SQL_WORDS.contains(&first_word(line).as_str())
                && !line.contains("|>")
        })
}

fn is_flux(statement: &str) -> bool {
    let trimmed = statement.trim_start();
    trimmed.contains("|>")
        || trimmed.starts_with("from(")
        || trimmed.starts_with("import ")
        || trimmed.starts_with("buckets(")
        || trimmed.starts_with("option ")
}

const FLUX_READ_PACKAGES: &[&str] = &[
    "array",
    "csv",
    "date",
    "date/boundaries",
    "dict",
    "experimental",
    "experimental/aggregate",
    "experimental/array",
    "experimental/date/boundaries",
    "experimental/geo",
    "experimental/json",
    "experimental/table",
    "generate",
    "influxdata/influxdb",
    "influxdata/influxdb/sample",
    "influxdata/influxdb/schema",
    "influxdata/influxdb/v1",
    "interpolate",
    "join",
    "json",
    "math",
    "regexp",
    "runtime",
    "sampledata",
    "strings",
    "system",
    "timezone",
    "types",
    "universe",
];

fn flux_ident(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn flux_regex_position(code: &str) -> bool {
    let code = code.trim_end();
    match code.chars().last() {
        None => true,
        Some(c) if "~(,:[{=".contains(c) => true,
        Some(c) if flux_ident(c) => {
            let start = code
                .char_indices()
                .rev()
                .take_while(|(_, c)| flux_ident(*c))
                .last()
                .map_or(0, |(i, _)| i);
            matches!(
                &code[start..],
                "return" | "then" | "else" | "and" | "or" | "not"
            )
        }
        _ => false,
    }
}

fn flux_scan(
    chars: &[char],
    mut i: usize,
    out: &mut String,
    strings: &mut Vec<String>,
    level: usize,
) -> Option<usize> {
    if level > 32 {
        return None;
    }
    let mut depth = 0usize;
    while i < chars.len() {
        let c = chars[i];
        match c {
            '"' => {
                let mut text = String::new();
                i += 1;
                loop {
                    match *chars.get(i)? {
                        '\\' => {
                            text.push('\\');
                            text.push(*chars.get(i + 1)?);
                            i += 2;
                        }
                        '"' => break,
                        '$' if chars.get(i + 1) == Some(&'{') => {
                            text.push_str("${");
                            out.push(' ');
                            i = flux_scan(chars, i + 2, out, strings, level + 1)?;
                            out.push(' ');
                        }
                        c => {
                            text.push(c);
                            i += 1;
                        }
                    }
                }
                out.push_str(&format!("\"{}\"", strings.len()));
                strings.push(text);
            }
            '/' if chars.get(i + 1) == Some(&'/') => {
                while i + 1 < chars.len() && chars[i + 1] != '\n' {
                    i += 1;
                }
            }
            '/' if flux_regex_position(out) => {
                i += 1;
                loop {
                    match *chars.get(i)? {
                        '\\' => i += 2,
                        '/' => break,
                        '\n' => return None,
                        _ => i += 1,
                    }
                }
                out.push_str("\"\"");
            }
            '}' if level > 0 && depth == 0 => return Some(i + 1),
            _ => {
                match c {
                    '{' => depth += 1,
                    '}' => depth = depth.saturating_sub(1),
                    _ => {}
                }
                out.push(c);
            }
        }
        i += 1;
    }
    (level == 0).then_some(i)
}

fn flux_code(statement: &str) -> Option<(String, Vec<String>)> {
    let chars: Vec<char> = statement.chars().collect();
    let mut out = String::with_capacity(statement.len());
    let mut strings = Vec::new();
    flux_scan(&chars, 0, &mut out, &mut strings, 0)?;
    Some((out, strings))
}

fn flux_import<'a>(rest: &[char], strings: &'a [String]) -> Option<&'a str> {
    let rest: String = rest.iter().collect();
    let mut rest = rest.trim_start();
    if rest.starts_with(flux_ident) {
        rest = rest.trim_start_matches(flux_ident).trim_start();
    }
    let index = rest.strip_prefix('"')?.split('"').next()?;
    strings
        .get(index.parse::<usize>().ok()?)
        .map(String::as_str)
}

fn flux_writes(statement: &str) -> bool {
    let Some((code, strings)) = flux_code(statement) else {
        return true;
    };
    let chars: Vec<char> = code.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if !flux_ident(chars[i]) || (i > 0 && flux_ident(chars[i - 1])) {
            i += 1;
            continue;
        }
        let end = (i..chars.len())
            .find(|&j| !flux_ident(chars[j]))
            .unwrap_or(chars.len());
        let word: String = chars[i..end].iter().collect();
        if word == "import"
            && flux_import(&chars[end..], &strings)
                .is_none_or(|path| !FLUX_READ_PACKAGES.contains(&path))
        {
            return true;
        }
        if matches!(word.as_str(), "to" | "wideTo") {
            let before = chars[..i].iter().rev().find(|c| !c.is_whitespace());
            let after = chars[end..].iter().find(|c| !c.is_whitespace());
            if after != Some(&':') && (before != Some(&'.') || after == Some(&'(')) {
                return true;
            }
        }
        i = end;
    }
    false
}

pub fn read_only_statement(statement: &str) -> Option<bool> {
    if is_line_protocol(statement) {
        return Some(false);
    }
    let flux = is_flux(statement);
    if flux || !SQL_WORDS.contains(&first_word(statement).as_str()) {
        let writes = flux_writes(statement);
        if flux || writes {
            return Some(!writes);
        }
    }
    None
}

pub fn range_note(connection_string: &str) -> Option<String> {
    let secs = InfluxAdapter::new(connection_string, None).ok()?.range?;
    let span = match secs {
        s if s % 86_400 == 0 => format!("{} d", s / 86_400),
        s if s % 3600 == 0 => format!("{} h", s / 3600),
        s if s % 60 == 0 => format!("{} min", s / 60),
        s => format!("{s} s"),
    };
    Some(format!(
        "Hinweis: nur Punkte der letzten {span}. Alle: ?range=all in der URL."
    ))
}

fn flux_hint(reason: &str) -> String {
    let (place, message) = reason
        .split_once("error @")
        .and_then(|(_, rest)| rest.split_once(": "))
        .unwrap_or(("", reason));
    let at = place
        .split('-')
        .next()
        .and_then(|start| start.split_once(':'))
        .map(|(line, column)| format!(" in Zeile {line}, Spalte {column}"))
        .unwrap_or_default();
    let word = |marker: &str| {
        message
            .split_once(marker)
            .and_then(|(_, rest)| rest.split_whitespace().next())
            .map(|w| w.trim_matches(|c: char| c == '"' || c == ',' || c == ')'))
            .filter(|w| !w.is_empty())
    };
    if let Some(name) = word("undefined identifier") {
        format!("Flux kennt „{name}“ nicht{at}: Schreibweise prüfen.")
    } else if let Some(name) = word("missing required argument") {
        format!("Flux: Pflichtargument „{name}“ fehlt{at}.")
    } else if message.contains("expected")
        || message.contains("got ")
        || message.contains("invalid")
    {
        format!("Flux-Syntaxfehler{at}: Klammern, Kommas und Kommentare prüfen.")
    } else {
        format!("Flux-Fehler{at}.")
    }
}

fn friendly_error(status: u16, body: &str) -> String {
    let mut reason = http_api::error_message(body);
    if let Some(inner) = reason
        .split_once("ParserError(\"")
        .and_then(|(_, rest)| rest.rsplit_once("\")"))
        .map(|(inner, _)| inner.to_string())
    {
        reason = inner;
    }
    let quoted = |text: &str, marker: &str| {
        text.split_once(marker)
            .and_then(|(_, rest)| rest.split('"').nth(1))
            .unwrap_or_default()
            .to_string()
    };
    let hint = if status == 401 {
        Some("Token ungültig oder ohne Rechte.".to_string())
    } else if reason.contains("organization name") && reason.contains("not found") {
        Some(format!(
            "Organisation „{}“ nicht gefunden: ?org= prüfen.",
            quoted(&reason, "organization name")
        ))
    } else if reason.contains("could not find bucket") || reason.contains("bucket not found") {
        Some(format!(
            "Bucket „{}“ nicht gefunden.",
            quoted(&reason, "bucket")
        ))
    } else if reason.contains("database not found") {
        Some("Datenbank nicht gefunden.".to_string())
    } else if reason.contains("field type conflict") {
        Some("Feldtyp-Konflikt: das Feld hat schon einen anderen Typ.".to_string())
    } else if reason.contains("unable to parse") {
        Some("Line-Protokoll ungültig.".to_string())
    } else if reason.contains("DML not supported") {
        Some("Ändern und Löschen per SQL kann InfluxDB 3 nicht.".to_string())
    } else if reason.starts_with("compilation failed") || reason.contains("error @") {
        Some(flux_hint(&reason))
    } else if reason.starts_with("SQL error") || reason.contains("Expected:") {
        Some("SQL-Fehler.".to_string())
    } else if status == 429 || status == 503 {
        Some("Server überlastet. Später erneut versuchen.".to_string())
    } else {
        None
    };
    match hint {
        Some(hint) => format!("InfluxDB {status}: {hint}\n  {reason}"),
        None => format!("InfluxDB {status}: {reason}"),
    }
}

fn is_influxql(statement: &str) -> bool {
    let words: Vec<String> = statement
        .split_whitespace()
        .take(2)
        .map(str::to_ascii_uppercase)
        .collect();
    words.first().map(String::as_str) == Some("SHOW")
        && words
            .get(1)
            .is_some_and(|w| INFLUXQL_SHOW.contains(&w.as_str()))
}

pub fn endpoint(value: &str) -> Result<super::endpoint::EndpointIdentity, String> {
    let adapter = InfluxAdapter::new(value, None)?;
    let base = url::Url::parse(&adapter.base).map_err(|_| "Ungültige InfluxDB-URL".to_string())?;
    let tls = base.scheme() == "https";
    Ok(super::endpoint::EndpointIdentity {
        host: super::endpoint::host_of(&base),
        port: base.port_or_known_default(),
        transport: base.scheme().to_string(),
        tls,
        verify: tls && !adapter.insecure,
        database: adapter.database.clone().unwrap_or_default(),
        schema: String::new(),
        user: String::new(),
        params: super::endpoint::identity_params(&[
            ("org", adapter.org.map(|(_, value)| value)),
            (
                "version",
                adapter.forced.map(|version| match version {
                    Version::V2 => "2".to_string(),
                    Version::V3 => "3".to_string(),
                }),
            ),
        ]),
    })
}

impl InfluxAdapter {
    pub fn new(connection_string: &str, database: Option<&str>) -> Result<Self, String> {
        let url = url::Url::parse(connection_string.trim())
            .map_err(|_| "Ungültige InfluxDB-URL".to_string())?;
        if !matches!(url.scheme(), "influxdb" | "http" | "https") {
            return Err("Eine influxdb:// URL ist erforderlich".into());
        }
        let host = url
            .host_str()
            .ok_or("Host fehlt in der URL")?
            .to_lowercase();
        let tls = http_api::tls(&url, host.ends_with(".influxdata.com"));
        let port = super::http_api::explicit_port(connection_string, &url)
            .unwrap_or(if tls.secure { 443 } else { 8086 });
        let token = http_api::param(&url, &["token", "authToken", "auth_token"])
            .unwrap_or_else(|| http_api::decode(url.password().unwrap_or("")));
        let path_db = http_api::decode(url.path().trim_matches('/'));
        let database = database
            .filter(|d| !d.is_empty())
            .map(str::to_string)
            .or(http_api::param(&url, &["db", "bucket", "database"]))
            .or(Some(path_db).filter(|d| !d.is_empty()));
        let forced = match http_api::param(&url, &["version"]).as_deref() {
            Some(v) if v.starts_with('3') => Some(Version::V3),
            Some(v) if v.starts_with('2') || v.starts_with('1') => Some(Version::V2),
            _ => None,
        };
        let range = match http_api::param(&url, &["range"]) {
            Some(r) => parse_range(&r)?,
            None => Some(3600),
        };
        Ok(Self {
            base: http_api::base_url(&url, tls.secure, Some(port))?,
            token,
            insecure: tls.insecure,
            client: http_api::client(tls.insecure)?,
            database,
            org: url.query_pairs().find_map(|(key, value)| {
                if key.eq_ignore_ascii_case("org") {
                    Some(("org", value.into_owned()))
                } else if key.eq_ignore_ascii_case("orgID") || key.eq_ignore_ascii_case("org_id") {
                    Some(("orgID", value.into_owned()))
                } else {
                    None
                }
            }),
            forced,
            range,
        })
    }

    fn request(
        &self,
        method: reqwest::Method,
        path: &str,
        version: Version,
    ) -> reqwest::RequestBuilder {
        let request = self.client.request(method, format!("{}{path}", self.base));
        if self.token.is_empty() {
            return request;
        }
        let scheme = if version == Version::V3 {
            "Bearer"
        } else {
            "Token"
        };
        request.header("Authorization", format!("{scheme} {}", self.token))
    }

    async fn send_reply(
        &self,
        request: reqwest::RequestBuilder,
    ) -> Result<http_api::Reply, String> {
        let reply = http_api::send("InfluxDB", request).await?;
        if !reply.ok() {
            return Err(friendly_error(reply.status, &reply.body));
        }
        Ok(reply)
    }

    async fn send(&self, request: reqwest::RequestBuilder) -> Result<String, String> {
        Ok(self.send_reply(request).await?.body)
    }

    async fn version(&self) -> Result<Version, String> {
        if let Some(v) = self.forced {
            return Ok(v);
        }
        if let Some(v) = versions()
            .lock()
            .ok()
            .and_then(|c| c.get(&self.base).copied())
        {
            return Ok(v);
        }
        let reply = http_api::send(
            "InfluxDB",
            self.request(reqwest::Method::GET, "/ping", Version::V2),
        )
        .await?;
        let reported = reply
            .header("x-influxdb-version")
            .map(str::to_string)
            .or_else(|| reply.json().map(|v| text(&v["version"])))
            .unwrap_or_default();
        if reply.status == 401 && reported.is_empty() {
            return Err("InfluxDB 401: Token ungültig oder fehlt".into());
        }
        let version = if reported.trim_start_matches('v').starts_with('3') {
            Version::V3
        } else {
            Version::V2
        };
        if let Ok(mut cache) = versions().lock() {
            cache.insert(self.base.clone(), version);
        }
        Ok(version)
    }

    async fn org(&self) -> Result<String, String> {
        if let Some((_, org)) = &self.org {
            return Ok(org.clone());
        }
        let key = format!("{}#{}", self.base, self.token);
        if let Some(org) = orgs().lock().ok().and_then(|c| c.get(&key).cloned()) {
            return Ok(org);
        }
        let body = self
            .send(self.request(reqwest::Method::GET, "/api/v2/orgs", Version::V2))
            .await?;
        let value: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
        let org = value
            .pointer("/orgs/0/name")
            .map(text)
            .filter(|o| !o.is_empty())
            .ok_or("Keine Organisation gefunden. Setze ?org= in der URL.")?;
        if let Ok(mut cache) = orgs().lock() {
            cache.insert(key, org.clone());
        }
        Ok(org)
    }

    fn buckets_request(&self) -> reqwest::RequestBuilder {
        self.request(
            reqwest::Method::GET,
            "/api/v2/buckets?limit=100",
            Version::V2,
        )
    }

    pub async fn database_catalog(&self) -> Result<BucketCatalog, String> {
        let version = self.version().await?;
        if version != Version::V2 {
            return Ok(BucketCatalog {
                databases: self.databases_for(version).await?,
                bucket_retention: BTreeMap::new(),
            });
        }
        let org = self
            .org
            .clone()
            .or_else(|| {
                orgs()
                    .lock()
                    .ok()?
                    .get(&format!("{}#{}", self.base, self.token))
                    .map(|name| ("org", name.clone()))
            })
            .filter(|(_, value)| !value.is_empty());
        let mut request = self.buckets_request();
        if let Some((selector, value)) = org.as_ref() {
            request = request.query(&[(*selector, value.as_str())]);
        }
        let reply = self.send_reply(request).await?;
        Ok(bucket_catalog(reply, org.as_ref()))
    }

    async fn databases(&self) -> Result<Vec<String>, String> {
        self.databases_for(self.version().await?).await
    }

    async fn databases_for(&self, version: Version) -> Result<Vec<String>, String> {
        let mut names: Vec<String> = match version {
            Version::V3 => {
                let body = self
                    .send(self.request(
                        reqwest::Method::GET,
                        "/api/v3/configure/database?format=json",
                        Version::V3,
                    ))
                    .await?;
                serde_json::from_str::<Value>(&body)
                    .ok()
                    .and_then(|v| v.as_array().cloned())
                    .unwrap_or_default()
                    .iter()
                    .filter_map(|d| d.as_object()?.values().next().map(text))
                    .collect()
            }
            Version::V2 => {
                let body = self.send(self.buckets_request()).await?;
                serde_json::from_str::<Value>(&body)
                    .ok()
                    .and_then(|v| v["buckets"].as_array().cloned())
                    .unwrap_or_default()
                    .iter()
                    .map(|b| text(&b["name"]))
                    .collect()
            }
        };
        names.sort_by_key(|n| (n.starts_with('_'), n.clone()));
        Ok(names)
    }

    async fn database(&self) -> Result<String, String> {
        if let Some(db) = &self.database {
            return Ok(db.clone());
        }
        self.databases()
            .await?
            .into_iter()
            .find(|d| !d.starts_with('_'))
            .ok_or_else(|| "Kein Bucket bzw. keine Datenbank gefunden".to_string())
    }

    async fn sql_v3(
        &self,
        db: &str,
        sql: &str,
        influxql: bool,
    ) -> Result<Vec<Map<String, Value>>, String> {
        let path = if influxql {
            "/api/v3/query_influxql"
        } else {
            "/api/v3/query_sql"
        };
        let body = self
            .send(
                self.request(reqwest::Method::POST, path, Version::V3).json(
                    &json!({"db": db, "q": sql.trim().trim_end_matches(';'), "format": "json"}),
                ),
            )
            .await?;
        if body.trim().is_empty() {
            return Ok(vec![]);
        }
        let value: Value = serde_json::from_str(&body)
            .map_err(|e| format!("Antwort von InfluxDB ist kein JSON: {e}"))?;
        Ok(value
            .as_array()
            .map(|rows| rows.iter().filter_map(|r| r.as_object().cloned()).collect())
            .unwrap_or_default())
    }

    async fn flux(&self, query: &str) -> Result<(Vec<String>, Vec<Map<String, Value>>), String> {
        let org = self.org().await?;
        let body = self
            .send(
                self.request(reqwest::Method::POST, "/api/v2/query", Version::V2)
                    .query(&[("org", org.as_str())])
                    .header("Accept", "application/csv")
                    .json(&json!({
                        "query": query,
                        "type": "flux",
                        "dialect": {"annotations": ["datatype"], "header": true, "delimiter": ",", "dateTimeFormat": "RFC3339Nano"}
                    })),
            )
            .await?;
        parse_flux_csv(&body)
    }

    async fn influxql_v2(
        &self,
        db: &str,
        statement: &str,
    ) -> Result<(Vec<String>, Vec<Map<String, Value>>), String> {
        let body = self
            .send(
                self.request(reqwest::Method::POST, "/query", Version::V2)
                    .query(&[("db", db), ("q", statement)])
                    .header("Accept", "application/json"),
            )
            .await?;
        let value: Value = serde_json::from_str(&body)
            .map_err(|e| format!("Antwort von InfluxDB ist kein JSON: {e}"))?;
        let mut columns = Vec::new();
        let mut rows = Vec::new();
        for result in value["results"].as_array().cloned().unwrap_or_default() {
            for message in result["messages"].as_array().into_iter().flatten() {
                super::server_output::emit(super::server_output::ServerMessage {
                    level: text(&message["level"]).to_uppercase(),
                    message: text(&message["text"]),
                    detail: None,
                });
            }
            if let Some(error) = result.get("error") {
                return Err(format!("InfluxQL-Fehler: {}", text(error)));
            }
            let series = result["series"].as_array().cloned().unwrap_or_default();
            let multi = series.len() > 1;
            for s in series {
                let names: Vec<String> = s["columns"]
                    .as_array()
                    .map(|c| c.iter().map(text).collect())
                    .unwrap_or_default();
                for value in s["values"].as_array().cloned().unwrap_or_default() {
                    let mut row = Map::new();
                    if multi {
                        row.insert("name".into(), s["name"].clone());
                    }
                    if let Some(tags) = s["tags"].as_object() {
                        row.extend(tags.clone());
                    }
                    for (i, name) in names.iter().enumerate() {
                        row.insert(name.clone(), value.get(i).cloned().unwrap_or(Value::Null));
                    }
                    for key in row.keys() {
                        if !columns.contains(key) {
                            columns.push(key.clone());
                        }
                    }
                    rows.push(row);
                }
            }
        }
        let epoch = |row: &Map<String, Value>| {
            row.get("time").and_then(Value::as_str) == Some("1970-01-01T00:00:00Z")
        };
        if columns.len() > 1 && !rows.is_empty() && rows.iter().all(epoch) {
            columns.retain(|c| c != "time");
            for row in &mut rows {
                row.remove("time");
            }
        }
        Ok((columns, rows))
    }

    async fn write(&self, lines: &str) -> Result<u64, String> {
        let db = self.database().await?;
        let request = match self.version().await? {
            Version::V3 => self
                .request(reqwest::Method::POST, "/api/v3/write_lp", Version::V3)
                .query(&[("db", db.as_str())]),
            Version::V2 => {
                let org = self.org().await?;
                self.request(reqwest::Method::POST, "/api/v2/write", Version::V2)
                    .query(&[
                        ("org", org.as_str()),
                        ("bucket", db.as_str()),
                        ("precision", "ns"),
                    ])
            }
        };
        self.send(
            request
                .header("Content-Type", "text/plain; charset=utf-8")
                .body(lines.trim().to_string()),
        )
        .await?;
        Ok(lines
            .lines()
            .filter(|l| !l.trim().is_empty() && !l.trim().starts_with('#'))
            .count() as u64)
    }

    fn start(&self) -> String {
        match self.range {
            Some(secs) => format!("-{secs}s"),
            None => "time(v: 0)".into(),
        }
    }

    fn flux_filter(filter: Option<&str>, allow_raw: bool) -> Result<Option<String>, String> {
        let Some(filter) = filter.map(str::trim).filter(|f| !f.is_empty()) else {
            return Ok(None);
        };
        match filter_expr::parse(filter) {
            Ok(expr) => Ok(Some(to_flux(&expr))),
            Err(_) if allow_raw => Ok(Some(filter.to_string())),
            Err(e) => Err(format!("Filter kann nicht nach Flux übersetzt werden: {e}")),
        }
    }

    fn flux_base(&self, bucket: &str, measurement: &str, filter: Option<String>) -> String {
        let mut query = format!(
            "from(bucket: {})\n  |> range(start: {})\n  |> filter(fn: (r) => r._measurement == {})\n  |> pivot(rowKey: [\"_time\"], columnKey: [\"_field\"], valueColumn: \"_value\")\n  |> drop(columns: [\"_start\", \"_stop\", \"_measurement\"])\n  |> group()",
            flux_string(bucket),
            self.start(),
            flux_string(measurement)
        );
        if let Some(filter) = filter {
            query.push_str(&format!("\n  |> filter(fn: (r) => {filter})"));
        }
        query
    }

    fn sql_where(&self, filter: Option<&str>, allow_raw: bool) -> Result<String, String> {
        let mut parts = Vec::new();
        if let Some(secs) = self.range {
            parts.push(format!("time >= now() - INTERVAL '{secs} seconds'"));
        }
        if let Some(filter) = filter.map(str::trim).filter(|f| !f.is_empty()) {
            if !allow_raw {
                validate_table_filter(filter)?;
            }
            parts.push(format!("({filter})"));
        }
        Ok(if parts.is_empty() {
            String::new()
        } else {
            format!(" WHERE {}", parts.join(" AND "))
        })
    }

    async fn columns(&self, db: &str, table: &str) -> Result<Vec<(String, String)>, String> {
        match self.version().await? {
            Version::V3 => {
                let rows = self
                    .sql_v3(db, &format!("SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'iox' AND table_name = {} ORDER BY ordinal_position", lit(table)), false)
                    .await?;
                Ok(rows
                    .iter()
                    .map(|r| {
                        let data_type = text(&r["data_type"]);
                        (
                            text(&r["column_name"]),
                            if data_type.starts_with("Dictionary") {
                                "tag".to_string()
                            } else {
                                data_type
                            },
                        )
                    })
                    .collect())
            }
            Version::V2 => {
                let (_, tags) = self
                    .flux(&format!(
                        "import \"influxdata/influxdb/schema\"\nschema.measurementTagKeys(bucket: {}, measurement: {}, start: {})",
                        flux_string(db),
                        flux_string(table),
                        self.list_start()
                    ))
                    .await?;
                let (_, fields) = self
                    .flux(&format!(
                        "import \"influxdata/influxdb/schema\"\nschema.measurementFieldKeys(bucket: {}, measurement: {}, start: {})",
                        flux_string(db),
                        flux_string(table),
                        self.list_start()
                    ))
                    .await?;
                let mut out = vec![("_time".to_string(), "time".to_string())];
                out.extend(
                    tags.iter()
                        .map(|r| text(&r["_value"]))
                        .filter(|t| !t.starts_with('_'))
                        .map(|t| (t, "tag".to_string())),
                );
                out.extend(
                    fields
                        .iter()
                        .map(|r| (text(&r["_value"]), "field".to_string())),
                );
                Ok(out)
            }
        }
    }

    async fn typed_columns(&self, db: &str, table: &str) -> Result<Vec<(String, String)>, String> {
        let mut columns = self.columns(db, table).await?;
        if self.version().await? == Version::V2 {
            let ident = format!("\"{}\"", table.replace('\\', "\\\\").replace('"', "\\\""));
            if let Ok((_, rows)) = self
                .influxql_v2(db, &format!("SHOW FIELD KEYS FROM {ident}"))
                .await
            {
                for (name, data_type) in columns.iter_mut().filter(|(_, t)| t == "field") {
                    if let Some(row) = rows.iter().find(|r| text(&r["fieldKey"]) == *name) {
                        *data_type = text(&row["fieldType"]);
                    }
                }
            }
        }
        Ok(columns)
    }

    fn list_start(&self) -> &'static str {
        "time(v: 0)"
    }
}

#[async_trait]
impl DatabaseAdapter for InfluxAdapter {
    async fn test_connection(&self) -> Result<(), String> {
        self.databases().await.map(|_| ())
    }

    async fn list_databases(&self) -> Result<Vec<String>, String> {
        self.databases().await
    }

    async fn list_schemas(&self) -> Result<Vec<String>, String> {
        Ok(vec![self.database().await?])
    }

    async fn list_tables(&self, _schema: Option<&str>) -> Result<Vec<TableInfo>, String> {
        let db = self.database().await?;
        let mut names: Vec<String> = match self.version().await? {
            Version::V3 => self
                .sql_v3(&db, "SELECT table_name FROM information_schema.tables WHERE table_schema = 'iox' ORDER BY table_name", false)
                .await?
                .iter()
                .map(|r| text(&r["table_name"]))
                .collect(),
            Version::V2 => self
                .flux(&format!(
                    "import \"influxdata/influxdb/schema\"\nschema.measurements(bucket: {}, start: {})",
                    flux_string(&db),
                    self.list_start()
                ))
                .await?
                .1
                .iter()
                .map(|r| text(&r["_value"]))
                .collect(),
        };
        names.sort();
        names.dedup();
        Ok(names
            .into_iter()
            .map(|name| TableInfo {
                schema: db.clone(),
                name,
            })
            .collect())
    }

    async fn list_columns(
        &self,
        _schema: Option<&str>,
        table: Option<&str>,
        _table_type: Option<&str>,
    ) -> Result<Vec<ColumnInfo>, String> {
        let db = self.database().await?;
        let tables = match table {
            Some(t) => vec![t.to_string()],
            None => self
                .list_tables(None)
                .await?
                .into_iter()
                .map(|t| t.name)
                .collect(),
        };
        let mut out = Vec::new();
        for table in tables {
            for (name, data_type) in self.typed_columns(&db, &table).await? {
                out.push(ColumnInfo {
                    schema: db.clone(),
                    table: table.clone(),
                    name,
                    data_type,
                });
            }
        }
        Ok(out)
    }

    async fn fetch_rows(
        &self,
        _schema: &str,
        table: &str,
        filter: Option<&str>,
        limit: i64,
        offset: i64,
        order_by: Option<&str>,
        order_desc: bool,
        _is_view: bool,
        allow_raw_filter: bool,
    ) -> Result<TableData, String> {
        let db = self.database().await?;
        let columns: Vec<String> = self
            .columns(&db, table)
            .await?
            .into_iter()
            .map(|(name, _)| name)
            .collect();
        let (limit, offset) = (limit.max(0), offset.max(0));
        let (names, rows) = match self.version().await? {
            Version::V3 => {
                let order = match order_by {
                    Some(col) if columns.iter().any(|c| c == col) => {
                        format!("{} {}", quote(col), if order_desc { "DESC" } else { "ASC" })
                    }
                    _ => "time DESC".to_string(),
                };
                let select = if columns.is_empty() {
                    "*".to_string()
                } else {
                    columns
                        .iter()
                        .map(|c| quote(c))
                        .collect::<Vec<_>>()
                        .join(", ")
                };
                let sql = format!(
                    "SELECT {select} FROM {}{} ORDER BY {order} LIMIT {limit} OFFSET {offset}",
                    quote(table),
                    self.sql_where(filter, allow_raw_filter)?
                );
                objects(columns, self.sql_v3(&db, &sql, false).await?)
            }
            Version::V2 => {
                let (sort, desc) = match order_by {
                    Some(col) if columns.iter().any(|c| c == col) => (col.to_string(), order_desc),
                    _ => ("_time".to_string(), true),
                };
                let query = format!(
                    "{}\n  |> sort(columns: [{}], desc: {desc})\n  |> limit(n: {limit}, offset: {offset})",
                    self.flux_base(&db, table, Self::flux_filter(filter, allow_raw_filter)?),
                    flux_string(&sort)
                );
                let (_, rows) = self.flux(&query).await?;
                objects(columns, rows)
            }
        };
        Ok(TableData {
            columns: names,
            rows,
        })
    }

    async fn count_rows(
        &self,
        _schema: &str,
        table: &str,
        filter: Option<&str>,
        allow_raw_filter: bool,
    ) -> Result<i64, String> {
        let db = self.database().await?;
        match self.version().await? {
            Version::V3 => {
                let rows = self
                    .sql_v3(
                        &db,
                        &format!(
                            "SELECT count(*) AS n FROM {}{}",
                            quote(table),
                            self.sql_where(filter, allow_raw_filter)?
                        ),
                        false,
                    )
                    .await?;
                Ok(rows.first().and_then(|r| r["n"].as_i64()).unwrap_or(0))
            }
            Version::V2 => {
                let query = format!(
                    "{}\n  |> reduce(fn: (r, accumulator) => ({{_value: accumulator._value + 1}}), identity: {{_value: 0}})",
                    self.flux_base(&db, table, Self::flux_filter(filter, allow_raw_filter)?)
                );
                let (_, rows) = self.flux(&query).await?;
                Ok(rows.first().and_then(|r| r["_value"].as_i64()).unwrap_or(0))
            }
        }
    }

    async fn execute_query(&self, sql: &str) -> Result<QueryResult, String> {
        let start = std::time::Instant::now();
        if is_line_protocol(sql) {
            let written = self.write(sql).await?;
            return Ok(QueryResult {
                columns: vec![],
                rows: vec![],
                rows_affected: Some(written),
                execution_time_ms: start.elapsed().as_millis() as u64,
                truncated: false,
            });
        }
        let version = self.version().await?;
        let word = first_word(sql);
        if version == Version::V3 && is_flux(sql) {
            return Err("Flux gibt es auf InfluxDB 3 nicht. SQL oder InfluxQL verwenden.".into());
        }
        if version == Version::V2
            && !is_flux(sql)
            && SQL_WORDS.contains(&word.as_str())
            && !matches!(word.as_str(), "SELECT" | "SHOW")
        {
            return Err(format!(
                "{word} kann InfluxDB 2 hier nicht. Möglich: Flux, InfluxQL (SELECT, SHOW) und Line-Protokoll."
            ));
        }
        let (columns, rows) = match version {
            Version::V3 => {
                let db = self.database().await?;
                let rows = if is_influxql(sql) {
                    self.sql_v3(&db, sql, true).await?
                } else {
                    match self.sql_v3(&db, sql, false).await {
                        Ok(rows) => rows,
                        Err(error) if first_word(sql) == "SELECT" => {
                            self.sql_v3(&db, sql, true).await.map_err(|_| error)?
                        }
                        Err(error) => return Err(error),
                    }
                };
                objects(vec![], rows)
            }
            Version::V2 => {
                if is_flux(sql) || !matches!(first_word(sql).as_str(), "SELECT" | "SHOW") {
                    let (columns, rows) = self.flux(sql).await?;
                    objects(columns, rows)
                } else {
                    let db = self.database().await?;
                    let (columns, rows) = self.influxql_v2(&db, sql).await?;
                    objects(columns, rows)
                }
            }
        };
        Ok(QueryResult {
            columns,
            rows,
            rows_affected: None,
            execution_time_ms: start.elapsed().as_millis() as u64,
            truncated: false,
        })
    }

    async fn list_table_columns_detailed(
        &self,
        _schema: &str,
        table: &str,
    ) -> Result<Vec<DetailedColumnInfo>, String> {
        let db = self.database().await?;
        Ok(self
            .typed_columns(&db, table)
            .await?
            .into_iter()
            .enumerate()
            .map(|(i, (name, data_type))| DetailedColumnInfo {
                is_primary_key: name == "time" || name == "_time" || data_type == "tag",
                is_nullable: !(name == "time" || name == "_time"),
                name,
                data_type,
                column_default: None,
                ordinal_position: i as i32 + 1,
                character_maximum_length: None,
                comment: None,
            })
            .collect())
    }
}

#[cfg(test)]
#[path = "influxdb_bucket_retention_tests.rs"]
mod bucket_retention_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_urls() {
        let a = InfluxAdapter::new(
            "influxdb://token:abc%3D@localhost:8086/metrics?org=acme&range=7d",
            None,
        )
        .unwrap();
        assert_eq!(a.base, "http://localhost:8086");
        assert_eq!(a.token, "abc=");
        assert_eq!(a.database.as_deref(), Some("metrics"));
        assert_eq!(a.org, Some(("org", "acme".into())));
        assert_eq!(a.range, Some(7 * 86_400));
        let b = InfluxAdapter::new(
            "influxdb://eu-central-1-1.aws.cloud2.influxdata.com?version=3&range=all",
            Some("other"),
        )
        .unwrap();
        assert_eq!(
            b.base,
            "https://eu-central-1-1.aws.cloud2.influxdata.com:443"
        );
        assert_eq!(b.forced, Some(Version::V3));
        assert_eq!(b.range, None);
        assert_eq!(b.database.as_deref(), Some("other"));
        assert!(InfluxAdapter::new("influxdb://h?range=5x", None).is_err());
    }

    #[test]
    fn detects_statement_kinds() {
        assert!(is_line_protocol(
            "cpu,host=a usage=1.5 1700000000000000000\nmem free=3i"
        ));
        assert!(is_line_protocol(
            "weather,city=Berlin note=\"sonnig und warm\""
        ));
        assert!(!is_line_protocol("SELECT * FROM cpu"));
        assert!(!is_line_protocol(
            "from(bucket: \"b\") |> range(start: -1h)"
        ));
        assert!(!is_line_protocol("SHOW MEASUREMENTS"));
        assert!(is_influxql("SHOW TAG KEYS FROM cpu"));
        assert!(!is_influxql("SHOW TABLES"));
        assert_eq!(read_only_statement("cpu v=1"), Some(false));
        assert_eq!(
            read_only_statement("from(bucket:\"a\") |> range(start: -1h) |> to(bucket: \"b\")"),
            Some(false)
        );
        assert_eq!(
            read_only_statement("from(bucket:\"a\") |> range(start: -1h)"),
            Some(true)
        );
        assert_eq!(read_only_statement("SELECT 1"), None);
        for write in [
            "from(bucket: \"m\") |> range(start: -4h)\n  |> // audit\n  to(bucket: \"c\", org: \"o\")",
            "from(bucket: \"m\") |> range(start: -1h) |> /* x */ to(bucket: \"c\")",
            "import \"experimental\"\nfrom(bucket: \"m\") |> range(start: -1h) |> experimental.to(bucket: \"c\")",
            "from(bucket: \"m\") |> range(start: -1h)\n|>\nto\n(bucket: \"c\")",
            "t = to\nfrom(bucket: \"m\") |> range(start: -1h) |> t(bucket: \"c\")",
            "from(bucket: \"m\") |> range(start: -1h) |> wideTo(bucket: \"c\")",
        ] {
            assert_eq!(read_only_statement(write), Some(false), "{write}");
        }
        for read in [
            "from(bucket: \"to(\") |> range(start: -1h) // |> to(bucket: \"c\")",
            "from(bucket: \"m\") |> range(start: -1h) |> filter(fn: (r) => r.to == \"x\")",
            "import \"date\"\nfrom(bucket: \"m\") |> range(start: date.add(d: -1h, to: now())) |> map(fn: (r) => ({r with to: 1}))",
            "from(bucket: \"m\") |> range(start: -1h) |> filter(fn: (r) => r[\"to\"] == \"a\\\" |> to(\")",
        ] {
            assert_eq!(read_only_statement(read), Some(true), "{read}");
        }
    }

    #[test]
    fn errors_are_short_and_keep_the_reason() {
        let org = friendly_error(
            400,
            r#"{"code":"invalid","message":"failed to decode request body: organization name \"nope\" not found"}"#,
        );
        assert!(
            org.starts_with("InfluxDB 400: Organisation „nope“ nicht gefunden"),
            "{org}"
        );
        assert!(org.contains("failed to decode"), "{org}");
        let bucket = friendly_error(
            404,
            r#"{"code":"not found","message":"failed to initialize execute state: could not find bucket \"nope\""}"#,
        );
        assert!(
            bucket.starts_with("InfluxDB 404: Bucket „nope“ nicht gefunden."),
            "{bucket}"
        );
        assert!(friendly_error(
            401,
            r#"{"code":"unauthorized","message":"unauthorized access"}"#
        )
        .contains("Token"));
        let parser = friendly_error(
            400,
            r#"{"error":"SQL error: ParserError(\"Expected: an SQL statement, found: SELEC at Line: 1, Column: 1\")"}"#,
        );
        assert_eq!(parser, "InfluxDB 400: SQL-Fehler.\n  Expected: an SQL statement, found: SELEC at Line: 1, Column: 1");
        assert!(friendly_error(
            400,
            r#"{"error":"Error during planning: DML not supported: Delete"}"#
        )
        .contains("InfluxDB 3 nicht"));
        let flux = |message: &str| {
            friendly_error(
                400,
                &json!({"code": "invalid", "message": message}).to_string(),
            )
        };
        assert!(flux("compilation failed: error @2:5-2:9: undefined identifier fro")
            .starts_with("InfluxDB 400: Flux kennt „fro“ nicht in Zeile 2, Spalte 5: Schreibweise prüfen.\n  compilation failed"));
        assert!(
            flux("error @1:1-1:20: missing required argument start (argument range)").starts_with(
                "InfluxDB 400: Flux: Pflichtargument „start“ fehlt in Zeile 1, Spalte 1."
            )
        );
        assert!(flux("compilation failed: error @1:33-1:33: expected RPAREN, got EOF")
            .starts_with("InfluxDB 400: Flux-Syntaxfehler in Zeile 1, Spalte 33: Klammern, Kommas und Kommentare prüfen."));
        assert!(friendly_error(422, r#"{"code":"unprocessable entity","message":"failure writing points to database: partial write: field type conflict: input field \"usage\" on measurement \"cpu\" is type string, already exists as type float dropped=1"}"#).contains("Feldtyp-Konflikt"));
    }

    #[test]
    fn notes_the_default_range_and_pads_nanoseconds() {
        assert_eq!(
            range_note("influxdb://token:t@h:8086/metrics").as_deref(),
            Some("Hinweis: nur Punkte der letzten 1 h. Alle: ?range=all in der URL.")
        );
        assert!(range_note("influxdb://h/m?range=7d")
            .unwrap()
            .contains("7 d"));
        assert_eq!(range_note("influxdb://h/m?range=all"), None);
        assert_eq!(
            nanos("2026-11-11T08:20:52.996Z"),
            "2026-11-11T08:20:52.996000000Z"
        );
        assert_eq!(
            nanos("2026-11-11T08:20:53Z"),
            "2026-11-11T08:20:53.000000000Z"
        );
        assert_eq!(
            nanos("2026-11-11T08:20:52.998000128Z"),
            "2026-11-11T08:20:52.998000128Z"
        );
    }

    #[test]
    fn translates_filters_to_flux() {
        let expr = filter_expr::parse(
            "\"host\" = 'a\"b' AND (\"usage\" > 50 OR \"region\" IS NULL) AND \"name\" ILIKE 'we%' ESCAPE '!'",
        )
        .unwrap();
        assert_eq!(
            to_flux(&expr),
            "(r[\"host\"] == \"a\\\"b\" and (r[\"usage\"] > 50 or not exists r[\"region\"]) and r[\"name\"] =~ /(?i)^we.*$/)"
        );
        assert_eq!(
            to_flux(&filter_expr::parse("\"_time\" >= '2024-01-01T00:00:00Z'").unwrap()),
            "r[\"_time\"] >= time(v: \"2024-01-01T00:00:00Z\")"
        );
    }

    #[test]
    fn parses_annotated_flux_csv() {
        let body = "#datatype,string,long,dateTime:RFC3339,string,double,boolean\n,result,table,_time,host,usage,ok\n,_result,0,2024-01-01T00:00:00Z,a,1.5,true\n,_result,0,2024-01-01T00:00:01Z,\"b,c\",,false\n\n#datatype,string,long,string,long\n,result,table,host,extra\n,_result,1,d,7\n";
        let (columns, rows) = parse_flux_csv(body).unwrap();
        assert_eq!(columns, ["_time", "host", "usage", "ok", "extra"]);
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0]["usage"], json!(1.5));
        assert_eq!(rows[1]["host"], json!("b,c"));
        assert_eq!(rows[1]["usage"], Value::Null);
        assert_eq!(rows[2]["extra"], json!(7));
        let error = "#datatype,string,string\n,error,reference\n,failed to parse,\n";
        assert!(parse_flux_csv(error)
            .unwrap_err()
            .contains("failed to parse"));
    }
}
