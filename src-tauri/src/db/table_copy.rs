use serde::{Deserialize, Serialize};

use super::import::{self, BatchWriter, Dialect};
use super::pool::PoolState;
use super::provider::DatabaseKind;
use super::{ConstraintInfo, DatabaseAdapter, DetailedColumnInfo, TxSession};

pub const COPY_BATCH_ROWS: i64 = 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CopyMode {
    Create,
    Truncate,
    Append,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopySource {
    pub kind: DatabaseKind,
    pub connection_string: String,
    pub database: Option<String>,
    pub schema: String,
    pub table: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableCopyRequest {
    pub source: CopySource,
    pub target_schema: String,
    pub target_table: String,
    pub mode: CopyMode,
    pub include_primary_key: bool,
    pub include_indexes: bool,
    #[serde(default)]
    pub dry_run: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TableCopyOutcome {
    pub rows: u64,
    pub created: bool,
    pub statements: Vec<String>,
    pub warnings: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Canonical {
    Bool,
    SmallInt,
    Int,
    BigInt,
    Decimal(Option<(u32, u32)>),
    Real,
    Double,
    Char(Option<u32>),
    Varchar(Option<u32>),
    Text,
    Date,
    Time,
    Timestamp,
    TimestampTz,
    Binary,
    Json,
    Uuid,
}

fn type_args(lower: &str) -> Vec<u32> {
    lower
        .split_once('(')
        .and_then(|(_, rest)| rest.split_once(')'))
        .map(|(args, _)| {
            args.split(',')
                .filter_map(|part| {
                    part.trim()
                        .trim_end_matches(" char")
                        .trim_end_matches(" byte")
                        .parse()
                        .ok()
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn canonical(source: DatabaseKind, data_type: &str, length: Option<i32>) -> Canonical {
    let lower = import::base_type(data_type);
    let base = lower.split('(').next().unwrap_or("").trim().to_string();
    let base = base
        .strip_suffix(" unsigned")
        .unwrap_or(&base)
        .trim()
        .to_string();
    let args = type_args(&lower);
    let length = args
        .first()
        .copied()
        .or_else(|| length.filter(|n| *n > 0).map(|n| n as u32));
    if lower.ends_with("[]") || lower.starts_with("array") {
        return Canonical::Text;
    }
    if lower.contains("max)") {
        return if base.contains("binary") {
            Canonical::Binary
        } else {
            Canonical::Text
        };
    }
    if lower == "tinyint(1)" || lower == "bit(1)" || base == "bit" || base.starts_with("bool") {
        return Canonical::Bool;
    }
    if lower.contains("with time zone")
        || lower.contains("with local time zone")
        || base == "timestamptz"
        || base == "datetimeoffset"
    {
        return Canonical::TimestampTz;
    }
    if lower.contains(" unsigned") {
        match base.as_str() {
            "smallint" => return Canonical::Int,
            "mediumint" | "int" | "integer" => return Canonical::BigInt,
            "bigint" => return Canonical::Decimal(Some((20, 0))),
            _ => {}
        }
    }
    match base.as_str() {
        "smallint" | "int2" | "tinyint" | "smallserial" | "int8_t" | "int16" | "uint8"
        | "utinyint" | "usmallint" => Canonical::SmallInt,
        "integer" | "int" | "int4" | "mediumint" | "serial" | "int32" | "uint16" => Canonical::Int,
        "bigint" | "int8" | "bigserial" | "int64" | "uint32" | "uinteger" => Canonical::BigInt,
        "numeric" | "decimal" | "number" | "dec" => match args.as_slice() {
            [p] => Canonical::Decimal(Some((*p, 0))),
            [p, s] => Canonical::Decimal(Some((*p, *s))),
            _ => Canonical::Decimal(None),
        },
        "money" | "smallmoney" => Canonical::Decimal(Some((19, 4))),
        "real" | "float4" | "binary_float" | "float32" => Canonical::Real,
        "float" | "float8" | "double" | "double precision" | "binary_double" | "float64" => {
            Canonical::Double
        }
        "char" | "character" | "nchar" | "bpchar" | "fixedstring" => Canonical::Char(length),
        "varchar" | "character varying" | "nvarchar" | "varchar2" | "nvarchar2" => {
            Canonical::Varchar(length)
        }
        "date" if source == DatabaseKind::Oracle => Canonical::Timestamp,
        "date" | "date32" => Canonical::Date,
        "time" | "time without time zone" => Canonical::Time,
        "bytea" | "blob" | "longblob" | "mediumblob" | "tinyblob" | "binary" | "varbinary"
        | "image" | "raw" | "long raw" => Canonical::Binary,
        "json" | "jsonb" => Canonical::Json,
        "uuid" | "uniqueidentifier" => Canonical::Uuid,
        _ if base.starts_with("timestamp")
            || base.starts_with("datetime")
            || base == "smalldatetime" =>
        {
            Canonical::Timestamp
        }
        _ if base.starts_with("uint") || base.starts_with("int") && base.len() <= 6 => {
            Canonical::BigInt
        }
        _ if base.starts_with("decimal") => Canonical::Decimal(None),
        _ => Canonical::Text,
    }
}

pub fn render(target: Dialect, canonical: Canonical, keyed: bool) -> String {
    use Canonical::*;
    let decimal_limit = match target {
        Dialect::Mysql => 65,
        Dialect::Clickhouse => 76,
        Dialect::Postgres | Dialect::Sqlite => 1000,
        _ => 38,
    };
    let text_key = || match target {
        Dialect::Mysql => "VARCHAR(255)".to_string(),
        Dialect::Mssql => "NVARCHAR(450)".to_string(),
        Dialect::Oracle => "VARCHAR2(1000 CHAR)".to_string(),
        _ => render(target, Text, false),
    };
    match (target, canonical) {
        (_, Text | Json) if keyed => text_key(),
        (_, Varchar(None)) if keyed => text_key(),
        (Dialect::Mysql, Binary) if keyed => "VARBINARY(255)".into(),
        (Dialect::Mssql, Binary) if keyed => "VARBINARY(900)".into(),
        (Dialect::Oracle, Binary) if keyed => "RAW(2000)".into(),
        (_, Decimal(Some((p, _)))) if p > decimal_limit => render(target, Text, keyed),
        (Dialect::Postgres, c) => match c {
            Bool => "boolean".into(),
            SmallInt => "smallint".into(),
            Int => "integer".into(),
            BigInt => "bigint".into(),
            Decimal(Some((p, s))) => format!("numeric({p},{s})"),
            Decimal(None) => "numeric".into(),
            Real => "real".into(),
            Double => "double precision".into(),
            Char(Some(n)) => format!("char({n})"),
            Varchar(Some(n)) => format!("varchar({n})"),
            Char(None) | Varchar(None) | Text => "text".into(),
            Date => "date".into(),
            Time => "time".into(),
            Timestamp => "timestamp".into(),
            TimestampTz => "timestamptz".into(),
            Binary => "bytea".into(),
            Json => "jsonb".into(),
            Uuid => "uuid".into(),
        },
        (Dialect::Mysql, c) => match c {
            Bool => "TINYINT(1)".into(),
            SmallInt => "SMALLINT".into(),
            Int => "INT".into(),
            BigInt => "BIGINT".into(),
            Decimal(Some((p, s))) => format!("DECIMAL({p},{})", s.min(30)),
            Decimal(None) => "DECIMAL(65,20)".into(),
            Real => "FLOAT".into(),
            Double => "DOUBLE".into(),
            Char(Some(n)) if n <= 255 => format!("CHAR({n})"),
            Char(Some(n)) | Varchar(Some(n)) if n <= 16_383 => format!("VARCHAR({n})"),
            Char(_) | Varchar(_) | Text => "LONGTEXT".into(),
            Date => "DATE".into(),
            Time => "TIME(6)".into(),
            Timestamp | TimestampTz => "DATETIME(6)".into(),
            Binary => "LONGBLOB".into(),
            Json => "JSON".into(),
            Uuid => "CHAR(36)".into(),
        },
        (Dialect::Sqlite, c) => match c {
            Bool => "BOOLEAN".into(),
            SmallInt => "SMALLINT".into(),
            Int | BigInt => "INTEGER".into(),
            Decimal(Some((p, s))) => format!("NUMERIC({p},{s})"),
            Decimal(None) => "NUMERIC".into(),
            Real | Double => "REAL".into(),
            Char(Some(n)) | Varchar(Some(n)) => format!("VARCHAR({n})"),
            Char(None) | Varchar(None) | Text | Json | Uuid => "TEXT".into(),
            Date => "DATE".into(),
            Time => "TIME".into(),
            Timestamp | TimestampTz => "TIMESTAMP".into(),
            Binary => "BLOB".into(),
        },
        (Dialect::Mssql, c) => match c {
            Bool => "BIT".into(),
            SmallInt => "SMALLINT".into(),
            Int => "INT".into(),
            BigInt => "BIGINT".into(),
            Decimal(Some((p, s))) => format!("DECIMAL({p},{s})"),
            Decimal(None) => "DECIMAL(38,10)".into(),
            Real => "REAL".into(),
            Double => "FLOAT".into(),
            Char(Some(n)) if n <= 4000 => format!("NCHAR({n})"),
            Char(Some(n)) | Varchar(Some(n)) if n <= 4000 => format!("NVARCHAR({n})"),
            Char(_) | Varchar(_) | Text | Json => "NVARCHAR(MAX)".into(),
            Date => "DATE".into(),
            Time => "TIME".into(),
            Timestamp => "DATETIME2".into(),
            TimestampTz => "DATETIMEOFFSET".into(),
            Binary => "VARBINARY(MAX)".into(),
            Uuid => "UNIQUEIDENTIFIER".into(),
        },
        (Dialect::Oracle, c) => match c {
            Bool => "NUMBER(1)".into(),
            SmallInt => "NUMBER(5)".into(),
            Int => "NUMBER(10)".into(),
            BigInt => "NUMBER(19)".into(),
            Decimal(Some((p, s))) => format!("NUMBER({p},{s})"),
            Decimal(None) => "NUMBER".into(),
            Real => "BINARY_FLOAT".into(),
            Double => "BINARY_DOUBLE".into(),
            Char(Some(n)) if n <= 2000 => format!("CHAR({n} CHAR)"),
            Char(Some(n)) | Varchar(Some(n)) if n <= 4000 => format!("VARCHAR2({n} CHAR)"),
            Char(_) | Varchar(_) | Text | Json => "CLOB".into(),
            Date | Timestamp => "TIMESTAMP(6)".into(),
            Time => "VARCHAR2(32)".into(),
            TimestampTz => "TIMESTAMP(6) WITH TIME ZONE".into(),
            Binary => "BLOB".into(),
            Uuid => "VARCHAR2(36)".into(),
        },
        (Dialect::Clickhouse, c) => match c {
            Bool => "Bool".into(),
            SmallInt => "Int16".into(),
            Int => "Int32".into(),
            BigInt => "Int64".into(),
            Decimal(Some((p, s))) => format!("Decimal({p},{s})"),
            Decimal(None) => "Decimal(38,10)".into(),
            Real => "Float32".into(),
            Double => "Float64".into(),
            Date => "Date32".into(),
            Timestamp | TimestampTz => "DateTime64(6)".into(),
            Uuid => "UUID".into(),
            _ => "String".into(),
        },
        (Dialect::Duckdb, c) => match c {
            Bool => "BOOLEAN".into(),
            SmallInt => "SMALLINT".into(),
            Int => "INTEGER".into(),
            BigInt => "BIGINT".into(),
            Decimal(Some((p, s))) => format!("DECIMAL({p},{s})"),
            Decimal(None) => "DECIMAL(38,10)".into(),
            Real => "REAL".into(),
            Double => "DOUBLE".into(),
            Char(Some(n)) | Varchar(Some(n)) => format!("VARCHAR({n})"),
            Char(None) | Varchar(None) | Text | Json => "VARCHAR".into(),
            Date => "DATE".into(),
            Time => "TIME".into(),
            Timestamp => "TIMESTAMP".into(),
            TimestampTz => "TIMESTAMPTZ".into(),
            Binary => "BLOB".into(),
            Uuid => "UUID".into(),
        },
    }
}

#[derive(Debug, Clone)]
pub struct MappedColumn {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
}

pub fn map_columns(
    source: DatabaseKind,
    target: Dialect,
    columns: &[DetailedColumnInfo],
    keyed: &[String],
) -> (Vec<MappedColumn>, Vec<String>) {
    let mut warnings = Vec::new();
    let mapped = columns
        .iter()
        .map(|column| {
            let canonical = canonical(source, &column.data_type, column.character_maximum_length);
            if canonical == Canonical::TimestampTz
                && matches!(
                    target,
                    Dialect::Mysql | Dialect::Sqlite | Dialect::Clickhouse
                )
            {
                warnings.push(format!(
                    "Spalte {}: Zeitzonenangabe geht bei der Zielfamilie verloren.",
                    column.name
                ));
            }
            MappedColumn {
                name: column.name.clone(),
                data_type: render(target, canonical, keyed.contains(&column.name)),
                nullable: column.is_nullable,
            }
        })
        .collect();
    (mapped, warnings)
}

pub fn create_table_sql(
    target: Dialect,
    schema: &str,
    table: &str,
    columns: &[MappedColumn],
    primary_key: &[String],
) -> String {
    let mut parts: Vec<String> = columns
        .iter()
        .map(|column| {
            let not_null = !column.nullable || primary_key.contains(&column.name);
            let data_type = if target == Dialect::Clickhouse && !not_null {
                format!("Nullable({})", column.data_type)
            } else {
                column.data_type.clone()
            };
            format!(
                "{} {}{}",
                target.quote(&column.name),
                data_type,
                if not_null && target != Dialect::Clickhouse {
                    " NOT NULL"
                } else {
                    ""
                }
            )
        })
        .collect();
    let keys = primary_key
        .iter()
        .map(|key| target.quote(key))
        .collect::<Vec<_>>()
        .join(", ");
    if !primary_key.is_empty() && target != Dialect::Clickhouse {
        parts.push(format!("PRIMARY KEY ({keys})"));
    }
    let mut sql = format!(
        "CREATE TABLE {} ({})",
        target.target(schema, table),
        parts.join(", ")
    );
    if target == Dialect::Clickhouse {
        sql.push_str(&format!(
            " ENGINE = MergeTree ORDER BY {}",
            if primary_key.is_empty() {
                "tuple()".to_string()
            } else {
                format!("({keys})")
            }
        ));
    }
    sql
}

pub fn index_name(target: Dialect, table: &str, number: usize) -> String {
    let limit = if target == Dialect::Oracle { 30 } else { 60 };
    let suffix = format!("_ix{number}");
    let stem: String = table
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .take(limit - suffix.len())
        .collect();
    format!("{}{suffix}", if stem.is_empty() { "t" } else { &stem })
}

pub fn create_index_sql(
    target: Dialect,
    schema: &str,
    table: &str,
    name: &str,
    unique: bool,
    columns: &[String],
) -> String {
    let columns = columns
        .iter()
        .map(|column| target.quote(column))
        .collect::<Vec<_>>()
        .join(", ");
    let (name, table) = match target {
        Dialect::Oracle => (target.target(schema, name), target.target(schema, table)),
        Dialect::Sqlite => (target.target(schema, name), target.quote(table)),
        _ => (target.quote(name), target.target(schema, table)),
    };
    format!(
        "CREATE {}INDEX {name} ON {table} ({columns})",
        if unique { "UNIQUE " } else { "" }
    )
}

pub(super) fn primary_key_from(
    constraints: &[ConstraintInfo],
    columns: &[DetailedColumnInfo],
) -> Vec<String> {
    if let Some(pk) = constraints
        .iter()
        .find(|c| c.constraint_type == "PRIMARY KEY" && !c.columns.is_empty())
    {
        return pk.columns.clone();
    }
    columns
        .iter()
        .filter(|column| column.is_primary_key)
        .map(|column| column.name.clone())
        .collect()
}

pub fn copy_order(
    primary_key: &[String],
    columns: &[DetailedColumnInfo],
    constraints: &[ConstraintInfo],
) -> (Option<String>, bool) {
    if let [key] = primary_key {
        return (Some(key.clone()), true);
    }
    let unique = constraints
        .iter()
        .find_map(|constraint| match constraint.columns.as_slice() {
            [key]
                if constraint.constraint_type == "UNIQUE"
                    && columns
                        .iter()
                        .any(|column| &column.name == key && !column.is_nullable) =>
            {
                Some(key.clone())
            }
            _ => None,
        });
    match unique {
        Some(key) => (Some(key), true),
        None => (primary_key.first().cloned(), false),
    }
}

struct Planned {
    statements: Vec<String>,
    indexes: Vec<String>,
    warnings: Vec<String>,
    order_by: Option<String>,
}

async fn plan_ddl(
    request: &TableCopyRequest,
    source: &dyn DatabaseAdapter,
    target: Dialect,
    columns: &[DetailedColumnInfo],
) -> Result<Planned, String> {
    let (constraints_res, indexes_res) = tokio::join!(
        source.list_constraints(&request.source.schema, &request.source.table),
        async {
            if request.include_indexes {
                Some(
                    source
                        .list_indexes(&request.source.schema, &request.source.table)
                        .await,
                )
            } else {
                None
            }
        }
    );
    let constraints = constraints_res.unwrap_or_default();
    let primary_key = primary_key_from(&constraints, columns);
    let mut warnings = Vec::new();
    let (order_by, total_order) = copy_order(&primary_key, columns, &constraints);
    if !total_order {
        warnings.push(
            "Quelltabelle hat keinen einspaltigen eindeutigen Schlüssel: Die seitenweise Kopie kann Zeilen auslassen oder doppelt übertragen. Zeilenzahl und Inhalt nach der Kopie prüfen."
                .into(),
        );
    }
    let indexes_source = match indexes_res {
        Some(Ok(indexes)) => indexes
            .into_iter()
            .filter(|index| !index.is_primary)
            .collect(),
        Some(Err(error)) => {
            warnings.push(format!("Indizes nicht übernommen: {error}"));
            Vec::new()
        }
        None => Vec::new(),
    };
    let mut keyed: Vec<String> = if request.include_primary_key {
        primary_key.clone()
    } else {
        Vec::new()
    };
    for index in &indexes_source {
        keyed.extend(index.columns.iter().cloned());
    }
    let (mapped, mut mapping_warnings) = map_columns(request.source.kind, target, columns, &keyed);
    warnings.append(&mut mapping_warnings);
    let pk = if request.include_primary_key {
        primary_key.clone()
    } else {
        Vec::new()
    };
    let mut statements = Vec::new();
    if request.mode == CopyMode::Create {
        statements.push(create_table_sql(
            target,
            &request.target_schema,
            &request.target_table,
            &mapped,
            &pk,
        ));
    }
    let mut indexes = Vec::new();
    if request.mode == CopyMode::Create && target != Dialect::Clickhouse {
        for (number, index) in indexes_source.iter().enumerate() {
            if index.columns.is_empty()
                || index
                    .columns
                    .iter()
                    .any(|column| !columns.iter().any(|c| &c.name == column))
            {
                warnings.push(format!(
                    "Index {} wird übersprungen (Ausdrucksindex oder unbekannte Spalten).",
                    index.name
                ));
                continue;
            }
            indexes.push(create_index_sql(
                target,
                &request.target_schema,
                &request.target_table,
                &index_name(target, &request.target_table, number + 1),
                index.is_unique,
                &index.columns,
            ));
        }
    }
    Ok(Planned {
        statements,
        indexes,
        warnings,
        order_by,
    })
}

fn target_column(target: &[super::ImportColumnInfo], name: &str) -> Option<String> {
    target
        .iter()
        .find(|column| column.name == name)
        .or_else(|| {
            target
                .iter()
                .find(|column| column.name.eq_ignore_ascii_case(name))
        })
        .map(|column| column.name.clone())
}

fn is_same_table(
    kind: DatabaseKind,
    connection_string: &str,
    database: Option<&str>,
    request: &TableCopyRequest,
) -> bool {
    let source = &request.source;
    source.kind == kind
        && source.connection_string == connection_string
        && source.database.as_deref().filter(|name| !name.is_empty())
            == database.filter(|name| !name.is_empty())
        && source.schema.eq_ignore_ascii_case(&request.target_schema)
        && source
            .table
            .eq_ignore_ascii_case(request.target_table.trim())
}

pub async fn copy_table(
    kind: DatabaseKind,
    connection_string: &str,
    database: Option<&str>,
    pool: PoolState,
    request: &TableCopyRequest,
) -> Result<TableCopyOutcome, String> {
    let target = Dialect::from_kind(kind)
        .ok_or("Tabellenkopie in diesen Datenbanktyp wird nicht unterstützt.")?;
    if request.target_table.trim().is_empty() {
        return Err("Zieltabelle fehlt.".into());
    }
    if is_same_table(kind, connection_string, database, request) {
        return Err("Quelle und Ziel sind identisch.".into());
    }
    let source = super::create_adapter_from_string(
        request.source.kind,
        &request.source.connection_string,
        request.source.database.as_deref(),
        pool.clone(),
    )?;
    let columns = source
        .list_table_columns_detailed(&request.source.schema, &request.source.table)
        .await?
        .into_iter()
        .filter(|column| column.name != "__ctid__")
        .collect::<Vec<_>>();
    if columns.is_empty() {
        return Err("Quelltabelle hat keine Spalten.".into());
    }
    let planned = plan_ddl(request, source.as_ref(), target, &columns).await?;
    let mut outcome = TableCopyOutcome {
        statements: planned
            .statements
            .iter()
            .chain(&planned.indexes)
            .cloned()
            .collect(),
        warnings: planned.warnings.clone(),
        ..Default::default()
    };
    if request.dry_run {
        return Ok(outcome);
    }
    let target_adapter =
        super::create_adapter_from_string(kind, connection_string, database, pool.clone())?;
    if kind == DatabaseKind::Postgres
        && super::connection::connection_string_is_read_only(connection_string)
    {
        return Err("Lesemodus: Die Zielverbindung ist schreibgeschützt.".into());
    }
    for statement in &planned.statements {
        target_adapter.execute_query(statement).await?;
        outcome.created = true;
    }
    let result = copy_rows(
        request,
        source.as_ref(),
        target_adapter.as_ref(),
        target,
        &columns,
        planned.order_by.as_deref(),
        kind,
        connection_string,
        database,
        pool,
        &mut outcome,
    )
    .await;
    if let Err(error) = result {
        outcome.error = Some(error);
    }
    if outcome.error.is_some() {
        if outcome.created {
            match target_adapter
                .drop_table(&request.target_schema, &request.target_table)
                .await
            {
                Ok(()) => outcome.created = false,
                Err(error) => outcome
                    .warnings
                    .push(format!("Angelegte Zieltabelle nicht entfernt: {error}")),
            }
        }
        outcome.rows = 0;
        return Ok(outcome);
    }
    for statement in &planned.indexes {
        if let Err(error) = target_adapter.execute_query(statement).await {
            outcome
                .warnings
                .push(format!("Index nicht angelegt: {error}"));
        }
    }
    Ok(outcome)
}

async fn clear_target(
    target: Dialect,
    adapter: &dyn DatabaseAdapter,
    session: &mut dyn TxSession,
    schema: &str,
    table: &str,
) -> Result<(), String> {
    let delete = format!("DELETE FROM {}", target.target(schema, table));
    if target.transactional() {
        return session.execute(&delete).await.map(|_| ());
    }
    if let Err(error) = adapter.truncate_table(schema, table).await {
        adapter.execute_query(&delete).await.map_err(|_| error)?;
    }
    Ok(())
}

async fn fetch_copy_page(
    source: &dyn DatabaseAdapter,
    schema: &str,
    table: &str,
    order_by: Option<&str>,
    seek_key: Option<&str>,
    offset: i64,
    last_key_value: Option<i64>,
) -> Result<super::TableData, String> {
    match (seek_key, last_key_value) {
        (Some(key), Some(value)) if offset >= 4096 => {
            let read = super::transaction::TransactionTableRead {
                schema: schema.to_string(),
                table: table.to_string(),
                filter: None,
                limit: COPY_BATCH_ROWS,
                offset,
                order_by: order_by.map(str::to_string),
                order_desc: false,
                is_view: false,
                allow_raw: false,
            };
            let boundary = super::PageBoundary {
                key: key.to_string(),
                value,
                sort_text: None,
            };
            source.fetch_rows_after(&read, &boundary).await
        }
        _ => {
            source
                .fetch_rows(
                    schema,
                    table,
                    None,
                    COPY_BATCH_ROWS,
                    offset,
                    order_by,
                    false,
                    false,
                    false,
                )
                .await
        }
    }
}

async fn write_copy_page(
    writer: &mut BatchWriter,
    rows: Vec<serde_json::Value>,
    pairs: &[(String, String)],
) -> Result<(), import::Failure> {
    for mut row in rows {
        let values = pairs
            .iter()
            .map(|(source_col, _)| match row.get_mut(source_col)?.take() {
                serde_json::Value::String(text) => Some(text),
                other => super::export::value_text(&other),
            })
            .collect();
        writer.push(values).await?;
    }
    Ok(())
}

#[allow(
    clippy::too_many_arguments,
    reason = "source and target adapters, dialect, pool and outcome are borrowed separately from the request"
)]
async fn copy_rows(
    request: &TableCopyRequest,
    source: &dyn DatabaseAdapter,
    target_adapter: &dyn DatabaseAdapter,
    target: Dialect,
    columns: &[DetailedColumnInfo],
    order_by: Option<&str>,
    kind: DatabaseKind,
    connection_string: &str,
    database: Option<&str>,
    pool: PoolState,
    outcome: &mut TableCopyOutcome,
) -> Result<(), String> {
    let target_columns = import::list_import_columns(
        target,
        target_adapter,
        &request.target_schema,
        &request.target_table,
    )
    .await?;
    let mut pairs: Vec<(String, String)> = Vec::new();
    for column in columns {
        match target_column(&target_columns, &column.name) {
            Some(name) => pairs.push((column.name.clone(), name)),
            None => outcome.warnings.push(format!(
                "Spalte {} fehlt in der Zieltabelle und wird ausgelassen.",
                column.name
            )),
        }
    }
    let skipped_generated: Vec<String> = target_columns
        .iter()
        .filter(|column| column.is_generated)
        .map(|column| column.name.clone())
        .collect();
    pairs.retain(|(_, target)| !skipped_generated.contains(target));
    if pairs.is_empty() {
        return Err("Keine gemeinsamen Spalten zwischen Quelle und Ziel.".into());
    }
    let target_names: Vec<String> = pairs.iter().map(|(_, target)| target.clone()).collect();
    let mut plan = import::prepare_plan_with_columns(
        target,
        target_adapter,
        &request.target_schema,
        &request.target_table,
        &target_names,
        None,
        &target_columns,
    )
    .await?;
    let mut session = import::open_session(kind, connection_string, database, pool).await?;
    import::detect_xmax(&mut plan, session.as_mut()).await;
    if request.mode == CopyMode::Truncate {
        if let Err(error) = clear_target(
            target,
            target_adapter,
            session.as_mut(),
            &request.target_schema,
            &request.target_table,
        )
        .await
        {
            let _ = session.rollback().await;
            return Err(error);
        }
    }
    let mut writer = BatchWriter::new(plan, session);
    let pk_columns: Vec<&DetailedColumnInfo> = columns
        .iter()
        .filter(|column| column.is_primary_key)
        .collect();
    let seek_key: Option<&str> = match (pk_columns.as_slice(), order_by) {
        ([pk], Some(order)) if pk.name == order => {
            let lower = pk.data_type.to_ascii_lowercase();
            matches!(
                lower.as_str(),
                "integer" | "bigint" | "smallint" | "int" | "int2" | "int4" | "int8"
            )
            .then_some(pk.name.as_str())
        }
        _ => None,
    };
    let pipeline = !(matches!(kind, DatabaseKind::Sqlite | DatabaseKind::Duckdb)
        && request.source.connection_string == connection_string);
    let mut offset = 0i64;
    let mut last_key_value: Option<i64> = None;
    let mut next_page = if super::execution::cancellation_token().is_cancelled() {
        let _ = writer.abort().await;
        return Err("Kopie vom Benutzer abgebrochen.".into());
    } else {
        Some(
            fetch_copy_page(
                source,
                &request.source.schema,
                &request.source.table,
                order_by,
                seek_key,
                offset,
                last_key_value,
            )
            .await,
        )
    };
    while let Some(page_result) = next_page.take() {
        if super::execution::cancellation_token().is_cancelled() {
            let _ = writer.abort().await;
            return Err("Kopie vom Benutzer abgebrochen.".into());
        }
        let page = match page_result {
            Ok(page) => page,
            Err(error) => {
                let _ = writer.abort().await;
                return Err(format!("Quelle lesen: {error}"));
            }
        };
        let fetched = page.rows.len() as i64;
        if let (Some(key), Some(last_row)) = (seek_key, page.rows.last()) {
            last_key_value = last_row.get(key).and_then(|v| {
                v.as_i64()
                    .or_else(|| v.as_str().and_then(|s| s.parse::<i64>().ok()))
            });
        }
        offset += fetched;
        let has_more = fetched >= COPY_BATCH_ROWS;
        if pipeline && has_more {
            let (write_res, prefetched) = tokio::join!(
                write_copy_page(&mut writer, page.rows, &pairs),
                fetch_copy_page(
                    source,
                    &request.source.schema,
                    &request.source.table,
                    order_by,
                    seek_key,
                    offset,
                    last_key_value,
                )
            );
            if let Err(failure) = write_res {
                let message = failure.message.clone();
                let result = import::finish_failure(writer, failure, &target_names).await;
                return Err(result.error.unwrap_or(message));
            }
            next_page = Some(prefetched);
        } else {
            if let Err(failure) = write_copy_page(&mut writer, page.rows, &pairs).await {
                let message = failure.message.clone();
                let result = import::finish_failure(writer, failure, &target_names).await;
                return Err(result.error.unwrap_or(message));
            }
            if has_more {
                if super::execution::cancellation_token().is_cancelled() {
                    let _ = writer.abort().await;
                    return Err("Kopie vom Benutzer abgebrochen.".into());
                }
                next_page = Some(
                    fetch_copy_page(
                        source,
                        &request.source.schema,
                        &request.source.table,
                        order_by,
                        seek_key,
                        offset,
                        last_key_value,
                    )
                    .await,
                );
            }
        }
    }
    match writer.commit().await {
        Ok(counts) => {
            outcome.rows = counts.inserted + counts.updated;
            Ok(())
        }
        Err(failure) => Err(failure.message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn column(name: &str, data_type: &str, length: Option<i32>, pk: bool) -> DetailedColumnInfo {
        DetailedColumnInfo {
            name: name.into(),
            data_type: data_type.into(),
            is_nullable: !pk,
            column_default: None,
            is_primary_key: pk,
            ordinal_position: 1,
            character_maximum_length: length,
            comment: None,
        }
    }

    #[test]
    fn canonical_types_from_each_family() {
        use Canonical::*;
        let pg = DatabaseKind::Postgres;
        assert_eq!(
            canonical(pg, "character varying", Some(40)),
            Varchar(Some(40))
        );
        assert_eq!(canonical(pg, "numeric(12,3)", None), Decimal(Some((12, 3))));
        assert_eq!(canonical(pg, "timestamp with time zone", None), TimestampTz);
        assert_eq!(canonical(pg, "jsonb", None), Json);
        assert_eq!(canonical(pg, "integer[]", None), Text);
        let my = DatabaseKind::Mysql;
        assert_eq!(canonical(my, "tinyint(1)", None), Bool);
        assert_eq!(canonical(my, "int unsigned", None), BigInt);
        assert_eq!(
            canonical(my, "bigint unsigned", None),
            Decimal(Some((20, 0)))
        );
        assert_eq!(canonical(my, "varchar(255)", None), Varchar(Some(255)));
        assert_eq!(canonical(my, "datetime(6)", None), Timestamp);
        let ms = DatabaseKind::Mssql;
        assert_eq!(canonical(ms, "nvarchar(max)", None), Text);
        assert_eq!(canonical(ms, "varbinary(max)", None), Binary);
        assert_eq!(canonical(ms, "uniqueidentifier", None), Uuid);
        assert_eq!(canonical(ms, "float", None), Double);
        let ora = DatabaseKind::Oracle;
        assert_eq!(canonical(ora, "DATE", None), Timestamp);
        assert_eq!(canonical(ora, "NUMBER(10,0)", None), Decimal(Some((10, 0))));
        assert_eq!(canonical(ora, "VARCHAR2(20 CHAR)", None), Varchar(Some(20)));
        assert_eq!(canonical(ora, "NUMBER", None), Decimal(None));
        assert_eq!(canonical(DatabaseKind::Sqlite, "DATE", None), Date);
        assert_eq!(
            canonical(DatabaseKind::Clickhouse, "Nullable(Int64)", None),
            BigInt
        );
    }

    #[test]
    fn rejects_identical_source_and_target() {
        let url = "postgres://u@h/db";
        let request = TableCopyRequest {
            source: CopySource {
                kind: DatabaseKind::Postgres,
                connection_string: url.into(),
                database: None,
                schema: "public".into(),
                table: "orders".into(),
            },
            target_schema: "public".into(),
            target_table: " orders ".into(),
            mode: CopyMode::Truncate,
            include_primary_key: true,
            include_indexes: false,
            dry_run: false,
        };
        assert!(is_same_table(DatabaseKind::Postgres, url, None, &request));
        assert!(!is_same_table(
            DatabaseKind::Postgres,
            url,
            Some("other"),
            &request
        ));
        let renamed = TableCopyRequest {
            target_table: "orders_copy".into(),
            ..request.clone()
        };
        assert!(!is_same_table(DatabaseKind::Postgres, url, None, &renamed));
    }

    #[test]
    fn renders_target_types() {
        use Canonical::*;
        assert_eq!(render(Dialect::Mysql, Text, true), "VARCHAR(255)");
        assert_eq!(
            render(Dialect::Mysql, Varchar(Some(20_000)), false),
            "LONGTEXT"
        );
        assert_eq!(
            render(Dialect::Mssql, Varchar(Some(5000)), false),
            "NVARCHAR(MAX)"
        );
        assert_eq!(render(Dialect::Mssql, Bool, false), "BIT");
        assert_eq!(render(Dialect::Oracle, Bool, false), "NUMBER(1)");
        assert_eq!(render(Dialect::Oracle, Varchar(Some(5000)), false), "CLOB");
        assert_eq!(render(Dialect::Oracle, Text, true), "VARCHAR2(1000 CHAR)");
        assert_eq!(render(Dialect::Postgres, TimestampTz, false), "timestamptz");
        assert_eq!(render(Dialect::Sqlite, BigInt, false), "INTEGER");
        assert_eq!(
            render(Dialect::Mssql, Decimal(Some((50, 2))), false),
            "NVARCHAR(MAX)"
        );
        assert_eq!(render(Dialect::Clickhouse, Date, false), "Date32");
    }

    #[test]
    fn builds_create_table_and_indexes() {
        let columns = vec![
            column("id", "integer", None, true),
            column("name", "text", None, false),
        ];
        let (mapped, _) = map_columns(
            DatabaseKind::Postgres,
            Dialect::Mysql,
            &columns,
            &["id".into(), "name".into()],
        );
        assert_eq!(
            create_table_sql(Dialect::Mysql, "app", "users", &mapped, &["id".into()]),
            "CREATE TABLE `app`.`users` (`id` INT NOT NULL, `name` VARCHAR(255), PRIMARY KEY (`id`))"
        );
        let (mapped, _) = map_columns(DatabaseKind::Mysql, Dialect::Clickhouse, &columns, &[]);
        assert_eq!(
            create_table_sql(Dialect::Clickhouse, "db", "users", &mapped, &["id".into()]),
            "CREATE TABLE `db`.`users` (`id` Int32, `name` Nullable(String)) ENGINE = MergeTree ORDER BY (`id`)"
        );
        assert_eq!(
            create_index_sql(
                Dialect::Postgres,
                "public",
                "users",
                "users_ix1",
                true,
                &["name".into()]
            ),
            "CREATE UNIQUE INDEX \"users_ix1\" ON \"public\".\"users\" (\"name\")"
        );
        assert_eq!(
            create_index_sql(Dialect::Oracle, "APP", "T", "T_IX1", false, &["A".into()]),
            "CREATE INDEX \"APP\".\"T_IX1\" ON \"APP\".\"T\" (\"A\")"
        );
        assert_eq!(index_name(Dialect::Oracle, &"x".repeat(40), 2).len(), 30);
    }

    #[test]
    fn copy_pages_follow_a_total_order_when_one_exists() {
        let unique = |columns: &[&str]| ConstraintInfo {
            name: "u".into(),
            constraint_type: "UNIQUE".into(),
            columns: columns.iter().map(|c| c.to_string()).collect(),
            definition: String::new(),
        };
        let mut code = column("code", "varchar(20)", Some(20), false);
        code.is_nullable = false;
        let columns = vec![
            column("tenant_id", "integer", None, true),
            column("id", "integer", None, true),
            code,
            column("email", "text", None, false),
        ];
        let composite = ["tenant_id".to_string(), "id".to_string()];
        assert_eq!(
            copy_order(&["id".into()], &columns, &[]),
            (Some("id".into()), true)
        );
        assert_eq!(
            copy_order(
                &composite,
                &columns,
                &[unique(&["email"]), unique(&["code"])]
            ),
            (Some("code".into()), true)
        );
        assert_eq!(
            copy_order(&composite, &columns, &[unique(&["email"])]),
            (Some("tenant_id".into()), false)
        );
        assert_eq!(
            copy_order(&[], &columns, &[unique(&["tenant_id", "code"])]),
            (None, false)
        );
        assert_eq!(
            copy_order(&[], &columns, &[unique(&["code"])]),
            (Some("code".into()), true)
        );
    }

    async fn failed_truncate_copy_keeps_target_rows(kind: DatabaseKind, url: &str, schema: &str) {
        let pool = super::super::pool::create_pool_state();
        let adapter = super::super::create_adapter_from_string(kind, url, None, pool.clone())
            .expect("adapter");
        for statement in [
            "DROP TABLE IF EXISTS l8db_copy_src",
            "DROP TABLE IF EXISTS l8db_copy_dst",
            "CREATE TABLE l8db_copy_src (id INT PRIMARY KEY, v INT)",
            "CREATE TABLE l8db_copy_dst (id INT PRIMARY KEY, v INT NOT NULL)",
            "INSERT INTO l8db_copy_src (id, v) VALUES (1, 1), (2, NULL)",
            "INSERT INTO l8db_copy_dst (id, v) VALUES (10, 10), (11, 11)",
        ] {
            adapter.execute_query(statement).await.expect(statement);
        }
        let request = TableCopyRequest {
            source: CopySource {
                kind,
                connection_string: url.into(),
                database: None,
                schema: schema.into(),
                table: "l8db_copy_src".into(),
            },
            target_schema: schema.into(),
            target_table: "l8db_copy_dst".into(),
            mode: CopyMode::Truncate,
            include_primary_key: true,
            include_indexes: false,
            dry_run: false,
        };
        let outcome = copy_table(kind, url, None, pool.clone(), &request)
            .await
            .expect("copy outcome");
        let remaining = adapter
            .count_rows(schema, "l8db_copy_dst", None, false)
            .await
            .expect("count");
        adapter
            .execute_query("UPDATE l8db_copy_src SET v = 2 WHERE id = 2")
            .await
            .expect("update");
        let replaced = copy_table(kind, url, None, pool.clone(), &request)
            .await
            .expect("second copy outcome");
        let replaced_ids = adapter
            .count_rows(schema, "l8db_copy_dst", Some("id IN (1, 2)"), false)
            .await
            .expect("count replaced");
        let replaced_total = adapter
            .count_rows(schema, "l8db_copy_dst", None, false)
            .await
            .expect("count total");
        for statement in [
            "DROP TABLE IF EXISTS l8db_copy_src",
            "DROP TABLE IF EXISTS l8db_copy_dst",
        ] {
            let _ = adapter.execute_query(statement).await;
        }
        assert!(outcome.error.is_some(), "{kind:?}: copy must fail");
        assert_eq!(outcome.rows, 0);
        assert_eq!(remaining, 2, "{kind:?}: target rows must survive");
        assert_eq!(replaced.error, None, "{kind:?}");
        assert_eq!(replaced.rows, 2);
        assert_eq!((replaced_ids, replaced_total), (2, 2), "{kind:?}");
    }

    #[tokio::test]
    #[ignore = "requires L8DB_E2E_CRDB_URL (CockroachDB)"]
    async fn copies_into_cockroach_without_xmax() {
        let Ok(url) = std::env::var("L8DB_E2E_CRDB_URL") else {
            eprintln!("übersprungen: L8DB_E2E_CRDB_URL fehlt");
            return;
        };
        let pool = super::super::pool::create_pool_state();
        let adapter = super::super::create_adapter_from_string(
            DatabaseKind::Postgres,
            &url,
            None,
            pool.clone(),
        )
        .unwrap();
        adapter
            .execute_query(
                "DROP TABLE IF EXISTS l8db_rv2_src, l8db_rv2_dst; \
                 CREATE TABLE l8db_rv2_src (id INT PRIMARY KEY, name TEXT); \
                 INSERT INTO l8db_rv2_src VALUES (1, 'a'), (2, 'b'), (3, NULL)",
            )
            .await
            .unwrap();
        let request = TableCopyRequest {
            source: CopySource {
                kind: DatabaseKind::Postgres,
                connection_string: url.clone(),
                database: None,
                schema: "public".into(),
                table: "l8db_rv2_src".into(),
            },
            target_schema: "public".into(),
            target_table: "l8db_rv2_dst".into(),
            mode: CopyMode::Create,
            include_primary_key: true,
            include_indexes: false,
            dry_run: false,
        };
        let outcome = copy_table(DatabaseKind::Postgres, &url, None, pool, &request).await;
        let copied = adapter
            .execute_query("SELECT count(*) AS n FROM l8db_rv2_dst")
            .await;
        let _ = adapter
            .execute_query("DROP TABLE IF EXISTS l8db_rv2_src, l8db_rv2_dst")
            .await;
        assert_eq!(outcome.unwrap().rows, 3);
        assert_eq!(copied.unwrap().rows[0]["n"], "3");
    }

    #[tokio::test]
    #[ignore]
    async fn postgres_table_ddl_keeps_partitions_collation_and_extras() {
        let url = std::env::var("L8DB_E2E_PG_URL")
            .unwrap_or_else(|_| "postgresql://postgres:testpw@127.0.0.1:15436/testdb".into());
        let pool = super::super::pool::create_pool_state();
        let adapter =
            super::super::create_adapter_from_string(DatabaseKind::Postgres, &url, None, pool)
                .unwrap();
        adapter
            .execute_query(
                "DROP SCHEMA IF EXISTS fixr_ddl CASCADE; CREATE SCHEMA fixr_ddl; \
                 CREATE TABLE fixr_ddl.events (id int, created_at date NOT NULL, code varchar(20) COLLATE \"C\") PARTITION BY RANGE (created_at); \
                 CREATE TABLE fixr_ddl.events_2026 PARTITION OF fixr_ddl.events FOR VALUES FROM ('2026-01-01') TO ('2027-01-01'); \
                 CREATE UNLOGGED TABLE fixr_ddl.cache_t (id int PRIMARY KEY, v text) WITH (fillfactor = 70); \
                 COMMENT ON TABLE fixr_ddl.cache_t IS 'Zwischenspeicher'; \
                 COMMENT ON COLUMN fixr_ddl.cache_t.v IS 'Wert'; \
                 ALTER TABLE fixr_ddl.cache_t ENABLE ROW LEVEL SECURITY; \
                 CREATE POLICY own ON fixr_ddl.cache_t USING (id > 0); \
                 CREATE FUNCTION fixr_ddl.touch() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RETURN NEW; END$$; \
                 CREATE TRIGGER cache_touch BEFORE UPDATE ON fixr_ddl.cache_t FOR EACH ROW EXECUTE FUNCTION fixr_ddl.touch();",
            )
            .await
            .unwrap();
        adapter
            .execute_query(
                "CREATE TABLE fixr_ddl.item (id int GENERATED BY DEFAULT AS IDENTITY (START WITH 10), price int) WITH (fillfactor = 70, autovacuum_enabled = false); \
                 ALTER TABLE fixr_ddl.item ENABLE ROW LEVEL SECURITY; \
                 ALTER TABLE fixr_ddl.item FORCE ROW LEVEL SECURITY; \
                 CREATE POLICY p_pos ON fixr_ddl.item FOR SELECT TO PUBLIC USING (price > 0);",
            )
            .await
            .unwrap();
        let catalog = adapter
            .schema_catalog(
                "fixr_ddl",
                &["table".into(), "policy".into(), "sequence".into()],
            )
            .await;
        let parent = adapter.get_table_ddl("fixr_ddl", "events").await;
        let child = adapter.get_table_ddl("fixr_ddl", "events_2026").await;
        let cache = adapter.get_table_ddl("fixr_ddl", "cache_t").await;
        let _ = adapter.execute_query("DROP SCHEMA fixr_ddl CASCADE").await;
        let (parent, child, cache) = (parent.unwrap(), child.unwrap(), cache.unwrap());
        let catalog = catalog.unwrap();
        let ddl = |kind: &str, name: &str| {
            catalog
                .iter()
                .filter(|o| o.object_type == kind && o.name == name)
                .map(|o| o.ddl.clone())
                .collect::<Vec<_>>()
                .join("\n")
        };
        let item = ddl("table", "item");
        let names: Vec<String> = catalog
            .iter()
            .filter(|o| o.object_type == "table")
            .map(|o| o.name.clone())
            .collect();
        println!("{names:?}\n{item}\n{}", ddl("policy", "p_pos"));
        assert!(item.contains("START WITH 10"), "{item}");
        assert!(
            item.contains("fillfactor=70") && item.contains("autovacuum_enabled=false"),
            "{item}"
        );
        let rls = ddl("policy", "ROW LEVEL SECURITY") + &ddl("policy", "FORCE ROW LEVEL SECURITY");
        assert!(
            rls.contains("ENABLE ROW LEVEL SECURITY") && rls.contains("FORCE ROW LEVEL SECURITY"),
            "{rls}"
        );
        assert!(ddl("policy", "p_pos").contains("CREATE POLICY"));
        assert!(names.contains(&"events".to_string()), "{names:?}");
        println!(
            "{}\n{}",
            ddl("table", "events"),
            ddl("table", "events_2026")
        );
        assert!(ddl("table", "events").contains("PARTITION BY"));
        assert!(ddl("table", "events_2026").contains("PARTITION OF"));
        println!("{parent}\n---\n{child}\n---\n{cache}");
        assert!(
            parent.contains("PARTITION BY RANGE (created_at)"),
            "{parent}"
        );
        assert!(parent.contains("COLLATE pg_catalog.\"C\""), "{parent}");
        assert!(child.contains("PARTITION OF"), "{child}");
        for part in [
            "UNLOGGED",
            "fillfactor=70",
            "COMMENT ON TABLE",
            "COMMENT ON COLUMN",
            "ROW LEVEL SECURITY",
            "CREATE POLICY",
            "CREATE TRIGGER cache_touch",
        ] {
            assert!(cache.contains(part), "{part}:\n{cache}");
        }
    }

    #[tokio::test]
    async fn sqlite_copy_skips_expression_indexes() {
        let dir = tempfile::tempdir().unwrap();
        let url = format!(
            "sqlite://{}?mode=rwc",
            dir.path().join("x.sqlite").display()
        );
        let pool = super::super::pool::create_pool_state();
        let adapter = super::super::create_adapter_from_string(
            DatabaseKind::Sqlite,
            &url,
            None,
            pool.clone(),
        )
        .unwrap();
        for statement in [
            "CREATE TABLE src (id INTEGER PRIMARY KEY, name TEXT, code TEXT)",
            "CREATE INDEX src_lower ON src (lower(name))",
            "CREATE UNIQUE INDEX src_code ON src (code)",
            "INSERT INTO src VALUES (1, 'A', 'a'), (2, 'B', 'b')",
        ] {
            adapter.execute_query(statement).await.unwrap();
        }
        let request = TableCopyRequest {
            source: CopySource {
                kind: DatabaseKind::Sqlite,
                connection_string: url.clone(),
                database: None,
                schema: "main".into(),
                table: "src".into(),
            },
            target_schema: "main".into(),
            target_table: "dst".into(),
            mode: CopyMode::Create,
            include_primary_key: true,
            include_indexes: true,
            dry_run: false,
        };
        let outcome = copy_table(DatabaseKind::Sqlite, &url, None, pool.clone(), &request)
            .await
            .unwrap();
        assert_eq!(outcome.error, None);
        assert_eq!(outcome.rows, 2);
        assert!(
            outcome.warnings.iter().any(|w| w.contains("src_lower")),
            "{:?}",
            outcome.warnings
        );
        let indexes = adapter
            .execute_query(
                "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'dst'",
            )
            .await
            .unwrap()
            .rows;
        assert_eq!(indexes.len(), 1, "{indexes:?}");
        assert!(indexes[0]["sql"].as_str().unwrap().contains("UNIQUE"));
    }

    #[tokio::test]
    async fn sqlite_failed_truncate_copy_keeps_target_rows() {
        let path = std::env::temp_dir().join(format!(
            "l8db-table-copy-truncate-{}.sqlite",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        let url = format!("sqlite://{}?mode=rwc", path.display());
        failed_truncate_copy_keeps_target_rows(DatabaseKind::Sqlite, &url, "main").await;
        let _ = std::fs::remove_file(&path);
    }

    #[tokio::test]
    #[ignore]
    async fn server_failed_truncate_copy_keeps_target_rows() {
        for (kind, var, schema) in [
            (DatabaseKind::Postgres, "L8DB_SMOKE_POSTGRES_URL", "public"),
            (DatabaseKind::Mysql, "L8DB_SMOKE_MYSQL_URL", ""),
            (DatabaseKind::Mssql, "L8DB_SMOKE_MSSQL_URL", "dbo"),
        ] {
            let Ok(url) = std::env::var(var) else {
                continue;
            };
            let schema = if schema.is_empty() {
                url.rsplit('/')
                    .next()
                    .and_then(|tail| tail.split('?').next())
                    .unwrap_or_default()
                    .to_string()
            } else {
                schema.to_string()
            };
            failed_truncate_copy_keeps_target_rows(kind, &url, &schema).await;
        }
    }

    struct Discard;

    #[async_trait::async_trait]
    impl TxSession for Discard {
        async fn execute(&mut self, _sql: &str) -> Result<super::super::QueryResult, String> {
            Err("nicht erwartet".into())
        }
        async fn commit(&mut self) -> Result<(), String> {
            Ok(())
        }
        async fn rollback(&mut self) -> Result<(), String> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn copied_text_cells_are_moved_out_of_the_page() {
        use crate::db::row_path_perf_tests::thread_allocations;
        let rows = COPY_BATCH_ROWS as usize / 2;
        let names: Vec<String> = (0..10).map(|n| format!("c{n}")).collect();
        let pairs: Vec<(String, String)> = names.iter().map(|n| (n.clone(), n.clone())).collect();
        let columns: Vec<super::super::ImportColumnInfo> = names
            .iter()
            .map(|name| super::super::ImportColumnInfo {
                name: name.clone(),
                data_type: "text".into(),
                is_nullable: true,
                has_default: false,
                is_identity: false,
                is_generated: false,
                ordinal_position: 1,
            })
            .collect();
        let page = || -> Vec<serde_json::Value> {
            (0..rows)
                .map(|n| {
                    names
                        .iter()
                        .map(|name| (name.clone(), format!("{name} {n}").into()))
                        .collect::<serde_json::Map<_, _>>()
                        .into()
                })
                .collect()
        };
        let mut allocations = u64::MAX;
        for _ in 0..5 {
            let plan = import::prepare_plan_with_columns(
                Dialect::Sqlite,
                super::super::create_adapter_from_string(
                    DatabaseKind::Sqlite,
                    ":memory:",
                    None,
                    super::super::pool::create_pool_state(),
                )
                .unwrap()
                .as_ref(),
                "main",
                "t",
                &names,
                None,
                &columns,
            )
            .await
            .unwrap();
            let mut writer = BatchWriter::new(plan, Box::new(Discard));
            let page = page();
            let before = thread_allocations();
            write_copy_page(&mut writer, page, &pairs)
                .await
                .ok()
                .unwrap();
            allocations = allocations.min(thread_allocations() - before);
        }
        println!("Kopierseite {rows} x 10: {allocations} Allokationen");
        assert!(allocations < rows as u64 * 13, "{allocations}");
    }
}
