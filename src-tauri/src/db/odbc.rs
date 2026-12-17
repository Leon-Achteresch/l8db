use std::sync::OnceLock;

use async_trait::async_trait;
use odbc_api::buffers::{Indicator, TextRowSet};
use odbc_api::parameter::VarCharArray;
use odbc_api::{Connection, ConnectionOptions, Cursor, Environment};

use super::pool::PoolState;
use super::{
    create_table_ddl, rows_to_objects, where_clause, ColumnInfo, CreateTableRequest,
    DatabaseAdapter, DetailedColumnInfo, QueryResult, TableData, TableInfo,
};

pub struct OdbcAdapter {
    connection_string: String,
}

pub fn quote(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}

pub fn configure_system_ini() {
    static CONFIGURED: OnceLock<()> = OnceLock::new();
    CONFIGURED.get_or_init(|| {
        if let Some(dir) = system_ini_dir(
            std::env::var_os("ODBCSYSINI").is_some() || std::env::var_os("ODBCINSTINI").is_some(),
            |path| std::path::Path::new(path).exists(),
        ) {
            std::env::set_var("ODBCSYSINI", dir);
        }
        if let Some(path) = user_ini(
            std::env::var_os("ODBCINI").is_some(),
            std::env::var_os("HOME"),
            |path| path.exists(),
        ) {
            std::env::set_var("ODBCINI", path);
        }
    });
}

fn user_ini(
    configured: bool,
    home: Option<std::ffi::OsString>,
    exists: impl Fn(&std::path::Path) -> bool,
) -> Option<std::path::PathBuf> {
    if !cfg!(unix) || configured {
        return None;
    }
    let path = std::path::PathBuf::from(home.filter(|h| !h.is_empty())?).join(".odbc.ini");
    Some(if exists(&path) {
        path
    } else {
        "/dev/null".into()
    })
}

fn system_ini_dir(configured: bool, exists: impl Fn(&str) -> bool) -> Option<&'static str> {
    if !cfg!(target_os = "macos") || configured || exists("/etc/odbcinst.ini") {
        return None;
    }
    ["/opt/homebrew/etc", "/usr/local/etc", "/Library/ODBC"]
        .into_iter()
        .find(|dir| exists(&format!("{dir}/odbcinst.ini")))
}

fn environment() -> Result<&'static Environment, String> {
    static ENV: OnceLock<Result<Environment, String>> = OnceLock::new();
    ENV.get_or_init(|| {
        configure_system_ini();
        // SAFETY: runs once inside OnceLock before the only Environment and any connection exist
        unsafe {
            Environment::set_connection_pooling(odbc_api::sys::AttrConnectionPooling::DriverAware)
                .ok();
        }
        let mut env =
            Environment::new().map_err(|e| format!("ODBC-Treibermanager nicht verfügbar: {e}"))?;
        env.set_connection_pooling_matching(odbc_api::sys::AttrCpMatch::Strict)
            .ok();
        Ok(env)
    })
    .as_ref()
    .map_err(Clone::clone)
}

fn map_err(e: odbc_api::Error) -> String {
    format!("ODBC: {e}")
}

fn escape(value: &str) -> String {
    if value.contains([';', '{', '}', '=']) {
        format!("{{{}}}", value.replace('}', "}}"))
    } else {
        value.to_string()
    }
}

pub fn connection_string_from_url(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if !trimmed.starts_with("odbc://") {
        if trimmed.contains('=') && trimmed.contains(';')
            || trimmed.to_lowercase().starts_with("dsn=")
            || trimmed.to_lowercase().starts_with("driver=")
        {
            return Ok(trimmed.to_string());
        }
        return Err("Eine odbc:// URL oder ein ODBC-Connection-String (Driver=...;Server=...) ist erforderlich".to_string());
    }
    let url = url::Url::parse(trimmed).map_err(|_| "Ungültige ODBC-URL".to_string())?;
    let mut parts: Vec<(String, String)> = Vec::new();
    for (k, v) in url.query_pairs() {
        parts.push((k.into_owned(), v.into_owned()));
    }
    let ibmi = parts.iter().any(|(k, v)| {
        k.eq_ignore_ascii_case("Driver")
            && v.to_ascii_lowercase()
                .starts_with(&super::provider::IBMI_DRIVER.to_ascii_lowercase())
    });
    if ibmi && url.port().is_some() {
        return Err("Der IBM i Access ODBC Driver kennt keinen Port. Entferne den Port; SSH-Tunnel und Proxys sind mit diesem Treiber nicht möglich.".to_string());
    }
    if let Some(host) = url.host_str() {
        if ibmi {
            if !has(&parts, "System") {
                parts.push(("System".to_string(), host.to_string()));
            }
        } else if !has(&parts, "Server") && !has(&parts, "Hostname") && !has(&parts, "Host") {
            parts.push(("Server".to_string(), host.to_string()));
        }
        if let Some(port) = url.port() {
            if !has(&parts, "Port") {
                parts.push(("Port".to_string(), port.to_string()));
            }
        }
    }
    let database = percent(url.path().trim_start_matches('/'));
    if !database.is_empty()
        && !has(&parts, "Database")
        && (ibmi || !has(&parts, "DBQ"))
        && !has(&parts, "Dbname")
    {
        parts.push(("Database".to_string(), database));
    }
    if !url.username().is_empty() && !has(&parts, "UID") {
        parts.push(("UID".to_string(), percent(url.username())));
    }
    if let Some(pw) = url.password() {
        if !has(&parts, "PWD") {
            parts.push(("PWD".to_string(), percent(pw)));
        }
    }
    if parts.is_empty() {
        return Err(
            "Die ODBC-URL enthält keine Parameter (mindestens Driver= oder DSN=)".to_string(),
        );
    }
    Ok(parts
        .into_iter()
        .map(|(k, v)| format!("{k}={}", escape(&v)))
        .collect::<Vec<_>>()
        .join(";"))
}

fn attribute(connection_string: &str, key: &str) -> Option<String> {
    connection_string.split(';').find_map(|part| {
        let (k, v) = part.split_once('=')?;
        k.trim()
            .eq_ignore_ascii_case(key)
            .then(|| v.trim().trim_matches(['{', '}']).to_string())
    })
}

fn connect_error(connection_string: &str, raw: &str) -> String {
    let detail: String = raw
        .split_once("Message: ")
        .map_or(raw, |(_, message)| message)
        .chars()
        .take(160)
        .collect();
    let system = std::env::var("ODBCSYSINI").unwrap_or_else(|_| "/etc".into());
    let main = if raw.contains("Can't open lib") || raw.contains("State: IM003") {
        let driver = attribute(connection_string, "Driver").unwrap_or_default();
        let list = if cfg!(windows) {
            "ODBC-Datenquellen-Administrator".to_string()
        } else {
            format!("{system}/odbcinst.ini")
        };
        format!("ODBC-Treiber „{driver}“ nicht gefunden. Name prüfen oder Treiber installieren (installierte Treiber: {list}).")
    } else if raw.contains("State: IM002") || raw.contains("Data source name not found") {
        match attribute(connection_string, "DSN") {
            Some(dsn) => format!(
                "ODBC-Datenquelle „{dsn}“ nicht gefunden. Name prüfen (vorhandene DSN: {}).",
                if cfg!(windows) {
                    "ODBC-Datenquellen-Administrator".to_string()
                } else {
                    format!("~/.odbc.ini, {system}/odbc.ini")
                }
            ),
            None => "Weder Driver= noch DSN= angegeben.".to_string(),
        }
    } else {
        return format!("ODBC-Verbindung fehlgeschlagen: {raw}");
    };
    format!("{main}\n  Treiber-Manager: {detail}")
}

fn percent(value: &str) -> String {
    url::form_urlencoded::parse(format!("v={}", value.replace('+', "%2B")).as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .unwrap_or_else(|| value.to_string())
}

fn has(parts: &[(String, String)], key: &str) -> bool {
    parts.iter().any(|(k, _)| k.eq_ignore_ascii_case(key))
}

fn var<const N: usize>(value: &VarCharArray<N>) -> String {
    value.as_str().ok().flatten().unwrap_or("").to_string()
}

type CursorRows = (Vec<String>, Vec<Vec<serde_json::Value>>, bool);

fn read_cursor(mut cursor: impl Cursor, max_rows: Option<usize>) -> Result<CursorRows, String> {
    let columns: Vec<String> = cursor
        .column_names()
        .map_err(map_err)?
        .collect::<Result<_, _>>()
        .map_err(map_err)?;
    let columns = super::unique_column_names(columns);
    let max_cell_bytes: usize = 65_536;
    let max_batch_bytes: usize = 16 * 1024 * 1024;
    let row_bytes: usize = (1..=columns.len())
        .map(|index| {
            cursor
                .col_display_size(index as u16)
                .ok()
                .flatten()
                .map_or(max_cell_bytes, |size| {
                    (size.get() as usize).min(max_cell_bytes)
                })
                .max(16)
        })
        .sum::<usize>()
        .max(64);
    let mem_capped_rows = (max_batch_bytes / row_bytes).clamp(1, 500);
    let batch_rows = match max_rows {
        Some(limit) => limit.clamp(1, mem_capped_rows),
        None => mem_capped_rows,
    };
    let mut buffers =
        TextRowSet::for_cursor(batch_rows, &mut cursor, Some(max_cell_bytes)).map_err(map_err)?;
    let mut block = cursor.bind_buffer(&mut buffers).map_err(map_err)?;
    let mut rows = Vec::new();
    let mut truncated = false;
    'outer: while let Some(batch) = block.fetch().map_err(map_err)? {
        for row_index in 0..batch.num_rows() {
            if max_rows.is_some_and(|m| rows.len() >= m) {
                truncated = true;
                break 'outer;
            }
            let values: Vec<serde_json::Value> = (0..batch.num_cols())
                .map(|col| match batch.at(col, row_index) {
                    Some(bytes) => {
                        let mut text = String::from_utf8_lossy(bytes).into_owned();
                        let cut = match batch.indicator_at(col, row_index) {
                            Indicator::NoTotal => true,
                            Indicator::Length(total) => total > batch.max_len(col),
                            Indicator::Null => false,
                        };
                        if cut {
                            truncated = true;
                            text.push('…');
                        }
                        serde_json::Value::String(text)
                    }
                    None => serde_json::Value::Null,
                })
                .collect();
            rows.push(values);
        }
    }
    Ok((columns, rows, truncated))
}

fn detailed_column(row: &odbc_api::ColumnsRow) -> DetailedColumnInfo {
    DetailedColumnInfo {
        name: var(&row.column_name),
        data_type: var(&row.type_name),
        is_nullable: row.nullable != 0,
        column_default: Some(var(&row.column_default)).filter(|d| !d.is_empty()),
        is_primary_key: false,
        ordinal_position: row.ordinal_position,
        character_maximum_length: row.column_size.into_opt(),
        comment: None,
    }
}

fn text(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Null => String::new(),
        other => other.to_string(),
    }
}

impl OdbcAdapter {
    pub fn new(
        connection_string: &str,
        _pool_state: PoolState,
        _key: String,
    ) -> Result<Self, String> {
        Ok(Self {
            connection_string: connection_string_from_url(connection_string)?,
        })
    }

    async fn run<T, F>(&self, f: F) -> Result<T, String>
    where
        T: Send + 'static,
        F: FnOnce(&Connection<'static>) -> Result<T, String> + Send + 'static,
    {
        let connection_string = self.connection_string.clone();
        tokio::task::spawn_blocking(move || {
            let env = environment()?;
            let conn = env
                .connect_with_connection_string(
                    &connection_string,
                    ConnectionOptions {
                        login_timeout_sec: Some(10),
                        ..Default::default()
                    },
                )
                .map_err(|e| connect_error(&connection_string, &e.to_string()))?;
            f(&conn)
        })
        .await
        .map_err(|e| format!("ODBC-Task fehlgeschlagen: {e}"))?
    }

    async fn query(
        &self,
        sql: String,
        max_rows: Option<usize>,
    ) -> Result<(Vec<String>, Vec<Vec<serde_json::Value>>), String> {
        self.run(
            move |conn| match conn.execute(&sql, (), Some(30)).map_err(map_err)? {
                Some(cursor) => read_cursor(cursor, max_rows).map(|(c, r, _)| (c, r)),
                None => Ok((vec![], vec![])),
            },
        )
        .await
    }

    async fn exec(&self, sql: String) -> Result<(), String> {
        self.run(move |conn| {
            conn.execute(&sql, (), Some(30))
                .map_err(map_err)
                .map(|_| ())
        })
        .await
    }

    async fn catalog_tables(
        &self,
        schema: Option<&str>,
        table_type: &str,
    ) -> Result<Vec<TableInfo>, String> {
        let schema = schema.map(str::to_string);
        let table_type = table_type.to_string();
        self.run(move |conn| {
            let mut tables = Vec::new();
            for row in conn
                .tables("", schema.as_deref().unwrap_or("%"), "%", &table_type)
                .map_err(map_err)?
            {
                let row = row.map_err(map_err)?;
                tables.push(TableInfo {
                    schema: var(&row.schema),
                    name: var(&row.table),
                });
            }
            tables.sort_by(|a, b| (&a.schema, &a.name).cmp(&(&b.schema, &b.name)));
            Ok(tables)
        })
        .await
    }
}

#[async_trait]
impl DatabaseAdapter for OdbcAdapter {
    async fn test_connection(&self) -> Result<(), String> {
        self.run(|_| Ok(())).await
    }

    async fn list_databases(&self) -> Result<Vec<String>, String> {
        self.run(|conn| Ok(vec![conn.current_catalog().unwrap_or_default()]))
            .await
    }

    async fn list_schemas(&self) -> Result<Vec<String>, String> {
        self.run(|conn| {
            let mut schemas = Vec::new();
            for row in conn.tables("", "%", "", "").map_err(map_err)? {
                let schema = var(&row.map_err(map_err)?.schema);
                if !schema.is_empty() {
                    schemas.push(schema);
                }
            }
            schemas.sort();
            schemas.dedup();
            if schemas.is_empty() {
                schemas.push(String::new());
            }
            Ok(schemas)
        })
        .await
    }

    async fn list_tables(&self, schema: Option<&str>) -> Result<Vec<TableInfo>, String> {
        self.catalog_tables(schema, "TABLE").await
    }

    async fn list_views(&self, schema: Option<&str>) -> Result<Vec<TableInfo>, String> {
        self.catalog_tables(schema, "VIEW").await
    }

    async fn list_columns(
        &self,
        schema: Option<&str>,
        table: Option<&str>,
        table_type: Option<&str>,
    ) -> Result<Vec<ColumnInfo>, String> {
        let tables = match table {
            Some(t) => vec![TableInfo {
                schema: schema.unwrap_or_default().to_string(),
                name: t.to_string(),
            }],
            None => {
                self.catalog_tables(
                    schema,
                    if table_type.is_some_and(|t| t.eq_ignore_ascii_case("view")) {
                        "VIEW"
                    } else {
                        "TABLE"
                    },
                )
                .await?
            }
        };
        let mut out = Vec::new();
        for t in tables {
            for c in self.list_table_columns_detailed(&t.schema, &t.name).await? {
                out.push(ColumnInfo {
                    schema: t.schema.clone(),
                    table: t.name.clone(),
                    name: c.name,
                    data_type: c.data_type,
                });
            }
        }
        Ok(out)
    }

    async fn list_table_columns_detailed(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<DetailedColumnInfo>, String> {
        let (schema, table) = (schema.to_string(), table.to_string());
        self.run(move |conn| {
            let mut columns = Vec::new();
            for row in conn.columns("", &schema, &table, "%").map_err(map_err)? {
                columns.push(detailed_column(&row.map_err(map_err)?));
            }
            Ok(columns)
        })
        .await
    }

    async fn list_schema_columns_detailed(
        &self,
        schema: &str,
    ) -> Result<Vec<(String, DetailedColumnInfo)>, String> {
        let schema = schema.to_string();
        self.run(move |conn| {
            let mut columns = Vec::new();
            for row in conn.columns("", &schema, "%", "%").map_err(map_err)? {
                let row = row.map_err(map_err)?;
                if var(&row.schema) != schema {
                    continue;
                }
                columns.push((var(&row.table), detailed_column(&row)));
            }
            Ok(columns)
        })
        .await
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
        _is_view: bool,
        allow_raw_filter: bool,
    ) -> Result<TableData, String> {
        let where_sql = where_clause(filter, allow_raw_filter)?;
        let target = if schema.is_empty() {
            quote(table)
        } else {
            format!("{}.{}", quote(schema), quote(table))
        };
        let order_sql = order_by
            .map(|c| {
                format!(
                    " ORDER BY {} {}",
                    quote(c),
                    if order_desc { "DESC" } else { "ASC" }
                )
            })
            .unwrap_or_default();
        let (limit, offset) = (limit.max(0) as usize, offset.max(0) as usize);
        let (columns, rows) = self
            .query(
                format!("SELECT * FROM {target}{where_sql}{order_sql}"),
                Some(limit + offset),
            )
            .await?;
        let page: Vec<Vec<serde_json::Value>> = rows.into_iter().skip(offset).take(limit).collect();
        Ok(TableData {
            rows: rows_to_objects(&columns, page),
            columns,
        })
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
        _is_view: bool,
        allow_raw_filter: bool,
    ) -> Result<String, String> {
        let where_sql = where_clause(filter, allow_raw_filter)?;
        let target = if schema.is_empty() {
            quote(table)
        } else {
            format!("{}.{}", quote(schema), quote(table))
        };
        let order_sql = order_by
            .map(|c| {
                format!(
                    " ORDER BY {} {}",
                    quote(c),
                    if order_desc { "DESC" } else { "ASC" }
                )
            })
            .unwrap_or_default();
        let (limit, offset) = (limit.max(0) as usize, offset.max(0) as usize);
        let (columns, rows) = self
            .query(
                format!("SELECT * FROM {target}{where_sql}{order_sql}"),
                Some(limit + offset),
            )
            .await?;
        let start = offset.min(rows.len());
        let end = start.saturating_add(limit).min(rows.len());
        Ok(super::json_stream::serialize_grid_table_json(
            &columns,
            &columns,
            &rows[start..end],
        ))
    }

    async fn count_rows(
        &self,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        allow_raw_filter: bool,
    ) -> Result<i64, String> {
        let target = if schema.is_empty() {
            quote(table)
        } else {
            format!("{}.{}", quote(schema), quote(table))
        };
        let (_, rows) = self
            .query(
                format!(
                    "SELECT COUNT(*) FROM {target}{}",
                    where_clause(filter, allow_raw_filter)?
                ),
                Some(1),
            )
            .await?;
        Ok(rows
            .first()
            .and_then(|r| text(&r[0]).trim().parse().ok())
            .unwrap_or(0))
    }

    async fn execute_query(&self, sql: &str) -> Result<QueryResult, String> {
        let start = std::time::Instant::now();
        let sql = sql.trim().to_string();
        let timeout = super::execution::query_duration().as_secs() as usize;
        let (outcome, messages) = self
            .run(move |conn| {
                Ok(super::server_output::capture_driver_log(|| {
                    let mut statement = conn.preallocate().map_err(map_err)?;
                    statement.set_query_timeout_sec(timeout).map_err(map_err)?;
                    let fetched = match statement.execute(&sql, ()).map_err(map_err)? {
                        Some(cursor) => Some(read_cursor(cursor, Some(10_000))?),
                        None => None,
                    };
                    match fetched {
                        Some(result) => Ok((result, None)),
                        None => {
                            let affected =
                                statement.row_count().map_err(map_err)?.map(|n| n as u64);
                            Ok::<_, String>(((vec![], vec![], false), affected))
                        }
                    }
                }))
            })
            .await?;
        messages.into_iter().for_each(super::server_output::emit);
        let ((columns, rows, truncated), affected) = outcome?;
        Ok(QueryResult {
            rows: rows_to_objects(&columns, rows),
            columns,
            rows_affected: affected,
            execution_time_ms: start.elapsed().as_millis() as u64,
            truncated,
        })
    }

    async fn execute_query_json(
        &self,
        sql: &str,
        cap: Option<usize>,
    ) -> Result<super::RawQueryResult, String> {
        let start = std::time::Instant::now();
        let sql = sql.trim().to_string();
        let timeout = super::execution::query_duration().as_secs() as usize;
        let max_rows = Some(cap.map_or(10_000, |c| c.min(10_000)));
        let (outcome, messages) = self
            .run(move |conn| {
                Ok(super::server_output::capture_driver_log(|| {
                    let mut statement = conn.preallocate().map_err(map_err)?;
                    statement.set_query_timeout_sec(timeout).map_err(map_err)?;
                    let fetched = match statement.execute(&sql, ()).map_err(map_err)? {
                        Some(cursor) => Some(read_cursor(cursor, max_rows)?),
                        None => None,
                    };
                    match fetched {
                        Some(result) => Ok((result, None)),
                        None => {
                            let affected =
                                statement.row_count().map_err(map_err)?.map(|n| n as u64);
                            Ok::<_, String>(((vec![], vec![], false), affected))
                        }
                    }
                }))
            })
            .await?;
        messages.into_iter().for_each(super::server_output::emit);
        let ((columns, rows, truncated), affected) = outcome?;
        Ok(super::json_stream::serialize_grid_query_json(
            &columns,
            &rows,
            affected,
            start.elapsed().as_millis() as u64,
            cap,
            truncated,
        ))
    }

    async fn drop_table(&self, schema: &str, table: &str) -> Result<(), String> {
        let target = if schema.is_empty() {
            quote(table)
        } else {
            format!("{}.{}", quote(schema), quote(table))
        };
        self.exec(format!("DROP TABLE {target}")).await
    }

    async fn truncate_table(&self, schema: &str, table: &str) -> Result<(), String> {
        let target = if schema.is_empty() {
            quote(table)
        } else {
            format!("{}.{}", quote(schema), quote(table))
        };
        self.exec(format!("DELETE FROM {target}")).await
    }

    async fn create_table(&self, req: &CreateTableRequest) -> Result<(), String> {
        self.exec(
            create_table_ddl(req, quote, !req.schema.is_empty(), None)?.replacen(
                "IF NOT EXISTS ",
                "",
                1,
            ),
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn connect_errors_name_the_missing_driver_or_dsn() {
        let lib = "ODBC emitted an error calling 'SQLDriverConnect': State: 01000, Native error: 0, Message: [unixODBC][Driver Manager]Can't open lib 'Nope' : dlopen(Nope, 0x0009): tried: 'Nope' (no such file), '/usr/lib/Nope' (no such file), '/System/Volumes/Preboot/Cryptexes/OSNope' (no such file)";
        let message = connect_error("Driver={Nope};Server=x", lib);
        assert!(
            message.starts_with("ODBC-Treiber „Nope“ nicht gefunden."),
            "{message}"
        );
        assert!(message.lines().nth(1).unwrap().chars().count() < 200);
        if cfg!(unix) {
            assert!(message.contains("odbcinst.ini)"), "{message}");
            assert!(!message.contains("odbcinst -q"), "{message}");
        }
        let dsn = "ODBC emitted an error calling 'SQLDriverConnect': State: IM002, Native error: 0, Message: [unixODBC][Driver Manager]Data source name not found and no default driver specified";
        assert!(
            connect_error("DSN=nope", dsn).starts_with("ODBC-Datenquelle „nope“ nicht gefunden.")
        );
        assert!(connect_error("Server=x", dsn).starts_with("Weder Driver= noch DSN="));
        assert_eq!(
            connect_error("DSN=x", "timeout"),
            "ODBC-Verbindung fehlgeschlagen: timeout"
        );
    }

    #[test]
    fn system_ini_dir_prefers_existing_configuration() {
        let homebrew = |path: &str| path == "/opt/homebrew/etc/odbcinst.ini";
        assert_eq!(system_ini_dir(true, homebrew), None);
        assert_eq!(
            system_ini_dir(false, |path| path == "/etc/odbcinst.ini"),
            None
        );
        let expected = cfg!(target_os = "macos").then_some("/opt/homebrew/etc");
        assert_eq!(system_ini_dir(false, homebrew), expected);
        let apple = |path: &str| path == "/Library/ODBC/odbcinst.ini";
        let expected = cfg!(target_os = "macos").then_some("/Library/ODBC");
        assert_eq!(system_ini_dir(false, apple), expected);
        assert_eq!(system_ini_dir(false, |_| false), None);
    }

    #[test]
    fn user_ini_never_falls_back_to_the_home_automount() {
        let home = Some(std::ffi::OsString::from("/Users/a"));
        assert_eq!(user_ini(true, home.clone(), |_| true), None);
        assert_eq!(user_ini(false, None, |_| true), None);
        if cfg!(unix) {
            assert_eq!(
                user_ini(false, home.clone(), |p| p.ends_with(".odbc.ini")),
                Some("/Users/a/.odbc.ini".into())
            );
            assert_eq!(user_ini(false, home, |_| false), Some("/dev/null".into()));
        }
    }

    #[test]
    fn missing_dsn_fails_within_seconds() {
        for _ in 0..10 {
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let result = environment().and_then(|env| {
                    env.connect_with_connection_string(
                        "DSN=l8db_missing_dsn",
                        ConnectionOptions::default(),
                    )
                    .map(|_| ())
                    .map_err(|e| connect_error("DSN=l8db_missing_dsn", &e.to_string()))
                });
                let _ = tx.send(result);
            });
            let result = rx
                .recv_timeout(std::time::Duration::from_secs(3))
                .expect("ODBC-Verbindung hängt");
            assert!(result.unwrap_err().contains("nicht gefunden"));
        }
    }

    #[test]
    fn environment_starts_without_system_driver_manager() {
        assert!(environment().is_ok());
    }

    #[test]
    fn builds_connection_strings() {
        assert_eq!(
            connection_string_from_url("odbc://db2inst1:p%3Bw@localhost:50000/SAMPLE?Driver=IBM%20DB2%20ODBC%20DRIVER").unwrap(),
            "Driver=IBM DB2 ODBC DRIVER;Server=localhost;Port=50000;Database=SAMPLE;UID=db2inst1;PWD={p;w}"
        );
        assert_eq!(
            connection_string_from_url("odbc://QUSER:pw@as400.example.com/IASP1?Driver=IBM+i+Access+ODBC+Driver&DBQ=LIB1%2CLIB2").unwrap(),
            "Driver=IBM i Access ODBC Driver;DBQ=LIB1,LIB2;System=as400.example.com;Database=IASP1;UID=QUSER;PWD=pw"
        );
        assert!(connection_string_from_url(
            "odbc://QUSER:pw@127.0.0.1:51234/?Driver=IBM%20i%20Access%20ODBC%20Driver%2064-bit"
        )
        .unwrap_err()
        .contains("kennt keinen Port"));
        assert_eq!(
            connection_string_from_url("DSN=mydsn;UID=a").unwrap(),
            "DSN=mydsn;UID=a"
        );
        assert!(connection_string_from_url("odbc://").is_err());
    }
}
