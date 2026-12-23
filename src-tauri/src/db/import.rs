use std::collections::HashSet;
use std::sync::Arc;

use async_trait::async_trait;

use super::pool::PoolState;
use super::provider::DatabaseKind;
use super::{
    CsvConflict, CsvImportOutcome, CsvImportRequest, DatabaseAdapter, ImportColumnInfo,
    QueryResult, TxSession,
};

const MAX_BATCH_BYTES: usize = 2 * 1024 * 1024;
const ORACLE_LITERAL_CHUNK: usize = 1000;
const BULK_TEXT_BYTES: usize = 4000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dialect {
    Postgres,
    Mysql,
    Sqlite,
    Mssql,
    Oracle,
    Clickhouse,
    Duckdb,
}

impl Dialect {
    pub fn from_kind(kind: DatabaseKind) -> Option<Self> {
        Some(match kind {
            DatabaseKind::Postgres => Dialect::Postgres,
            DatabaseKind::Mysql => Dialect::Mysql,
            DatabaseKind::Sqlite => Dialect::Sqlite,
            DatabaseKind::Mssql => Dialect::Mssql,
            DatabaseKind::Oracle => Dialect::Oracle,
            DatabaseKind::Clickhouse => Dialect::Clickhouse,
            DatabaseKind::Duckdb => Dialect::Duckdb,
            _ => return None,
        })
    }

    pub fn quote(self, ident: &str) -> String {
        match self {
            Dialect::Mysql => format!("`{}`", ident.replace('`', "``")),
            Dialect::Clickhouse => super::clickhouse::quote(ident),
            Dialect::Mssql => format!("[{}]", ident.replace(']', "]]")),
            _ => format!("\"{}\"", ident.replace('"', "\"\"")),
        }
    }

    pub fn target(self, schema: &str, table: &str) -> String {
        if schema.is_empty() {
            self.quote(table)
        } else {
            format!("{}.{}", self.quote(schema), self.quote(table))
        }
    }

    pub fn transactional(self) -> bool {
        self != Dialect::Clickhouse
    }

    fn savepoint(self) -> Option<(&'static str, &'static str)> {
        match self {
            Dialect::Postgres | Dialect::Mysql | Dialect::Sqlite | Dialect::Oracle => {
                Some(("SAVEPOINT l8db_import", "ROLLBACK TO SAVEPOINT l8db_import"))
            }
            Dialect::Mssql => Some((
                "SAVE TRANSACTION l8db_import",
                "ROLLBACK TRANSACTION l8db_import",
            )),
            _ => None,
        }
    }

    pub fn bulk_rows(self) -> usize {
        match self {
            Dialect::Postgres => 10_000,
            _ => 2000,
        }
    }

    pub fn batch_rows(self) -> usize {
        match self {
            Dialect::Oracle => 100,
            Dialect::Mssql => 500,
            Dialect::Clickhouse => 5000,
            _ => 1000,
        }
    }

    pub fn text_literal(self, value: &str) -> String {
        match self {
            Dialect::Mysql | Dialect::Clickhouse => quoted(
                "",
                &value.replace('\\', "\\\\"),
                if self == Dialect::Mysql { "''" } else { "\\'" },
            ),
            Dialect::Mssql => quoted("N", value, "''"),
            Dialect::Oracle if value.len() > 3000 => {
                let chars: Vec<char> = value.chars().collect();
                chars
                    .chunks(ORACLE_LITERAL_CHUNK)
                    .map(|chunk| {
                        let text: String = chunk.iter().collect();
                        format!("TO_CLOB('{}')", text.replace('\'', "''"))
                    })
                    .collect::<Vec<_>>()
                    .join(" || ")
            }
            _ => quoted("", value, "''"),
        }
    }
}

fn quoted(prefix: &str, value: &str, quote: &str) -> String {
    let mut out = String::with_capacity(prefix.len() + value.len() + 2);
    out.push_str(prefix);
    out.push('\'');
    for (index, part) in value.split('\'').enumerate() {
        if index > 0 {
            out.push_str(quote);
        }
        out.push_str(part);
    }
    out.push('\'');
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TypeClass {
    Text,
    Integer,
    Decimal,
    Bool,
    Date,
    Timestamp,
    TimestampTz,
    Binary,
}

fn strip_wrappers(mut lower: &str) -> &str {
    loop {
        if let Some(inner) = lower
            .strip_prefix("nullable(")
            .or_else(|| lower.strip_prefix("lowcardinality("))
            .and_then(|rest| rest.strip_suffix(')'))
        {
            lower = inner;
        } else {
            return lower;
        }
    }
}

pub fn base_type(data_type: &str) -> String {
    let lower = data_type.trim().to_ascii_lowercase();
    let stripped = strip_wrappers(&lower);
    if stripped.len() == lower.len() {
        lower
    } else {
        stripped.to_string()
    }
}

fn classify_lower(lower: &str, original: &str) -> TypeClass {
    let lower = strip_wrappers(lower);
    if lower.ends_with("[]") || lower.starts_with("array") {
        return TypeClass::Text;
    }
    let base = lower.split('(').next().unwrap_or("").trim();
    let base = base.strip_suffix(" unsigned").unwrap_or(base).trim();
    if lower == "tinyint(1)" || base == "bit" || base.starts_with("bool") {
        return TypeClass::Bool;
    }
    if lower.contains("with time zone")
        || lower.contains("with local time zone")
        || base == "timestamptz"
        || base == "datetimeoffset"
    {
        return TypeClass::TimestampTz;
    }
    if base.starts_with("timestamp") || base.starts_with("datetime") || base == "smalldatetime" {
        return TypeClass::Timestamp;
    }
    if base == "date" || base == "date32" {
        return TypeClass::Date;
    }
    if matches!(
        base,
        "smallint"
            | "integer"
            | "int"
            | "bigint"
            | "tinyint"
            | "mediumint"
            | "int2"
            | "int4"
            | "int8"
            | "serial"
            | "smallserial"
            | "bigserial"
            | "hugeint"
            | "ubigint"
            | "uinteger"
            | "usmallint"
            | "utinyint"
    ) || ((base.starts_with("int") || base.starts_with("uint"))
        && base.trim_start_matches('u')[3..]
            .bytes()
            .all(|b| b.is_ascii_digit()))
    {
        return TypeClass::Integer;
    }
    if matches!(
        base,
        "numeric"
            | "decimal"
            | "number"
            | "money"
            | "smallmoney"
            | "real"
            | "float"
            | "float4"
            | "float8"
            | "float32"
            | "float64"
            | "double"
            | "double precision"
            | "binary_float"
            | "binary_double"
    ) || base.starts_with("decimal")
    {
        return TypeClass::Decimal;
    }
    if matches!(
        base,
        "blob" | "bytea" | "longblob" | "mediumblob" | "tinyblob" | "image" | "raw"
    ) || super::is_binary_column_type(original)
    {
        return TypeClass::Binary;
    }
    TypeClass::Text
}

pub fn classify(data_type: &str) -> TypeClass {
    let trimmed = data_type.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() <= 64 && bytes.is_ascii() {
        let mut buf = [0u8; 64];
        for (dst, &src) in buf.iter_mut().zip(bytes) {
            *dst = src.to_ascii_lowercase();
        }
        if let Ok(lower) = std::str::from_utf8(&buf[..bytes.len()]) {
            return classify_lower(lower, data_type);
        }
    }
    let lower = trimmed.to_ascii_lowercase();
    classify_lower(&lower, data_type)
}

fn is_number(value: &str) -> bool {
    let trimmed = value.trim();
    let bytes = trimmed.as_bytes();
    if bytes.is_empty() {
        return false;
    }
    let start = usize::from(matches!(bytes[0], b'+' | b'-'));
    if start < bytes.len()
        && bytes.len() - start <= 18
        && bytes[start..].iter().all(u8::is_ascii_digit)
    {
        return true;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_digit() || matches!(b, b'+' | b'-' | b'.' | b'e' | b'E'))
        && trimmed.parse::<f64>().is_ok_and(f64::is_finite)
}

fn decimal_comma(value: &str) -> Option<String> {
    let trimmed = value.trim();
    let (whole, fraction) = trimmed.split_once(',')?;
    let digits = whole.strip_prefix(['+', '-']).unwrap_or(whole);
    if digits.is_empty()
        || fraction.is_empty()
        || !fraction.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    if !digits.contains('.') {
        if !digits.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        let mut out = String::with_capacity(whole.len() + 1 + fraction.len());
        out.push_str(whole);
        out.push('.');
        out.push_str(fraction);
        return Some(out);
    }
    let mut groups = digits.split('.');
    let lead = groups.next().unwrap_or_default();
    let grouped = (1..=3).contains(&lead.len())
        && lead.bytes().all(|byte| byte.is_ascii_digit())
        && groups.all(|group| group.len() == 3 && group.bytes().all(|b| b.is_ascii_digit()));
    if !grouped {
        return None;
    }
    let mut out = String::with_capacity(whole.len() + 1 + fraction.len());
    for byte in whole.bytes() {
        if byte != b'.' {
            out.push(byte as char);
        }
    }
    out.push('.');
    out.push_str(fraction);
    Some(out)
}

fn ambiguous_comma(value: &str) -> bool {
    let trimmed = value.trim();
    let digits = trimmed.strip_prefix(['+', '-']).unwrap_or(trimmed);
    digits.split_once(',').is_some_and(|(whole, fraction)| {
        (1..=3).contains(&whole.len())
            && !whole.starts_with('0')
            && fraction.len() == 3
            && whole
                .bytes()
                .chain(fraction.bytes())
                .all(|byte| byte.is_ascii_digit())
    })
}

fn grouped(value: &str, separator: char) -> Option<String> {
    let trimmed = value.trim();
    let point = if separator == ',' { '.' } else { ',' };
    let (whole, fraction) = match trimmed.split_once(point) {
        Some((whole, fraction)) => (whole, Some(fraction)),
        None => (trimmed, None),
    };
    let digits = whole.strip_prefix(['+', '-']).unwrap_or(whole);
    let mut groups = digits.split(separator);
    let lead = groups.next().unwrap_or_default();
    (digits.contains(separator)
        && (1..=3).contains(&lead.len())
        && lead.bytes().all(|byte| byte.is_ascii_digit())
        && groups.all(|group| group.len() == 3 && group.bytes().all(|b| b.is_ascii_digit()))
        && fraction.is_none_or(|f| !f.is_empty() && f.bytes().all(|b| b.is_ascii_digit())))
    .then(|| {
        let whole = whole.replace(separator, "");
        match fraction {
            Some(fraction) => format!("{whole}.{fraction}"),
            None => whole,
        }
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Decimals {
    #[default]
    Database,
    Auto,
    Comma,
    Dot,
}

impl Decimals {
    pub fn chosen(decimal_comma: Option<bool>) -> Self {
        match decimal_comma {
            None => Decimals::Auto,
            Some(true) => Decimals::Comma,
            Some(false) => Decimals::Dot,
        }
    }

    fn normalize(self, class: TypeClass, value: &str) -> Option<String> {
        match (self, class) {
            (Decimals::Database | Decimals::Auto, TypeClass::Decimal) => decimal_comma(value),
            (Decimals::Comma, TypeClass::Integer | TypeClass::Decimal) => {
                decimal_comma(value).or_else(|| grouped(value, '.'))
            }
            (Decimals::Dot, TypeClass::Integer | TypeClass::Decimal) => grouped(value, ','),
            _ => None,
        }
    }
}

pub fn parse_bool(value: &str) -> Option<bool> {
    match value.trim().to_ascii_lowercase().as_str() {
        "true" | "t" | "yes" | "y" | "1" | "ja" | "wahr" | "on" => Some(true),
        "false" | "f" | "no" | "n" | "0" | "nein" | "falsch" | "off" => Some(false),
        _ => None,
    }
}

type Moment = (chrono::NaiveDateTime, Option<chrono::FixedOffset>);

pub fn parse_moment(value: &str) -> Option<Moment> {
    let trimmed = value.trim();
    if let Ok(moment) = chrono::DateTime::parse_from_rfc3339(trimmed) {
        return Some((moment.naive_local(), Some(*moment.offset())));
    }
    let normalized = trimmed.replacen(' ', "T", 1);
    for format in ["%Y-%m-%dT%H:%M:%S%.f%#z", "%Y-%m-%dT%H:%M:%S%.f %#z"] {
        if let Ok(moment) = chrono::DateTime::parse_from_str(&normalized, format) {
            return Some((moment.naive_local(), Some(*moment.offset())));
        }
    }
    for format in ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%dT%H:%M"] {
        if let Ok(moment) = chrono::NaiveDateTime::parse_from_str(&normalized, format) {
            return Some((moment, None));
        }
    }
    chrono::NaiveDate::parse_from_str(trimmed, "%Y-%m-%d")
        .ok()
        .map(|date| (date.and_time(chrono::NaiveTime::MIN), None))
}

fn oracle_number(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    let unsigned = trimmed.strip_prefix('-').unwrap_or(trimmed);
    let (whole, fraction) = unsigned.split_once('.').unwrap_or((unsigned, "1"));
    let digits = |part: &str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
    (digits(whole) && digits(fraction) && whole.len() + fraction.len() <= 38).then_some(trimmed)
}

fn hex_body(value: &str) -> Option<String> {
    let trimmed = value.trim();
    let body = trimmed
        .strip_prefix("\\x")
        .or_else(|| trimmed.strip_prefix("0x"))
        .or_else(|| trimmed.strip_prefix("0X"))?;
    (body.len() % 2 == 0 && body.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| body.to_ascii_lowercase())
}

pub fn literal(dialect: Dialect, data_type: &str, value: Option<&str>) -> String {
    literal_with(dialect, data_type, value, Decimals::Database)
}

fn literal_with(
    dialect: Dialect,
    data_type: &str,
    value: Option<&str>,
    decimals: Decimals,
) -> String {
    literal_with_class(dialect, classify(data_type), value, decimals)
}

fn literal_with_class(
    dialect: Dialect,
    class: TypeClass,
    value: Option<&str>,
    decimals: Decimals,
) -> String {
    let Some(value) = value else {
        return "NULL".into();
    };
    let decimal = decimals.normalize(class, value);
    let value = decimal.as_deref().unwrap_or(value);
    if dialect == Dialect::Postgres {
        let flag = (class == TypeClass::Bool)
            .then(|| parse_bool(value))
            .flatten();
        return match flag {
            Some(flag) => if flag { "'true'" } else { "'false'" }.into(),
            None => quoted("", value, "''"),
        };
    }
    match class {
        TypeClass::Integer | TypeClass::Decimal if is_number(value) => value.trim().to_string(),
        TypeClass::Integer | TypeClass::Decimal
            if value.trim().eq_ignore_ascii_case("true")
                || value.trim().eq_ignore_ascii_case("false") =>
        {
            if value.trim().eq_ignore_ascii_case("true") {
                "1"
            } else {
                "0"
            }
            .into()
        }
        TypeClass::Bool => match parse_bool(value) {
            Some(flag) => match dialect {
                Dialect::Mysql | Dialect::Mssql | Dialect::Sqlite => {
                    if flag { "1" } else { "0" }.into()
                }
                _ => if flag { "TRUE" } else { "FALSE" }.into(),
            },
            None => dialect.text_literal(value),
        },
        TypeClass::Binary => match hex_body(value) {
            Some(hex) => match dialect {
                Dialect::Mysql | Dialect::Sqlite => format!("X'{hex}'"),
                Dialect::Mssql => format!("0x{hex}"),
                Dialect::Oracle => format!("HEXTORAW('{hex}')"),
                _ => format!("unhex('{hex}')"),
            },
            None => dialect.text_literal(value),
        },
        TypeClass::Date | TypeClass::Timestamp | TypeClass::TimestampTz => {
            match (dialect, parse_moment(value)) {
                (Dialect::Oracle, Some((moment, offset))) => {
                    let text = moment.format("%Y-%m-%d %H:%M:%S%.6f").to_string();
                    match offset.filter(|_| class == TypeClass::TimestampTz) {
                        Some(offset) => format!("TIMESTAMP '{text} {offset}'"),
                        None => format!("TIMESTAMP '{text}'"),
                    }
                }
                (Dialect::Mssql, Some((moment, offset))) => match class {
                    TypeClass::Date => format!("CAST('{}' AS date)", moment.format("%Y-%m-%d")),
                    TypeClass::TimestampTz => format!(
                        "CAST('{}{}' AS datetimeoffset)",
                        moment.format("%Y-%m-%dT%H:%M:%S%.f"),
                        offset
                            .map(|o| o.to_string())
                            .unwrap_or_else(|| "+00:00".into())
                    ),
                    _ => format!(
                        "CAST('{}' AS datetime2)",
                        moment.format("%Y-%m-%dT%H:%M:%S%.f")
                    ),
                },
                _ => dialect.text_literal(value),
            }
        }
        _ => dialect.text_literal(value),
    }
}

#[derive(Debug, Clone)]
pub struct ConflictPlan {
    pub constraint: String,
    pub keys: Vec<String>,
    pub updates: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct ImportPlan {
    pub dialect: Dialect,
    pub target: String,
    pub columns: Vec<ImportColumnInfo>,
    pub conflict: Option<ConflictPlan>,
    pub identity_insert: bool,
    pub overriding: bool,
    pub xmax: bool,
    pub decimals: Decimals,
}

impl ImportPlan {
    fn returning(&self) -> &'static str {
        if self.xmax {
            " RETURNING (xmax = 0)"
        } else {
            ""
        }
    }

    pub fn bulk_classes(&self) -> Option<Vec<TypeClass>> {
        if self.conflict.is_some() {
            return None;
        }
        if self.dialect == Dialect::Postgres {
            let identity = self.columns.iter().any(|column| column.is_identity);
            return (self.xmax && (self.overriding || !identity)).then(|| {
                self.columns
                    .iter()
                    .map(|column| classify(&column.data_type))
                    .collect()
            });
        }
        if self.dialect != Dialect::Oracle {
            return None;
        }
        self.columns
            .iter()
            .map(|column| classify(&column.data_type))
            .map(|class| {
                matches!(
                    class,
                    TypeClass::Text
                        | TypeClass::Integer
                        | TypeClass::Decimal
                        | TypeClass::Date
                        | TypeClass::Timestamp
                        | TypeClass::TimestampTz
                )
                .then_some(class)
            })
            .collect()
    }

    pub fn bulk_sql(&self, classes: &[TypeClass]) -> String {
        if self.dialect == Dialect::Postgres {
            return format!("COPY {} ({}) FROM STDIN", self.target, self.column_list());
        }
        let values = classes
            .iter()
            .enumerate()
            .map(|(index, class)| match class {
                TypeClass::Date | TypeClass::Timestamp => {
                    format!("TO_TIMESTAMP(:{}, 'YYYY-MM-DD HH24:MI:SS.FF6')", index + 1)
                }
                TypeClass::TimestampTz => format!(
                    "TO_TIMESTAMP_TZ(:{}, 'YYYY-MM-DD HH24:MI:SS.FF6 TZH:TZM')",
                    index + 1
                ),
                _ => format!(":{}", index + 1),
            })
            .collect::<Vec<_>>()
            .join(", ");
        format!(
            "INSERT INTO {} ({}) VALUES ({values})",
            self.target,
            self.column_list()
        )
    }

    fn normalize_copy_row(&self, classes: &[TypeClass], row: &mut [Option<String>]) {
        for (class, cell) in classes.iter().zip(row) {
            let Some(value) = cell else {
                continue;
            };
            if let Some(decimal) = self.decimals.normalize(*class, value) {
                *value = decimal;
            }
            if *class == TypeClass::Bool {
                if let Some(flag) = parse_bool(value) {
                    *value = flag.to_string();
                }
            }
        }
    }

    pub fn bulk_row(
        &self,
        classes: &[TypeClass],
        row: &[Option<String>],
    ) -> Option<Vec<Option<String>>> {
        classes
            .iter()
            .zip(row)
            .map(|(class, value)| {
                let Some(value) = value else {
                    return Some(None);
                };
                match class {
                    TypeClass::Integer | TypeClass::Decimal => {
                        let decimal = self.decimals.normalize(*class, value);
                        let value = decimal.as_deref().unwrap_or(value);
                        if is_number(value) {
                            return oracle_number(value).map(|number| Some(number.to_string()));
                        }
                        match value.trim().to_ascii_lowercase().as_str() {
                            "true" => Some(Some("1".into())),
                            "false" => Some(Some("0".into())),
                            _ => None,
                        }
                    }
                    TypeClass::Date | TypeClass::Timestamp | TypeClass::TimestampTz => {
                        let (moment, offset) = parse_moment(value)?;
                        let text = moment.format("%Y-%m-%d %H:%M:%S%.6f").to_string();
                        if *class == TypeClass::TimestampTz {
                            Some(Some(format!("{text} {}", offset?)))
                        } else {
                            Some(Some(text))
                        }
                    }
                    _ => (value.len() <= BULK_TEXT_BYTES).then(|| Some(value.clone())),
                }
            })
            .collect()
    }

    fn column_list(&self) -> String {
        self.columns
            .iter()
            .map(|column| self.dialect.quote(&column.name))
            .collect::<Vec<_>>()
            .join(", ")
    }

    pub fn row_literals(&self, row: &[Option<String>]) -> Vec<String> {
        self.columns
            .iter()
            .zip(row)
            .map(|(column, value)| {
                literal_with(
                    self.dialect,
                    &column.data_type,
                    value.as_deref(),
                    self.decimals,
                )
            })
            .collect()
    }

    fn row_literals_with_classes(
        &self,
        classes: &[TypeClass],
        row: &[Option<String>],
    ) -> Vec<String> {
        classes
            .iter()
            .zip(row)
            .map(|(class, value)| {
                literal_with_class(self.dialect, *class, value.as_deref(), self.decimals)
            })
            .collect()
    }

    fn ambiguous_decimal_with_classes(
        &self,
        classes: &[TypeClass],
        row: &[Option<String>],
    ) -> Option<String> {
        if self.decimals != Decimals::Auto {
            return None;
        }
        self.columns
            .iter()
            .zip(classes)
            .zip(row)
            .find_map(|((column, class), value)| {
                if *class != TypeClass::Decimal {
                    return None;
                }
                let value = value.as_deref().filter(|value| ambiguous_comma(value))?;
                Some(format!(
                    "Spalte {}: „{}“ ist mehrdeutig (Dezimalkomma oder Tausendertrenner). Dezimaltrennzeichen für den Import festlegen.",
                    column.name,
                    value.trim()
                ))
            })
    }

    #[cfg(test)]
    fn ambiguous_decimal(&self, row: &[Option<String>]) -> Option<String> {
        if self.decimals != Decimals::Auto {
            return None;
        }
        self.columns.iter().zip(row).find_map(|(column, value)| {
            let value = value.as_deref().filter(|value| ambiguous_comma(value))?;
            (classify(&column.data_type) == TypeClass::Decimal).then(|| {
                format!(
                    "Spalte {}: „{}“ ist mehrdeutig (Dezimalkomma oder Tausendertrenner). Dezimaltrennzeichen für den Import festlegen.",
                    column.name,
                    value.trim()
                )
            })
        })
    }

    fn key_positions(&self) -> Vec<usize> {
        self.conflict
            .as_ref()
            .map(|conflict| {
                conflict
                    .keys
                    .iter()
                    .filter_map(|key| self.columns.iter().position(|c| &c.name == key))
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn existing_count_sql(&self, rows: &[Vec<String>]) -> Option<String> {
        let conflict = self.conflict.as_ref()?;
        let positions = self.key_positions();
        let tuples: Vec<Vec<&str>> = rows
            .iter()
            .filter(|row| positions.iter().all(|p| row[*p] != "NULL"))
            .map(|row| positions.iter().map(|p| row[*p].as_str()).collect())
            .collect();
        if tuples.is_empty() {
            return Some(String::new());
        }
        let keys: Vec<String> = conflict
            .keys
            .iter()
            .map(|k| self.dialect.quote(k))
            .collect();
        let condition = if keys.len() == 1 {
            format!(
                "{} IN ({})",
                keys[0],
                tuples.iter().map(|t| t[0]).collect::<Vec<_>>().join(", ")
            )
        } else if self.dialect == Dialect::Mssql {
            tuples
                .iter()
                .map(|tuple| {
                    let parts = keys
                        .iter()
                        .zip(tuple)
                        .map(|(key, value)| format!("{key} = {value}"))
                        .collect::<Vec<_>>()
                        .join(" AND ");
                    format!("({parts})")
                })
                .collect::<Vec<_>>()
                .join(" OR ")
        } else {
            let list = tuples
                .iter()
                .map(|tuple| format!("({})", tuple.join(", ")))
                .collect::<Vec<_>>()
                .join(", ");
            if self.dialect == Dialect::Sqlite {
                format!("({}) IN (VALUES {list})", keys.join(", "))
            } else {
                format!("({}) IN ({list})", keys.join(", "))
            }
        };
        Some(format!(
            "SELECT COUNT(*) AS n FROM {} WHERE {condition}",
            self.target
        ))
    }

    pub fn insert_sql(&self, rows: &[Vec<String>]) -> String {
        let columns = self.column_list();
        let d = self.dialect;
        let append_values = |out: &mut String| {
            let estimated: usize = rows
                .iter()
                .map(|row| row.iter().map(|cell| cell.len() + 2).sum::<usize>() + 4)
                .sum();
            out.reserve(estimated);
            for (row_index, row) in rows.iter().enumerate() {
                if row_index > 0 {
                    out.push_str(", ");
                }
                out.push('(');
                for (col_index, cell) in row.iter().enumerate() {
                    if col_index > 0 {
                        out.push_str(", ");
                    }
                    out.push_str(cell);
                }
                out.push(')');
            }
        };
        let values = || {
            let mut out = String::new();
            append_values(&mut out);
            out
        };
        let oracle_select = || {
            rows.iter()
                .enumerate()
                .map(|(index, row)| {
                    let cells = row
                        .iter()
                        .zip(&self.columns)
                        .map(|(value, column)| {
                            if index == 0 {
                                format!("{value} AS {}", d.quote(&column.name))
                            } else {
                                value.clone()
                            }
                        })
                        .collect::<Vec<_>>()
                        .join(", ");
                    format!("SELECT {cells} FROM DUAL")
                })
                .collect::<Vec<_>>()
                .join(" UNION ALL ")
        };
        let Some(conflict) = &self.conflict else {
            return match d {
                Dialect::Oracle => format!(
                    "INSERT INTO {} ({columns}) {}",
                    self.target,
                    oracle_select()
                ),
                Dialect::Postgres => format!(
                    "INSERT INTO {} ({columns}) {}VALUES {}{}",
                    self.target,
                    if self.overriding {
                        "OVERRIDING SYSTEM VALUE "
                    } else {
                        ""
                    },
                    values(),
                    self.returning()
                ),
                _ => format!(
                    "INSERT INTO {} ({columns}) VALUES {}",
                    self.target,
                    values()
                ),
            };
        };
        let keys = conflict
            .keys
            .iter()
            .map(|key| d.quote(key))
            .collect::<Vec<_>>();
        let set = |left: &dyn Fn(&str) -> String, right: &dyn Fn(&str) -> String| {
            conflict
                .updates
                .iter()
                .map(|column| format!("{} = {}", left(column), right(column)))
                .collect::<Vec<_>>()
                .join(", ")
        };
        match d {
            Dialect::Postgres => format!(
                "INSERT INTO {} ({columns}) VALUES {} ON CONFLICT ON CONSTRAINT {} {}{}",
                self.target,
                values(),
                d.quote(&conflict.constraint),
                if conflict.updates.is_empty() {
                    "DO NOTHING".to_string()
                } else {
                    format!(
                        "DO UPDATE SET {}",
                        set(&|c| d.quote(c), &|c| format!("EXCLUDED.{}", d.quote(c)))
                    )
                },
                self.returning()
            ),
            Dialect::Mysql => format!(
                "INSERT INTO {} ({columns}) VALUES {} ON DUPLICATE KEY UPDATE {}",
                self.target,
                values(),
                if conflict.updates.is_empty() {
                    format!("{} = {}", keys[0], keys[0])
                } else {
                    set(&|c| d.quote(c), &|c| format!("VALUES({})", d.quote(c)))
                }
            ),
            Dialect::Sqlite | Dialect::Duckdb => format!(
                "INSERT INTO {} ({columns}) VALUES {} ON CONFLICT ({}) {}",
                self.target,
                values(),
                keys.join(", "),
                if conflict.updates.is_empty() {
                    "DO NOTHING".to_string()
                } else {
                    format!(
                        "DO UPDATE SET {}",
                        set(&|c| d.quote(c), &|c| format!("excluded.{}", d.quote(c)))
                    )
                }
            ),
            Dialect::Mssql | Dialect::Oracle => {
                let on = conflict
                    .keys
                    .iter()
                    .map(|key| format!("d.{} = s.{}", d.quote(key), d.quote(key)))
                    .collect::<Vec<_>>()
                    .join(" AND ");
                let source = if d == Dialect::Mssql {
                    format!("(VALUES {}) AS s ({columns})", values())
                } else {
                    format!("({}) s", oracle_select())
                };
                let matched = if conflict.updates.is_empty() {
                    String::new()
                } else {
                    format!(
                        " WHEN MATCHED THEN UPDATE SET {}",
                        set(&|c| format!("d.{}", d.quote(c)), &|c| format!(
                            "s.{}",
                            d.quote(c)
                        ))
                    )
                };
                let inserted = self
                    .columns
                    .iter()
                    .map(|column| format!("s.{}", d.quote(&column.name)))
                    .collect::<Vec<_>>()
                    .join(", ");
                format!(
                    "MERGE INTO {} {}d USING {source} ON ({on}){matched} WHEN NOT MATCHED THEN INSERT ({columns}) VALUES ({inserted}){}",
                    self.target,
                    if d == Dialect::Mssql { "AS " } else { "" },
                    if d == Dialect::Mssql { ";" } else { "" }
                )
            }
            Dialect::Clickhouse => {
                format!(
                    "INSERT INTO {} ({columns}) VALUES {}",
                    self.target,
                    values()
                )
            }
        }
    }
}

fn cell_text(result: &QueryResult, row: usize, column: usize) -> Option<String> {
    let name = result.columns.get(column)?;
    super::export::value_text(result.rows.get(row)?.get(name)?)
}

pub async fn detect_xmax(plan: &mut ImportPlan, session: &mut dyn TxSession) {
    if plan.dialect == Dialect::Postgres {
        plan.xmax = !session
            .execute("SELECT version() LIKE 'CockroachDB%'")
            .await
            .is_ok_and(|result| cell_flag(&result, 0, 0));
    }
}

fn cell_flag(result: &QueryResult, row: usize, column: usize) -> bool {
    matches!(
        cell_text(result, row, column)
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        "1" | "true" | "t" | "yes" | "y"
    )
}

fn catalog_sql(dialect: Dialect, schema: &str, table: &str) -> Result<String, String> {
    let lit = |value: &str| dialect.text_literal(value);
    Ok(match dialect {
        Dialect::Postgres => return Err("Postgres nutzt den Adapter-Katalog.".into()),
        Dialect::Mysql => format!(
            "SELECT column_name, column_type, is_nullable = 'YES', column_default IS NOT NULL, extra LIKE '%auto_increment%', (extra LIKE '%VIRTUAL GENERATED%' OR extra LIKE '%STORED GENERATED%'), ordinal_position FROM information_schema.columns WHERE table_schema = {} AND table_name = {} ORDER BY ordinal_position",
            lit(schema),
            lit(table)
        ),
        Dialect::Sqlite => format!(
            "SELECT name, type, \"notnull\" = 0, dflt_value IS NOT NULL, pk, hidden, cid FROM pragma_table_xinfo({}, {})",
            lit(table),
            lit(if schema.is_empty() { "main" } else { schema })
        ),
        Dialect::Mssql => format!(
            "SELECT c.name, TYPE_NAME(c.user_type_id), c.is_nullable, CASE WHEN c.default_object_id <> 0 THEN 1 ELSE 0 END, c.is_identity, CASE WHEN c.is_computed = 1 OR TYPE_NAME(c.user_type_id) IN ('timestamp', 'rowversion') THEN 1 ELSE 0 END, c.column_id FROM sys.columns c JOIN sys.objects o ON o.object_id = c.object_id JOIN sys.schemas s ON s.schema_id = o.schema_id WHERE s.name = {} AND o.name = {} AND o.type IN ('U', 'V') ORDER BY c.column_id",
            lit(schema),
            lit(table)
        ),
        Dialect::Oracle => format!(
            "SELECT column_name, data_type, CASE WHEN nullable = 'Y' THEN 1 ELSE 0 END, CASE WHEN default_length > 0 THEN 1 ELSE 0 END, CASE WHEN identity_column = 'YES' THEN 1 ELSE 0 END, CASE WHEN virtual_column = 'YES' AND default_length > 0 THEN 1 ELSE 0 END, column_id FROM all_tab_cols WHERE owner = {} AND table_name = {} AND hidden_column = 'NO' ORDER BY column_id",
            lit(schema),
            lit(table)
        ),
        Dialect::Clickhouse => format!(
            "SELECT name, type, startsWith(type, 'Nullable'), default_kind = 'DEFAULT', 0, default_kind IN ('MATERIALIZED', 'ALIAS', 'EPHEMERAL'), position FROM system.columns WHERE database = {} AND table = {} ORDER BY position",
            lit(schema),
            lit(table)
        ),
        Dialect::Duckdb => format!(
            "SELECT column_name, data_type, is_nullable = 'YES', column_default IS NOT NULL AND column_default NOT LIKE 'nextval%', column_default LIKE 'nextval%', false, ordinal_position FROM information_schema.columns WHERE table_schema = {} AND table_name = {} ORDER BY ordinal_position",
            lit(schema),
            lit(table)
        ),
    })
}

pub async fn list_import_columns(
    dialect: Dialect,
    adapter: &dyn DatabaseAdapter,
    schema: &str,
    table: &str,
) -> Result<Vec<ImportColumnInfo>, String> {
    if dialect == Dialect::Postgres {
        return adapter.list_import_columns(schema, table).await;
    }
    let result = adapter
        .execute_query(&catalog_sql(dialect, schema, table)?)
        .await?;
    if result.rows.is_empty() {
        return Err(format!("Tabelle {schema}.{table} wurde nicht gefunden."));
    }
    let sqlite_pk: Vec<usize> = (0..result.rows.len())
        .filter(|row| {
            cell_text(&result, *row, 4)
                .and_then(|value| value.parse::<i64>().ok())
                .is_some_and(|value| value > 0)
        })
        .collect();
    Ok((0..result.rows.len())
        .map(|row| {
            let data_type = cell_text(&result, row, 1).unwrap_or_default();
            let (is_identity, is_generated) = if dialect == Dialect::Sqlite {
                let hidden = cell_text(&result, row, 5).unwrap_or_default();
                (
                    sqlite_pk == [row] && data_type.eq_ignore_ascii_case("integer"),
                    hidden == "2" || hidden == "3",
                )
            } else {
                (cell_flag(&result, row, 4), cell_flag(&result, row, 5))
            };
            ImportColumnInfo {
                name: cell_text(&result, row, 0).unwrap_or_default(),
                data_type,
                is_nullable: cell_flag(&result, row, 2) || is_identity,
                has_default: cell_flag(&result, row, 3),
                is_identity,
                is_generated,
                ordinal_position: cell_text(&result, row, 6)
                    .and_then(|value| value.parse::<i32>().ok())
                    .unwrap_or(row as i32 + 1),
            }
        })
        .collect())
}

pub async fn prepare_plan(
    dialect: Dialect,
    adapter: &dyn DatabaseAdapter,
    schema: &str,
    table: &str,
    columns: &[String],
    conflict: Option<&CsvConflict>,
) -> Result<ImportPlan, String> {
    if columns.is_empty() {
        return Err("Keine Zielspalten zugeordnet.".to_string());
    }
    let available = list_import_columns(dialect, adapter, schema, table).await?;
    prepare_plan_with_columns(
        dialect, adapter, schema, table, columns, conflict, &available,
    )
    .await
}

pub async fn prepare_plan_with_columns(
    dialect: Dialect,
    adapter: &dyn DatabaseAdapter,
    schema: &str,
    table: &str,
    columns: &[String],
    conflict: Option<&CsvConflict>,
    available: &[ImportColumnInfo],
) -> Result<ImportPlan, String> {
    if columns.is_empty() {
        return Err("Keine Zielspalten zugeordnet.".to_string());
    }
    let mut mapped = Vec::with_capacity(columns.len());
    for column in columns {
        if mapped.iter().any(|c: &ImportColumnInfo| &c.name == column) {
            return Err(format!("Zielspalte {column} ist mehrfach zugeordnet."));
        }
        let found = available
            .iter()
            .find(|c| &c.name == column)
            .ok_or_else(|| format!("Unbekannte Spalte: {column}"))?;
        if found.is_generated {
            return Err(format!(
                "Generierte Spalte {column} kann nicht befüllt werden."
            ));
        }
        mapped.push(found.clone());
    }
    let conflict = match conflict {
        None => None,
        Some(_) if dialect == Dialect::Clickhouse => {
            return Err("ClickHouse unterstützt keine Konfliktbehandlung beim Import.".into())
        }
        Some(conflict) => {
            let constraint = adapter
                .list_constraints(schema, table)
                .await?
                .into_iter()
                .find(|c| {
                    c.name == conflict.constraint
                        && matches!(c.constraint_type.as_str(), "PRIMARY KEY" | "UNIQUE")
                })
                .ok_or("Konfliktziel muss ein Primär- oder Unique-Schlüssel sein.")?;
            let keys = constraint.columns;
            if keys.is_empty() || keys.iter().any(|key| !columns.contains(key)) {
                return Err("Alle Konfliktschlüssel müssen zugeordnet sein.".into());
            }
            for name in &conflict.update_columns {
                if keys.contains(name)
                    || !columns.contains(name)
                    || available.iter().any(|column| {
                        column.name == *name && (column.is_generated || column.is_identity)
                    })
                {
                    return Err(format!("Spalte {name} darf nicht aktualisiert werden."));
                }
            }
            Some(ConflictPlan {
                constraint: conflict.constraint.clone(),
                keys,
                updates: conflict.update_columns.clone(),
            })
        }
    };
    Ok(ImportPlan {
        dialect,
        target: dialect.target(schema, table),
        identity_insert: dialect == Dialect::Mssql && mapped.iter().any(|c| c.is_identity),
        overriding: false,
        xmax: true,
        decimals: Decimals::Database,
        columns: mapped,
        conflict,
    })
}

pub struct PgTx {
    client: tokio_postgres::Client,
    ssl: super::connection::PgTls,
    failed_line: Option<usize>,
}

pub(crate) fn copy_failed_line(context: &str) -> Option<usize> {
    let line = context
        .lines()
        .find_map(|line| line.strip_prefix("COPY "))?;
    let (_, rest) = line.split_once(", ")?;
    let (_, number) = rest.split_once(' ')?;
    let digits = number
        .find(|c: char| !c.is_ascii_digit())
        .map_or(number, |end| &number[..end]);
    digits.parse::<usize>().ok()?.checked_sub(1)
}

fn copy_error_line(error: &tokio_postgres::Error) -> Option<usize> {
    error
        .as_db_error()
        .and_then(|db| db.where_())
        .and_then(copy_failed_line)
}

impl PgTx {
    pub async fn open(
        config: &tokio_postgres::Config,
        ssl: &super::connection::PgTls,
    ) -> Result<Self, String> {
        Self::open_with(config, ssl, "BEGIN").await
    }

    pub async fn open_with(
        config: &tokio_postgres::Config,
        ssl: &super::connection::PgTls,
        begin: &str,
    ) -> Result<Self, String> {
        let client = super::execution::connect_postgres(config, ssl).await?;
        super::postgres::begin_guarded(&client, begin, &[super::postgres::STREAM_IDLE_GUARD])
            .await
            .map_err(super::map_pg_err)?;
        Ok(Self {
            client,
            ssl: ssl.clone(),
            failed_line: None,
        })
    }
}

#[async_trait]
impl TxSession for PgTx {
    async fn execute(&mut self, sql: &str) -> Result<QueryResult, String> {
        let client = &self.client;
        super::execution::postgres(
            client,
            &self.ssl,
            None,
            super::postgres::run_simple_query(client, sql),
        )
        .await
    }

    async fn execute_text(&mut self, sql: &str) -> Result<super::TextRows, String> {
        let client = &self.client;
        super::execution::postgres(
            client,
            &self.ssl,
            None,
            super::postgres::run_simple_text(client, sql),
        )
        .await
    }

    fn failed_row(&mut self) -> Option<usize> {
        self.failed_line.take()
    }

    async fn commit(&mut self) -> Result<(), String> {
        let client = &self.client;
        super::execution::postgres(client, &self.ssl, None, async {
            client
                .simple_query("COMMIT")
                .await
                .map(|_| ())
                .map_err(super::map_pg_err)
        })
        .await
    }

    async fn rollback(&mut self) -> Result<(), String> {
        tokio::time::timeout(
            super::execution::connection_duration(),
            self.client.simple_query("ROLLBACK"),
        )
        .await
        .map_err(|_| "Rollback nicht bestätigt; Serverzustand prüfen.".to_string())?
        .map(|_| ())
        .map_err(super::map_pg_err)
    }

    fn bulk_binds(&self) -> bool {
        true
    }

    async fn execute_many(
        &mut self,
        sql: &str,
        _numeric: &[bool],
        rows: Vec<Vec<Option<String>>>,
    ) -> Result<u64, String> {
        use futures_util::SinkExt;
        let mut data = String::with_capacity(rows.len() * 128);
        for row in &rows {
            for (index, value) in row.iter().enumerate() {
                if index > 0 {
                    data.push('\t');
                }
                match value {
                    None => data.push_str("\\N"),
                    Some(value) => {
                        let bytes = value.as_bytes();
                        let mut start = 0;
                        for (i, &b) in bytes.iter().enumerate() {
                            let esc = match b {
                                b'\\' => "\\\\",
                                b'\t' => "\\t",
                                b'\n' => "\\n",
                                b'\r' => "\\r",
                                _ => continue,
                            };
                            if i > start {
                                data.push_str(&value[start..i]);
                            }
                            data.push_str(esc);
                            start = i + 1;
                        }
                        if start < bytes.len() {
                            data.push_str(&value[start..]);
                        }
                    }
                }
            }
            data.push('\n');
        }
        let client = &self.client;
        let mut failed_line = None;
        let failed = &mut failed_line;
        let result = super::execution::postgres(client, &self.ssl, None, async move {
            let mut fail = |error: tokio_postgres::Error| {
                *failed = copy_error_line(&error);
                super::map_pg_err(error)
            };
            let sink = client
                .copy_in::<_, bytes::Bytes>(sql)
                .await
                .map_err(&mut fail)?;
            futures_util::pin_mut!(sink);
            sink.send(bytes::Bytes::from(data))
                .await
                .map_err(&mut fail)?;
            sink.finish().await.map_err(&mut fail)
        })
        .await;
        self.failed_line = failed_line;
        result
    }
}

type OracleConn = Arc<std::sync::Mutex<oracle::Connection>>;

struct OracleTx {
    conn: OracleConn,
}

impl OracleTx {
    async fn run<T, F>(&self, f: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(&mut oracle::Connection) -> Result<T, String> + Send + 'static,
    {
        let conn = self.conn.clone();
        tokio::task::spawn_blocking(move || {
            let mut guard = conn
                .lock()
                .map_err(|_| "Oracle-Verbindung ist blockiert".to_string())?;
            f(&mut guard)
        })
        .await
        .map_err(|e| format!("Oracle-Task fehlgeschlagen: {e}"))?
    }
}

#[async_trait]
impl TxSession for OracleTx {
    async fn execute(&mut self, sql: &str) -> Result<QueryResult, String> {
        let sql = sql.to_string();
        self.run(move |c| super::oracle::tx_execute(c, &sql)).await
    }
    async fn commit(&mut self) -> Result<(), String> {
        self.run(|c| super::oracle::tx_finish(c, true)).await
    }
    async fn rollback(&mut self) -> Result<(), String> {
        self.run(|c| super::oracle::tx_finish(c, false)).await
    }
    async fn server_output(&mut self) -> Result<Vec<String>, String> {
        self.run(|c| super::oracle::read_output(c)).await
    }
    fn bulk_binds(&self) -> bool {
        true
    }
    async fn execute_many(
        &mut self,
        sql: &str,
        numeric: &[bool],
        rows: Vec<Vec<Option<String>>>,
    ) -> Result<u64, String> {
        let sql = sql.to_string();
        let numeric = numeric.to_vec();
        self.run(move |c| {
            use oracle::sql_type::{OracleType, ToSql};
            let map = super::oracle::map_err;
            let mut batch = c.batch(&sql, rows.len().max(1)).build().map_err(map)?;
            for (index, numeric) in numeric.iter().enumerate() {
                let oratype = if *numeric {
                    OracleType::Number(0, 0)
                } else {
                    let width = rows
                        .iter()
                        .filter_map(|row| row[index].as_ref().map(String::len))
                        .max()
                        .unwrap_or(1);
                    OracleType::Varchar2(width.max(1) as u32)
                };
                batch.set_type(index + 1, &oratype).map_err(map)?;
            }
            let mut params: Vec<&dyn ToSql> = Vec::with_capacity(numeric.len());
            for row in &rows {
                params.clear();
                params.extend(row.iter().map(|value| value as &dyn ToSql));
                batch.append_row(&params).map_err(map)?;
            }
            batch.execute().map_err(map)?;
            Ok(rows.len() as u64)
        })
        .await
    }
}

struct AutoCommit {
    adapter: Box<dyn DatabaseAdapter>,
}

#[async_trait]
impl TxSession for AutoCommit {
    async fn execute(&mut self, sql: &str) -> Result<QueryResult, String> {
        self.adapter.execute_query(sql).await
    }
    async fn commit(&mut self) -> Result<(), String> {
        Ok(())
    }
    async fn rollback(&mut self) -> Result<(), String> {
        Ok(())
    }
}

pub async fn open_postgres(
    connection_string: &str,
    database: Option<&str>,
    begin: &str,
) -> Result<Box<dyn TxSession>, String> {
    if super::connection::connection_string_is_read_only(connection_string) {
        return Err("Lesemodus: Diese Verbindung ist schreibgeschützt.".into());
    }
    let (config, ssl) = super::connection::parse_connection(connection_string, database)?;
    Ok(Box::new(PgTx::open_with(&config, &ssl, begin).await?))
}

pub async fn open_session(
    kind: DatabaseKind,
    connection_string: &str,
    database: Option<&str>,
    pool: PoolState,
) -> Result<Box<dyn TxSession>, String> {
    Ok(match kind {
        DatabaseKind::Postgres => open_postgres(connection_string, database, "BEGIN").await?,
        DatabaseKind::Oracle => {
            let key = super::connection::connection_key(connection_string, database);
            let adapter = super::oracle::OracleAdapter::new(connection_string, pool, key)?;
            let mut conn = adapter.open_connection().await?;
            super::oracle::tx_begin(
                conn.get_mut()
                    .map_err(|_| "Oracle-Verbindung ist blockiert")?,
            );
            Box::new(OracleTx {
                conn: Arc::new(conn),
            })
        }
        DatabaseKind::Clickhouse => Box::new(AutoCommit {
            adapter: super::create_adapter_from_string(kind, connection_string, database, pool)?,
        }),
        _ => {
            super::create_adapter_from_string(kind, connection_string, database, pool)?
                .begin_transaction()
                .await?
        }
    })
}

#[derive(Debug, Default, Clone, Copy)]
pub struct Counts {
    pub inserted: u64,
    pub updated: u64,
    pub skipped: u64,
}

pub struct Failure {
    pub row: Option<u32>,
    pub message: String,
}

struct Bulk {
    sql: String,
    classes: Vec<TypeClass>,
    numeric: Vec<bool>,
}

pub struct BatchWriter {
    plan: ImportPlan,
    classes: Vec<TypeClass>,
    key_positions: Vec<usize>,
    session: Box<dyn TxSession>,
    bulk: Option<Bulk>,
    pending: Vec<Vec<Option<String>>>,
    batch: Vec<Vec<String>>,
    batch_keys: HashSet<String>,
    batch_bytes: usize,
    batch_start: usize,
    processed: usize,
    counts: Counts,
    started: bool,
}

impl BatchWriter {
    pub fn new(plan: ImportPlan, session: Box<dyn TxSession>) -> Self {
        let classes: Vec<TypeClass> = plan
            .columns
            .iter()
            .map(|column| classify(&column.data_type))
            .collect();
        let key_positions = plan.key_positions();
        let bulk = session
            .bulk_binds()
            .then(|| plan.bulk_classes())
            .flatten()
            .map(|classes| Bulk {
                sql: plan.bulk_sql(&classes),
                numeric: classes
                    .iter()
                    .map(|class| matches!(class, TypeClass::Integer | TypeClass::Decimal))
                    .collect(),
                classes,
            });
        Self {
            plan,
            classes,
            key_positions,
            session,
            bulk,
            pending: Vec::new(),
            batch: Vec::new(),
            batch_keys: HashSet::new(),
            batch_bytes: 0,
            batch_start: 0,
            processed: 0,
            counts: Counts::default(),
            started: false,
        }
    }

    pub fn counts(&self) -> Counts {
        self.counts
    }

    pub fn processed(&self) -> usize {
        self.processed
    }

    async fn start(&mut self) -> Result<(), Failure> {
        if self.started {
            return Ok(());
        }
        self.started = true;
        if self.bulk.is_some() && self.plan.dialect == Dialect::Postgres {
            let sql = format!(
                "SELECT c.relkind IN ('r', 'p') AND NOT c.relrowsecurity AND NOT EXISTS (SELECT 1 FROM pg_rewrite r WHERE r.ev_class = c.oid AND r.ev_type = '3') FROM pg_class c WHERE c.oid = to_regclass({})",
                super::quote_literal(&self.plan.target)
            );
            let table = self
                .session
                .execute(&sql)
                .await
                .map_err(|message| Failure { row: None, message })?;
            if !cell_flag(&table, 0, 0) {
                self.bulk = None;
            }
        }
        if self.plan.identity_insert {
            let sql = format!("SET IDENTITY_INSERT {} ON", self.plan.target);
            self.session
                .execute(&sql)
                .await
                .map_err(|message| Failure { row: None, message })?;
        }
        Ok(())
    }

    pub async fn push(&mut self, row: Vec<Option<String>>) -> Result<(), Failure> {
        if row.len() != self.plan.columns.len() {
            return Err(Failure {
                row: Some(self.processed as u32 + 1),
                message: format!(
                    "Zeile hat {} Werte, erwartet werden {}.",
                    row.len(),
                    self.plan.columns.len()
                ),
            });
        }
        if let Some(message) = self
            .plan
            .ambiguous_decimal_with_classes(&self.classes, &row)
        {
            return Err(Failure {
                row: Some(self.processed as u32 + 1),
                message,
            });
        }
        if self.bulk.is_some() {
            self.start().await?;
        }
        if self.bulk.is_some() {
            if self.pending.is_empty() {
                self.batch_start = self.processed;
            }
            self.batch_bytes += row
                .iter()
                .map(|value| value.as_ref().map_or(4, |value| value.len() + 2))
                .sum::<usize>()
                + 8;
            self.pending.push(row);
            self.processed += 1;
            if self.pending.len() >= self.plan.dialect.bulk_rows()
                || self.batch_bytes >= MAX_BATCH_BYTES
            {
                self.flush().await?;
            }
            return Ok(());
        }
        let literals = self.plan.row_literals_with_classes(&self.classes, &row);
        if !self.key_positions.is_empty() {
            let mut key = String::new();
            for (idx, pos) in self.key_positions.iter().enumerate() {
                if idx > 0 {
                    key.push('\u{0}');
                }
                key.push_str(&literals[*pos]);
            }
            if self.batch_keys.contains(&key) {
                self.flush().await?;
            }
            self.batch_keys.insert(key);
        }
        if self.batch.is_empty() {
            self.batch_start = self.processed;
        }
        self.batch_bytes += literals.iter().map(String::len).sum::<usize>() + 8;
        self.batch.push(literals);
        self.processed += 1;
        if self.batch.len() >= self.plan.dialect.batch_rows() || self.batch_bytes >= MAX_BATCH_BYTES
        {
            self.flush().await?;
        }
        Ok(())
    }

    async fn run_batch(&mut self, rows: &[Vec<String>]) -> Result<Counts, String> {
        let existing = match self.plan.existing_count_sql(rows) {
            Some(sql) if sql.is_empty() => Some(0),
            Some(sql) if self.plan.dialect != Dialect::Postgres || !self.plan.xmax => {
                let result = self.session.execute(&sql).await?;
                Some(
                    cell_text(&result, 0, 0)
                        .and_then(|value| value.parse::<f64>().ok())
                        .unwrap_or(0.0) as u64,
                )
            }
            _ => None,
        };
        let result = self.session.execute(&self.plan.insert_sql(rows)).await?;
        let total = rows.len() as u64;
        Ok(
            if self.plan.dialect == Dialect::Postgres && self.plan.xmax {
                let inserted = (0..result.rows.len())
                    .filter(|row| cell_flag(&result, *row, 0))
                    .count() as u64;
                let returned = result.rows.len() as u64;
                Counts {
                    inserted,
                    updated: returned - inserted,
                    skipped: total.saturating_sub(returned),
                }
            } else {
                let existing = existing.unwrap_or(0).min(total);
                match &self.plan.conflict {
                    Some(conflict) if conflict.updates.is_empty() => Counts {
                        inserted: total - existing,
                        updated: 0,
                        skipped: existing,
                    },
                    Some(_) => Counts {
                        inserted: total - existing,
                        updated: existing,
                        skipped: 0,
                    },
                    None => Counts {
                        inserted: total,
                        updated: 0,
                        skipped: 0,
                    },
                }
            },
        )
    }

    async fn run_bulk(
        &mut self,
        rows: &mut Vec<Vec<Option<String>>>,
    ) -> Result<Counts, (String, Option<usize>)> {
        let Some(bulk) = &self.bulk else {
            return Err(("Array-DML nicht verfügbar.".into(), None));
        };
        let total = rows.len();
        if self.plan.dialect == Dialect::Postgres {
            let mut binds = std::mem::take(rows);
            for row in &mut binds {
                self.plan.normalize_copy_row(&bulk.classes, row);
            }
            let result = self
                .session
                .execute_many(&bulk.sql, &bulk.numeric, binds)
                .await;
            return match result {
                Ok(written) => Ok(Counts {
                    inserted: written,
                    updated: 0,
                    skipped: (total as u64).saturating_sub(written),
                }),
                Err(message) => {
                    let failed = self.session.failed_row();
                    Err((message, failed.map(|line| line.min(total - 1))))
                }
            };
        }
        let mut index = 0;
        let mut written = 0;
        while index < rows.len() {
            let start = index;
            let mut binds = Vec::new();
            while let Some(row) = rows
                .get(index)
                .and_then(|row| self.plan.bulk_row(&bulk.classes, row))
            {
                binds.push(row);
                index += 1;
            }
            if !binds.is_empty() {
                match self
                    .session
                    .execute_many(&bulk.sql, &bulk.numeric, binds)
                    .await
                {
                    Ok(count) => written += count,
                    Err(message) => {
                        let failed = self
                            .session
                            .failed_row()
                            .map(|line| (start + line).min(index - 1));
                        return Err((message, failed));
                    }
                }
                continue;
            }
            let mut literals = Vec::new();
            while literals.len() < self.plan.dialect.batch_rows()
                && rows
                    .get(index)
                    .is_some_and(|row| self.plan.bulk_row(&bulk.classes, row).is_none())
            {
                literals.push(self.plan.row_literals(&rows[index]));
                index += 1;
            }
            self.session
                .execute(&self.plan.insert_sql(&literals))
                .await
                .map_err(|message| (message, None))?;
            written += literals.len() as u64;
        }
        Ok(Counts {
            inserted: written,
            updated: 0,
            skipped: (total as u64).saturating_sub(written),
        })
    }

    async fn locate(&mut self, rows: &[Vec<String>]) -> Option<usize> {
        let (create, rollback) = self.plan.dialect.savepoint()?;
        let reset = if self.plan.dialect == Dialect::Sqlite {
            create
        } else {
            rollback
        };
        if self.session.execute(reset).await.is_err() {
            let probe = (self.plan.dialect == Dialect::Mssql)
                .then_some("IF @@TRANCOUNT = 0 BEGIN TRANSACTION")?;
            self.session.execute(probe).await.ok()?;
        }
        for (index, row) in rows.iter().enumerate() {
            if self
                .session
                .execute(&self.plan.insert_sql(std::slice::from_ref(row)))
                .await
                .is_err()
            {
                return Some(index);
            }
        }
        None
    }

    pub async fn flush(&mut self) -> Result<(), Failure> {
        if self.batch.is_empty() && self.pending.is_empty() {
            return Ok(());
        }
        self.start().await?;
        if super::execution::cancellation_token().is_cancelled() {
            return Err(Failure {
                row: None,
                message: "Import vom Benutzer abgebrochen.".into(),
            });
        }
        let rows = std::mem::take(&mut self.batch);
        let mut pending = std::mem::take(&mut self.pending);
        self.batch_keys.clear();
        self.batch_bytes = 0;
        let copy = !pending.is_empty() && self.plan.dialect == Dialect::Postgres;
        let savepoint = self.plan.dialect.savepoint().filter(|_| !copy);
        if let Some((create, _)) = savepoint.filter(|_| self.plan.dialect != Dialect::Sqlite) {
            self.session
                .execute(create)
                .await
                .map_err(|message| Failure {
                    row: Some(self.batch_start as u32 + 1),
                    message,
                })?;
        }
        let result = if pending.is_empty() {
            self.run_batch(&rows)
                .await
                .map_err(|message| (message, None))
        } else {
            self.run_bulk(&mut pending).await
        };
        match result {
            Ok(counts) => {
                self.counts.inserted += counts.inserted;
                self.counts.updated += counts.updated;
                self.counts.skipped += counts.skipped;
                super::execution::progress(self.processed as u64);
                Ok(())
            }
            Err((message, located)) => {
                let offset = match located {
                    Some(offset) => Some(offset),
                    None if copy => None,
                    None => {
                        let rows = if pending.is_empty() {
                            rows
                        } else {
                            pending
                                .iter()
                                .map(|row| self.plan.row_literals(row))
                                .collect()
                        };
                        if rows.len() > 1 && savepoint.is_some() {
                            Some(self.locate(&rows).await.unwrap_or(0))
                        } else {
                            Some(0)
                        }
                    }
                };
                Err(Failure {
                    row: offset.map(|offset| (self.batch_start + offset + 1) as u32),
                    message,
                })
            }
        }
    }

    pub async fn commit(mut self) -> Result<Counts, Failure> {
        self.flush().await?;
        if self.plan.identity_insert && self.started {
            let sql = format!("SET IDENTITY_INSERT {} OFF", self.plan.target);
            let _ = self.session.execute(&sql).await;
        }
        self.session.commit().await.map_err(|error| Failure {
            row: None,
            message: format!(
                "Commit-Ergebnis nicht bestätigt: {error}. Vor erneutem Import den Serverzustand prüfen."
            ),
        })?;
        Ok(self.counts)
    }

    pub async fn abort(mut self) -> Result<(), String> {
        self.session.rollback().await
    }

    pub async fn finish(
        mut self,
    ) -> Result<(Counts, Box<dyn TxSession>), (Failure, Box<dyn TxSession>)> {
        if let Err(failure) = self.flush().await {
            return Err((failure, self.session));
        }
        if self.plan.identity_insert && self.started {
            let sql = format!("SET IDENTITY_INSERT {} OFF", self.plan.target);
            if let Err(message) = self.session.execute(&sql).await {
                return Err((Failure { row: None, message }, self.session));
            }
        }
        Ok((self.counts, self.session))
    }

    pub fn transactional(&self) -> bool {
        self.plan.dialect.transactional()
    }
}

fn mentions(message: &str, column: &str) -> bool {
    let word = |c: char| c.is_alphanumeric() || c == '_';
    message.match_indices(column).any(|(start, found)| {
        !message[..start].chars().next_back().is_some_and(word)
            && !message[start + found.len()..]
                .chars()
                .next()
                .is_some_and(word)
    })
}

pub fn failure_outcome(
    failure: Failure,
    columns: &[String],
    rollback: Result<(), String>,
    transactional: bool,
    counts: Counts,
) -> CsvImportOutcome {
    let failed_column = columns
        .iter()
        .find(|column| mentions(&failure.message, column))
        .cloned();
    let suffix = match (transactional, rollback) {
        (true, Ok(())) => "Import vollständig zurückgerollt.".to_string(),
        (true, Err(_)) => {
            "Rollback nicht bestätigt; Serverzustand vor erneutem Import prüfen.".to_string()
        }
        (false, _) => format!(
            "Keine Transaktion: {} bereits geschriebene Zeile(n) bleiben erhalten.",
            counts.inserted
        ),
    };
    let counts = if transactional {
        Counts::default()
    } else {
        counts
    };
    CsvImportOutcome {
        inserted_rows: counts.inserted,
        updated_rows: counts.updated,
        skipped_rows: counts.skipped,
        failed_row: failure.row,
        failed_column,
        error: Some(format!("{} {suffix}", failure.message)),
    }
}

pub fn validate_request(request: &CsvImportRequest) -> Result<(), String> {
    if request.columns.is_empty() {
        return Err("Keine Zielspalten zugeordnet.".to_string());
    }
    if request.file.is_some() && !request.rows.is_empty() {
        return Err("Datei und direkte Datenzeilen dürfen nicht kombiniert werden.".into());
    }
    if request.rows.is_empty() && request.file.is_none() {
        return Err("Keine Datenzeilen zum Import.".to_string());
    }
    if request.rows.len() > super::CSV_IMPORT_MAX_ROWS {
        return Err(format!(
            "Zu viele Zeilen: {} (Maximum {}).",
            request.rows.len(),
            super::CSV_IMPORT_MAX_ROWS
        ));
    }
    if let Some(source) = &request.file {
        if source.indices.len() != request.columns.len() {
            return Err("Datei-Zuordnung stimmt nicht mit Zielspalten überein.".into());
        }
    }
    for (index, row) in request.rows.iter().enumerate() {
        if row.len() != request.columns.len() {
            return Err(format!(
                "Zeile {} hat {} Werte, erwartet werden {}.",
                index + 1,
                row.len(),
                request.columns.len()
            ));
        }
    }
    Ok(())
}

pub async fn run_import(
    mut plan: ImportPlan,
    session: Box<dyn TxSession>,
    request: &CsvImportRequest,
) -> Result<CsvImportOutcome, String> {
    validate_request(request)?;
    plan.decimals = Decimals::chosen(request.decimal_comma);
    let rows: super::import_source::RowStream = match &request.file {
        Some(source) => super::import_source::open_rows(source)?,
        None => Box::new(request.rows.clone().into_iter().map(Ok)),
    };
    let mut writer = BatchWriter::new(plan, session);
    for (index, row) in rows.enumerate() {
        let failure = match row {
            Ok(row) => match writer.push(row).await {
                Ok(()) => continue,
                Err(failure) => failure,
            },
            Err(error) => {
                let transactional = writer.transactional();
                let rollback = writer.abort().await;
                if transactional {
                    rollback?;
                    return Err(format!(
                        "Datensatz {}: {error} Import vollständig zurückgerollt.",
                        index + 1
                    ));
                }
                return Err(format!(
                    "Datensatz {}: {error} Keine Transaktion: bereits geschriebene Zeilen bleiben erhalten.",
                    index + 1
                ));
            }
        };
        return Ok(finish_failure(writer, failure, &request.columns).await);
    }
    let transactional = writer.transactional();
    let counts = writer.counts();
    let processed = writer.processed();
    match writer.commit().await {
        Ok(counts) => {
            super::execution::progress(processed as u64);
            Ok(CsvImportOutcome {
                inserted_rows: counts.inserted,
                updated_rows: counts.updated,
                skipped_rows: counts.skipped,
                failed_row: None,
                failed_column: None,
                error: None,
            })
        }
        Err(failure) => Ok(failure_outcome(
            failure,
            &request.columns,
            Ok(()),
            transactional,
            counts,
        )),
    }
}

pub async fn finish_failure(
    writer: BatchWriter,
    failure: Failure,
    columns: &[String],
) -> CsvImportOutcome {
    let transactional = writer.transactional();
    let counts = writer.counts();
    let cancelled = super::execution::cancellation_token().is_cancelled();
    let rollback = writer.abort().await;
    if cancelled && transactional {
        return CsvImportOutcome {
            inserted_rows: 0,
            updated_rows: 0,
            skipped_rows: 0,
            failed_row: None,
            failed_column: None,
            error: Some(match rollback {
                Ok(()) => "Import vom Benutzer abgebrochen und zurückgerollt.".into(),
                Err(_) => {
                    "Abbruch angefordert, Rollback nicht bestätigt. Serverzustand prüfen.".into()
                }
            }),
        };
    }
    failure_outcome(failure, columns, rollback, transactional, counts)
}

pub async fn import(
    kind: DatabaseKind,
    connection_string: &str,
    database: Option<&str>,
    pool: PoolState,
    request: &CsvImportRequest,
) -> Result<CsvImportOutcome, String> {
    let dialect = Dialect::from_kind(kind)
        .ok_or("Dateiimport wird für diesen Datenbanktyp nicht unterstützt.")?;
    validate_request(request)?;
    let adapter =
        super::create_adapter_from_string(kind, connection_string, database, pool.clone())?;
    let plan = prepare_plan(
        dialect,
        adapter.as_ref(),
        &request.schema,
        &request.table,
        &request.columns,
        request.conflict.as_ref(),
    )
    .await?;
    let session = open_session(kind, connection_string, database, pool).await?;
    run_import(plan, session, request).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn column(name: &str, data_type: &str) -> ImportColumnInfo {
        ImportColumnInfo {
            name: name.into(),
            data_type: data_type.into(),
            is_nullable: true,
            has_default: false,
            is_identity: false,
            is_generated: false,
            ordinal_position: 1,
        }
    }

    fn plan(dialect: Dialect, conflict: Option<ConflictPlan>) -> ImportPlan {
        ImportPlan {
            dialect,
            target: dialect.target("s", "t"),
            columns: vec![column("id", "int"), column("name", "varchar(20)")],
            conflict,
            identity_insert: false,
            overriding: false,
            xmax: true,
            decimals: Decimals::Database,
        }
    }

    fn rows(plan: &ImportPlan) -> Vec<Vec<String>> {
        vec![
            plan.row_literals(&[Some("1".into()), Some("a'b".into())]),
            plan.row_literals(&[Some("2".into()), None]),
        ]
    }

    fn upsert() -> Option<ConflictPlan> {
        Some(ConflictPlan {
            constraint: "t_pkey".into(),
            keys: vec!["id".into()],
            updates: vec!["name".into()],
        })
    }

    #[test]
    fn classifies_types_across_families() {
        assert_eq!(classify("bigint"), TypeClass::Integer);
        assert_eq!(classify("Nullable(Int32)"), TypeClass::Integer);
        assert_eq!(classify("UInt64"), TypeClass::Integer);
        assert_eq!(classify("interval"), TypeClass::Text);
        assert_eq!(classify("tinyint(1)"), TypeClass::Bool);
        assert_eq!(classify("bit"), TypeClass::Bool);
        assert_eq!(classify("NUMBER"), TypeClass::Decimal);
        assert_eq!(classify("decimal(10,2)"), TypeClass::Decimal);
        assert_eq!(
            classify("TIMESTAMP(6) WITH TIME ZONE"),
            TypeClass::TimestampTz
        );
        assert_eq!(classify("datetime2"), TypeClass::Timestamp);
        assert_eq!(classify("DATE"), TypeClass::Date);
        assert_eq!(classify("varbinary(16)"), TypeClass::Binary);
        assert_eq!(classify("BLOB"), TypeClass::Binary);
        assert_eq!(classify("nvarchar(50)"), TypeClass::Text);
        assert_eq!(classify("integer[]"), TypeClass::Text);
    }

    #[test]
    fn literals_follow_dialect_rules() {
        assert_eq!(literal(Dialect::Mysql, "int", Some(" 42 ")), "42");
        assert_eq!(literal(Dialect::Mysql, "int", Some("4x")), "'4x'");
        assert_eq!(literal(Dialect::Mysql, "text", Some("a\\'b")), "'a\\\\''b'");
        assert_eq!(
            literal(Dialect::Clickhouse, "String", Some("a'b")),
            "'a\\'b'"
        );
        assert_eq!(literal(Dialect::Mssql, "nvarchar(5)", Some("ä'")), "N'ä'''");
        assert_eq!(literal(Dialect::Mssql, "bit", Some("ja")), "1");
        assert_eq!(literal(Dialect::Duckdb, "BOOLEAN", Some("false")), "FALSE");
        assert_eq!(literal(Dialect::Sqlite, "blob", Some("\\xDEAD")), "X'dead'");
        assert_eq!(
            literal(Dialect::Mssql, "varbinary(4)", Some("0xbeef")),
            "0xbeef"
        );
        assert_eq!(
            literal(Dialect::Oracle, "RAW", Some("\\xab")),
            "HEXTORAW('ab')"
        );
        assert_eq!(
            literal(Dialect::Oracle, "DATE", Some("2024-01-02")),
            "TIMESTAMP '2024-01-02 00:00:00.000000'"
        );
        assert_eq!(
            literal(
                Dialect::Oracle,
                "TIMESTAMP(6) WITH TIME ZONE",
                Some("2024-01-02T03:04:05+02:00")
            ),
            "TIMESTAMP '2024-01-02 03:04:05.000000 +02:00'"
        );
        assert_eq!(
            literal(Dialect::Mssql, "datetime", Some("2024-01-02 03:04:05.5")),
            "CAST('2024-01-02T03:04:05.500' AS datetime2)"
        );
        assert_eq!(literal(Dialect::Postgres, "integer", Some("7")), "'7'");
        assert_eq!(literal(Dialect::Postgres, "boolean", Some("ja")), "'true'");
        assert_eq!(
            literal(Dialect::Postgres, "numeric(10,2)", Some("-1,5")),
            "'-1.5'"
        );
        assert_eq!(
            literal(Dialect::Mysql, "decimal(10,2)", Some(" 12,25 ")),
            "12.25"
        );
        assert_eq!(
            literal(Dialect::Mysql, "decimal(10,2)", Some("1,234,5")),
            "'1,234,5'"
        );
        assert_eq!(literal(Dialect::Postgres, "text", Some("1,5")), "'1,5'");
        assert_eq!(
            literal(Dialect::Postgres, "numeric(10,2)", Some("1.234,56")),
            "'1234.56'"
        );
        assert_eq!(
            literal(Dialect::Mysql, "decimal(12,2)", Some("-1.234.567,5")),
            "-1234567.5"
        );
        assert_eq!(
            literal(Dialect::Mysql, "decimal(10,2)", Some("12.34,5")),
            "'12.34,5'"
        );
        assert_eq!(literal(Dialect::Postgres, "bool", Some("Nein")), "'false'");
        assert_eq!(
            literal(Dialect::Postgres, "boolean", Some("vielleicht")),
            "'vielleicht'"
        );
        assert_eq!(literal(Dialect::Oracle, "VARCHAR2(10)", None), "NULL");
        let long = "x".repeat(3500);
        let clob = literal(Dialect::Oracle, "CLOB", Some(&long));
        assert_eq!(clob.matches("TO_CLOB(").count(), 4);
    }

    #[test]
    fn plain_inserts_are_multi_row() {
        let mysql = plan(Dialect::Mysql, None);
        assert_eq!(
            mysql.insert_sql(&rows(&mysql)),
            "INSERT INTO `s`.`t` (`id`, `name`) VALUES (1, 'a''b'), (2, NULL)"
        );
        let oracle = plan(Dialect::Oracle, None);
        assert_eq!(
            oracle.insert_sql(&rows(&oracle)),
            "INSERT INTO \"s\".\"t\" (\"id\", \"name\") SELECT 1 AS \"id\", 'a''b' AS \"name\" FROM DUAL UNION ALL SELECT 2, NULL FROM DUAL"
        );
        let pg = plan(Dialect::Postgres, None);
        assert!(pg
            .insert_sql(&rows(&pg))
            .ends_with("VALUES ('1', 'a''b'), ('2', NULL) RETURNING (xmax = 0)"));
    }

    #[test]
    fn failed_column_matches_whole_names_only() {
        let message = "invalid input syntax for type numeric: \"x\" (column amount)";
        assert!(!mentions(message, "id"));
        assert!(mentions(message, "amount"));
        assert!(mentions("null value in column \"id\"", "id"));
        assert!(!mentions("column order_id is null", "id"));
    }

    #[test]
    fn oracle_bulk_binds_match_literals_or_fall_back() {
        let mut oracle = plan(Dialect::Oracle, None);
        oracle.columns = vec![
            column("N", "NUMBER"),
            column("T", "VARCHAR2"),
            column("D", "DATE"),
            column("Z", "TIMESTAMP(6) WITH TIME ZONE"),
        ];
        let classes = oracle.bulk_classes().unwrap();
        assert_eq!(
            oracle.bulk_sql(&classes),
            "INSERT INTO \"s\".\"t\" (\"N\", \"T\", \"D\", \"Z\") VALUES (:1, :2, TO_TIMESTAMP(:3, 'YYYY-MM-DD HH24:MI:SS.FF6'), TO_TIMESTAMP_TZ(:4, 'YYYY-MM-DD HH24:MI:SS.FF6 TZH:TZM'))"
        );
        let bind = |row: [Option<&str>; 4]| {
            oracle.bulk_row(&classes, &row.map(|value| value.map(String::from)))
        };
        assert_eq!(
            bind([Some(" 1.234,5 "), Some("ä'\n"), Some("2024-01-02"), None]),
            Some(vec![
                Some("1234.5".into()),
                Some("ä'\n".into()),
                Some("2024-01-02 00:00:00.000000".into()),
                None
            ])
        );
        assert_eq!(
            bind([Some("true"), None, None, Some("2024-01-02T03:04:05+02:00")]),
            Some(vec![
                Some("1".into()),
                None,
                None,
                Some("2024-01-02 03:04:05.000000 +02:00".into())
            ])
        );
        for row in [
            [Some("-2.5E-3"), None, None, None],
            [Some("1e-200"), None, None, None],
            [Some("+1"), None, None, None],
            [Some(".5"), None, None, None],
            [Some("1".repeat(39).as_str()), None, None, None],
            [Some("abc"), None, None, None],
            [None, None, Some("02.01.2024"), None],
            [None, None, None, Some("2024-01-02 03:04:05")],
        ] {
            assert_eq!(bind(row), None, "{row:?}");
        }
        assert_eq!(
            bind([None, Some("x".repeat(4001).as_str()), None, None]),
            None
        );
        oracle.columns.push(column("B", "RAW"));
        assert!(oracle.bulk_classes().is_none());
        assert!(plan(Dialect::Oracle, upsert()).bulk_classes().is_none());
        assert!(plan(Dialect::Mysql, None).bulk_classes().is_none());
        let mut pg = plan(Dialect::Postgres, None);
        pg.columns = vec![
            column("n", "numeric"),
            column("b", "boolean"),
            column("t", "text"),
        ];
        let classes = pg.bulk_classes().unwrap();
        assert_eq!(
            pg.bulk_sql(&classes),
            "COPY \"s\".\"t\" (\"n\", \"b\", \"t\") FROM STDIN"
        );
        let mut row = [Some("1,5".into()), Some("ja".into()), Some(" a\tb ".into())];
        pg.normalize_copy_row(&classes, &mut row);
        assert_eq!(
            row,
            [
                Some("1.5".into()),
                Some("true".into()),
                Some(" a\tb ".into())
            ]
        );
        for (value, expected) in [("vielleicht", "vielleicht"), ("0", "false")] {
            let mut row = [None, Some(value.into()), Some("ja".into())];
            pg.normalize_copy_row(&classes, &mut row);
            assert_eq!(row, [None, Some(expected.into()), Some("ja".into())]);
        }
        pg.columns[0].is_identity = true;
        assert!(pg.bulk_classes().is_none());
        pg.overriding = true;
        assert!(pg.bulk_classes().is_some());
        pg.xmax = false;
        assert!(pg.bulk_classes().is_none());
    }

    #[test]
    fn conflict_statements_per_dialect() {
        let mysql = plan(Dialect::Mysql, upsert());
        assert!(mysql
            .insert_sql(&rows(&mysql))
            .ends_with("ON DUPLICATE KEY UPDATE `name` = VALUES(`name`)"));
        let mut skip = upsert();
        skip.as_mut().unwrap().updates.clear();
        let mysql_skip = plan(Dialect::Mysql, skip.clone());
        assert!(mysql_skip
            .insert_sql(&rows(&mysql_skip))
            .ends_with("ON DUPLICATE KEY UPDATE `id` = `id`"));
        let sqlite = plan(Dialect::Sqlite, upsert());
        assert!(sqlite
            .insert_sql(&rows(&sqlite))
            .ends_with("ON CONFLICT (\"id\") DO UPDATE SET \"name\" = excluded.\"name\""));
        let duck = plan(Dialect::Duckdb, skip.clone());
        assert!(duck
            .insert_sql(&rows(&duck))
            .ends_with("ON CONFLICT (\"id\") DO NOTHING"));
        let mssql = plan(Dialect::Mssql, upsert());
        assert_eq!(
            mssql.insert_sql(&rows(&mssql)),
            "MERGE INTO [s].[t] AS d USING (VALUES (1, N'a''b'), (2, NULL)) AS s ([id], [name]) ON (d.[id] = s.[id]) WHEN MATCHED THEN UPDATE SET d.[name] = s.[name] WHEN NOT MATCHED THEN INSERT ([id], [name]) VALUES (s.[id], s.[name]);"
        );
        let oracle = plan(Dialect::Oracle, skip);
        let sql = oracle.insert_sql(&rows(&oracle));
        assert!(sql.starts_with("MERGE INTO \"s\".\"t\" d USING (SELECT 1 AS \"id\""));
        assert!(!sql.contains("WHEN MATCHED"));
        let pg = plan(Dialect::Postgres, upsert());
        assert!(pg.insert_sql(&rows(&pg)).contains(
            "ON CONFLICT ON CONSTRAINT \"t_pkey\" DO UPDATE SET \"name\" = EXCLUDED.\"name\" RETURNING"
        ));
        let mut cockroach = plan(Dialect::Postgres, upsert());
        cockroach.xmax = false;
        let sql = cockroach.insert_sql(&rows(&cockroach));
        assert!(sql.ends_with("DO UPDATE SET \"name\" = EXCLUDED.\"name\""));
        assert!(!sql.contains("xmax"));
        assert!(cockroach
            .existing_count_sql(&rows(&cockroach))
            .is_some_and(|sql| sql.contains("\"id\" IN ('1', '2')")));
    }

    #[test]
    fn existing_key_count_skips_null_keys() {
        let mssql = plan(Dialect::Mssql, upsert());
        let mut batch = rows(&mssql);
        batch.push(mssql.row_literals(&[None, Some("x".into())]));
        assert_eq!(
            mssql.existing_count_sql(&batch).unwrap(),
            "SELECT COUNT(*) AS n FROM [s].[t] WHERE [id] IN (1, 2)"
        );
        assert_eq!(
            mssql.existing_count_sql(&batch[2..]).unwrap(),
            String::new()
        );
        assert!(plan(Dialect::Mssql, None)
            .existing_count_sql(&batch)
            .is_none());
        let mut composite = plan(Dialect::Sqlite, upsert());
        composite.conflict.as_mut().unwrap().keys = vec!["id".into(), "name".into()];
        assert_eq!(
            composite.existing_count_sql(&rows(&composite)).unwrap(),
            "SELECT COUNT(*) AS n FROM \"s\".\"t\" WHERE (\"id\", \"name\") IN (VALUES (1, 'a''b'))"
        );
        composite.dialect = Dialect::Mssql;
        assert!(composite
            .existing_count_sql(&rows(&composite))
            .unwrap()
            .ends_with("WHERE ([id] = 1 AND [name] = N'a''b')"));
    }

    struct Recorder {
        log: Arc<std::sync::Mutex<Vec<String>>>,
        fail_on: Option<&'static str>,
    }

    #[async_trait]
    impl TxSession for Recorder {
        async fn execute(&mut self, sql: &str) -> Result<QueryResult, String> {
            self.log.lock().unwrap().push(sql.to_string());
            if self.fail_on.is_some_and(|needle| sql.contains(needle)) {
                return Err("boom".into());
            }
            Ok(QueryResult {
                columns: vec!["n".into()],
                rows: if sql.starts_with("SELECT COUNT") {
                    vec![serde_json::json!({"n": 1})]
                } else {
                    vec![]
                },
                rows_affected: None,
                execution_time_ms: 0,
                truncated: false,
            })
        }
        async fn commit(&mut self) -> Result<(), String> {
            self.log.lock().unwrap().push("COMMIT".into());
            Ok(())
        }
        async fn rollback(&mut self) -> Result<(), String> {
            self.log.lock().unwrap().push("ROLLBACK".into());
            Ok(())
        }
    }

    struct Server(&'static str);

    #[async_trait]
    impl TxSession for Server {
        async fn execute(&mut self, _sql: &str) -> Result<QueryResult, String> {
            Ok(QueryResult {
                columns: vec!["c".into()],
                rows: vec![serde_json::json!({ "c": self.0 })],
                rows_affected: None,
                execution_time_ms: 0,
                truncated: false,
            })
        }
        async fn commit(&mut self) -> Result<(), String> {
            Ok(())
        }
        async fn rollback(&mut self) -> Result<(), String> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn copies_into_cockroach_skip_xmax_and_postgres_keeps_it() {
        let mut cockroach = plan(Dialect::Postgres, None);
        detect_xmax(&mut cockroach, &mut Server("t")).await;
        assert!(!cockroach.insert_sql(&rows(&cockroach)).contains("xmax"));
        let mut postgres = plan(Dialect::Postgres, None);
        detect_xmax(&mut postgres, &mut Server("f")).await;
        assert!(postgres
            .insert_sql(&rows(&postgres))
            .ends_with("RETURNING (xmax = 0)"));
        let mut mysql = plan(Dialect::Mysql, None);
        mysql.xmax = true;
        let mut probes = Recorder {
            log: Arc::new(std::sync::Mutex::new(Vec::new())),
            fail_on: None,
        };
        detect_xmax(&mut mysql, &mut probes).await;
        assert!(probes.log.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn writer_splits_duplicate_keys_and_counts_existing_rows() {
        let log = Arc::new(std::sync::Mutex::new(Vec::new()));
        let mut writer = BatchWriter::new(
            plan(Dialect::Sqlite, upsert()),
            Box::new(Recorder {
                log: log.clone(),
                fail_on: None,
            }),
        );
        for (id, name) in [("1", "a"), ("2", "b"), ("1", "c")] {
            writer
                .push(vec![Some(id.into()), Some(name.into())])
                .await
                .ok()
                .unwrap();
        }
        let counts = writer.commit().await.ok().unwrap();
        assert_eq!((counts.inserted, counts.updated, counts.skipped), (1, 2, 0));
        let log = log.lock().unwrap();
        assert_eq!(
            log.iter().filter(|sql| sql.starts_with("INSERT")).count(),
            2
        );
        assert_eq!(log.last().unwrap(), "COMMIT");
    }

    #[tokio::test]
    async fn writer_locates_failing_row_via_savepoint() {
        let log = Arc::new(std::sync::Mutex::new(Vec::new()));
        let mut writer = BatchWriter::new(
            plan(Dialect::Mysql, None),
            Box::new(Recorder {
                log: log.clone(),
                fail_on: Some("'bad'"),
            }),
        );
        for name in ["a", "b", "bad", "c"] {
            writer
                .push(vec![Some("1".into()), Some(name.into())])
                .await
                .ok()
                .unwrap();
        }
        let failure = writer.flush().await.err().unwrap();
        assert_eq!(failure.row, Some(3));
        let outcome = finish_failure(writer, failure, &["id".into(), "name".into()]).await;
        assert!(outcome.error.unwrap().contains("vollständig zurückgerollt"));
        assert_eq!(outcome.inserted_rows, 0);
        assert!(log
            .lock()
            .unwrap()
            .contains(&"ROLLBACK TO SAVEPOINT l8db_import".to_string()));
    }

    #[test]
    fn copy_error_context_names_the_failing_line() {
        assert_eq!(
            copy_failed_line("COPY orders, line 3, column name: \"abc\""),
            Some(2)
        );
        assert_eq!(copy_failed_line("COPY orders, line 7: \"7\tx\""), Some(6));
        assert_eq!(copy_failed_line("COPY orders, line 12"), Some(11));
        assert_eq!(
            copy_failed_line("PL/pgSQL function check_row() line 3 at RAISE\nCOPY orders, line 5"),
            Some(4)
        );
        assert_eq!(
            copy_failed_line("COPY orders, Zeile 4, Spalte id: \"x\""),
            Some(3)
        );
        assert_eq!(copy_failed_line("SQL statement \"SELECT 1\""), None);
        assert_eq!(copy_failed_line(""), None);
        assert_eq!(copy_failed_line("COPY orders, line 0"), None);
        assert_eq!(
            copy_failed_line("COPY orders, line 99999999999999999999999999"),
            None
        );
        assert_eq!(copy_failed_line("COPY orders"), None);
    }

    struct CopySink {
        log: Arc<std::sync::Mutex<Vec<String>>>,
        fail: Option<(usize, Option<usize>)>,
        calls: usize,
        failed: Option<usize>,
    }

    #[async_trait]
    impl TxSession for CopySink {
        async fn execute(&mut self, sql: &str) -> Result<QueryResult, String> {
            self.log.lock().unwrap().push(sql.to_string());
            Ok(QueryResult {
                columns: vec!["c".into()],
                rows: vec![serde_json::json!({ "c": "t" })],
                rows_affected: None,
                execution_time_ms: 0,
                truncated: false,
            })
        }
        async fn commit(&mut self) -> Result<(), String> {
            self.log.lock().unwrap().push("COMMIT".into());
            Ok(())
        }
        async fn rollback(&mut self) -> Result<(), String> {
            self.log.lock().unwrap().push("ROLLBACK".into());
            Ok(())
        }
        fn bulk_binds(&self) -> bool {
            true
        }
        async fn execute_many(
            &mut self,
            sql: &str,
            _numeric: &[bool],
            rows: Vec<Vec<Option<String>>>,
        ) -> Result<u64, String> {
            self.calls += 1;
            self.log
                .lock()
                .unwrap()
                .push(format!("{sql} [{}]", rows.len()));
            match self.fail {
                Some((call, line)) if call == self.calls => {
                    self.failed = line;
                    Err("ERROR: invalid input syntax for type integer".into())
                }
                _ => Ok(rows.len() as u64),
            }
        }
        fn failed_row(&mut self) -> Option<usize> {
            self.failed.take()
        }
    }

    fn copy_writer(
        fail: Option<(usize, Option<usize>)>,
    ) -> (BatchWriter, Arc<std::sync::Mutex<Vec<String>>>) {
        let log = Arc::new(std::sync::Mutex::new(Vec::new()));
        let writer = BatchWriter::new(
            plan(Dialect::Postgres, None),
            Box::new(CopySink {
                log: log.clone(),
                fail,
                calls: 0,
                failed: None,
            }),
        );
        (writer, log)
    }

    #[tokio::test]
    async fn postgres_copy_batches_need_no_savepoints() {
        let (mut writer, log) = copy_writer(None);
        let started = std::time::Instant::now();
        for n in 0..30_000 {
            writer
                .push(vec![Some(n.to_string()), Some(format!("name {n}"))])
                .await
                .ok()
                .unwrap();
        }
        let counts = writer.commit().await.ok().unwrap();
        eprintln!("30000 Zeilen per COPY geplant: {:?}", started.elapsed());
        assert_eq!(counts.inserted, 30_000);
        let log = log.lock().unwrap();
        assert_eq!(
            log.iter().filter(|sql| sql.contains("SAVEPOINT")).count(),
            0,
            "{log:?}"
        );
        assert_eq!(
            log.iter()
                .filter(|sql| sql.starts_with("COPY ") && sql.ends_with("[10000]"))
                .count(),
            3
        );
        assert_eq!(log.last().map(String::as_str), Some("COMMIT"));
    }

    #[test]
    fn text_literals_escape_like_before_with_one_allocation() {
        use crate::db::row_path_perf_tests::thread_allocations;
        for value in ["", "'", "O'Neil", "''a'", "\\", "a\\'b\\\\", "ä🐘'\n"] {
            let doubled = value.replace('\'', "''");
            let slashes = value.replace('\\', "\\\\");
            for (dialect, expected) in [
                (Dialect::Postgres, format!("'{doubled}'")),
                (Dialect::Sqlite, format!("'{doubled}'")),
                (Dialect::Oracle, format!("'{doubled}'")),
                (Dialect::Mssql, format!("N'{doubled}'")),
                (Dialect::Mysql, format!("'{}'", slashes.replace('\'', "''"))),
                (
                    Dialect::Clickhouse,
                    format!("'{}'", slashes.replace('\'', "\\'")),
                ),
            ] {
                assert_eq!(dialect.text_literal(value), expected);
            }
        }
        let value = "lorem ipsum dolor sit amet ".repeat(10);
        for (dialect, limit) in [
            (Dialect::Postgres, 1),
            (Dialect::Sqlite, 1),
            (Dialect::Mssql, 1),
            (Dialect::Mysql, 2),
        ] {
            let before = thread_allocations();
            std::hint::black_box(literal(dialect, "text", Some(&value)));
            let allocations = thread_allocations() - before;
            let classified = {
                let before = thread_allocations();
                std::hint::black_box(classify("text"));
                thread_allocations() - before
            };
            assert_eq!(allocations - classified, limit, "{dialect:?}");
        }
    }

    #[tokio::test]
    async fn postgres_copy_moves_cells_instead_of_cloning_them() {
        use crate::db::row_path_perf_tests::thread_allocations;
        const ROWS: usize = 20_000;
        let mut wide = plan(Dialect::Postgres, None);
        wide.columns = (0..10)
            .map(|n| column(&format!("c{n}"), if n == 0 { "integer" } else { "text" }))
            .collect();
        let mut allocations = u64::MAX;
        let mut times = Vec::new();
        for _ in 0..5 {
            let rows: Vec<Vec<Option<String>>> = (0..ROWS)
                .map(|n| {
                    (0..10)
                        .map(|c| {
                            Some(if c == 0 {
                                n.to_string()
                            } else {
                                "x".repeat(200)
                            })
                        })
                        .collect()
                })
                .collect();
            let mut writer = BatchWriter::new(
                wide.clone(),
                Box::new(CopySink {
                    log: Arc::default(),
                    fail: None,
                    calls: 0,
                    failed: None,
                }),
            );
            let before = thread_allocations();
            let started = std::time::Instant::now();
            for row in rows {
                writer.push(row).await.ok().unwrap();
            }
            assert_eq!(writer.commit().await.ok().unwrap().inserted, ROWS as u64);
            times.push(started.elapsed());
            allocations = allocations.min(thread_allocations() - before);
        }
        times.sort();
        println!(
            "COPY-Vorbereitung {ROWS} x 10: median {:?}, p95 {:?}, {allocations} Allokationen",
            times[2], times[4]
        );
        assert!(allocations < 1_000, "{allocations}");
    }

    #[tokio::test]
    async fn postgres_copy_failures_report_the_server_line() {
        let (mut writer, log) = copy_writer(Some((2, Some(41))));
        let mut failure = None;
        for n in 0..30_000 {
            if let Err(error) = writer
                .push(vec![Some(n.to_string()), Some(format!("name {n}"))])
                .await
            {
                failure = Some(error);
                break;
            }
        }
        let failure = failure.unwrap();
        assert_eq!(failure.row, Some(10_042));
        let log = log.lock().unwrap();
        assert!(log.iter().all(|sql| !sql.starts_with("INSERT")), "{log:?}");
        assert!(log.iter().all(|sql| !sql.contains("SAVEPOINT")), "{log:?}");
    }

    #[tokio::test]
    async fn postgres_copy_failures_without_a_line_report_no_row() {
        let (mut writer, log) = copy_writer(Some((2, None)));
        let mut failure = None;
        for n in 0..30_000 {
            if let Err(error) = writer
                .push(vec![Some(n.to_string()), Some(format!("name {n}"))])
                .await
            {
                failure = Some(error);
                break;
            }
        }
        let failure = failure.unwrap();
        assert_eq!(failure.row, None);
        assert!(
            failure.message.contains("invalid input"),
            "{}",
            failure.message
        );
        let log = log.lock().unwrap();
        assert!(log.iter().all(|sql| !sql.starts_with("INSERT")), "{log:?}");
        assert!(log.iter().all(|sql| !sql.contains("SAVEPOINT")), "{log:?}");
        assert!(log.iter().all(|sql| sql != "COMMIT"), "{log:?}");
    }

    fn amounts(dialect: Dialect, decimal_comma: Option<bool>) -> ImportPlan {
        let mut plan = plan(dialect, None);
        plan.columns[1].data_type = "decimal(12,3)".into();
        plan.decimals = Decimals::chosen(decimal_comma);
        plan
    }

    fn pair(id: &str, amount: &str) -> Vec<Option<String>> {
        vec![Some(id.into()), Some(amount.into())]
    }

    #[test]
    fn ambiguous_decimal_commas_are_not_guessed() {
        for value in ["1,234", " -12,500 ", "+999,000"] {
            assert!(ambiguous_comma(value), "{value}");
        }
        for value in [
            "0,125",
            "1,5",
            "1234,567",
            "1.234,567",
            "1,2345",
            "1,234,567",
            "1.234",
            "x,abc",
        ] {
            assert!(!ambiguous_comma(value), "{value}");
        }
        assert_eq!(grouped("1,234", ',').as_deref(), Some("1234"));
        assert_eq!(grouped(" -12,500 ", ',').as_deref(), Some("-12500"));
        assert_eq!(grouped("1,234,567.5", ',').as_deref(), Some("1234567.5"));
        assert_eq!(grouped("12.500", '.').as_deref(), Some("12500"));
        assert_eq!(grouped("-1.234.567", '.').as_deref(), Some("-1234567"));
        assert_eq!(grouped("12.5", '.'), None);
        let comma = Decimals::Comma;
        assert_eq!(
            comma.normalize(TypeClass::Decimal, "12.500").as_deref(),
            Some("12500")
        );
        assert_eq!(
            comma.normalize(TypeClass::Integer, "1.234").as_deref(),
            Some("1234")
        );
        assert_eq!(
            Decimals::Dot
                .normalize(TypeClass::Integer, "1,234")
                .as_deref(),
            Some("1234")
        );
        assert_eq!(
            Decimals::Database.normalize(TypeClass::Decimal, "12.500"),
            None
        );
        assert_eq!(
            Decimals::Database.normalize(TypeClass::Integer, "1,234"),
            None
        );
        assert_eq!(comma.normalize(TypeClass::Text, "1.234"), None);
        for value in ["1,5", "1234", "1,234.", "1,23,456", ",123", "1.234,5"] {
            assert_eq!(grouped(value, ','), None, "{value}");
        }
        let auto = amounts(Dialect::Mysql, None);
        let message = auto.ambiguous_decimal(&pair("1", "1,234")).unwrap();
        assert!(message.contains("Spalte name") && message.contains("„1,234“"));
        assert!(auto.ambiguous_decimal(&pair("1,234", "0,5")).is_none());
        assert_eq!(auto.row_literals(&pair("1", "0,125")), ["1", "0.125"]);
        let comma = amounts(Dialect::Mysql, Some(true));
        assert!(comma.ambiguous_decimal(&pair("1", "1,234")).is_none());
        assert_eq!(comma.row_literals(&pair("1", "1,234")), ["1", "1.234"]);
        let dot = amounts(Dialect::Mysql, Some(false));
        assert!(dot.ambiguous_decimal(&pair("1", "1,234")).is_none());
        assert_eq!(dot.row_literals(&pair("1", "1,234")), ["1", "1234"]);
        assert_eq!(dot.row_literals(&pair("1", "1,5")), ["1", "'1,5'"]);
        let pg = amounts(Dialect::Postgres, Some(false));
        let mut row = pair("1", "12,500.25");
        pg.normalize_copy_row(&[TypeClass::Integer, TypeClass::Decimal], &mut row);
        assert_eq!(row, pair("1", "12500.25"));
    }

    #[tokio::test]
    async fn writer_rejects_ambiguous_decimals_before_writing() {
        let log = Arc::new(std::sync::Mutex::new(Vec::new()));
        let recorder = || {
            Box::new(Recorder {
                log: log.clone(),
                fail_on: None,
            })
        };
        let mut writer = BatchWriter::new(amounts(Dialect::Sqlite, None), recorder());
        writer.push(pair("1", "0,5")).await.ok().unwrap();
        let failure = writer.push(pair("2", "1,234")).await.err().unwrap();
        assert_eq!(failure.row, Some(2));
        assert!(
            failure.message.contains("mehrdeutig"),
            "{}",
            failure.message
        );
        assert!(log.lock().unwrap().iter().all(|sql| !sql.contains("1.234")));
        log.lock().unwrap().clear();
        let mut writer = BatchWriter::new(amounts(Dialect::Sqlite, Some(false)), recorder());
        writer.push(pair("2", "1,234")).await.ok().unwrap();
        writer.commit().await.ok().unwrap();
        assert!(log
            .lock()
            .unwrap()
            .iter()
            .any(|sql| sql.contains("VALUES (2, 1234)")));
    }

    #[test]
    fn decimal_handling_stays_within_the_row_budget() {
        let plan = amounts(Dialect::Mysql, None);
        let rows: Vec<Vec<Option<String>>> = (0..200_000)
            .map(|n| pair(&n.to_string(), &format!("{},{}", n % 1000, n % 7)))
            .collect();
        let started = std::time::Instant::now();
        let mut flagged = 0;
        for row in &rows {
            flagged += usize::from(plan.ambiguous_decimal(row).is_some());
            std::hint::black_box(plan.row_literals(row));
        }
        let elapsed = started.elapsed();
        eprintln!("200000 Zeilen Dezimalprüfung + Literale: {elapsed:?}");
        assert_eq!(flagged, 0);
        assert!(elapsed < std::time::Duration::from_secs(3), "{elapsed:?}");
    }
}
