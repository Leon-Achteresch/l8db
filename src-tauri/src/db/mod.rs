mod athena;
mod aws;
pub mod backup;
pub mod backup_tools;
mod bigquery;
mod cassandra;
mod clickhouse;
mod cloud_auth;
pub mod column_metadata;
pub mod commands;
pub(crate) mod connection;
pub(crate) use connection::connection_string_is_read_only;
pub mod constraints;
pub mod csv_check;
pub mod csv_stream;
pub mod data_compare;
pub mod datagen;
mod datagen_data;
pub mod debugger;
pub mod dml_preview;
pub mod driver_repair;
#[cfg(feature = "duckdb")]
mod duckdb;
mod dynamodb;
pub(crate) mod elasticsearch;
pub mod endpoint;
pub(crate) mod exact_number;
pub mod execution;
pub mod export;
pub mod export_formats;
mod filter_expr;
mod http_api;
#[cfg(test)]
pub(crate) mod http_mock;
pub mod import;
pub mod import_source;
pub mod index_metadata;
pub(crate) mod influxdb;
pub mod jdbc;
pub(crate) mod json_stream;
pub mod masking;
pub(crate) mod mongo_shell;
pub(crate) mod mongodb;
mod mssql;
mod mysql;
pub(crate) mod neon_websocket;
#[cfg(feature = "odbc")]
mod odbc;
pub mod s3;
#[cfg(feature = "odbc")]
pub use odbc::configure_system_ini as configure_odbc;
pub(crate) mod oracle;
mod oracle_text_limit;
pub(crate) mod oracle_tns;
pub(crate) mod oracle_warnings;
pub mod pool;
mod postgres;
pub mod principals;
pub(crate) use mysql::strip_int_widths as mysql_type_text;
pub(crate) use postgres::run_simple_query as run_postgres_simple_query;
pub(crate) mod convex;
pub mod postgres_health;
pub mod provider;
pub(crate) mod redis;
pub mod schema_catalog;
pub mod secrets;
pub mod server_output;
pub mod snapshot;
mod snowflake;
pub(crate) mod spacetimedb;
pub mod sql_log;
pub(crate) mod sql_script;
pub(crate) mod sqlite;
mod sqlite_http;
pub mod ssh;
pub mod table_copy;
pub mod table_snapshots;
pub mod transaction;
pub mod transfer;
mod view_ddl;
pub(crate) mod warehouse_auth;

use async_trait::async_trait;
use pool::PoolState;
pub use provider::DatabaseKind;
use serde::{Deserialize, Serialize};

#[derive(
    Debug, Clone, Copy, Serialize, Deserialize, Default, PartialEq, Eq, PartialOrd, Ord, Hash,
)]
#[serde(rename_all = "lowercase")]
pub enum SslMode {
    Disable,
    #[default]
    Prefer,
    Require,
    #[serde(rename = "verify-ca")]
    VerifyCa,
    #[serde(rename = "verify-full")]
    VerifyFull,
}

impl SslMode {
    pub fn as_url_param(&self) -> &'static str {
        match self {
            SslMode::Disable => "disable",
            SslMode::Prefer => "prefer",
            SslMode::Require => "require",
            SslMode::VerifyCa => "verify-ca",
            SslMode::VerifyFull => "verify-full",
        }
    }

    pub fn to_pg(self) -> tokio_postgres::config::SslMode {
        match self {
            SslMode::Disable => tokio_postgres::config::SslMode::Disable,
            SslMode::Prefer => tokio_postgres::config::SslMode::Prefer,
            SslMode::Require => tokio_postgres::config::SslMode::Require,
            SslMode::VerifyCa => tokio_postgres::config::SslMode::Require,
            SslMode::VerifyFull => tokio_postgres::config::SslMode::Require,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct SchemaDataCopy {
    pub rows: u64,
    pub unvalidated: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TableInfo {
    pub schema: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TableData {
    pub columns: Vec<String>,
    pub rows: Vec<serde_json::Value>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageBoundary {
    pub key: String,
    pub value: i64,
    pub sort_text: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RowCount {
    pub count: i64,
    pub exact: bool,
    pub estimate: Option<i64>,
}

impl RowCount {
    pub fn exact(count: i64) -> Self {
        Self {
            count,
            exact: true,
            estimate: None,
        }
    }
}

pub const MAX_ROW_COUNT_CAP: i64 = 10_000_000;

pub(crate) fn capped_count_query(
    kind: DatabaseKind,
    target: &str,
    where_sql: &str,
    cap: i64,
) -> Option<String> {
    let limit = cap.saturating_add(1);
    Some(match kind {
        DatabaseKind::Mysql => format!(
            "SELECT COUNT(*) AS N FROM (SELECT 1 AS X FROM {target}{where_sql} LIMIT {limit}) l8db_capped"
        ),
        DatabaseKind::Mssql => format!(
            "SELECT COUNT_BIG(*) AS N FROM (SELECT TOP ({limit}) 1 AS X FROM {target}{where_sql}) l8db_capped"
        ),
        DatabaseKind::Oracle => format!(
            "SELECT COUNT(*) AS N FROM (SELECT 1 AS X FROM {target}{where_sql}) WHERE ROWNUM <= {limit}"
        ),
        _ => return None,
    })
}

pub(crate) fn row_estimate_query(
    kind: DatabaseKind,
    schema: &str,
    table: &str,
    target: &str,
) -> Option<String> {
    let text = |value: &str| value.replace('\'', "''");
    Some(match kind {
        DatabaseKind::Mysql => format!(
            "SELECT TABLE_ROWS AS N FROM information_schema.TABLES WHERE TABLE_SCHEMA = {} AND TABLE_NAME = {}",
            if schema.is_empty() {
                "DATABASE()".to_string()
            } else {
                mysql::value_lit(schema)
            },
            mysql::value_lit(table)
        ),
        DatabaseKind::Mssql => format!(
            "SELECT SUM(p.rows) AS N FROM sys.partitions p WHERE p.object_id = OBJECT_ID(N'{}') AND p.index_id IN (0, 1)",
            text(target)
        ),
        DatabaseKind::Oracle => format!(
            "SELECT NUM_ROWS AS N FROM ALL_TABLES WHERE OWNER = '{}' AND TABLE_NAME = '{}'",
            text(schema),
            text(table)
        ),
        _ => return None,
    })
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum DuckdbFilePathContext {
    #[cfg(feature = "duckdb")]
    Snapshot {
        file_search_path: Option<String>,
        working_directory: Option<String>,
    },
    #[cfg(feature = "duckdb")]
    NoSession,
    #[cfg(feature = "duckdb")]
    Busy,
    Unknown,
}

#[derive(Debug, Clone, Serialize)]
pub struct DetailedColumnInfo {
    pub name: String,
    pub data_type: String,
    pub is_nullable: bool,
    pub column_default: Option<String>,
    pub is_primary_key: bool,
    pub ordinal_position: i32,
    pub character_maximum_length: Option<i32>,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImportColumnInfo {
    pub name: String,
    pub data_type: String,
    pub is_nullable: bool,
    pub has_default: bool,
    pub is_identity: bool,
    pub is_generated: bool,
    pub ordinal_position: i32,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CsvImportRequest {
    #[serde(default)]
    pub file: Option<csv_stream::CsvFileSource>,
    #[serde(default)]
    pub conflict: Option<CsvConflict>,
    pub schema: String,
    pub table: String,
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Option<String>>>,
    #[serde(default)]
    pub decimal_comma: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CsvConflict {
    pub constraint: String,
    pub update_columns: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CsvImportOutcome {
    pub updated_rows: u64,
    pub skipped_rows: u64,
    pub inserted_rows: u64,
    pub failed_row: Option<u32>,
    pub failed_column: Option<String>,
    pub error: Option<String>,
}

pub const CSV_IMPORT_MAX_ROWS: usize = 10_000;

#[derive(Debug, Clone, Deserialize)]
pub struct AddColumnRequest {
    pub name: String,
    pub data_type: String,
    pub is_nullable: bool,
    pub default_value: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AlterColumnRequest {
    pub old_name: String,
    pub new_name: Option<String>,
    pub data_type: Option<String>,
    pub set_not_null: Option<bool>,
    pub new_default: Option<String>,
    pub drop_default: bool,
    #[serde(default)]
    pub using: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ColumnInfo {
    pub schema: String,
    pub table: String,
    pub name: String,
    pub data_type: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ColumnMatch {
    pub schema: String,
    pub table: String,
    pub column: String,
    pub data_type: String,
    pub object_type: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SourceMatch {
    pub schema: String,
    pub name: String,
    pub oid: String,
    pub identity: String,
    pub object_type: String,
    pub table_schema: Option<String>,
    pub table: Option<String>,
    pub line: i32,
    pub snippet: String,
    pub occurrences: i32,
    pub lines: Vec<SourceLine>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SourceLine {
    pub line: i32,
    pub text: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct SourceSearch {
    pub matches: Vec<SourceMatch>,
    pub limited: bool,
    pub unreadable: usize,
}

impl SourceMatch {
    fn from_text(
        schema: String,
        name: String,
        oid: String,
        identity: String,
        object_type: String,
        source: &str,
        term: &str,
    ) -> Option<Self> {
        let (lines, occurrences) = postgres::source_hits(source, term)?;
        let first = lines.first()?;
        Some(Self {
            schema,
            name,
            oid,
            identity,
            object_type,
            table_schema: None,
            table: None,
            line: first.line,
            snippet: first.text.clone(),
            occurrences,
            lines,
        })
    }
}

impl SourceSearch {
    fn new(matches: Vec<SourceMatch>, full: bool) -> Self {
        Self {
            limited: full
                || matches
                    .iter()
                    .any(|found| found.lines.len() >= postgres::MAX_LINES_PER_OBJECT),
            matches,
            unreadable: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ObjectGrantInfo {
    pub grantee: String,
    pub privilege: String,
    pub grantor: String,
    pub grantable: bool,
    pub column_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DependencyInfo {
    pub owner: String,
    pub name: String,
    pub object_type: String,
    pub status: String,
    pub relation: String,
    pub oid: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SynonymInfo {
    pub owner: String,
    pub name: String,
    pub target_owner: String,
    pub target_name: String,
    pub target_type: String,
    pub db_link: Option<String>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SchedulerJobInfo {
    pub id: String,
    pub owner: String,
    pub name: String,
    pub enabled: bool,
    pub state: String,
    pub schedule: String,
    pub command: String,
    pub last_run: Option<String>,
    pub last_status: Option<String>,
    pub last_error: Option<String>,
    pub next_run: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct QueryColumnSource {
    pub name: String,
    pub data_type: String,
    pub schema: Option<String>,
    pub table: Option<String>,
    pub column: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ForeignKeyInfo {
    pub constraint_name: String,
    pub from_schema: String,
    pub from_table: String,
    pub from_column: String,
    pub to_schema: String,
    pub to_table: String,
    pub to_column: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct QueryResult {
    pub columns: Vec<String>,
    pub rows: Vec<serde_json::Value>,
    pub rows_affected: Option<u64>,
    pub execution_time_ms: u64,
    pub truncated: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BindVariable {
    pub name: String,
    pub data_type: String,
    pub value: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BindValue {
    pub name: String,
    pub value: Option<String>,
    pub cursor: Option<QueryResult>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BoundResult {
    pub result: QueryResult,
    pub binds: Vec<BindValue>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FunctionInfo {
    pub schema: String,
    pub name: String,
    pub identity_args: String,
    pub return_type: String,
    pub language: String,
    pub oid: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PackageMemberInfo {
    pub schema: String,
    pub package: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CompileResult {
    pub status: String,
    pub message: Option<String>,
    pub line: Option<i32>,
    pub position: Option<i32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ObjectTimes {
    pub object_type: String,
    pub created: String,
    pub last_ddl: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct InvalidObjectInfo {
    pub schema: String,
    pub name: String,
    pub object_type: String,
    pub status: String,
    pub oid: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct CompileErrorInfo {
    pub schema: String,
    pub name: String,
    pub object_type: String,
    pub line: Option<i32>,
    pub position: Option<i32>,
    pub message: String,
    pub severity: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct InvalidCompileOutcome {
    pub schema: String,
    pub name: String,
    pub object_type: String,
    pub oid: String,
    pub status: String,
    pub message: Option<String>,
    pub line: Option<i32>,
    pub position: Option<i32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ExtensionInfo {
    pub name: String,
    pub version: Option<String>,
    pub schema: Option<String>,
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProxyUserInfo {
    pub name: String,
    pub category: &'static str,
    pub bypasses_rls: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RoleInfo {
    pub name: String,
    pub oid: String,
    pub superuser: bool,
    pub can_login: bool,
    pub create_db: bool,
    pub create_role: bool,
    pub replication: bool,
    pub bypass_rls: bool,
    pub conn_limit: i32,
    pub valid_until: Option<String>,
    pub member_of: Vec<String>,
    pub members: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateRoleOptions {
    pub name: String,
    pub password: Option<String>,
    pub superuser: bool,
    pub can_login: bool,
    pub create_db: bool,
    pub create_role: bool,
    pub replication: bool,
    pub bypass_rls: bool,
    pub conn_limit: Option<i32>,
    pub valid_until: Option<String>,
    pub member_of: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AlterRoleOptions {
    pub name: String,
    pub password: Option<String>,
    pub superuser: Option<bool>,
    pub can_login: Option<bool>,
    pub create_db: Option<bool>,
    pub create_role: Option<bool>,
    pub replication: Option<bool>,
    pub bypass_rls: Option<bool>,
    pub conn_limit: Option<i32>,
    pub valid_until: Option<String>,
    pub clear_valid_until: bool,
    pub grant_roles: Vec<String>,
    pub revoke_roles: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TablePrivileges {
    pub schema: String,
    pub table: String,
    pub object_type: String,
    pub select: bool,
    pub insert: bool,
    pub update: bool,
    pub delete: bool,
    pub truncate: bool,
    pub references: bool,
    pub trigger: bool,
    pub column_privileges: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SchemaPrivileges {
    pub schema: String,
    pub usage: bool,
    pub create: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RolePrivileges {
    pub schemas: Vec<SchemaPrivileges>,
    pub tables: Vec<TablePrivileges>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PrivilegeChange {
    pub grant: bool,
    pub privilege: String,
    pub object_type: String,
    pub schema: Option<String>,
    pub table: Option<String>,
    pub role_name: String,
}

pub(crate) const TX_ABORTED: &str = "Die Transaktion ist auf dem Server nicht mehr offen (z. B. nach einem Deadlock); nicht bestätigte Änderungen wurden verworfen. Transaktion zurückrollen und die Änderungen erneut ausführen.";

#[async_trait]
pub trait TxSession: Send {
    async fn execute(&mut self, sql: &str) -> Result<QueryResult, String>;
    async fn commit(&mut self) -> Result<(), String>;
    async fn rollback(&mut self) -> Result<(), String>;
    async fn server_output(&mut self) -> Result<Vec<String>, String> {
        Ok(Vec::new())
    }
    fn bulk_binds(&self) -> bool {
        false
    }
    async fn execute_many(
        &mut self,
        sql: &str,
        numeric: &[bool],
        rows: Vec<Vec<Option<String>>>,
    ) -> Result<u64, String> {
        let _ = (sql, numeric, rows);
        Err(unsupported("Array-DML"))
    }
    fn failed_row(&mut self) -> Option<usize> {
        None
    }
    async fn execute_text(&mut self, sql: &str) -> Result<TextRows, String> {
        self.execute(sql).await.map(TextRows::from)
    }
}

#[derive(Debug, Default)]
pub struct TextRows {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Option<String>>>,
    pub truncated: bool,
}

impl From<QueryResult> for TextRows {
    fn from(result: QueryResult) -> Self {
        let QueryResult {
            columns,
            rows,
            truncated,
            ..
        } = result;
        let mut order: Vec<(&str, usize)> = columns
            .iter()
            .enumerate()
            .map(|(index, column)| (column.as_str(), index))
            .collect();
        order.sort_unstable();
        let rows = rows
            .into_iter()
            .map(|row| {
                let mut cells = vec![None; columns.len()];
                if let serde_json::Value::Object(map) = row {
                    let mut next = 0;
                    for (key, value) in map {
                        let slot = match order.get(next) {
                            Some((name, _)) if *name == key => Some(next),
                            _ => order.binary_search_by(|(name, _)| (*name).cmp(&key)).ok(),
                        };
                        if let Some(slot) = slot {
                            cells[order[slot].1] = owned_text(value);
                            next = slot + 1;
                        }
                    }
                }
                cells
            })
            .collect();
        Self {
            columns,
            rows,
            truncated,
        }
    }
}

fn owned_text(value: serde_json::Value) -> Option<String> {
    match value {
        serde_json::Value::Null => None,
        serde_json::Value::String(text) => Some(text),
        other => Some(other.to_string()),
    }
}

pub struct RawQueryResult {
    pub json: String,
    pub row_count: u64,
    pub rows_affected: Option<u64>,
    #[allow(dead_code, reason = "verified by streaming JSON parity tests")]
    pub truncated: bool,
}

impl RawQueryResult {
    pub fn from_query_result(mut result: QueryResult, cap: Option<usize>) -> Result<Self, String> {
        if let Some(cap) = cap {
            result.truncated |= result.rows.len() > cap;
            result.rows.truncate(cap);
        }
        let row_count = result.rows.len() as u64;
        let rows_affected = result.rows_affected;
        let truncated = result.truncated;
        let json = serde_json::to_string(&result).map_err(|e| e.to_string())?;
        Ok(Self {
            json,
            row_count,
            rows_affected,
            truncated,
        })
    }
}

#[async_trait]
pub trait DatabaseAdapter: Send + Sync {
    async fn begin_transaction(&self) -> Result<Box<dyn TxSession>, String> {
        Err(unsupported("Transaktionen"))
    }
    async fn test_connection(&self) -> Result<(), String>;
    async fn list_databases(&self) -> Result<Vec<String>, String>;
    async fn list_schemas(&self) -> Result<Vec<String>, String>;
    async fn list_tables(&self, schema: Option<&str>) -> Result<Vec<TableInfo>, String>;
    async fn list_columns(
        &self,
        schema: Option<&str>,
        table: Option<&str>,
        table_type: Option<&str>,
    ) -> Result<Vec<ColumnInfo>, String>;
    async fn list_catalog_columns(&self, _schemas: &[String]) -> Result<Vec<ColumnInfo>, String> {
        self.list_columns(None, None, None).await
    }
    async fn catalog_fingerprint(&self) -> Result<Option<String>, String> {
        Ok(None)
    }
    async fn fetch_rows(
        &self,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        limit: i64,
        offset: i64,
        order_by: Option<&str>,
        order_desc: bool,
        is_view: bool,
        allow_raw_filter: bool,
    ) -> Result<TableData, String>;
    async fn fetch_rows_after(
        &self,
        r: &transaction::TransactionTableRead,
        _after: &PageBoundary,
    ) -> Result<TableData, String> {
        self.fetch_rows(
            &r.schema,
            &r.table,
            r.filter.as_deref(),
            r.limit,
            r.offset,
            r.order_by.as_deref(),
            r.order_desc,
            r.is_view,
            r.allow_raw,
        )
        .await
    }
    async fn fetch_rows_json(
        &self,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        limit: i64,
        offset: i64,
        order_by: Option<&str>,
        order_desc: bool,
        is_view: bool,
        allow_raw_filter: bool,
    ) -> Result<String, String> {
        let data = self
            .fetch_rows(
                schema,
                table,
                filter,
                limit,
                offset,
                order_by,
                order_desc,
                is_view,
                allow_raw_filter,
            )
            .await?;
        serde_json::to_string(&data).map_err(|e| e.to_string())
    }
    async fn fetch_rows_after_json(
        &self,
        r: &transaction::TransactionTableRead,
        after: &PageBoundary,
    ) -> Result<String, String> {
        let data = self.fetch_rows_after(r, after).await?;
        serde_json::to_string(&data).map_err(|e| e.to_string())
    }
    async fn count_rows(
        &self,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        allow_raw_filter: bool,
    ) -> Result<i64, String>;
    async fn count_rows_capped(
        &self,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        allow_raw_filter: bool,
        cap: i64,
    ) -> Result<RowCount, String> {
        let _ = cap;
        self.count_rows(schema, table, filter, allow_raw_filter)
            .await
            .map(RowCount::exact)
    }
    async fn update_row(
        &self,
        schema: &str,
        table: &str,
        ctid: &str,
        updates: &std::collections::HashMap<String, Option<String>>,
    ) -> Result<(), String> {
        let _ = schema;
        let _ = table;
        let _ = ctid;
        let _ = updates;
        Err(unsupported("Direkte Zeilenänderung"))
    }
    async fn execute_query(&self, sql: &str) -> Result<QueryResult, String>;
    async fn execute_pooled_query(&self, sql: &str) -> Result<QueryResult, String> {
        self.execute_query(sql).await
    }
    async fn execute_query_json(
        &self,
        sql: &str,
        cap: Option<usize>,
    ) -> Result<RawQueryResult, String> {
        let result = match cap {
            Some(cap) => execution::with_row_limit(cap + 1, self.execute_query(sql)).await?,
            None => self.execute_query(sql).await?,
        };
        RawQueryResult::from_query_result(result, cap)
    }
    async fn execute_pooled_query_json(
        &self,
        sql: &str,
        cap: Option<usize>,
    ) -> Result<RawQueryResult, String> {
        let result = match cap {
            Some(cap) => execution::with_row_limit(cap + 1, self.execute_pooled_query(sql)).await?,
            None => self.execute_pooled_query(sql).await?,
        };
        RawQueryResult::from_query_result(result, cap)
    }
    async fn execute_query_with_params(
        &self,
        sql: &str,
        params: &[Option<String>],
    ) -> Result<QueryResult, String> {
        let _ = sql;
        let _ = params;
        Err(unsupported("Bind-Parameter"))
    }
    async fn execute_with_binds(
        &self,
        sql: &str,
        binds: &[BindVariable],
    ) -> Result<BoundResult, String> {
        let _ = (sql, binds);
        Err(unsupported("SQL*Plus-Bindvariablen"))
    }
    async fn list_views(&self, schema: Option<&str>) -> Result<Vec<TableInfo>, String> {
        let _ = schema;
        Err(unsupported("Views"))
    }
    async fn get_view_definition(&self, schema: &str, view: &str) -> Result<String, String> {
        let _ = schema;
        let _ = view;
        Err(unsupported("View-Definitionen"))
    }
    async fn get_table_ddl(&self, schema: &str, table: &str) -> Result<String, String> {
        let _ = schema;
        let _ = table;
        Err(unsupported("Tabellen-Skripte"))
    }
    async fn update_view_definition(
        &self,
        schema: &str,
        view: &str,
        body: &str,
        dry_run: bool,
    ) -> Result<(), String> {
        let _ = schema;
        let _ = view;
        let _ = body;
        let _ = dry_run;
        Err(unsupported("View-Bearbeitung"))
    }
    async fn list_functions(&self, schema: Option<&str>) -> Result<Vec<FunctionInfo>, String> {
        let _ = schema;
        Err(unsupported("Funktionen"))
    }
    async fn list_package_members(
        &self,
        schema: Option<&str>,
    ) -> Result<Vec<PackageMemberInfo>, String> {
        let _ = schema;
        Err(unsupported("Package-Funktionen"))
    }
    async fn get_function_definition(&self, oid: &str) -> Result<String, String> {
        let _ = oid;
        Err(unsupported("Funktionsdefinitionen"))
    }
    async fn list_procedures(&self, schema: Option<&str>) -> Result<Vec<FunctionInfo>, String> {
        let _ = schema;
        Err(unsupported("Prozeduren"))
    }
    async fn compile_object(&self, oid: &str, object_type: &str) -> Result<CompileResult, String> {
        let _ = (oid, object_type);
        Err(unsupported("Objekte kompilieren"))
    }
    async fn list_invalid_objects(
        &self,
        schema: Option<&str>,
    ) -> Result<Vec<InvalidObjectInfo>, String> {
        let _ = schema;
        Err(unsupported("Invalide Objekte"))
    }
    async fn object_times(&self, schema: &str, name: &str) -> Result<Vec<ObjectTimes>, String> {
        let _ = (schema, name);
        Err(unsupported("Objektzeiten"))
    }
    async fn list_debug_compiled(
        &self,
        schema: Option<&str>,
    ) -> Result<Vec<InvalidObjectInfo>, String> {
        let _ = schema;
        Ok(vec![])
    }
    async fn list_compile_errors(
        &self,
        schema: Option<&str>,
    ) -> Result<Vec<CompileErrorInfo>, String> {
        let _ = schema;
        Err(unsupported("Kompilierfehler"))
    }
    async fn compile_invalid_objects(
        &self,
        schema: Option<&str>,
    ) -> Result<Vec<InvalidCompileOutcome>, String> {
        let _ = schema;
        Err(unsupported("Invalide Objekte kompilieren"))
    }
    async fn search_columns(
        &self,
        schema: Option<&str>,
        term: &str,
        limit: i64,
    ) -> Result<Vec<ColumnMatch>, String> {
        let _ = (schema, term, limit);
        Err(unsupported("Spaltensuche"))
    }
    async fn search_source(
        &self,
        schema: Option<&str>,
        term: &str,
        limit: i64,
    ) -> Result<SourceSearch, String> {
        let _ = (schema, term, limit);
        Err(unsupported("Quelltextsuche"))
    }
    async fn list_object_grants(
        &self,
        schema: &str,
        name: &str,
    ) -> Result<Vec<ObjectGrantInfo>, String> {
        let _ = (schema, name);
        Err(unsupported("Objekt-Grants"))
    }
    async fn list_used_by(&self, schema: &str, name: &str) -> Result<Vec<DependencyInfo>, String> {
        let _ = (schema, name);
        Err(unsupported("Verwendungsnachweis"))
    }
    async fn list_synonyms(&self, schema: Option<&str>) -> Result<Vec<SynonymInfo>, String> {
        let _ = schema;
        Err(unsupported("Synonyme"))
    }
    async fn list_scheduler_jobs(&self) -> Result<Vec<SchedulerJobInfo>, String> {
        Err(unsupported("Scheduler-Jobs"))
    }
    async fn set_scheduler_job_enabled(&self, job_id: &str, enabled: bool) -> Result<(), String> {
        let _ = (job_id, enabled);
        Err(unsupported("Scheduler-Jobs"))
    }
    async fn run_scheduler_job(&self, job_id: &str) -> Result<(), String> {
        let _ = job_id;
        Err(unsupported("Scheduler-Jobs"))
    }
    async fn list_extensions(&self) -> Result<Vec<ExtensionInfo>, String> {
        Err(unsupported("Extensions"))
    }
    async fn list_roles(&self) -> Result<Vec<RoleInfo>, String> {
        Err(unsupported("Rollen"))
    }
    async fn list_proxy_users(&self) -> Result<Vec<ProxyUserInfo>, String> {
        Err(unsupported("Proxy-User"))
    }
    async fn list_principals(&self) -> Result<principals::PrincipalList, String> {
        Err(unsupported("Benutzerverwaltung"))
    }
    async fn principal_detail(
        &self,
        kind: &str,
        name: &str,
    ) -> Result<principals::PrincipalDetail, String> {
        let _ = (kind, name);
        Err(unsupported("Benutzerverwaltung"))
    }
    async fn principal_options(&self) -> Result<principals::PrincipalOptions, String> {
        Err(unsupported("Benutzerverwaltung"))
    }
    async fn list_grantable_objects(
        &self,
        owner: &str,
        search: &str,
    ) -> Result<Vec<principals::GrantableObject>, String> {
        let _ = (owner, search);
        Err(unsupported("Benutzerverwaltung"))
    }
    async fn apply_principal_change(
        &self,
        change: &principals::PrincipalChange,
        dry_run: bool,
    ) -> Result<Vec<String>, String> {
        let _ = (change, dry_run);
        Err(unsupported("Benutzerverwaltung"))
    }
    async fn create_role(&self, options: &CreateRoleOptions) -> Result<(), String> {
        let _ = options;
        Err(unsupported("Rollenverwaltung"))
    }
    async fn alter_role(&self, options: &AlterRoleOptions) -> Result<(), String> {
        let _ = options;
        Err(unsupported("Rollenverwaltung"))
    }
    async fn drop_role(&self, name: &str) -> Result<(), String> {
        let _ = name;
        Err(unsupported("Rollenverwaltung"))
    }
    async fn drop_table(&self, schema: &str, table: &str) -> Result<(), String> {
        let _ = schema;
        let _ = table;
        Err(unsupported("DROP TABLE"))
    }
    async fn truncate_table(&self, schema: &str, table: &str) -> Result<(), String> {
        let _ = schema;
        let _ = table;
        Err(unsupported("TRUNCATE"))
    }
    async fn list_table_columns_detailed(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<DetailedColumnInfo>, String> {
        let _ = schema;
        let _ = table;
        Err(unsupported("Spaltendetails"))
    }
    async fn list_table_column_metadata(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<column_metadata::ColumnMetadata>, String> {
        Ok(self
            .list_table_columns_detailed(schema, table)
            .await?
            .into_iter()
            .map(Into::into)
            .collect())
    }
    async fn describe_table_columns(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<column_metadata::TableColumnDetails, String> {
        Ok(column_metadata::TableColumnDetails {
            columns: self.list_table_column_metadata(schema, table).await?,
            unlogged: false,
            clickhouse_engine: None,
        })
    }
    async fn list_import_columns(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<ImportColumnInfo>, String> {
        let _ = schema;
        let _ = table;
        Err(unsupported("CSV-Import"))
    }
    async fn csv_import(&self, request: &CsvImportRequest) -> Result<CsvImportOutcome, String> {
        let _ = request;
        Err(unsupported("CSV-Import"))
    }
    async fn export_table_csv(
        &self,
        request: &export::TableExportRequest,
        progress: &(dyn Fn(i64) + Send + Sync),
    ) -> Result<export::TableExportOutcome, String> {
        let _ = request;
        let _ = progress;
        Err(unsupported("Vollständiger Tabellenexport"))
    }
    async fn add_column(
        &self,
        schema: &str,
        table: &str,
        column: &AddColumnRequest,
    ) -> Result<(), String> {
        let _ = schema;
        let _ = table;
        let _ = column;
        Err(unsupported("Spalten hinzufügen"))
    }
    async fn alter_column(
        &self,
        schema: &str,
        table: &str,
        changes: &AlterColumnRequest,
    ) -> Result<(), String> {
        let _ = schema;
        let _ = table;
        let _ = changes;
        Err(unsupported("Spalten ändern"))
    }
    async fn drop_column(&self, schema: &str, table: &str, column: &str) -> Result<(), String> {
        let _ = schema;
        let _ = table;
        let _ = column;
        Err(unsupported("Spalten löschen"))
    }
    async fn drop_column_cascade(
        &self,
        schema: &str,
        table: &str,
        column: &str,
    ) -> Result<(), String> {
        let _ = schema;
        let _ = table;
        let _ = column;
        Err(unsupported("DROP COLUMN … CASCADE"))
    }
    async fn list_role_privileges(&self, role_name: &str) -> Result<RolePrivileges, String> {
        let _ = role_name;
        Err(unsupported("Berechtigungen"))
    }
    async fn modify_privilege(&self, change: &PrivilegeChange) -> Result<(), String> {
        let _ = change;
        Err(unsupported("Berechtigungen"))
    }
    async fn validate_sql(&self, sql: &str) -> Result<(), String> {
        let _ = sql;
        Err(unsupported(
            "Prüfen ohne Speichern (kein transaktionales DDL)",
        ))
    }
    async fn list_foreign_keys(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<ForeignKeyInfo>, String> {
        let _ = schema;
        let _ = table;
        Err(unsupported("Fremdschlüssel"))
    }
    async fn describe_query_columns(&self, sql: &str) -> Result<Vec<QueryColumnSource>, String> {
        let _ = sql;
        Err(unsupported("Spaltenherkunft"))
    }
    async fn list_schema_columns_detailed(
        &self,
        schema: &str,
    ) -> Result<Vec<(String, DetailedColumnInfo)>, String> {
        let _ = schema;
        Err(unsupported("Spaltendetails je Schema"))
    }
    async fn get_er_schema(&self, schema: Option<&str>) -> Result<ERSchema, String> {
        let listed = self.list_tables(schema).await?;
        let mut batched: std::collections::HashMap<
            String,
            std::collections::HashMap<String, Vec<DetailedColumnInfo>>,
        > = std::collections::HashMap::new();
        for table in &listed {
            if batched.contains_key(&table.schema) {
                continue;
            }
            let mut grouped: std::collections::HashMap<String, Vec<DetailedColumnInfo>> =
                std::collections::HashMap::new();
            match self.list_schema_columns_detailed(&table.schema).await {
                Ok(columns) => {
                    for (name, column) in columns {
                        grouped.entry(name).or_default().push(column);
                    }
                }
                Err(error) => log::debug!("ER-Schema: Spalten je Tabelle laden: {error}"),
            }
            batched.insert(table.schema.clone(), grouped);
        }
        let mut tables = Vec::new();
        let mut foreign_keys = Vec::new();
        for table in listed {
            let cached = batched
                .get_mut(&table.schema)
                .and_then(|grouped| grouped.remove(&table.name));
            let detailed = match cached {
                Some(columns) => columns,
                None => {
                    self.list_table_columns_detailed(&table.schema, &table.name)
                        .await?
                }
            };
            let columns = detailed
                .into_iter()
                .map(|c| ERColumn {
                    name: c.name,
                    data_type: c.data_type,
                    is_primary_key: c.is_primary_key,
                    is_nullable: c.is_nullable,
                })
                .collect();
            if let Ok(fks) = self.list_foreign_keys(&table.schema, &table.name).await {
                foreign_keys.extend(fks);
            }
            tables.push(ERTable {
                schema: table.schema,
                name: table.name,
                columns,
            });
        }
        Ok(ERSchema {
            tables,
            foreign_keys,
        })
    }
    async fn list_triggers(&self, schema: &str, table: &str) -> Result<Vec<TriggerInfo>, String> {
        let _ = schema;
        let _ = table;
        Err(unsupported("Trigger"))
    }
    async fn list_sequences(&self, schema: Option<&str>) -> Result<Vec<SequenceInfo>, String> {
        let _ = schema;
        Err(unsupported("Sequenzen"))
    }
    async fn alter_sequence(
        &self,
        schema: &str,
        name: &str,
        changes: &AlterSequenceRequest,
    ) -> Result<(), String> {
        let _ = schema;
        let _ = name;
        let _ = changes;
        Err(unsupported("Sequenzen"))
    }
    async fn table_comment(&self, schema: &str, table: &str) -> Result<Option<String>, String> {
        let _ = schema;
        let _ = table;
        Ok(None)
    }
    async fn list_indexes(&self, schema: &str, table: &str) -> Result<Vec<IndexInfo>, String> {
        let _ = schema;
        let _ = table;
        Err(unsupported("Indizes"))
    }
    async fn list_index_metadata(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<index_metadata::IndexMetadata>, String> {
        Ok(self
            .list_indexes(schema, table)
            .await?
            .into_iter()
            .map(Into::into)
            .collect())
    }
    async fn list_constraints(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<ConstraintInfo>, String> {
        let _ = schema;
        let _ = table;
        Err(unsupported("Constraints"))
    }
    async fn install_extension(&self, name: &str, schema: Option<&str>) -> Result<(), String> {
        let _ = name;
        let _ = schema;
        Err(unsupported("Extensions"))
    }
    async fn uninstall_extension(&self, name: &str, cascade: bool) -> Result<(), String> {
        let _ = (name, cascade);
        Err(unsupported("Extensions"))
    }
    async fn list_available_extensions(&self) -> Result<Vec<AvailableExtensionInfo>, String> {
        Err(unsupported("Extensions"))
    }
    async fn execute_script(&self, sql: &str) -> Result<Vec<ScriptStatementResult>, String> {
        let mut results = Vec::new();
        for statement in split_statements(sql) {
            let result = self.execute_query(&statement).await;
            let failed = result.is_err();
            results.push(ScriptStatementResult {
                statement: statement.clone(),
                success: result.is_ok(),
                rows_affected: result.as_ref().ok().and_then(|r| r.rows_affected),
                error: result.err(),
            });
            if failed {
                break;
            }
        }
        Ok(results)
    }
    async fn set_server_output(&self, enabled: bool) -> Result<(), String> {
        let _ = enabled;
        Ok(())
    }
    async fn take_server_output(&self) -> Result<Vec<server_output::ServerMessage>, String> {
        Ok(Vec::new())
    }
    async fn create_table(&self, req: &CreateTableRequest) -> Result<(), String> {
        let _ = req;
        Err(unsupported("CREATE TABLE"))
    }
    async fn preview_create_table_ddl(&self, req: &CreateTableRequest) -> Result<String, String> {
        let _ = req;
        Err(unsupported("CREATE TABLE Vorschau"))
    }
    async fn column_value_options(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<constraints::ColumnValueOptions>, String> {
        let _ = schema;
        let _ = table;
        Ok(Vec::new())
    }
    async fn preview_object_ddl(&self, req: &ObjectDdlRequest) -> Result<String, String> {
        let _ = req;
        Err(unsupported("Objekt-DDL-Vorschau"))
    }
    async fn execute_object_ddl(&self, req: &ObjectDdlRequest) -> Result<(), String> {
        let _ = req;
        Err(unsupported("Objektverwaltung"))
    }
    async fn object_audit_info(
        &self,
        schema: &str,
        name: &str,
        object_type: &str,
    ) -> Result<ObjectAuditInfo, String> {
        let _ = schema;
        let _ = name;
        let _ = object_type;
        Err(unsupported("Objekt-Audit"))
    }
    async fn explain_query(&self, sql: &str, analyze: bool) -> Result<serde_json::Value, String> {
        let _ = sql;
        let _ = analyze;
        Err(unsupported("EXPLAIN"))
    }
    async fn list_materialized_views(
        &self,
        schema: Option<&str>,
    ) -> Result<Vec<MatviewInfo>, String> {
        let _ = schema;
        Err(unsupported("Materialized Views"))
    }
    async fn refresh_materialized_view(
        &self,
        schema: &str,
        name: &str,
        concurrently: bool,
    ) -> Result<(), String> {
        let _ = schema;
        let _ = name;
        let _ = concurrently;
        Err(unsupported("Materialized Views"))
    }
    async fn drop_materialized_view(&self, schema: &str, name: &str) -> Result<(), String> {
        let _ = schema;
        let _ = name;
        Err(unsupported("Materialized Views"))
    }
    async fn create_materialized_view(&self, req: &CreateMatviewRequest) -> Result<(), String> {
        let _ = req;
        Err(unsupported("Materialized Views"))
    }
    async fn get_table_rls(&self, schema: &str, table: &str) -> Result<TableRlsInfo, String> {
        let _ = schema;
        let _ = table;
        Err(unsupported("Row Level Security"))
    }
    async fn set_table_rls(
        &self,
        schema: &str,
        table: &str,
        enabled: bool,
        force: bool,
    ) -> Result<(), String> {
        let _ = schema;
        let _ = table;
        let _ = enabled;
        let _ = force;
        Err(unsupported("Row Level Security"))
    }
    async fn create_policy(
        &self,
        schema: &str,
        table: &str,
        policy: &CreatePolicyRequest,
    ) -> Result<(), String> {
        let _ = schema;
        let _ = table;
        let _ = policy;
        Err(unsupported("Row Level Security"))
    }
    async fn drop_policy(&self, schema: &str, table: &str, name: &str) -> Result<(), String> {
        let _ = schema;
        let _ = table;
        let _ = name;
        Err(unsupported("Row Level Security"))
    }
    async fn get_partition_info(&self, schema: &str, table: &str) -> Result<PartitionInfo, String> {
        let _ = schema;
        let _ = table;
        Err(unsupported("Partitionen"))
    }
    async fn detach_partition(
        &self,
        parent_schema: &str,
        parent_table: &str,
        child_schema: &str,
        child_table: &str,
    ) -> Result<(), String> {
        let _ = parent_schema;
        let _ = parent_table;
        let _ = child_schema;
        let _ = child_table;
        Err(unsupported("Partitionen"))
    }
    async fn attach_partition(
        &self,
        parent_schema: &str,
        parent_table: &str,
        child_schema: &str,
        child_table: &str,
        bound: &str,
    ) -> Result<(), String> {
        let _ = parent_schema;
        let _ = parent_table;
        let _ = child_schema;
        let _ = child_table;
        let _ = bound;
        Err(unsupported("Partitionen"))
    }
    async fn list_publications(&self) -> Result<Vec<PublicationInfo>, String> {
        Err(unsupported("Replikation"))
    }
    async fn create_publication(&self, req: &CreatePublicationRequest) -> Result<(), String> {
        let _ = req;
        Err(unsupported("Replikation"))
    }
    async fn drop_publication(&self, name: &str) -> Result<(), String> {
        let _ = name;
        Err(unsupported("Replikation"))
    }
    async fn list_subscriptions(&self) -> Result<Vec<SubscriptionInfo>, String> {
        Err(unsupported("Replikation"))
    }
    async fn create_subscription(&self, req: &CreateSubscriptionRequest) -> Result<(), String> {
        let _ = req;
        Err(unsupported("Replikation"))
    }
    async fn drop_subscription(&self, name: &str) -> Result<(), String> {
        let _ = name;
        Err(unsupported("Replikation"))
    }
    async fn list_sessions(&self) -> Result<Vec<SessionInfo>, String> {
        Err(unsupported("Sitzungen"))
    }
    async fn cancel_session(&self, pid: i32) -> Result<bool, String> {
        let _ = pid;
        Err(unsupported("Sitzungen"))
    }
    async fn terminate_session(&self, pid: i32) -> Result<bool, String> {
        let _ = pid;
        Err(unsupported("Sitzungen"))
    }
    async fn list_locks(&self) -> Result<Vec<LockInfo>, String> {
        Err(unsupported("Sperren"))
    }
    async fn server_info(&self) -> Result<oracle::info::ServerInfo, String> {
        Err(unsupported("Verbindungsinfo"))
    }
    async fn live_metrics(&self, include_details: bool) -> Result<LiveMetrics, String> {
        let _ = include_details;
        Err(unsupported("Live-Monitor"))
    }
    async fn list_enums(&self, schema: Option<&str>) -> Result<Vec<EnumInfo>, String> {
        let _ = schema;
        Err(unsupported("Enums"))
    }
    async fn create_schema(&self, name: &str) -> Result<(), String> {
        let _ = name;
        Err(unsupported("Schema anlegen"))
    }
    async fn drop_schema(&self, name: &str, cascade: bool) -> Result<(), String> {
        let _ = name;
        let _ = cascade;
        Err(unsupported("Schema löschen"))
    }
    async fn get_database_overview(&self) -> Result<DatabaseOverview, String> {
        Err(unsupported("Datenbankübersicht"))
    }
    async fn snapshot_rows(
        &self,
        request: &snapshot::SnapshotRequest,
    ) -> Result<TableData, String> {
        let _ = request;
        Err(unsupported("Datenvergleich"))
    }
    async fn schema_catalog(
        &self,
        schema: &str,
        types: &[String],
    ) -> Result<Vec<schema_catalog::CatalogObject>, String> {
        let _ = (schema, types);
        Err(unsupported("Schema-Vergleich"))
    }
    async fn schema_partition_ddl(
        &self,
        schema: &str,
        tables: &[String],
    ) -> Result<std::collections::BTreeMap<String, String>, String> {
        let _ = (schema, tables);
        Err(unsupported("Partitionierung"))
    }
    async fn list_schema_copy_objects(
        &self,
        source_schema: &str,
        target_schema: &str,
        object_type: &str,
    ) -> Result<Vec<SchemaObjectEntry>, String> {
        let _ = source_schema;
        let _ = target_schema;
        let _ = object_type;
        Err(unsupported("Schema-Kopie"))
    }
    async fn preview_schema_object_copy(
        &self,
        source_schema: &str,
        target_schema: &str,
        object_type: &str,
        name: &str,
    ) -> Result<String, String> {
        let _ = source_schema;
        let _ = target_schema;
        let _ = object_type;
        let _ = name;
        Err(unsupported("Schema-Kopie"))
    }
    async fn preview_schema_object_copy_into(
        &self,
        target: &dyn DatabaseAdapter,
        source_schema: &str,
        target_schema: &str,
        object_type: &str,
        name: &str,
    ) -> Result<String, String> {
        let _ = target;
        self.preview_schema_object_copy(source_schema, target_schema, object_type, name)
            .await
    }
    async fn execute_schema_object_copy(
        &self,
        source_schema: &str,
        target_schema: &str,
        object_type: &str,
        name: &str,
    ) -> Result<String, String> {
        let _ = source_schema;
        let _ = target_schema;
        let _ = object_type;
        let _ = name;
        Err(unsupported("Schema-Kopie"))
    }
    async fn copy_schema_table_data(
        &self,
        source_schema: &str,
        target_schema: &str,
        name: &str,
        limit: i64,
    ) -> Result<SchemaDataCopy, String> {
        let _ = source_schema;
        let _ = target_schema;
        let _ = name;
        let _ = limit;
        Err(unsupported("Schema-Kopie"))
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct SchemaObjectEntry {
    pub name: String,
    pub object_type: String,
    pub status: String,
    pub source_definition: String,
    pub target_definition: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TriggerInfo {
    pub trigger_name: String,
    pub table_schema: String,
    pub table_name: String,
    pub event: String,
    pub timing: String,
    pub orientation: String,
    pub function_schema: String,
    pub function_name: String,
    pub enabled: String,
    pub definition: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct SequenceInfo {
    pub schema: String,
    pub name: String,
    pub data_type: String,
    pub start_value: String,
    pub min_value: String,
    pub max_value: String,
    pub increment_by: String,
    pub cycle: bool,
    pub last_value: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ERColumn {
    pub name: String,
    pub data_type: String,
    pub is_primary_key: bool,
    pub is_nullable: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ERTable {
    pub schema: String,
    pub name: String,
    pub columns: Vec<ERColumn>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ERSchema {
    pub tables: Vec<ERTable>,
    pub foreign_keys: Vec<ForeignKeyInfo>,
}

#[derive(Debug, Clone, Serialize)]
pub struct IndexInfo {
    pub name: String,
    pub is_unique: bool,
    pub is_primary: bool,
    pub columns: Vec<String>,
    pub index_type: String,
    pub definition: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ConstraintInfo {
    pub name: String,
    pub constraint_type: String,
    pub columns: Vec<String>,
    pub definition: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ScriptStatementResult {
    pub statement: String,
    pub success: bool,
    pub rows_affected: Option<u64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ColumnDefinition {
    pub name: String,
    pub data_type: String,
    pub is_nullable: bool,
    pub default_value: Option<String>,
    pub is_primary_key: bool,
    pub is_unique: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct ObjectDdlRequest {
    pub schema: String,
    pub name: String,
    pub object_type: String,
    pub action: String,
    #[serde(default)]
    pub cascade: bool,
    #[serde(default)]
    pub new_name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ObjectDependent {
    pub schema: String,
    pub name: String,
    pub object_type: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ObjectAuditInfo {
    pub schema: String,
    pub name: String,
    pub object_type: String,
    pub owner: Option<String>,
    pub size: Option<String>,
    pub row_estimate: Option<i64>,
    pub created_at: Option<String>,
    pub changed_at: Option<String>,
    pub last_vacuum: Option<String>,
    pub last_autovacuum: Option<String>,
    pub last_analyze: Option<String>,
    pub last_autoanalyze: Option<String>,
    pub dependents: Vec<ObjectDependent>,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct CreateTableRequest {
    pub schema: String,
    pub name: String,
    pub columns: Vec<ColumnDefinition>,
    pub if_not_exists: bool,
    #[serde(default)]
    pub primary_key_name: Option<String>,
    #[serde(default)]
    pub constraints: Vec<constraints::TableConstraint>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AlterSequenceRequest {
    pub increment_by: Option<String>,
    pub min_value: Option<String>,
    pub max_value: Option<String>,
    pub cycle: Option<bool>,
    pub restart_with: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AvailableExtensionInfo {
    pub name: String,
    pub default_version: String,
    pub comment: Option<String>,
    pub installed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct MatviewInfo {
    pub schema: String,
    pub name: String,
    pub is_populated: bool,
    pub definition: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateMatviewRequest {
    pub schema: String,
    pub name: String,
    pub query: String,
    pub with_data: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct PolicyInfo {
    pub name: String,
    pub command: String,
    pub roles: Vec<String>,
    pub using_expr: Option<String>,
    pub check_expr: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TableRlsInfo {
    pub rls_enabled: bool,
    pub force_rls: bool,
    pub policies: Vec<PolicyInfo>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreatePolicyRequest {
    pub name: String,
    pub command: String,
    pub roles: Vec<String>,
    pub using_expr: Option<String>,
    pub check_expr: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PartitionChild {
    pub schema: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct PublicationInfo {
    pub name: String,
    pub owner: String,
    pub all_tables: bool,
    pub insert: bool,
    pub update: bool,
    pub delete: bool,
    pub truncate: bool,
    pub tables: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PublicationTable {
    pub schema: String,
    pub table: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreatePublicationRequest {
    pub name: String,
    pub for_all_tables: bool,
    pub tables: Vec<PublicationTable>,
    pub publish_insert: bool,
    pub publish_update: bool,
    pub publish_delete: bool,
    pub publish_truncate: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SubscriptionInfo {
    pub name: String,
    pub enabled: bool,
    pub connection_string: String,
    pub slot_name: Option<String>,
    pub publications: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateSubscriptionRequest {
    pub name: String,
    pub connection_string: String,
    pub publications: Vec<String>,
    pub slot_name: Option<String>,
    pub enabled: bool,
    pub connect: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IndexProgressUnit {
    Blocks,
    Tuples,
    Lockers,
}

#[derive(Debug, Clone, Serialize)]
pub struct IndexPhaseCounter {
    pub unit: IndexProgressUnit,
    pub done: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct IndexBuildProgress {
    pub phase: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    pub counters: Vec<IndexPhaseCounter>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct SessionInfo {
    pub pid: i32,
    pub user: String,
    pub database: String,
    pub application: String,
    pub client_addr: Option<String>,
    pub state: Option<String>,
    pub query: String,
    pub query_start: Option<String>,
    pub transaction_start: Option<String>,
    pub wait_event: Option<String>,
    pub is_self: bool,
    pub blocked_by: Vec<i32>,
    pub client_port: Option<i32>,
    pub backend_start: Option<String>,
    pub state_change: Option<String>,
    pub backend_xid: Option<String>,
    pub wait_event_type: Option<String>,
    pub backend_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index_progress: Option<IndexBuildProgress>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct ReplicationStat {
    pub name: String,
    pub client_addr: Option<String>,
    pub state: String,
    pub sync_state: Option<String>,
    pub write_lag_ms: Option<f64>,
    pub flush_lag_ms: Option<f64>,
    pub replay_lag_ms: Option<f64>,
    pub lag_bytes: Option<i64>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct TableIoStat {
    pub name: String,
    pub heap_read: i64,
    pub heap_hit: i64,
    pub idx_read: i64,
    pub idx_hit: i64,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct LiveMetrics {
    pub connections: i64,
    pub max_connections: Option<i64>,
    pub active_sessions: i64,
    pub waiting_locks: i64,
    pub database_size_bytes: Option<i64>,
    pub commits: i64,
    pub rollbacks: i64,
    pub queries_read: Option<i64>,
    pub queries_write: Option<i64>,
    pub queries_other: Option<i64>,
    pub rows_read: i64,
    pub rows_written: i64,
    pub blocks_read: i64,
    pub blocks_hit: i64,
    pub temp_bytes: Option<i64>,
    pub deadlocks: Option<i64>,
    pub cpu_busy: Option<i64>,
    pub cpu_total: Option<i64>,
    pub server_version: String,
    pub uptime_seconds: Option<i64>,
    pub timezone: Option<String>,
    pub default_isolation: Option<String>,
    pub in_recovery: bool,
    pub replay_delay_ms: Option<f64>,
    pub replication: Vec<ReplicationStat>,
    pub table_io: Vec<TableIoStat>,
}

pub fn parse_proc_stat_cpu(text: &str) -> Option<(i64, i64)> {
    let line = text.lines().find(|line| line.starts_with("cpu "))?;
    let values: Vec<i64> = line
        .split_whitespace()
        .skip(1)
        .take(8)
        .map(|value| value.parse().ok())
        .collect::<Option<_>>()?;
    if values.len() < 4 {
        return None;
    }
    let total: i64 = values.iter().sum();
    let idle = values[3] + values.get(4).copied().unwrap_or(0);
    Some((total - idle, total))
}

#[derive(Debug, Clone, Serialize)]
pub struct LockInfo {
    pub pid: i32,
    pub lock_type: String,
    pub relation: Option<String>,
    pub mode: String,
    pub granted: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct EnumInfo {
    pub schema: String,
    pub name: String,
    pub values: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SchemaSize {
    pub schema: String,
    pub table_count: i64,
    pub size_bytes: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DatabaseOverview {
    pub database: String,
    pub size_bytes: i64,
    pub size_pretty: String,
    pub schemas: Vec<SchemaSize>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PartitionInfo {
    pub is_partitioned: bool,
    pub strategy: Option<String>,
    pub partition_key: Option<String>,
    pub partitions: Vec<PartitionChild>,
    pub read_only: bool,
}

pub(crate) fn quote_ident(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}

pub(crate) fn partially_applied(error: String, applied: usize, total: usize) -> String {
    if applied == 0 {
        return error;
    }
    format!("{error}\nTeilweise angewendet: {applied} von {total} Änderungen wurden bereits ausgeführt und nicht zurückgenommen.")
}

pub(crate) fn mentions_word(sql: &str, words: &[&str]) -> bool {
    sql.split(|c: char| !c.is_alphanumeric() && c != '_')
        .any(|found| words.iter().any(|word| found.eq_ignore_ascii_case(word)))
}

pub(crate) fn quote_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

pub fn literal_body(kind: DatabaseKind, text: &str) -> String {
    match kind {
        DatabaseKind::Mysql | DatabaseKind::Clickhouse => {
            text.replace('\\', "\\\\").replace('\'', "''")
        }
        DatabaseKind::Snowflake | DatabaseKind::Bigquery => {
            text.replace('\\', "\\\\").replace('\'', "\\'")
        }
        _ => text.replace('\'', "''"),
    }
}

pub fn literal(kind: DatabaseKind, text: &str) -> String {
    match kind {
        DatabaseKind::Mysql => mysql::value_lit(text),
        DatabaseKind::Mssql => mssql::lit(text),
        DatabaseKind::Postgres if text.contains('\\') => {
            format!("E'{}'", text.replace('\\', "\\\\").replace('\'', "''"))
        }
        _ => format!("'{}'", literal_body(kind, text)),
    }
}

fn pg_error_label(code: &str, severity: &str) -> &'static str {
    match code {
        "3D000" => "Datenbank nicht gefunden",
        "42601" => "Syntaxfehler",
        "42501" => "Keine Berechtigung",
        "42P01" => "Tabelle nicht gefunden",
        "42703" => "Spalte nicht gefunden",
        "42883" => "Funktion nicht gefunden",
        "22012" => "Division durch null",
        "23505" => "Eindeutiger Schlüssel verletzt",
        "23503" => "Fremdschlüssel verletzt",
        "23502" => "NOT NULL verletzt",
        "23514" => "CHECK-Bedingung verletzt",
        "428C9" => "Spalte ist GENERATED ALWAYS",
        "25006" => "Verbindung ist schreibgeschützt",
        "40P01" => "Deadlock",
        "53300" => "Zu viele Verbindungen",
        "57014" => "Abgebrochen",
        "57P01" => "Sitzung vom Server beendet",
        _ if code.starts_with("28") => "Anmeldung fehlgeschlagen",
        _ if code.starts_with("22") => "Ungültiger Wert",
        _ if severity == "FATAL" || severity == "PANIC" => "Verbindungsfehler",
        _ => "Datenbankfehler",
    }
}

pub(crate) fn map_pg_err(e: tokio_postgres::Error) -> String {
    if let Some(db_err) = e.as_db_error() {
        let mut msg = format!(
            "{}: {}",
            pg_error_label(db_err.code().code(), db_err.severity()),
            db_err.message()
        );
        if let Some(detail) = db_err.detail() {
            msg.push_str(&format!("\nDetail: {detail}"));
        }
        if let Some(hint) = db_err.hint() {
            msg.push_str(&format!("\nHinweis: {hint}"));
        }
        if let Some(tokio_postgres::error::ErrorPosition::Original(pos)) = db_err.position() {
            msg.push_str(&format!("\nPosition: {pos}"));
        }
        let code = db_err.code();
        if code == &tokio_postgres::error::SqlState::LOCK_NOT_AVAILABLE {
            msg.push_str("\nHinweis: Eine andere Sitzung hält eine Sperre auf dem Objekt. Später erneut versuchen.\nSQLSTATE 55P03");
        } else if code == &tokio_postgres::error::SqlState::QUERY_CANCELED {
            msg.push_str("\nSQLSTATE 57014");
        } else if code == &tokio_postgres::error::SqlState::UNSAFE_NEW_ENUM_VALUE_USAGE {
            msg.push_str("\nSQLSTATE 55P04");
        } else if code == &tokio_postgres::error::SqlState::READ_ONLY_SQL_TRANSACTION {
            msg.push_str("\nSQLSTATE 25006");
        }
        if db_err
            .message()
            .contains("parameter \"role\" cannot be changed")
        {
            return format!("Proxy-Benutzer nicht möglich: Dieser Server (z. B. CockroachDB) erlaubt keinen Rollenwechsel beim Verbinden. proxy_user aus der URL entfernen.\n  {msg}");
        }
        msg
    } else {
        let text = e.to_string();
        let label = if text.contains("error connecting to server") {
            "Server nicht erreichbar"
        } else if text.contains("TLS") {
            "TLS-Verbindung fehlgeschlagen"
        } else if text.contains("invalid configuration") {
            "Ungültige Verbindungsangaben"
        } else {
            "Datenbankfehler"
        };
        let mut msg = format!("{label}: {e}");
        let mut source = std::error::Error::source(&e);
        while let Some(cause) = source {
            let text = cause.to_string();
            if !msg.contains(&text) {
                msg.push_str(&format!(": {text}"));
            }
            source = cause.source();
        }
        msg
    }
}

pub fn unsupported(feature: &str) -> String {
    format!("{feature} wird von diesem Datenbanktyp nicht unterstützt.")
}

pub(crate) fn split_statements(sql: &str) -> Vec<String> {
    sql_script::split(sql)
}

pub(crate) fn row_key(row: &serde_json::Value, pk: &[String]) -> Option<String> {
    let obj = row.as_object()?;
    if pk.is_empty() {
        return None;
    }
    let mut key = serde_json::Map::new();
    for col in pk {
        key.insert(col.clone(), obj.get(col)?.clone());
    }
    Some(serde_json::Value::Object(key).to_string())
}

pub(crate) fn attach_row_keys(rows: &mut [serde_json::Value], pk: &[String]) {
    for row in rows.iter_mut() {
        if let Some(key) = row_key(row, pk) {
            if let Some(obj) = row.as_object_mut() {
                obj.insert("__ctid__".to_string(), serde_json::Value::String(key));
            }
        }
    }
}

pub(crate) fn unique_column_names(columns: Vec<String>) -> Vec<String> {
    let all_unique = if columns.len() <= 32 {
        (1..columns.len()).all(|i| !columns[..i].iter().any(|prev| prev == &columns[i]))
    } else {
        let mut check = std::collections::HashSet::with_capacity(columns.len());
        columns.iter().all(|c| check.insert(c.as_str()))
    };
    if all_unique {
        return columns;
    }
    let mut seen: std::collections::HashSet<String> = columns.iter().cloned().collect();
    let mut used = std::collections::HashSet::with_capacity(columns.len());
    columns
        .into_iter()
        .map(|column| {
            if used.insert(column.clone()) {
                return column;
            }
            let mut suffix = 1;
            while seen.contains(&format!("{column}{suffix}")) {
                suffix += 1;
            }
            let name = format!("{column}{suffix}");
            seen.insert(name.clone());
            used.insert(name.clone());
            name
        })
        .collect()
}

pub(crate) fn rows_to_objects(
    columns: &[String],
    rows: Vec<Vec<serde_json::Value>>,
) -> Vec<serde_json::Value> {
    rows.into_iter()
        .map(|values| {
            let mut object = serde_json::Map::with_capacity(columns.len());
            for (column, value) in columns.iter().zip(values) {
                object.insert(column.clone(), value);
            }
            serde_json::Value::Object(object)
        })
        .collect()
}

pub(crate) async fn timed<T, F>(future: F) -> Result<T, String>
where
    F: std::future::Future<Output = Result<T, String>>,
{
    tokio::time::timeout(execution::query_duration(), future)
        .await
        .map_err(|_| execution::timeout_message())?
}

pub(crate) fn create_table_ddl(
    req: &CreateTableRequest,
    quote: fn(&str) -> String,
    qualify_schema: bool,
    dialect: Option<constraints::ConstraintDialect>,
) -> Result<String, String> {
    let extra = match dialect {
        Some(dialect) => constraints::table_clauses(dialect, req)?,
        None if req.constraints.is_empty() => Vec::new(),
        None => return Err(unsupported("Tabellen-Constraints")),
    };
    Ok(render_create_table(req, quote, qualify_schema, &extra))
}

pub(crate) fn primary_key_clause(
    req: &CreateTableRequest,
    quote: fn(&str) -> String,
) -> Option<String> {
    let pk_cols: Vec<String> = req
        .columns
        .iter()
        .filter(|c| c.is_primary_key)
        .map(|c| quote(&c.name))
        .collect();
    if pk_cols.is_empty() {
        return None;
    }
    let name = req
        .primary_key_name
        .as_deref()
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .map(|n| format!("CONSTRAINT {} ", quote(n)))
        .unwrap_or_default();
    Some(format!("{name}PRIMARY KEY ({})", pk_cols.join(", ")))
}

fn render_create_table(
    req: &CreateTableRequest,
    quote: fn(&str) -> String,
    qualify_schema: bool,
    extra: &[String],
) -> String {
    let mut parts: Vec<String> = Vec::new();
    for col in &req.columns {
        let mut def = format!("{} {}", quote(&col.name), col.data_type);
        if let Some(d) = col.default_value.as_deref().filter(|d| !d.is_empty()) {
            def.push_str(&format!(" DEFAULT {d}"));
        }
        if !col.is_nullable {
            def.push_str(" NOT NULL");
        }
        if col.is_unique && !col.is_primary_key {
            def.push_str(" UNIQUE");
        }
        parts.push(def);
    }
    parts.extend(primary_key_clause(req, quote));
    parts.extend(extra.iter().cloned());
    let target = if qualify_schema && !req.schema.is_empty() {
        format!("{}.{}", quote(&req.schema), quote(&req.name))
    } else {
        quote(&req.name)
    };
    format!(
        "CREATE TABLE {}{} (\n  {}\n)",
        if req.if_not_exists {
            "IF NOT EXISTS "
        } else {
            ""
        },
        target,
        parts.join(",\n  "),
    )
}

fn schema_qualifier_boundary(chars: &[char], idx: usize) -> bool {
    !idx.checked_sub(1)
        .and_then(|prev| chars.get(prev))
        .is_some_and(|&c| c.is_alphanumeric() || c == '_' || c == '"' || c == '.' || c == '$')
}

fn chars_start_with(chars: &[char], idx: usize, pattern: &[char]) -> bool {
    chars.get(idx..idx + pattern.len()) == Some(pattern)
}

fn skip_until(chars: &[char], start: usize, close: &[char]) -> usize {
    let mut i = start;
    while i < chars.len() {
        if chars_start_with(chars, i, close) {
            return i + close.len();
        }
        i += 1;
    }
    chars.len()
}

pub(crate) fn requalify_schema(sql: &str, from_schema: &str, to_schema: &str) -> String {
    requalify_schema_folding(sql, from_schema, to_schema, str::to_string)
}

pub(crate) fn requalify_schema_folding(
    sql: &str,
    from_schema: &str,
    to_schema: &str,
    fold: fn(&str) -> String,
) -> String {
    if from_schema.is_empty() || from_schema == to_schema {
        return sql.to_string();
    }
    let chars: Vec<char> = sql.chars().collect();
    let quoted_from: Vec<char> = format!("\"{from_schema}\".").chars().collect();
    let target = format!("\"{to_schema}\".");
    let word_boundary = |i: usize| {
        !i.checked_sub(1)
            .and_then(|prev| chars.get(prev))
            .is_some_and(|&c| c.is_alphanumeric() || c == '_' || c == '$')
    };
    let ident_char = |c: char| c.is_alphanumeric() || matches!(c, '_' | '$' | '#');
    let mut out = String::with_capacity(sql.len());
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        let next = chars.get(i + 1).copied();
        let end = if ch == '-' && next == Some('-') {
            skip_until(&chars, i, &['\n'])
        } else if ch == '/' && next == Some('*') {
            skip_until(&chars, i + 2, &['*', '/'])
        } else if matches!(ch, 'q' | 'Q')
            && next == Some('\'')
            && (word_boundary(i)
                || (i > 0 && matches!(chars[i - 1], 'n' | 'N') && word_boundary(i - 1)))
        {
            skip_q_quoted(&chars, i)
        } else if matches!(ch, 'e' | 'E') && next == Some('\'') && word_boundary(i) {
            skip_quoted(&chars, i + 1, '\'', true)
        } else if ch == '\'' {
            skip_quoted(&chars, i, '\'', false)
        } else if ch == '"'
            && chars_start_with(&chars, i, &quoted_from)
            && i.checked_sub(1).is_none_or(|prev| chars[prev] != '.')
        {
            out.push_str(&target);
            i += quoted_from.len();
            continue;
        } else if ch == '"' {
            skip_quoted(&chars, i, '"', false)
        } else if (ch.is_alphabetic() || ch == '_') && schema_qualifier_boundary(&chars, i) {
            let ident_end = (i..chars.len())
                .find(|&j| !ident_char(chars[j]))
                .unwrap_or(chars.len());
            let ident: String = chars[i..ident_end].iter().collect();
            if chars.get(ident_end) == Some(&'.') && fold(&ident) == from_schema {
                out.push_str(&target);
                i = ident_end + 1;
                continue;
            }
            i + 1
        } else {
            i + 1
        };
        out.extend(&chars[i..end.max(i + 1).min(chars.len())]);
        i = end.max(i + 1);
    }
    out
}

pub(crate) fn pretty_bytes(bytes: i64) -> String {
    let units = ["B", "kB", "MB", "GB", "TB"];
    let mut value = bytes as f64;
    let mut unit = 0;
    while value >= 1024.0 && unit < units.len() - 1 {
        value /= 1024.0;
        unit += 1;
    }
    if unit == 0 {
        format!("{bytes} B")
    } else {
        format!("{value:.1} {}", units[unit])
    }
}

pub(crate) fn interval_text(months: i32, days: i32, nanos: i64) -> String {
    let mut parts = Vec::new();
    let (years, months) = (months / 12, months % 12);
    for (amount, unit) in [(years, "year"), (months, "month"), (days, "day")] {
        if amount != 0 {
            parts.push(format!(
                "{amount} {unit}{}",
                if amount.abs() == 1 { "" } else { "s" }
            ));
        }
    }
    if nanos != 0 || parts.is_empty() {
        let sign = if nanos < 0 { "-" } else { "" };
        let total = nanos.unsigned_abs();
        let seconds = total / 1_000_000_000;
        let fraction = total % 1_000_000_000;
        let mut clock = format!(
            "{sign}{:02}:{:02}:{:02}",
            seconds / 3600,
            seconds / 60 % 60,
            seconds % 60
        );
        if fraction != 0 {
            clock.push_str(format!(".{fraction:09}").trim_end_matches('0'));
        }
        parts.push(clock);
    }
    parts.join(" ")
}

pub(crate) fn hex_blob(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(2 + bytes.len() * 2);
    out.push_str("\\x");
    const HEX: &[u8; 16] = b"0123456789abcdef";
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub(crate) fn hex_0x(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(2 + bytes.len() * 2);
    out.push_str("0x");
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub(crate) fn hex_blob_body(value: &str) -> Option<&str> {
    let hex = value.strip_prefix("\\x")?;
    (hex.len() % 2 == 0 && hex.bytes().all(|b| b.is_ascii_hexdigit())).then_some(hex)
}

pub(crate) fn is_binary_column_type(data_type: &str) -> bool {
    let lower = data_type.trim().to_ascii_lowercase();
    let base = lower.split('(').next().unwrap_or("").trim();
    if base.starts_with("binary_") || base.contains("char") || base.contains("text") {
        return false;
    }
    base.contains("blob")
        || base.contains("binary")
        || base == "bytea"
        || base == "image"
        || base == "raw"
        || base == "long raw"
        || matches!(
            base,
            "geometry"
                | "geography"
                | "point"
                | "linestring"
                | "polygon"
                | "multipoint"
                | "multilinestring"
                | "multipolygon"
                | "geometrycollection"
                | "geomcollection"
        )
}

pub(crate) fn stable_order_terms(
    order: Option<(&str, bool)>,
    keys: &[String],
    quote: impl Fn(&str) -> String,
) -> Vec<String> {
    let mut terms: Vec<String> = order
        .iter()
        .map(|(column, desc)| format!("{} {}", quote(column), if *desc { "DESC" } else { "ASC" }))
        .collect();
    terms.extend(
        keys.iter()
            .filter(|key| order.is_none_or(|(column, _)| column != key.as_str()))
            .map(|key| quote(key)),
    );
    terms
}

pub(crate) fn where_clause(filter: Option<&str>, allow_raw: bool) -> Result<String, String> {
    where_clause_in(filter, allow_raw, true)
}

pub(crate) fn where_clause_in(
    filter: Option<&str>,
    allow_raw: bool,
    hash_comments: bool,
) -> Result<String, String> {
    match filter.map(str::trim).filter(|f| !f.is_empty()) {
        Some(expression) => {
            if allow_raw {
                let keyword = if filter_order_start(expression) == Some(0) {
                    ""
                } else {
                    " WHERE"
                };
                return Ok(format!("{keyword} {expression}\n"));
            }
            validate_table_filter_in(expression, hash_comments)?;
            Ok(format!(" WHERE ({expression})"))
        }
        None => Ok(String::new()),
    }
}

fn starts_order_by(bytes: &[u8], at: usize) -> bool {
    let word = |b: &u8| b.is_ascii_alphanumeric() || *b == b'_' || *b >= 0x80;
    if at > 0 && word(&bytes[at - 1]) {
        return false;
    }
    let rest = &bytes[at..];
    if rest.len() < 5 || !rest[..5].eq_ignore_ascii_case(b"order") {
        return false;
    }
    let gap = rest[5..]
        .iter()
        .take_while(|b| b.is_ascii_whitespace())
        .count();
    let by = &rest[5 + gap..];
    gap > 0
        && by.len() >= 2
        && by[..2].eq_ignore_ascii_case(b"by")
        && by.get(2).is_none_or(|b| !word(b))
}

pub(crate) fn filter_order_start(sql: &str) -> Option<usize> {
    let bytes = sql.as_bytes();
    let (mut i, mut depth) = (0, 0usize);
    while i < bytes.len() {
        match bytes[i] {
            quote @ (b'\'' | b'"' | b'`') => {
                i += 1;
                while i < bytes.len() && bytes[i] != quote {
                    i += 1;
                }
            }
            b'-' if bytes.get(i + 1) == Some(&b'-') => {
                while i < bytes.len() && bytes[i] != b'\n' {
                    i += 1;
                }
            }
            b'/' if bytes.get(i + 1) == Some(&b'*') => {
                i = sql[i + 2..]
                    .find("*/")
                    .map_or(bytes.len(), |end| i + 3 + end);
            }
            b'(' => depth += 1,
            b')' => depth = depth.saturating_sub(1),
            b'o' | b'O' if depth == 0 && starts_order_by(bytes, i) => return Some(i),
            _ => {}
        }
        i += 1;
    }
    None
}

pub(crate) fn without_filter_order(filter: &str) -> &str {
    filter_order_start(filter).map_or(filter, |at| filter[..at].trim_end())
}

pub(crate) fn order_clause(where_sql: &str, terms: &[String]) -> String {
    if terms.is_empty() {
        return String::new();
    }
    let lead = if filter_order_start(where_sql).is_some() {
        ","
    } else {
        " ORDER BY"
    };
    format!("{lead} {}", terms.join(", "))
}

const URI_COMPONENT: &percent_encoding::AsciiSet = &percent_encoding::NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'!')
    .remove(b'~')
    .remove(b'*')
    .remove(b'\'')
    .remove(b'(')
    .remove(b')');

pub fn set_url_password(url: &mut url::Url, password: &str) -> Result<(), ()> {
    url.set_password(Some(
        &percent_encoding::utf8_percent_encode(password, URI_COMPONENT).to_string(),
    ))
}

pub fn create_adapter_from_string(
    kind: DatabaseKind,
    connection_string: &str,
    database: Option<&str>,
    pool_state: PoolState,
) -> Result<Box<dyn DatabaseAdapter>, String> {
    let database = database.filter(|db| !db.is_empty());
    let key = cloud_auth::pool_key(connection_string, database);
    pool_state.track(connection_string, &key);
    Ok(match kind {
        DatabaseKind::Jdbc => Box::new(jdbc::JdbcAdapter::new(connection_string)?),
        DatabaseKind::Workspace => Box::new(crate::workspaces::WorkspaceAdapter::new(
            connection_string,
            database,
        )?),
        DatabaseKind::Spacetimedb => Box::new(spacetimedb::SpacetimeAdapter::new(
            connection_string,
            database,
        )?),
        DatabaseKind::Convex => Box::new(convex::ConvexAdapter::new(connection_string)?),
        DatabaseKind::Postgres => Box::new(postgres::PostgresAdapter::from_connection_string(
            connection_string,
            database,
            pool_state,
        )?),
        DatabaseKind::Mysql => Box::new(mysql::MysqlAdapter::new(
            connection_string,
            database,
            pool_state,
            key,
        )?),
        DatabaseKind::Sqlite => Box::new(sqlite::SqliteAdapter::new(
            connection_string,
            pool_state,
            key,
        )?),
        DatabaseKind::Mssql => Box::new(mssql::MssqlAdapter::new(
            connection_string,
            database,
            pool_state,
            key,
        )?),
        DatabaseKind::Clickhouse => Box::new(clickhouse::ClickhouseAdapter::new(
            connection_string,
            database,
        )?),
        DatabaseKind::Mongodb => Box::new(mongodb::MongoAdapter::new(
            connection_string,
            database,
            pool_state,
            key,
        )?),
        DatabaseKind::Redis => Box::new(redis::RedisAdapter::new(
            connection_string,
            database,
            pool_state,
            key,
        )?),
        DatabaseKind::Oracle => Box::new(oracle::OracleAdapter::new(
            connection_string,
            pool_state,
            key,
        )?),
        DatabaseKind::Cassandra => Box::new(cassandra::CassandraAdapter::new(
            connection_string,
            database,
            pool_state,
            key,
        )?),
        DatabaseKind::Bigquery => Box::new(bigquery::BigqueryAdapter::new(connection_string)?),
        DatabaseKind::Snowflake => Box::new(snowflake::SnowflakeAdapter::new(
            connection_string,
            database,
        )?),
        #[cfg(feature = "duckdb")]
        DatabaseKind::Duckdb => Box::new(duckdb::DuckdbAdapter::new(
            connection_string,
            pool_state,
            key,
        )?),
        #[cfg(not(feature = "duckdb"))]
        DatabaseKind::Duckdb => return Err(provider::kind_driver_status(kind).detail),
        #[cfg(feature = "odbc")]
        DatabaseKind::Odbc => Box::new(odbc::OdbcAdapter::new(connection_string, pool_state, key)?),
        #[cfg(not(feature = "odbc"))]
        DatabaseKind::Odbc => return Err(provider::kind_driver_status(kind).detail),
        DatabaseKind::Elasticsearch => {
            Box::new(elasticsearch::ElasticAdapter::new(connection_string)?)
        }
        DatabaseKind::Influxdb => {
            Box::new(influxdb::InfluxAdapter::new(connection_string, database)?)
        }
        DatabaseKind::SqliteHttp => Box::new(sqlite_http::SqliteHttpAdapter::new(
            connection_string,
            database,
        )?),
        DatabaseKind::Dynamodb => Box::new(dynamodb::DynamoAdapter::new(
            connection_string,
            database,
            key,
        )?),
        DatabaseKind::S3 => Box::new(s3::S3Adapter::new(connection_string)?),
        DatabaseKind::Athena => Box::new(athena::AthenaAdapter::new(
            connection_string,
            database,
            key,
        )?),
    })
}

pub fn validate_object_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Der neue Name darf nicht leer sein.".to_string());
    }
    if trimmed.len() > 63 {
        return Err(
            "Der neue Name darf höchstens 63 Bytes lang sein (Umlaute zählen doppelt).".to_string(),
        );
    }
    if trimmed.contains('"') {
        return Err("Der neue Name darf keine Anführungszeichen enthalten.".to_string());
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return Err("Der neue Name darf keine Steuerzeichen enthalten.".to_string());
    }
    Ok(trimmed.to_string())
}

fn object_keyword(object_type: &str) -> Result<&'static str, String> {
    match object_type {
        "table" => Ok("TABLE"),
        "view" => Ok("VIEW"),
        "materialized_view" => Ok("MATERIALIZED VIEW"),
        other => Err(format!("Unbekannter Objekttyp: {other}")),
    }
}

pub fn build_object_ddl(req: &ObjectDdlRequest) -> Result<String, String> {
    let keyword = object_keyword(req.object_type.as_str())?;
    let qualified = format!("{}.{}", quote_ident(&req.schema), quote_ident(&req.name));
    match req.action.as_str() {
        "drop" => {
            let suffix = if req.cascade { "CASCADE" } else { "RESTRICT" };
            Ok(format!("DROP {keyword} {qualified} {suffix};"))
        }
        "rename" => {
            let new_name = req
                .new_name
                .as_deref()
                .ok_or_else(|| "Kein neuer Name angegeben.".to_string())?;
            let validated = validate_object_name(new_name)?;
            if validated == req.name {
                return Err("Der neue Name entspricht dem bisherigen Namen.".to_string());
            }
            Ok(format!(
                "ALTER {keyword} {qualified} RENAME TO {};",
                quote_ident(&validated)
            ))
        }
        other => Err(format!("Unbekannte Aktion: {other}")),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn capped_count_queries_stop_after_the_cap_and_estimates_quote_names() {
        use super::{capped_count_query, row_estimate_query, DatabaseKind};
        let mysql = capped_count_query(DatabaseKind::Mysql, "`shop`.`orders`", "", 100).unwrap();
        assert!(mysql.contains("FROM `shop`.`orders` LIMIT 101)"), "{mysql}");
        let mssql =
            capped_count_query(DatabaseKind::Mssql, "[dbo].[big]", " WHERE a > 1", 100).unwrap();
        assert!(
            mssql.contains("SELECT TOP (101) 1 AS X FROM [dbo].[big] WHERE a > 1"),
            "{mssql}"
        );
        let oracle =
            capped_count_query(DatabaseKind::Oracle, "\"L8DB\".\"BIG\"", "", i64::MAX).unwrap();
        assert!(
            oracle.ends_with(&format!("WHERE ROWNUM <= {}", i64::MAX)),
            "{oracle}"
        );
        assert_eq!(capped_count_query(DatabaseKind::Sqlite, "t", "", 1), None);

        let estimate =
            |kind, schema, table, target| row_estimate_query(kind, schema, table, target);
        let mysql = estimate(DatabaseKind::Mysql, "", "o'r\\ders", "`o'r\\ders`").unwrap();
        assert!(mysql.contains("TABLE_SCHEMA = DATABASE()"), "{mysql}");
        assert!(mysql.contains("TABLE_NAME = _utf8mb4 X'"), "{mysql}");
        let mysql = estimate(DatabaseKind::Mysql, "shop", "o'rders", "").unwrap();
        assert!(
            mysql.contains("TABLE_SCHEMA = 'shop' AND TABLE_NAME = 'o''rders'"),
            "{mysql}"
        );
        let mssql = estimate(DatabaseKind::Mssql, "dbo", "o'x", "[dbo].[o'x]").unwrap();
        assert!(mssql.contains("OBJECT_ID(N'[dbo].[o''x]')"), "{mssql}");
        let oracle = estimate(DatabaseKind::Oracle, "L8DB", "BIG", "").unwrap();
        assert!(
            oracle.contains("OWNER = 'L8DB' AND TABLE_NAME = 'BIG'"),
            "{oracle}"
        );
        assert_eq!(estimate(DatabaseKind::Sqlite, "", "t", "t"), None);
    }

    #[test]
    fn parse_proc_stat_cpu_counts_idle_and_iowait_as_free() {
        let text = "cpu  100 5 50 800 20 3 2 0 0 0\ncpu0 50 2 25 400 10 1 1 0 0 0\n";
        assert_eq!(super::parse_proc_stat_cpu(text), Some((160, 980)));
        assert_eq!(super::parse_proc_stat_cpu("intr 1 2 3"), None);
        assert_eq!(super::parse_proc_stat_cpu("cpu  1 x 3 4"), None);
    }

    #[test]
    fn parse_proc_stat_cpu_handles_large_inputs_quickly() {
        let mut text = String::from("cpu  123456 789 34567 9876543 1234 0 567 0 0 0\n");
        for index in 0..256 {
            text.push_str(&format!("cpu{index} 1 2 3 4 5 6 7 8 0 0\n"));
        }
        let started = std::time::Instant::now();
        for _ in 0..10_000 {
            assert!(super::parse_proc_stat_cpu(&text).is_some());
        }
        assert!(started.elapsed() < std::time::Duration::from_millis(500));
    }

    #[test]
    fn unique_column_names_suffixes_duplicates() {
        let names = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(
            super::unique_column_names(names(&["barcode", "id", "barcode", "barcode1", "barcode"])),
            names(&["barcode", "id", "barcode2", "barcode1", "barcode3"])
        );
    }

    use super::{redact_connection_string, split_statements, validate_table_filter};

    use super::{build_object_ddl, hex_blob, validate_object_name, ObjectDdlRequest};

    #[test]
    fn hex_blob_body_and_binary_types() {
        assert_eq!(super::hex_blob_body("\\x00ff"), Some("00ff"));
        assert_eq!(super::hex_blob_body("\\x"), Some(""));
        assert_eq!(super::hex_blob_body("\\x0"), None);
        assert_eq!(super::hex_blob_body("\\xzz"), None);
        assert_eq!(super::hex_blob_body("00ff"), None);
        for t in [
            "BLOB",
            "longblob",
            "varbinary(16)",
            "BINARY(4)",
            "RAW(16)",
            "LONG RAW",
            "image",
            "geometry",
            "POINT",
        ] {
            assert!(super::is_binary_column_type(t), "{t}");
        }
        for t in ["BINARY_DOUBLE", "varchar(10)", "text", "CLOB", "int"] {
            assert!(!super::is_binary_column_type(t), "{t}");
        }
    }

    #[test]
    fn hex_blob_encodes_bytes() {
        assert_eq!(hex_blob(&[]), "\\x");
        assert_eq!(hex_blob(&[0x00, 0x0f, 0xa5, 0xff]), "\\x000fa5ff");
    }

    fn ddl_req(object_type: &str, action: &str) -> ObjectDdlRequest {
        ObjectDdlRequest {
            schema: "public".to_string(),
            name: "kunden".to_string(),
            object_type: object_type.to_string(),
            action: action.to_string(),
            cascade: false,
            new_name: None,
        }
    }

    #[test]
    fn drop_table_defaults_to_restrict() {
        let sql = build_object_ddl(&ddl_req("table", "drop")).unwrap();
        assert_eq!(sql, "DROP TABLE \"public\".\"kunden\" RESTRICT;");
    }

    #[test]
    fn drop_view_with_cascade() {
        let mut req = ddl_req("view", "drop");
        req.cascade = true;
        let sql = build_object_ddl(&req).unwrap();
        assert_eq!(sql, "DROP VIEW \"public\".\"kunden\" CASCADE;");
    }

    #[test]
    fn rename_materialized_view() {
        let mut req = ddl_req("materialized_view", "rename");
        req.new_name = Some("kunden_alt".to_string());
        let sql = build_object_ddl(&req).unwrap();
        assert_eq!(
            sql,
            "ALTER MATERIALIZED VIEW \"public\".\"kunden\" RENAME TO \"kunden_alt\";"
        );
    }

    #[test]
    fn rename_quotes_injection_attempts() {
        let mut req = ddl_req("table", "rename");
        req.new_name = Some("a\"; DROP TABLE x; --".to_string());
        assert!(build_object_ddl(&req).is_err());
    }

    #[test]
    fn rename_rejects_empty_and_same_name() {
        let mut req = ddl_req("table", "rename");
        req.new_name = Some("   ".to_string());
        assert!(build_object_ddl(&req).is_err());
        req.new_name = Some("kunden".to_string());
        assert!(build_object_ddl(&req).is_err());
    }

    #[test]
    fn unknown_action_and_type_rejected() {
        assert!(build_object_ddl(&ddl_req("table", "truncate")).is_err());
        assert!(build_object_ddl(&ddl_req("sequence", "drop")).is_err());
    }

    #[test]
    fn validate_object_name_trims() {
        assert_eq!(validate_object_name("  neu  ").unwrap(), "neu");
        assert!(validate_object_name(&"x".repeat(64)).is_err());
        assert!(validate_object_name(&"ä".repeat(31)).is_ok());
        assert!(validate_object_name(&"ä".repeat(32)).is_err());
    }

    #[test]
    fn requalify_schema_replaces_only_qualifiers() {
        let sql = "SELECT alt.id, x.alt_id FROM alt.kunde JOIN \"alt\".\"adresse\" a ON a.id = alt.kunde.id WHERE alter_wert > 1";
        let out = super::requalify_schema(sql, "alt", "neu");
        assert!(out.contains("\"neu\".kunde"));
        assert!(out.contains("\"neu\".\"adresse\""));
        assert!(out.contains("\"neu\".id"));
        assert!(out.contains("alter_wert > 1"));
        assert!(out.contains("x.alt_id"));
        assert!(!out.contains("alt.kunde"));
        assert_eq!(super::requalify_schema(sql, "alt", "alt"), sql);
        assert_eq!(super::requalify_schema(sql, "", "neu"), sql);
    }

    #[test]
    fn requalify_schema_keeps_literals_and_comments() {
        let sql = "CREATE TABLE \"src\".t (id int DEFAULT nextval('src.seq'::regclass), n text DEFAULT E'it\\'s src.x', c text CHECK (c <> 'src.y''s'))";
        let out = super::requalify_schema(sql, "src", "tgt");
        assert_eq!(
            out,
            "CREATE TABLE \"tgt\".t (id int DEFAULT nextval('src.seq'::regclass), n text DEFAULT E'it\\'s src.x', c text CHECK (c <> 'src.y''s'))"
        );
        let view = "-- don't touch src.a\nSELECT 'src.b', q'[it's src.c]', \"src.d\" /* src.e ' */ FROM src.t JOIN \"src\".u ON TRUE";
        assert_eq!(
            super::requalify_schema(view, "src", "tgt"),
            "-- don't touch src.a\nSELECT 'src.b', q'[it's src.c]', \"src.d\" /* src.e ' */ FROM \"tgt\".t JOIN \"tgt\".u ON TRUE"
        );
        let routine = "CREATE FUNCTION src.f() RETURNS int AS $$ SELECT count(*) FROM src.t WHERE n = 'src.z' $$ LANGUAGE sql";
        assert_eq!(
            super::requalify_schema(routine, "src", "tgt"),
            "CREATE FUNCTION \"tgt\".f() RETURNS int AS $$ SELECT count(*) FROM \"tgt\".t WHERE n = 'src.z' $$ LANGUAGE sql"
        );
        let oracle =
            "CREATE OR REPLACE VIEW \"HR\".\"V\" AS SELECT 'HR.X' AS l, Q'{HR.Y}' AS m FROM HR.EMP";
        assert_eq!(
            super::requalify_schema(oracle, "HR", "DEV"),
            "CREATE OR REPLACE VIEW \"DEV\".\"V\" AS SELECT 'HR.X' AS l, Q'{HR.Y}' AS m FROM \"DEV\".EMP"
        );
        assert_eq!(
            super::requalify_schema("ä src.t", "src", "tgt"),
            "ä \"tgt\".t"
        );
    }

    fn smoke_query(kind: super::DatabaseKind, tables: &[super::TableInfo]) -> String {
        match kind {
            super::DatabaseKind::Redis => "PING".to_string(),
            super::DatabaseKind::Mongodb => "{\"ping\": 1}".to_string(),
            super::DatabaseKind::Cassandra => {
                "SELECT release_version FROM system.local".to_string()
            }
            super::DatabaseKind::Oracle => "SELECT 1 FROM dual".to_string(),
            super::DatabaseKind::Dynamodb => format!(
                "SELECT * FROM {}",
                super::quote_ident(&tables.first().map(|t| t.name.clone()).unwrap_or_default())
            ),
            super::DatabaseKind::Elasticsearch => "GET _cluster/health".to_string(),
            super::DatabaseKind::Influxdb => "SHOW MEASUREMENTS".to_string(),
            super::DatabaseKind::S3 => "SHOW BUCKETS".to_string(),
            _ => "SELECT 1".to_string(),
        }
    }

    #[tokio::test]
    #[ignore]
    async fn smoke_adapters_from_env() {
        let pool = std::sync::Arc::new(super::pool::PoolManager::new());
        for kind in super::DatabaseKind::ALL {
            let var = format!("L8DB_SMOKE_{}_URL", format!("{kind:?}").to_uppercase());
            let Ok(url) = std::env::var(&var) else {
                continue;
            };
            let adapter = super::create_adapter_from_string(kind, &url, None, pool.clone())
                .unwrap_or_else(|e| panic!("{var}: {e}"));
            adapter
                .test_connection()
                .await
                .unwrap_or_else(|e| panic!("{var} connect: {e}"));
            let databases = adapter
                .list_databases()
                .await
                .unwrap_or_else(|e| panic!("{var} databases: {e}"));
            let schemas = adapter
                .list_schemas()
                .await
                .unwrap_or_else(|e| panic!("{var} schemas: {e}"));
            let mut schema = schemas.first().cloned();
            let mut tables = Vec::new();
            for candidate in schemas
                .iter()
                .map(|s| Some(s.clone()))
                .chain([None])
                .take(50)
            {
                tables = adapter
                    .list_tables(candidate.as_deref())
                    .await
                    .unwrap_or_else(|e| panic!("{var} tables: {e}"));
                if !tables.is_empty() {
                    schema = candidate;
                    break;
                }
            }
            let table = tables.first().unwrap_or_else(|| {
                panic!("{var}: kein Schema mit Tabelle gefunden, Zeilen und Zählung ungeprüft")
            });
            {
                let columns = adapter
                    .list_columns(schema.as_deref(), Some(&table.name), None)
                    .await
                    .unwrap_or_else(|e| panic!("{var} columns: {e}"));
                let rows = adapter
                    .fetch_rows(
                        &table.schema,
                        &table.name,
                        None,
                        5,
                        0,
                        None,
                        false,
                        false,
                        false,
                    )
                    .await
                    .unwrap_or_else(|e| panic!("{var} rows: {e}"));
                let count = adapter
                    .count_rows(&table.schema, &table.name, None, false)
                    .await
                    .unwrap_or_else(|e| panic!("{var} count: {e}"));
                eprintln!(
                    "{var}: table {} ({} columns, {} rows shown, {count} total)",
                    table.name,
                    columns.len(),
                    rows.rows.len()
                );
            }
            let result = adapter
                .execute_query(&smoke_query(kind, &tables))
                .await
                .unwrap_or_else(|e| panic!("{var} query: {e}"));
            assert!(
                !result.columns.is_empty() || result.rows_affected.is_some(),
                "{var}: empty result"
            );
            eprintln!(
                "{var}: ok ({} databases, {} schemas, {} tables)",
                databases.len(),
                schemas.len(),
                tables.len()
            );
        }
    }

    #[test]
    fn redacts_password_keeps_user_and_host() {
        assert_eq!(
            redact_connection_string(
                "postgresql://bob:s3cret@db.internal:5432/app?sslmode=require"
            ),
            "postgresql://bob@db.internal:5432/app?sslmode=require"
        );
    }

    #[test]
    fn leaves_passwordless_strings_untouched() {
        assert_eq!(
            redact_connection_string("postgresql://bob@db.internal:5432/app"),
            "postgresql://bob@db.internal:5432/app"
        );
        assert_eq!(redact_connection_string("not-a-url"), "not-a-url");
    }

    #[test]
    fn redacts_keyword_value_passwords() {
        assert_eq!(
            redact_connection_string(
                "host=db.internal port=5432 dbname=app user=bob password=s3cret"
            ),
            "host=db.internal port=5432 dbname=app user=bob password=***"
        );
        assert_eq!(
            redact_connection_string("host=db.internal password='s3 cret' user=bob"),
            "host=db.internal password='***' user=bob"
        );
        assert_eq!(
            redact_connection_string("host=db.internal user=bob"),
            "host=db.internal user=bob"
        );
    }

    #[test]
    fn accepts_builder_generated_filters() {
        for filter in [
            "\"name\" = 'union'",
            "\"age\" > 21 AND \"city\"::text ILIKE '%münchen%'",
            "\"deleted_at\" IS NULL",
            "\"title\" <> 'a''b' AND \"n\" <= -4.5",
        ] {
            assert!(validate_table_filter(filter).is_ok(), "{filter}");
        }
    }

    #[test]
    fn splits_statements_respecting_escaped_quotes() {
        let parts = split_statements("INSERT INTO t VALUES ('O\\'Brien; x'); SELECT 1");
        assert_eq!(
            parts,
            vec!["INSERT INTO t VALUES ('O\\'Brien; x')", "SELECT 1"]
        );
    }

    #[test]
    fn splits_statements_respecting_quotes() {
        assert_eq!(
            split_statements("SELECT ';'; INSERT INTO t VALUES (\"a;b\");\n\nDELETE FROM t"),
            vec![
                "SELECT ';'",
                "INSERT INTO t VALUES (\"a;b\")",
                "DELETE FROM t"
            ]
        );
    }

    #[test]
    fn rejects_smuggled_statements() {
        for filter in [
            "1=1; DROP TABLE users",
            "1=1 -- Kommentar",
            "1=1 /* Kommentar */",
            "1=2 UNION SELECT usename FROM pg_shadow",
            "1=1 returning *",
            "x INTO outfile '/tmp/x'",
        ] {
            assert!(validate_table_filter(filter).is_err(), "{filter}");
        }
    }

    #[test]
    fn rejects_filters_hidden_by_dialect_specific_quoting() {
        for filter in [
            "name = 'a\\''; DROP TABLE t; SELECT '1'",
            "name = E'\\'' UNION SELECT usename FROM pg_shadow WHERE '' = ''",
            "name = \"a\\\"\" UNION SELECT 1 FROM dual WHERE \"\" = \"\"",
            "$q$'$q$ UNION SELECT usename FROM pg_shadow $q$'$q$",
            "$$'$$ UNION SELECT 1 $$'$$",
            "1=1 #",
            "1=1 # '\n; DROP TABLE t; SELECT '",
            "`a'` = 1 UNION SELECT 1 -- '",
            "[a'] = 1; DROP TABLE t --'",
            "x = q'[it']' UNION SELECT 1 FROM dual --'",
            "x = Nq'{it'}' UNION SELECT 1 FROM dual --'",
        ] {
            assert!(validate_table_filter(filter).is_err(), "{filter}");
        }
    }

    #[test]
    fn rejects_statements_chained_without_separator() {
        for filter in [
            "1=1 DELETE FROM dbo.victim",
            "1=1\nDELETE FROM victim",
            "1=1\tdElEtE\tvictim",
            "1=1 UPDATE t SET a = 1",
            "1=1 DROP TABLE t",
            "1=1 TRUNCATE TABLE t",
            "1=1 EXEC sp_who",
            "1=1 EXECUTE('x')",
            "1=1 WAITFOR DELAY '0:0:5'",
            "1=1 MERGE t USING s ON 1=1 WHEN MATCHED THEN DELETE",
            "1=1 DECLARE @x int",
            "1=1 CREATE TABLE x (a int)",
            "1=1 GRANT ALL ON t TO public",
            "1=1) DELETE FROM t WHERE (1=1",
            "(1=1",
            "1=1)",
            "a = ')' ) delete from t where ('",
        ] {
            assert!(validate_table_filter(filter).is_err(), "{filter}");
        }
    }

    #[test]
    fn wraps_validated_filters_in_parentheses() {
        assert_eq!(
            super::where_clause(Some(" \"a\" = 1 "), false).unwrap(),
            " WHERE (\"a\" = 1)"
        );
        assert_eq!(
            super::where_clause(Some("a = 1 ORDER BY b"), true).unwrap(),
            " WHERE a = 1 ORDER BY b\n"
        );
        assert_eq!(
            super::where_clause(Some("a = 1 -- b"), true).unwrap(),
            " WHERE a = 1 -- b\n"
        );
        assert_eq!(super::where_clause(Some("  "), false).unwrap(), "");
    }

    #[test]
    fn filter_order_joins_the_key_order_and_leaves_counts() {
        let filter = "RECEIVER LIKE 'TVB_BC%'\nAND INHALT = 'LSABSCHLUSS'\nORDER BY CTIME desc";
        let where_sql = super::where_clause(Some(filter), true).unwrap();
        let keys = ["t.\"ID\"".to_string()];
        assert_eq!(
            format!("{where_sql}{}", super::order_clause(&where_sql, &keys)),
            format!(" WHERE {filter}\n, t.\"ID\"")
        );
        assert_eq!(super::order_clause(&where_sql, &[]), "");
        assert_eq!(
            super::order_clause(" WHERE a = 1\n", &keys),
            " ORDER BY t.\"ID\""
        );
        assert_eq!(
            super::without_filter_order(filter),
            "RECEIVER LIKE 'TVB_BC%'\nAND INHALT = 'LSABSCHLUSS'"
        );
        assert_eq!(super::without_filter_order("order  BY a"), "");
        assert_eq!(
            super::where_clause(Some("order by a"), true).unwrap(),
            " order by a\n"
        );
        for kept in [
            "a = 'x ORDER BY y'",
            "\"ORDER BY\" = 1",
            "r = (SELECT MAX(r) OVER (ORDER BY c) FROM d)",
            "a = 1 -- ORDER BY b",
            "a = 1 /* ORDER BY b */",
            "reorder by_x = 1",
            "border BY = 1",
            "a = 1 /*",
        ] {
            assert_eq!(super::without_filter_order(kept), kept, "{kept}");
        }
        assert_eq!(
            super::without_filter_order("n = 'it''s' ORDER BY ä"),
            "n = 'it''s'"
        );
        let big = format!("{} ORDER BY a", "a = 'x' AND ".repeat(20_000) + "b = 1");
        let start = std::time::Instant::now();
        assert!(super::without_filter_order(&big).ends_with("b = 1"));
        assert!(start.elapsed() < std::time::Duration::from_millis(50));
    }

    #[test]
    fn accepts_filters_with_statement_words_in_literals_or_identifiers() {
        for filter in [
            "\"status\" = 'delete me (soon'",
            "`update` = 1 AND [delete] = 2",
            "\"created_at\" > '2024-01-01' AND \"updated_by\" IS NULL",
            "(\"a\" = 1 OR \"b\" = 2) AND \"id\" IN (SELECT \"id\" FROM \"other\")",
        ] {
            assert!(validate_table_filter(filter).is_ok(), "{filter}");
        }
    }

    #[test]
    fn page_order_always_ends_with_the_primary_key() {
        let keys = vec!["id".to_string(), "b".to_string()];
        let quote = |c: &str| format!("`{c}`");
        assert_eq!(
            super::stable_order_terms(None, &keys, quote),
            ["`id`", "`b`"]
        );
        assert_eq!(
            super::stable_order_terms(Some(("b", true)), &keys, quote),
            ["`b` DESC", "`id`"]
        );
        assert!(super::stable_order_terms(None, &[], quote).is_empty());
    }

    #[test]
    fn postgres_filters_accept_json_path_operators() {
        let filter = "\"j\" #>> '{b,0}' = '1' AND \"j\" #> '{a}' IS NOT NULL AND (\"j\" #- '{c}') IS NOT NULL";
        assert!(super::validate_table_filter_in(filter, false).is_ok());
        assert!(validate_table_filter(filter).is_err());
        assert!(super::validate_table_filter_in("1=1 #> '{a}'; DROP TABLE t", false).is_err());
        for remote in [
            "EXISTS (SELECT 1 FROM OPENQUERY(srv, 'SELECT 1') AS r)",
            "EXISTS (SELECT 1 FROM openrowset('MSDASQL', 'x', 'SELECT 1') r)",
            "a IN (SELECT a FROM OpenDataSource('SQLNCLI', 'x').db.dbo.t)",
        ] {
            assert!(validate_table_filter(remote).is_err(), "{remote}");
        }
        assert!(validate_table_filter("[openquery] = 1 AND note = 'openrowset'").is_ok());
        assert!(validate_table_filter("[returning] = 2 AND [call] = 1").is_ok());
        assert!(validate_table_filter("returning = 2").is_err());
        assert_eq!(
            super::where_clause_in(Some("\"j\" #>> '{b}' = '1'"), false, false).unwrap(),
            " WHERE (\"j\" #>> '{b}' = '1')"
        );
    }

    #[test]
    fn accepts_dialect_specific_builder_literals() {
        for filter in [
            "\"path\" = E'C:\\\\temp\\\\x'",
            "`path` = CONCAT('C:', CHAR(92 USING utf8mb4), 'x')",
            "`name` = 'it''s; fine'",
            "\"name\" = 'a\\\\''' AND \"n\" = 1",
            "`name` = 'it\\'s'",
            "[name] = N'O''Brien -- not a comment'",
            "\"tags\"[1] = 'x' AND \"a$b\" = 2",
            "\"name\" IN ('a#b', '$q$', 'x;y')",
            "\"freq\" > 2 AND \"q\" = 'q'",
        ] {
            assert!(validate_table_filter(filter).is_ok(), "{filter}");
        }
    }
}

pub fn redact_connection_string(input: &str) -> String {
    if input.contains("://") {
        return redact_url_password(input);
    }
    redact_keyword_password(input)
}

fn redact_url_password(input: &str) -> String {
    let scheme_end = match input.find("://") {
        Some(pos) => pos + 3,
        None => return input.to_string(),
    };
    let rest = &input[scheme_end..];
    let auth_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let at = match rest[..auth_end].rfind('@') {
        Some(pos) => pos,
        None => return input.to_string(),
    };
    let userinfo = &rest[..at];
    let colon = match userinfo.find(':') {
        Some(pos) => pos,
        None => return input.to_string(),
    };
    let mut redacted = String::with_capacity(input.len());
    redacted.push_str(&input[..scheme_end]);
    redacted.push_str(&rest[..colon]);
    redacted.push_str(&rest[at..]);
    redacted
}

fn redact_keyword_password(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut pos = 0;
    while pos < input.len() {
        let remaining = &input[pos..];
        let key_pos = match find_password_key(remaining) {
            Some(p) => p,
            None => break,
        };
        let mut cursor = pos + key_pos + "password".len();
        cursor = skip_spaces(input, cursor);
        if input[cursor..].starts_with('=') {
            cursor += 1;
            cursor = skip_spaces(input, cursor);
            let (end, quoted) = scan_value(input, cursor);
            if &input[cursor..end] == "***" || &input[cursor..end] == "'***'" {
                out.push_str(&input[pos..end]);
                pos = end;
                continue;
            }
            out.push_str(&input[pos..cursor]);
            out.push_str(if quoted { "'***'" } else { "***" });
            pos = end;
            continue;
        }
        out.push_str(&input[pos..cursor]);
        pos = cursor;
    }
    out.push_str(&input[pos..]);
    out
}

fn find_password_key(haystack: &str) -> Option<usize> {
    haystack
        .match_indices("password")
        .find(|(pos, _)| {
            let before = haystack[..*pos]
                .chars()
                .next_back()
                .is_none_or(|c| !(c.is_alphanumeric() || c == '_'));
            let after = haystack[pos + "password".len()..].chars().next();
            before && after.is_none_or(|c| c.is_whitespace() || c == '=')
        })
        .map(|(pos, _)| pos)
}

fn skip_spaces(input: &str, mut cursor: usize) -> usize {
    while input[cursor..].starts_with(|c: char| c.is_whitespace()) {
        cursor += 1;
    }
    cursor
}

fn scan_value(input: &str, cursor: usize) -> (usize, bool) {
    let bytes = input.as_bytes();
    if bytes.get(cursor) == Some(&b'\'') {
        let mut end = cursor + 1;
        while end < bytes.len() {
            if bytes[end] == b'\\' {
                end += 2;
                continue;
            }
            if bytes[end] == b'\'' {
                end += 1;
                break;
            }
            end += 1;
        }
        return (end, true);
    }
    let mut end = cursor;
    while end < bytes.len() && !bytes[end].is_ascii_whitespace() {
        end += 1;
    }
    (end, false)
}

#[derive(Clone, Copy)]
struct FilterLexMode {
    backslash: bool,
    backtick: bool,
    bracket: bool,
    q_quote: bool,
}

fn skip_quoted(chars: &[char], start: usize, close: char, backslash: bool) -> usize {
    let mut i = start + 1;
    while i < chars.len() {
        if backslash && chars[i] == '\\' {
            i += 2;
            continue;
        }
        if chars[i] == close {
            if chars.get(i + 1) == Some(&close) {
                i += 2;
                continue;
            }
            return i + 1;
        }
        i += 1;
    }
    chars.len()
}

fn skip_q_quoted(chars: &[char], start: usize) -> usize {
    let Some(&open) = chars.get(start + 2) else {
        return chars.len();
    };
    let close = match open {
        '[' => ']',
        '(' => ')',
        '{' => '}',
        '<' => '>',
        other => other,
    };
    let mut i = start + 3;
    while i + 1 < chars.len() {
        if chars[i] == close && chars[i + 1] == '\'' {
            return i + 2;
        }
        i += 1;
    }
    chars.len()
}

fn filter_outside_literals(input: &str, mode: FilterLexMode) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        let next = match ch {
            'q' | 'Q' if mode.q_quote && chars.get(i + 1) == Some(&'\'') => {
                Some(skip_q_quoted(&chars, i))
            }
            '\'' | '"' => Some(skip_quoted(&chars, i, ch, mode.backslash)),
            '`' if mode.backtick => Some(skip_quoted(&chars, i, '`', false)),
            '[' if mode.bracket => Some(skip_quoted(&chars, i, ']', false)),
            _ => None,
        };
        match next {
            Some(end) => {
                out.push(' ');
                i = end;
            }
            None => {
                out.push(ch);
                i += 1;
            }
        }
    }
    out
}

const FILTER_STATEMENT_WORDS: [&str; 21] = [
    "insert",
    "update",
    "delete",
    "merge",
    "drop",
    "create",
    "alter",
    "truncate",
    "exec",
    "execute",
    "call",
    "declare",
    "grant",
    "revoke",
    "waitfor",
    "shutdown",
    "dbcc",
    "bulk",
    "openquery",
    "openrowset",
    "opendatasource",
];

fn strip_quoted_identifiers(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(ch) = chars.next() {
        let close = match ch {
            '`' => '`',
            '[' => ']',
            _ => {
                out.push(ch);
                continue;
            }
        };
        out.push(' ');
        for inner in chars.by_ref() {
            if inner == close {
                break;
            }
        }
    }
    out
}

fn parentheses_balanced(text: &str) -> bool {
    let mut depth = 0usize;
    for ch in text.chars() {
        match ch {
            '(' => depth += 1,
            ')' => match depth.checked_sub(1) {
                Some(next) => depth = next,
                None => return false,
            },
            _ => {}
        }
    }
    depth == 0
}

fn contains_dollar_quote(text: &str) -> bool {
    let chars: Vec<char> = text.chars().collect();
    chars.iter().enumerate().any(|(i, &ch)| {
        if ch != '$'
            || i.checked_sub(1)
                .is_some_and(|p| is_word_char(chars[p]) || chars[p] == '$')
        {
            return false;
        }
        let mut j = i + 1;
        if chars.get(j).is_some_and(|c| c.is_alphabetic() || *c == '_') {
            while chars.get(j).is_some_and(|c| is_word_char(*c)) {
                j += 1;
            }
        }
        chars.get(j) == Some(&'$')
    })
}

fn is_word_char(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_'
}

fn contains_word(haystack: &str, word: &str) -> bool {
    haystack.match_indices(word).any(|(pos, _)| {
        let before = haystack[..pos]
            .chars()
            .next_back()
            .is_none_or(|c| !is_word_char(c));
        let after = haystack[pos + word.len()..]
            .chars()
            .next()
            .is_none_or(|c| !is_word_char(c));
        before && after
    })
}

pub fn validate_table_filter(filter: &str) -> Result<(), String> {
    validate_table_filter_in(filter, true)
}

pub fn validate_table_filter_in(filter: &str, hash_comments: bool) -> Result<(), String> {
    let reject = |token: &str| {
        Err(format!(
            "Filter abgelehnt: {token} ist im einfachen Filtermodus nicht erlaubt. Nutze den SQL-Modus für eigene Ausdrücke."
        ))
    };
    for bits in 0..16u8 {
        let mode = FilterLexMode {
            backslash: bits & 1 != 0,
            backtick: bits & 2 != 0,
            bracket: bits & 4 != 0,
            q_quote: bits & 8 != 0,
        };
        let stripped = filter_outside_literals(filter, mode).to_lowercase();
        for token in [";", "--", "/*", "*/", "#"] {
            if stripped.contains(token) && (hash_comments || token != "#") {
                return reject(token);
            }
        }
        if contains_dollar_quote(&stripped) {
            return reject("$$");
        }
        if !parentheses_balanced(&stripped) {
            return reject("eine nicht geschlossene Klammer");
        }
        for word in ["union", "into"] {
            if contains_word(&stripped, word) {
                return reject(word);
            }
        }
        let unquoted = strip_quoted_identifiers(&stripped);
        for word in FILTER_STATEMENT_WORDS.iter().chain(&["returning"]) {
            if contains_word(&unquoted, word) {
                return reject(word);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod master_detail_tests;

#[cfg(test)]
mod clickhouse_browser_tests;

#[cfg(test)]
mod load_perf_tests;

#[cfg(test)]
pub(crate) mod row_path_perf_tests;

#[cfg(test)]
mod live_plan_tests;

#[cfg(test)]
mod oracle_format_tests;

#[cfg(test)]
mod oracle_live_tests;

#[cfg(test)]
pub(crate) mod oracle_browser_tests;

#[cfg(test)]
mod value_viewer_live_tests;

#[cfg(test)]
mod backup_live_tests;

#[cfg(all(test, unix))]
mod import_live_tests;

#[cfg(test)]
mod http_live_tests;
