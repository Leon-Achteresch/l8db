use futures_util::TryStreamExt;

use async_trait::async_trait;
use bb8::PooledConnection;
use bb8_postgres::PostgresConnectionManager;
use postgres_native_tls::MakeTlsConnector;
use tokio_postgres::{Config, SimpleQueryMessage};

use super::column_metadata::TableColumnDetails;
use super::pool::{PoolState, PoolUse};
use super::server_output::{self, ServerMessage};
use super::{build_object_ddl, ObjectAuditInfo, ObjectDdlRequest, ObjectDependent};
use super::{
    map_pg_err, quote_ident, quote_literal, redact_connection_string, AddColumnRequest,
    AlterColumnRequest, AlterRoleOptions, AlterSequenceRequest, AvailableExtensionInfo, ColumnInfo,
    ColumnMatch, CompileErrorInfo, CompileResult, ConstraintInfo, CreateRoleOptions,
    DatabaseAdapter, DependencyInfo, DetailedColumnInfo, ERColumn, ERSchema, ERTable,
    ExtensionInfo, ForeignKeyInfo, FunctionInfo, IndexInfo, InvalidCompileOutcome,
    InvalidObjectInfo, PrivilegeChange, ProxyUserInfo, QueryResult, RoleInfo, RolePrivileges,
    RowCount, SchedulerJobInfo, SchemaPrivileges, SequenceInfo, SourceLine, SourceMatch,
    SourceSearch, TableData, TableInfo, TablePrivileges, TriggerInfo,
};

const SEARCH_SNIPPET_LEN: usize = 240;

const SCHEMA_COPY_PLACEHOLDER: &str = "\u{1}";

pub(crate) const READ_ONLY_BEGIN: &str = "BEGIN TRANSACTION READ ONLY; SELECT 1";

const POOLED_BEGIN: &str = "BEGIN TRANSACTION READ ONLY; SELECT version() LIKE 'CockroachDB%'";

fn pooled_on_cockroach(messages: &[tokio_postgres::SimpleQueryMessage]) -> bool {
    messages.iter().any(|message| {
        matches!(message, tokio_postgres::SimpleQueryMessage::Row(row) if row.get(0) == Some("t"))
    })
}

struct IdlePool {
    clients: std::sync::Mutex<Vec<(tokio_postgres::Client, std::time::SystemTime)>>,
    sweeper_active: std::sync::atomic::AtomicBool,
}

impl Default for IdlePool {
    fn default() -> Self {
        Self {
            clients: std::sync::Mutex::new(Vec::new()),
            sweeper_active: std::sync::atomic::AtomicBool::new(false),
        }
    }
}

#[derive(Clone)]
struct PgBrowseColumn {
    name: String,
    data_type: String,
    pk_default: bool,
    pk_explicit: bool,
    text_sortable: bool,
}

#[derive(Clone)]
struct PgBrowseMeta {
    columns: Vec<PgBrowseColumn>,
    has_row_ids: bool,
    can_deep_join: bool,
    loaded_at: std::time::Instant,
}

type BrowseMetaCache =
    std::sync::Mutex<std::collections::HashMap<(String, String, bool), PgBrowseMeta>>;

const BROWSE_META_TTL: std::time::Duration = std::time::Duration::from_secs(15);
const BROWSE_META_MAX: usize = 256;

const IDLE_TTL: std::time::Duration = std::time::Duration::from_secs(60);

const MAX_IDLE: usize = 8;

const EMPTY_SEARCH_PATH: &str = "SET LOCAL search_path = ''";

const PG_CRON_MISSING: &str =
    "Die Erweiterung pg_cron ist in dieser Datenbank nicht installiert. Scheduler-Jobs stehen daher nicht zur Verfügung.";

fn infer_view_foreign_keys(
    view_schema: &str,
    view_name: &str,
    view_cols: &std::collections::HashSet<String>,
    base_table_count: usize,
    rows: impl IntoIterator<Item = (String, String, String, String, String)>,
) -> Vec<ForeignKeyInfo> {
    if base_table_count != 1 {
        return Vec::new();
    }
    let mut inferred = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for (constraint_name, from_column, to_schema, to_table, to_column) in rows {
        if !view_cols.contains(&from_column) || !seen.insert(from_column.clone()) {
            continue;
        }
        inferred.push(ForeignKeyInfo {
            constraint_name,
            from_schema: view_schema.to_string(),
            from_table: view_name.to_string(),
            from_column,
            to_schema,
            to_table,
            to_column,
        });
    }
    inferred
}

pub fn like_pattern(term: &str) -> String {
    let mut escaped = String::with_capacity(term.len() + 2);
    for ch in term.chars() {
        if matches!(ch, '%' | '_' | '\\') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    format!("%{escaped}%")
}

pub fn line_of_position(source: &str, position: i32) -> i32 {
    if position <= 1 {
        return 1;
    }
    let take = (position as usize).saturating_sub(1);
    source.chars().take(take).filter(|c| *c == '\n').count() as i32 + 1
}

pub(crate) const MAX_LINES_PER_OBJECT: usize = 100;

const SNIPPET_LEAD: usize = 60;

pub(crate) fn source_line_text(line: &str, term: &str) -> String {
    let text = line.trim();
    let start = text
        .to_lowercase()
        .find(&term.to_lowercase())
        .and_then(|at| text.get(..at))
        .map_or(0, |before| before.chars().count());
    let skip = if start + term.chars().count() > SEARCH_SNIPPET_LEN {
        start.saturating_sub(SNIPPET_LEAD)
    } else {
        0
    };
    text.chars().skip(skip).take(SEARCH_SNIPPET_LEN).collect()
}

pub(crate) fn source_hits(source: &str, term: &str) -> Option<(Vec<SourceLine>, i32)> {
    let needle = term.to_lowercase();
    if needle.is_empty() {
        return None;
    }
    let mut lines = Vec::new();
    let mut occurrences = 0;
    for (index, line) in source.lines().enumerate() {
        let hits = line.to_lowercase().matches(&needle).count() as i32;
        if hits == 0 {
            continue;
        }
        occurrences += hits;
        if lines.len() < MAX_LINES_PER_OBJECT {
            lines.push(SourceLine {
                line: (index + 1) as i32,
                text: source_line_text(line, term),
            });
        }
    }
    (!lines.is_empty()).then_some((lines, occurrences))
}

enum AdapterConnection {
    Pooled(PooledConnection<'static, PostgresConnectionManager<MakeTlsConnector>>),
    Session(tokio::sync::OwnedMutexGuard<tokio_postgres::Client>),
}

impl std::ops::Deref for AdapterConnection {
    type Target = tokio_postgres::Client;
    fn deref(&self) -> &Self::Target {
        match self {
            Self::Pooled(c) => c,
            Self::Session(c) => c,
        }
    }
}

impl std::ops::DerefMut for AdapterConnection {
    fn deref_mut(&mut self) -> &mut Self::Target {
        match self {
            Self::Pooled(c) => c,
            Self::Session(c) => c,
        }
    }
}

pub struct PostgresAdapter {
    session: Option<std::sync::Arc<super::execution::PgSession>>,
    config: Config,
    pool_state: PoolState,
    pool_key: String,
    ssl: super::connection::PgTls,
    read_only: bool,
}

impl PostgresAdapter {
    async fn browse_rows(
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
        after: Option<&super::PageBoundary>,
    ) -> Result<TableData, String> {
        let where_sql = super::where_clause_in(filter, allow_raw_filter, false)?;
        let mut conn = self.get_conn().await?;
        let token = conn.cancel_token();
        let guarded = !where_sql.is_empty() && matches!(conn, AdapterConnection::Pooled(_));
        self.timed(token, async {
            let page = TablePage {
                schema,
                table,
                where_sql: &where_sql,
                order_by,
                order_desc,
                is_view,
                limit,
                offset,
                server: self.server(&conn).await,
                after,
            };
            if guarded {
                let tx = conn
                    .build_transaction()
                    .read_only(true)
                    .start()
                    .await
                    .map_err(map_pg_err)?;
                tx.batch_execute("SAVEPOINT l8_page")
                    .await
                    .map_err(map_pg_err)?;
                return page
                    .read_cached(&tx, Some("ROLLBACK TO SAVEPOINT l8_page"), None)
                    .await;
            }
            page.read_cached(&*conn, None, None).await
        })
        .await
    }

    async fn browse_rows_json(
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
        after: Option<&super::PageBoundary>,
    ) -> Result<String, String> {
        let where_sql = super::where_clause_in(filter, allow_raw_filter, false)?;
        let mut conn = self.get_conn().await?;
        let token = conn.cancel_token();
        let guarded = !where_sql.is_empty() && matches!(conn, AdapterConnection::Pooled(_));
        self.timed(token, async {
            let page = TablePage {
                schema,
                table,
                where_sql: &where_sql,
                order_by,
                order_desc,
                is_view,
                limit,
                offset,
                server: self.server(&conn).await,
                after,
            };
            if guarded {
                let tx = conn
                    .build_transaction()
                    .read_only(true)
                    .start()
                    .await
                    .map_err(map_pg_err)?;
                tx.batch_execute("SAVEPOINT l8_page")
                    .await
                    .map_err(map_pg_err)?;
                return page
                    .read_json_cached(&tx, Some("ROLLBACK TO SAVEPOINT l8_page"), None)
                    .await;
            }
            page.read_json_cached(&*conn, None, None).await
        })
        .await
    }

    pub fn from_session(
        session: std::sync::Arc<super::execution::PgSession>,
        ssl: super::connection::PgTls,
        pool_state: PoolState,
    ) -> Self {
        Self {
            session: Some(session),
            config: Config::new(),
            pool_state,
            pool_key: String::new(),
            ssl,
            read_only: false,
        }
    }

    pub fn from_connection_string(
        connection_string: &str,
        database: Option<&str>,
        pool_state: PoolState,
    ) -> Result<Self, String> {
        let (config, ssl) = super::connection::parse_connection(connection_string, database)?;
        let pool_key = super::cloud_auth::pool_key(connection_string, database);
        let read_only = super::connection::options_are_read_only(config.get_options());
        Ok(Self {
            session: None,
            config,
            pool_state,
            pool_key,
            ssl,
            read_only,
        })
    }

    async fn get_conn(&self) -> Result<AdapterConnection, String> {
        if let Some(session) = &self.session {
            return session
                .metadata_lock()
                .await
                .map(AdapterConnection::Session);
        }
        let pool = self
            .pool_state
            .get_pool(
                &self.pool_key,
                self.config.clone(),
                &self.ssl,
                PoolUse::Query,
            )
            .await?;
        pool.get_owned()
            .await
            .map(AdapterConnection::Pooled)
            .map_err(|e| format!("Verbindung fehlgeschlagen: {e}"))
    }

    async fn server(&self, conn: &tokio_postgres::Client) -> PgServer {
        if self.pool_key.is_empty() {
            return PgServer::detect(conn).await.unwrap_or_default();
        }
        self.pool_state
            .shared(&format!("{}#pg-server", self.pool_key), || async {
                PgServer::detect(conn).await.map_err(|err| err.to_string())
            })
            .await
            .map(|server| *server)
            .unwrap_or_default()
    }

    async fn cockroach(&self, conn: &tokio_postgres::Client) -> bool {
        self.server(conn).await == PgServer::Cockroach
    }

    async fn get_meta(&self) -> Result<AdapterConnection, String> {
        if let Some(session) = &self.session {
            return session
                .metadata_lock()
                .await
                .map(AdapterConnection::Session);
        }
        let pool = self
            .pool_state
            .get_pool(
                &self.pool_key,
                self.config.clone(),
                &self.ssl,
                PoolUse::Metadata,
            )
            .await?;
        pool.get_owned()
            .await
            .map(AdapterConnection::Pooled)
            .map_err(|e| format!("Verbindung fehlgeschlagen: {e}"))
    }

    fn ensure_writable(&self) -> Result<(), String> {
        if self.read_only {
            return Err(
                "Lesemodus: Diese Verbindung ist schreibgeschützt. Modus in den Verbindungseinstellungen ändern und neu verbinden."
                    .to_string(),
            );
        }
        Ok(())
    }

    async fn controlled<F, T>(
        &self,
        client: &tokio_postgres::Client,
        future: F,
    ) -> Result<T, String>
    where
        F: std::future::Future<Output = Result<T, String>>,
    {
        super::execution::postgres(client, &self.ssl, None, future).await
    }

    fn cap_stop<'a>(&'a self, sql: &'a str, capped: bool) -> Option<CapStop<'a>> {
        let stoppable = capped
            && sql.len() <= CAP_STOP_SQL_BYTES
            && single_read_statement(sql)
            && !super::mentions_word(sql, &["insert", "update", "delete", "merge"]);
        stoppable.then(|| CapStop {
            config: &self.config,
            ssl: &self.ssl,
            sql,
            grace: CAP_GRACE,
            requested: Default::default(),
        })
    }

    async fn timed<F, T>(&self, token: tokio_postgres::CancelToken, future: F) -> Result<T, String>
    where
        F: std::future::Future<Output = Result<T, String>>,
    {
        super::execution::guarded(token, &self.ssl, self.session.as_deref(), future).await
    }

    async fn role_password(
        &self,
        name: &str,
        password: Option<&str>,
    ) -> Result<Option<String>, String> {
        let Some(password) = password.filter(|p| !p.is_empty()) else {
            return Ok(None);
        };
        let conn = self.get_meta().await?;
        let row = self
            .timed(conn.cancel_token(), async {
                conn.query_one(
                    "SELECT current_setting('password_encryption'), current_setting('server_version_num')::int4",
                    &[],
                )
                .await
                .map_err(map_pg_err)
            })
            .await?;
        Ok(Some(hashed_role_password(
            name,
            password,
            row.get::<_, String>(0).as_str(),
            row.get::<_, i32>(1),
        )))
    }

    async fn run_ddl(&self, statements: &[String], commit: bool) -> Result<(), String> {
        let mut conn = self.get_conn().await?;
        let outcome = self
            .timed(conn.cancel_token(), async {
                if self.session.is_some() {
                    for statement in statements {
                        conn.execute(statement.as_str(), &[])
                            .await
                            .map_err(map_pg_err)?;
                    }
                    return Ok(());
                }
                let statements: Vec<&str> = statements.iter().map(String::as_str).collect();
                guarded_transaction(&mut conn, &statements, false, commit)
                    .await
                    .map_err(map_pg_err)
            })
            .await;
        if outcome.is_ok() && !self.pool_key.is_empty() {
            if let Ok(cache) = self
                .pool_state
                .shared(&format!("{}#browse_meta", self.pool_key), || async {
                    Ok::<BrowseMetaCache, String>(Default::default())
                })
                .await
            {
                if let Ok(mut guard) = cache.lock() {
                    guard.clear();
                }
            }
        }
        outcome
    }
}

fn check_pg_identifier(name: &str) -> Result<(), String> {
    if name.len() > 63 {
        return Err(format!(
            "Der Name \"{name}\" ist {} Bytes lang. PostgreSQL erlaubt höchstens 63 Bytes (Umlaute zählen doppelt) und würde ihn sonst kürzen.",
            name.len()
        ));
    }
    Ok(())
}

fn hashed_role_password(name: &str, password: &str, encryption: &str, version: i32) -> String {
    if version >= 100000 && encryption == "scram-sha-256" {
        postgres_protocol::password::scram_sha_256(password.as_bytes())
    } else {
        postgres_protocol::password::md5(password.as_bytes(), name)
    }
}

fn create_role_statements(options: &CreateRoleOptions, password: Option<&str>) -> Vec<String> {
    let mut with_opts = vec![if options.can_login {
        "LOGIN"
    } else {
        "NOLOGIN"
    }
    .to_string()];
    for (enabled, keyword) in [
        (options.superuser, "SUPERUSER"),
        (options.create_db, "CREATEDB"),
        (options.create_role, "CREATEROLE"),
        (options.replication, "REPLICATION"),
        (options.bypass_rls, "BYPASSRLS"),
    ] {
        if enabled {
            with_opts.push(keyword.to_string());
        }
    }
    if let Some(limit) = options.conn_limit {
        with_opts.push(format!("CONNECTION LIMIT {limit}"));
    }
    if let Some(password) = password {
        with_opts.push(format!("PASSWORD {}", quote_literal(password)));
    }
    if let Some(valid) = options.valid_until.as_deref().filter(|v| !v.is_empty()) {
        with_opts.push(format!("VALID UNTIL {}", quote_literal(valid)));
    }
    let name = quote_ident(&options.name);
    let mut statements = vec![format!("CREATE ROLE {name} WITH {}", with_opts.join(" "))];
    statements.extend(
        options
            .member_of
            .iter()
            .map(|role| format!("GRANT {} TO {name}", quote_ident(role))),
    );
    statements
}

fn alter_role_statements(options: &AlterRoleOptions, password: Option<&str>) -> Vec<String> {
    let mut with_opts = Vec::new();
    for (value, on, off) in [
        (options.superuser, "SUPERUSER", "NOSUPERUSER"),
        (options.can_login, "LOGIN", "NOLOGIN"),
        (options.create_db, "CREATEDB", "NOCREATEDB"),
        (options.create_role, "CREATEROLE", "NOCREATEROLE"),
        (options.replication, "REPLICATION", "NOREPLICATION"),
        (options.bypass_rls, "BYPASSRLS", "NOBYPASSRLS"),
    ] {
        if let Some(value) = value {
            with_opts.push(if value { on } else { off }.to_string());
        }
    }
    if let Some(limit) = options.conn_limit {
        with_opts.push(format!("CONNECTION LIMIT {limit}"));
    }
    if let Some(password) = password {
        with_opts.push(format!("PASSWORD {}", quote_literal(password)));
    }
    if options.clear_valid_until {
        with_opts.push("VALID UNTIL 'infinity'".to_string());
    } else if let Some(valid) = options.valid_until.as_deref().filter(|v| !v.is_empty()) {
        with_opts.push(format!("VALID UNTIL {}", quote_literal(valid)));
    }
    let name = quote_ident(&options.name);
    let mut statements = Vec::new();
    if !with_opts.is_empty() {
        statements.push(format!("ALTER ROLE {name} WITH {}", with_opts.join(" ")));
    }
    statements.extend(
        options
            .grant_roles
            .iter()
            .map(|role| format!("GRANT {} TO {name}", quote_ident(role))),
    );
    statements.extend(
        options
            .revoke_roles
            .iter()
            .map(|role| format!("REVOKE {} FROM {name}", quote_ident(role))),
    );
    statements
}

fn alter_column_statements(schema: &str, table: &str, changes: &AlterColumnRequest) -> Vec<String> {
    let tbl = format!("{}.{}", quote_ident(schema), quote_ident(table));
    let col = quote_ident(&changes.old_name);
    let mut stmts: Vec<String> = Vec::new();
    if let Some(ref dt) = changes.data_type {
        let using = changes
            .using
            .as_deref()
            .map(str::trim)
            .filter(|u| !u.is_empty())
            .map(|u| format!(" USING {u}"))
            .unwrap_or_default();
        stmts.push(format!(
            "ALTER TABLE {tbl} ALTER COLUMN {col} TYPE {dt}{using}"
        ));
    }
    if let Some(not_null) = changes.set_not_null {
        let action = if not_null { "SET" } else { "DROP" };
        stmts.push(format!(
            "ALTER TABLE {tbl} ALTER COLUMN {col} {action} NOT NULL"
        ));
    }
    if changes.drop_default {
        stmts.push(format!("ALTER TABLE {tbl} ALTER COLUMN {col} DROP DEFAULT"));
    } else if let Some(ref def) = changes.new_default {
        stmts.push(format!(
            "ALTER TABLE {tbl} ALTER COLUMN {col} SET DEFAULT {def}"
        ));
    }
    if let Some(ref new_name) = changes.new_name {
        stmts.push(format!(
            "ALTER TABLE {tbl} RENAME COLUMN {col} TO {}",
            quote_ident(new_name)
        ));
    }
    stmts
}

fn view_options_clause(options: &[String]) -> String {
    if options.is_empty() {
        return String::new();
    }
    let options: Vec<String> = options
        .iter()
        .map(|option| match option.split_once('=') {
            Some((key, value)) => format!("{}={}", quote_ident(key), quote_literal(value)),
            None => quote_ident(option),
        })
        .collect();
    format!(" WITH ({})", options.join(", "))
}

async fn guarded_transaction(
    conn: &mut tokio_postgres::Client,
    statements: &[&str],
    simple: bool,
    commit: bool,
) -> Result<(), tokio_postgres::Error> {
    let tx = conn.transaction().await?;
    let tx = if tx
        .batch_execute(&session_guards(&[LOCK_GUARD]))
        .await
        .is_ok()
    {
        tx
    } else {
        tx.rollback().await?;
        let cockroach = is_cockroach(conn).await;
        let tx = conn.transaction().await?;
        if cockroach {
            tx.batch_execute(COCKROACH_TRANSACTIONAL_DDL).await?;
        }
        tx
    };
    for statement in statements {
        if simple {
            tx.batch_execute(statement).await?;
        } else {
            tx.execute(*statement, &[]).await?;
        }
    }
    if commit {
        tx.commit().await
    } else {
        tx.rollback().await
    }
}

pub(crate) async fn begin_guarded(
    conn: &tokio_postgres::Client,
    begin: &str,
    guards: &[&str],
) -> Result<(), tokio_postgres::Error> {
    if conn
        .batch_execute(&format!("{begin}; {}", session_guards(guards)))
        .await
        .is_ok()
    {
        return Ok(());
    }
    conn.batch_execute("ROLLBACK").await?;
    conn.batch_execute(&with_cockroach_ddl(begin, is_cockroach(conn).await))
        .await
}

fn with_cockroach_ddl(begin: &str, cockroach: bool) -> String {
    if cockroach {
        format!("{begin}; {COCKROACH_TRANSACTIONAL_DDL}")
    } else {
        begin.to_string()
    }
}

fn drop_extension_sql(name: &str, cascade: bool) -> String {
    format!(
        "DROP EXTENSION IF EXISTS {}{}",
        quote_ident(name),
        if cascade { " CASCADE" } else { " RESTRICT" }
    )
}

#[cfg(test)]
mod drop_extension_tests {
    #[test]
    fn drops_extensions_without_cascade_unless_requested() {
        assert_eq!(
            super::drop_extension_sql("postgis", false),
            "DROP EXTENSION IF EXISTS \"postgis\" RESTRICT"
        );
        assert_eq!(
            super::drop_extension_sql("uuid-ossp", true),
            "DROP EXTENSION IF EXISTS \"uuid-ossp\" CASCADE"
        );
    }
}

pub(crate) fn ends_transaction(sql: &str) -> bool {
    [false, true].into_iter().any(|backslash_quotes| {
        statement_heads(sql, backslash_quotes)
            .iter()
            .any(|words| match words.as_slice() {
                [first, ..]
                    if matches!(first.as_str(), "commit" | "end" | "rollback" | "abort") =>
                {
                    true
                }
                [first, second, ..] => first == "prepare" && second == "transaction",
                _ => false,
            })
    })
}

pub(crate) fn single_read_statement(sql: &str) -> bool {
    [false, true].into_iter().all(|backslash_quotes| {
        let heads = statement_heads(sql, backslash_quotes);
        let mut statements = heads.iter().filter(|words| !words.is_empty());
        let first = statements.next().and_then(|words| words.first());
        statements.next().is_none()
            && first
                .is_some_and(|word| matches!(word.as_str(), "select" | "with" | "values" | "table"))
    })
}

fn ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_' || b >= 0x80
}

fn ident_cont(b: u8) -> bool {
    ident_start(b) || b.is_ascii_digit() || b == b'$'
}

fn prefixed_literal_end(bytes: &[u8], word: &str, i: usize) -> Option<usize> {
    let (at, quote, backslash, doubled) = match (word, bytes.get(i).copied()) {
        ("e", Some(b'\'')) => (i, b'\'', true, true),
        ("b" | "x", Some(b'\'')) => (i, b'\'', false, false),
        ("u", Some(b'&')) if matches!(bytes.get(i + 1), Some(b'\'' | b'"')) => {
            (i + 1, bytes[i + 1], false, bytes[i + 1] == b'\'')
        }
        _ => return None,
    };
    Some(skip_quoted(
        bytes,
        at,
        quote,
        backslash,
        doubled,
        quote == b'\'',
    ))
}

fn requalify_outside_literals(sql: &str, from_schema: &str, to_schema: &str) -> String {
    if from_schema.is_empty() || from_schema == to_schema {
        return sql.to_string();
    }
    let bytes = sql.as_bytes();
    let quoted_from = format!("{}.", quote_ident(from_schema));
    let target = format!("{}.", quote_ident(to_schema));
    let qualifies = |at: usize| at == 0 || bytes[at - 1] != b'.';
    let mut out = String::with_capacity(sql.len());
    let mut copied = 0;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if bytes[i..].starts_with(b"--") {
            i = skip_line_comment(bytes, i);
        } else if bytes[i..].starts_with(b"/*") {
            i = skip_block_comment(bytes, i);
        } else if b == b'"' && qualifies(i) && bytes[i..].starts_with(quoted_from.as_bytes()) {
            out.push_str(&sql[copied..i]);
            out.push_str(&target);
            i += quoted_from.len();
            copied = i;
        } else if ident_start(b) {
            let start = i;
            while i < bytes.len() && ident_cont(bytes[i]) {
                i += 1;
            }
            let word = sql[start..i].to_ascii_lowercase();
            if let Some(end) = prefixed_literal_end(bytes, &word, i) {
                i = end;
            } else if word == from_schema && bytes.get(i) == Some(&b'.') && qualifies(start) {
                out.push_str(&sql[copied..start]);
                out.push_str(&target);
                i += 1;
                copied = i;
            }
        } else {
            i = match b {
                b'\'' => skip_quoted(bytes, i, b'\'', false, true, true),
                b'"' => skip_quoted(bytes, i, b'"', false, true, false),
                b'$' => skip_dollar(bytes, i),
                _ => i + 1,
            };
        }
    }
    out.push_str(&sql[copied..]);
    out
}

fn requalify_copy_definition(
    object_type: &str,
    sql: &str,
    from_schema: &str,
    to_schema: &str,
) -> String {
    if object_type == "routine" {
        super::requalify_schema(sql, from_schema, to_schema)
    } else {
        requalify_outside_literals(sql, from_schema, to_schema)
    }
}

fn statement_heads(sql: &str, backslash_quotes: bool) -> Vec<Vec<String>> {
    let bytes = sql.as_bytes();
    let mut heads = vec![Vec::new()];
    let mut open = true;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if bytes[i..].starts_with(b"--") {
            i = skip_line_comment(bytes, i);
        } else if bytes[i..].starts_with(b"/*") {
            i = skip_block_comment(bytes, i);
        } else if b.is_ascii_whitespace() || b == 0x0b {
            i += 1;
        } else if b == b';' {
            heads.push(Vec::new());
            open = true;
            i += 1;
        } else if ident_start(b) {
            let start = i;
            while i < bytes.len() && ident_cont(bytes[i]) {
                i += 1;
            }
            let word = String::from_utf8_lossy(&bytes[start..i]).to_ascii_lowercase();
            if let Some(end) = prefixed_literal_end(bytes, &word, i) {
                i = end;
                open = false;
            } else if open {
                if let Some(words) = heads.last_mut() {
                    words.push(word);
                }
            }
        } else {
            open = false;
            i = match b {
                b'\'' => skip_quoted(bytes, i, b'\'', backslash_quotes, true, true),
                b'"' => skip_quoted(bytes, i, b'"', false, true, false),
                b'$' => skip_dollar(bytes, i),
                _ => i + 1,
            };
        }
    }
    heads
}

fn skip_line_comment(bytes: &[u8], mut i: usize) -> usize {
    while i < bytes.len() && !matches!(bytes[i], b'\n' | b'\r') {
        i += 1;
    }
    i
}

fn skip_block_comment(bytes: &[u8], mut i: usize) -> usize {
    let mut depth = 0usize;
    while i < bytes.len() {
        if bytes[i..].starts_with(b"/*") {
            depth += 1;
            i += 2;
        } else if bytes[i..].starts_with(b"*/") {
            depth -= 1;
            i += 2;
            if depth == 0 {
                return i;
            }
        } else {
            i += 1;
        }
    }
    i
}

fn skip_quoted(
    bytes: &[u8],
    mut i: usize,
    quote: u8,
    backslash: bool,
    doubled: bool,
    continues: bool,
) -> usize {
    i += 1;
    while i < bytes.len() {
        if bytes[i] == quote {
            if doubled && bytes.get(i + 1) == Some(&quote) {
                i += 2;
                continue;
            }
            match continues
                .then(|| string_continuation(bytes, i + 1))
                .flatten()
            {
                Some(next) => i = next + 1,
                None => return i + 1,
            }
        } else if backslash && bytes[i] == b'\\' {
            i += 2;
        } else {
            i += 1;
        }
    }
    bytes.len()
}

fn string_continuation(bytes: &[u8], mut i: usize) -> Option<usize> {
    loop {
        match bytes.get(i) {
            Some(b' ' | b'\t' | 0x0c) => i += 1,
            Some(b'-') if bytes.get(i + 1) == Some(&b'-') => i = skip_line_comment(bytes, i),
            _ => break,
        }
    }
    if !matches!(bytes.get(i), Some(b'\n' | b'\r')) {
        return None;
    }
    loop {
        match bytes.get(i) {
            Some(b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c) => i += 1,
            Some(b'-') if bytes.get(i + 1) == Some(&b'-') => i = skip_line_comment(bytes, i),
            Some(b'\'') => return Some(i),
            _ => return None,
        }
    }
}

fn skip_dollar(bytes: &[u8], i: usize) -> usize {
    let mut end = i + 1;
    if bytes.get(end).is_some_and(|b| b.is_ascii_digit()) {
        while bytes.get(end).is_some_and(|b| b.is_ascii_digit()) {
            end += 1;
        }
        return end;
    }
    if bytes
        .get(end)
        .is_some_and(|&b| b.is_ascii_alphabetic() || b == b'_' || b >= 0x80)
    {
        while bytes
            .get(end)
            .is_some_and(|&b| b.is_ascii_alphanumeric() || b == b'_' || b >= 0x80)
        {
            end += 1;
        }
    }
    if bytes.get(end) != Some(&b'$') {
        return i + 1;
    }
    let tag = &bytes[i..=end];
    bytes[end + 1..]
        .windows(tag.len())
        .position(|window| window == tag)
        .map(|offset| end + 1 + offset + tag.len())
        .unwrap_or(bytes.len())
}

pub(crate) fn read_only_batch_guard(sql: &str) -> Result<(), String> {
    if ends_transaction(sql) {
        return Err("Lesemodus: Transaktionsbefehle (COMMIT, ROLLBACK, END, ABORT, PREPARE TRANSACTION) sind auf schreibgeschützten Verbindungen nicht erlaubt.".to_string());
    }
    Ok(())
}

#[derive(Default)]
pub(crate) struct SimpleResult {
    columns: Option<Vec<String>>,
    rows: Vec<serde_json::Value>,
    rows_affected: Option<u64>,
    collecting: bool,
    limit: Option<usize>,
}

impl SimpleResult {
    fn describe(&mut self, names: Vec<String>) {
        self.collecting = self.columns.is_none();
        if self.collecting {
            self.columns = Some(super::unique_column_names(names));
        }
    }

    fn full(&self) -> bool {
        self.limit.is_some_and(|limit| self.rows.len() >= limit)
    }

    #[cfg(test)]
    fn row(&mut self, values: Vec<Option<String>>) {
        if !self.collecting || self.full() {
            return;
        }
        let Some(columns) = &self.columns else {
            return;
        };
        let mut values = values.into_iter();
        let object = columns
            .iter()
            .map(|column| {
                let value = values
                    .next()
                    .flatten()
                    .map(serde_json::Value::String)
                    .unwrap_or(serde_json::Value::Null);
                (column.clone(), value)
            })
            .collect();
        self.rows.push(serde_json::Value::Object(object));
    }

    fn complete(&mut self, count: u64) {
        self.collecting = false;
        self.rows_affected = Some(count);
    }

    pub(crate) fn push(&mut self, message: SimpleQueryMessage) -> bool {
        match message {
            SimpleQueryMessage::RowDescription(columns) => {
                self.describe(columns.iter().map(|c| c.name().to_string()).collect())
            }
            SimpleQueryMessage::Row(row) => {
                if self.columns.is_none() {
                    self.describe(row.columns().iter().map(|c| c.name().to_string()).collect());
                }
                if !self.collecting || self.full() {
                    return self.collecting;
                }
                let Some(columns) = &self.columns else {
                    return false;
                };
                let mut object = serde_json::Map::with_capacity(columns.len());
                for (index, column) in columns.iter().enumerate() {
                    let value = row
                        .try_get(index)
                        .ok()
                        .flatten()
                        .map(|text| serde_json::Value::String(text.to_string()))
                        .unwrap_or(serde_json::Value::Null);
                    object.insert(column.clone(), value);
                }
                self.rows.push(serde_json::Value::Object(object));
            }
            SimpleQueryMessage::CommandComplete(count) => self.complete(count),
            _ => {}
        }
        false
    }

    pub(crate) fn finish(self, start: std::time::Instant) -> QueryResult {
        QueryResult {
            columns: self.columns.unwrap_or_default(),
            rows: self.rows,
            rows_affected: self.rows_affected,
            execution_time_ms: start.elapsed().as_millis() as u64,
            truncated: false,
        }
    }
}

pub(crate) async fn run_simple_query(
    client: &tokio_postgres::Client,
    sql: &str,
) -> Result<QueryResult, String> {
    run_capped_query(client, sql, None).await
}

async fn run_capped_query(
    client: &tokio_postgres::Client,
    sql: &str,
    stop: Option<&CapStop<'_>>,
) -> Result<QueryResult, String> {
    let start = std::time::Instant::now();
    let mut result = SimpleResult {
        limit: Some(super::execution::row_limit()),
        ..SimpleResult::default()
    };
    read_messages(client, sql, stop, |message| result.push(message)).await?;
    Ok(result.finish(start))
}

const CAP_GRACE: std::time::Duration = std::time::Duration::from_millis(10);
const CAP_STOP_SQL_BYTES: usize = 64 * 1024;

const CAP_STOP_PROBE: &str = r#"named AS (
    SELECT c.oid
    FROM pg_class c, (SELECT lower(sql) AS text, regexp_split_to_array(lower(sql), '[^[:alnum:]_]+') AS words FROM q) s
    WHERE c.relkind IN ('v', 'r', 'p')
      AND (lower(c.relname) = ANY(s.words)
        OR ((c.relname ~ '[^[:alnum:]_]' OR octet_length(c.relname) > 59)
          AND position(replace(lower(c.relname), '"', '""') IN s.text) > 0))
), used(class, id) AS (
    SELECT 'pg_class'::regclass::oid, oid FROM named
    UNION
    SELECT d.refclassid, d.refobjid
    FROM used u
    CROSS JOIN LATERAL (
        SELECT 'pg_rewrite'::regclass::oid AS class, r.oid AS id
        FROM pg_rewrite r JOIN pg_class v ON v.oid = r.ev_class AND v.relkind = 'v'
        WHERE r.ev_class = u.id AND r.ev_type = '1'
        UNION ALL
        SELECT 'pg_policy'::regclass::oid, p.oid FROM pg_policy p WHERE p.polrelid = u.id
    ) o
    JOIN pg_depend d ON d.classid = o.class AND d.objid = o.id
      AND d.refclassid IN ('pg_class'::regclass, 'pg_proc'::regclass)
    WHERE u.class = 'pg_class'::regclass
), source AS (
    SELECT lower(string_agg(part, ' ')) AS text
    FROM (
        SELECT sql AS part FROM q
        UNION ALL
        SELECT pg_get_viewdef(v.oid) FROM used u JOIN pg_class v ON v.oid = u.id AND v.relkind = 'v'
        WHERE u.class = 'pg_class'::regclass
        UNION ALL
        SELECT pg_get_expr(p.polqual, p.polrelid) FROM used u JOIN pg_policy p ON p.polrelid = u.id
        WHERE u.class = 'pg_class'::regclass
    ) parts
), writers AS (
    SELECT oid, proname FROM pg_proc WHERE provolatile = 'v'
    UNION
    SELECT g.oid, g.proname
    FROM pg_aggregate a
    JOIN pg_proc g ON g.oid = a.aggfnoid
    JOIN pg_proc s ON s.provolatile = 'v'
      AND s.oid IN (a.aggtransfn, a.aggfinalfn, a.aggcombinefn, a.aggmtransfn, a.aggminvtransfn, a.aggmfinalfn)
)
SELECT (SELECT count(*) > 0 AND bool_and(backend_xid IS NULL) FROM pg_stat_activity, q
        WHERE usename = session_user AND state = 'active' AND left(query, 64) = left(q.sql, 64))
  AND NOT EXISTS (
    SELECT 1
    FROM writers f, (SELECT text, regexp_split_to_array(text, '[^[:alnum:]_]+') AS words FROM source) s
    WHERE lower(f.proname) = ANY(s.words)
      OR ((f.proname ~ '[^[:alnum:]_]' OR octet_length(f.proname) > 59)
        AND position(replace(lower(f.proname), '"', '""') IN s.text) > 0)
      OR position('u&"' IN s.text) > 0)
  AND NOT EXISTS (
    SELECT 1 FROM used u JOIN writers f ON f.oid = u.id WHERE u.class = 'pg_proc'::regclass)
  AND NOT EXISTS (
    SELECT 1 FROM writers f JOIN pg_operator o ON o.oprcode = f.oid, source s
    WHERE position(o.oprname IN s.text) > 0)
  AND NOT EXISTS (SELECT 1 FROM pg_cast c JOIN writers f ON f.oid = c.castfunc)
  AND NOT EXISTS (
    SELECT 1
    FROM pg_constraint c
    JOIN pg_depend d ON d.classid = 'pg_constraint'::regclass AND d.objid = c.oid
      AND d.refclassid = 'pg_proc'::regclass
    JOIN writers f ON f.oid = d.refobjid
    WHERE c.contypid <> 0)"#;

struct CapStop<'a> {
    config: &'a tokio_postgres::Config,
    ssl: &'a super::connection::PgTls,
    sql: &'a str,
    grace: std::time::Duration,
    requested: std::sync::atomic::AtomicBool,
}

impl CapStop<'_> {
    fn requested(&self) -> bool {
        self.requested.load(std::sync::atomic::Ordering::Acquire)
    }

    async fn stop(&self, client: &tokio_postgres::Client) -> bool {
        tokio::time::sleep(self.grace).await;
        let Ok(probe) = super::execution::connect_postgres(self.config, self.ssl).await else {
            return false;
        };
        let sql = self.sql.replace('\\', "\\\\").replace('\'', "''");
        let check = format!("WITH RECURSIVE q AS (SELECT E'{sql}'::text AS sql), {CAP_STOP_PROBE}");
        let unwritten = probe.simple_query(&check).await.is_ok_and(|messages| {
            messages.iter().any(|message| {
                matches!(message, SimpleQueryMessage::Row(row) if row.get(0) == Some("t"))
            })
        });
        let Ok(tls) = super::connection::tls_connector(self.ssl) else {
            return false;
        };
        if !unwritten {
            return false;
        }
        self.requested
            .store(true, std::sync::atomic::Ordering::Release);
        client.cancel_token().cancel_query(tls).await.is_ok()
    }
}

async fn read_messages(
    client: &tokio_postgres::Client,
    sql: &str,
    stop: Option<&CapStop<'_>>,
    mut push: impl FnMut(SimpleQueryMessage) -> bool,
) -> Result<(), String> {
    let failed = |error| copy_hint(sql, map_pg_err(error));
    let messages = client.simple_query_raw(sql).await.map_err(failed)?;
    futures_util::pin_mut!(messages);
    let stopped = async {
        match stop {
            Some(stop) => stop.stop(client).await,
            None => false,
        }
    };
    futures_util::pin_mut!(stopped);
    let mut stopping = false;
    let mut stoppable = stop.is_some();
    loop {
        let message = tokio::select! {
            biased;
            done = &mut stopped, if stopping => {
                if done {
                    return Ok(());
                }
                stopping = false;
                continue;
            }
            message = messages.try_next() => message,
        };
        match message {
            Ok(Some(message)) => {
                if push(message) && stoppable {
                    stoppable = false;
                    stopping = true;
                }
            }
            Ok(None) => return Ok(()),
            Err(error)
                if stop.is_some_and(CapStop::requested)
                    && error.code() == Some(&tokio_postgres::error::SqlState::QUERY_CANCELED) =>
            {
                return Ok(());
            }
            Err(error) => return Err(failed(error)),
        }
    }
}

pub(crate) async fn run_simple_text(
    client: &tokio_postgres::Client,
    sql: &str,
) -> Result<super::TextRows, String> {
    let failed = |error| copy_hint(sql, map_pg_err(error));
    let messages = client.simple_query_raw(sql).await.map_err(failed)?;
    futures_util::pin_mut!(messages);
    let limit = super::execution::row_limit();
    let mut out = super::TextRows::default();
    let mut described = false;
    let mut collecting = false;
    while let Some(message) = messages.try_next().await.map_err(failed)? {
        match message {
            SimpleQueryMessage::RowDescription(columns) => {
                collecting = !described;
                if collecting {
                    out.columns = super::unique_column_names(
                        columns.iter().map(|c| c.name().to_string()).collect(),
                    );
                    described = true;
                }
            }
            SimpleQueryMessage::Row(row) => {
                if !described {
                    out.columns = super::unique_column_names(
                        row.columns().iter().map(|c| c.name().to_string()).collect(),
                    );
                    described = true;
                    collecting = true;
                }
                if !collecting {
                    continue;
                }
                if out.rows.len() >= limit {
                    out.truncated = true;
                    continue;
                }
                out.rows.push(
                    (0..out.columns.len())
                        .map(|index| row.try_get(index).ok().flatten().map(str::to_string))
                        .collect(),
                );
            }
            SimpleQueryMessage::CommandComplete(_) => collecting = false,
            _ => {}
        }
    }
    Ok(out)
}

async fn run_simple_query_json(
    client: &tokio_postgres::Client,
    sql: &str,
    cap: Option<usize>,
    stop: Option<&CapStop<'_>>,
) -> Result<super::RawQueryResult, String> {
    use super::json_stream::{
        preencode_keys, push_json_string, write_columns_header, write_query_result_footer,
    };
    let start = std::time::Instant::now();
    let limit = cap.unwrap_or_else(super::execution::row_limit);
    let mut out = String::new();
    let mut encoded_keys: Vec<String> = Vec::new();
    let mut described = false;
    let mut collecting = false;
    let mut row_count: u64 = 0;
    let mut rows_affected: Option<u64> = None;
    let mut truncated = false;

    let init_columns = |names: Vec<String>,
                        out: &mut String,
                        encoded_keys: &mut Vec<String>,
                        described: &mut bool,
                        collecting: &mut bool| {
        *collecting = !*described;
        if *collecting {
            let unique = super::unique_column_names(names);
            out.reserve(64 + unique.len().max(1) * 32);
            write_columns_header(out, &unique);
            *encoded_keys = preencode_keys(&unique);
            *described = true;
        }
    };

    read_messages(client, sql, stop, |message| {
        match message {
            SimpleQueryMessage::RowDescription(columns) => {
                init_columns(
                    columns.iter().map(|c| c.name().to_string()).collect(),
                    &mut out,
                    &mut encoded_keys,
                    &mut described,
                    &mut collecting,
                );
            }
            SimpleQueryMessage::Row(row) => {
                if !described {
                    init_columns(
                        row.columns().iter().map(|c| c.name().to_string()).collect(),
                        &mut out,
                        &mut encoded_keys,
                        &mut described,
                        &mut collecting,
                    );
                }
                if !collecting {
                    return false;
                }
                if (row_count as usize) >= limit {
                    truncated = cap.is_some();
                    return true;
                }
                if row_count > 0 {
                    out.push(',');
                }
                out.push('{');
                for (index, key) in encoded_keys.iter().enumerate() {
                    out.push_str(key);
                    match row.try_get(index).ok().flatten() {
                        Some(text) => push_json_string(&mut out, text),
                        None => out.push_str("null"),
                    }
                }
                out.push('}');
                row_count += 1;
            }
            SimpleQueryMessage::CommandComplete(count) => {
                collecting = false;
                rows_affected = Some(count);
            }
            _ => {}
        }
        false
    })
    .await?;
    if !described {
        write_columns_header(&mut out, &[]);
    }
    write_query_result_footer(
        &mut out,
        rows_affected,
        start.elapsed().as_millis() as u64,
        truncated,
    );
    Ok(super::RawQueryResult {
        json: out,
        row_count,
        rows_affected,
        truncated,
    })
}

fn privilege_fits(object_type: &str, privilege: &str) -> bool {
    let allowed: &[&str] = match object_type {
        "schema" => &["USAGE", "CREATE"],
        "sequence" => &["USAGE", "SELECT", "UPDATE"],
        _ => &[
            "SELECT",
            "INSERT",
            "UPDATE",
            "DELETE",
            "TRUNCATE",
            "REFERENCES",
            "TRIGGER",
        ],
    };
    privilege == "ALL PRIVILEGES" || allowed.contains(&privilege)
}

fn copy_hint(sql: &str, error: String) -> String {
    let lower = sql.to_ascii_lowercase();
    if (error.contains("unexpected message from server") || lower.trim_start().starts_with("copy"))
        && lower.contains("copy")
        && (lower.contains("stdin") || lower.contains("stdout"))
    {
        return "COPY … FROM STDIN/TO STDOUT wird hier nicht unterstützt. Export: SELECT mit -o csv, Import: in der App über Import.".to_string();
    }
    error
}

pub(crate) fn table_page_sql(
    schema: &str,
    table: &str,
    where_clause: &str,
    order: Option<(&str, bool)>,
    with_ctid: bool,
    primary_key: &[String],
) -> String {
    let keys = super::stable_order_terms(order, primary_key, quote_ident);
    let list = |alias: &str| {
        keys.iter()
            .map(|key| format!("{alias}.{key}"))
            .collect::<Vec<_>>()
    };
    let inner_order = super::order_clause(where_clause, &list("t"));
    let outer_order = if super::filter_order_start(where_clause).is_some() {
        String::new()
    } else {
        super::order_clause("", &list("p"))
    };
    let ctid = if with_ctid {
        ", t.ctid::text || '@' || t.tableoid::text || '@' || t.xmin::text AS \"__ctid__\""
    } else {
        ""
    };
    format!(
        "SELECT row_to_json(p) FROM (SELECT t.*{ctid} FROM {}.{} AS t{where_clause}{inner_order} LIMIT $1 OFFSET $2) AS p{outer_order}",
        quote_ident(schema),
        quote_ident(table),
    )
}

fn deep_page_sql(
    schema: &str,
    table: &str,
    order: Option<(&str, bool)>,
    primary_key: &[String],
    join_keys: &[String],
) -> String {
    let target = relation_name(schema, table);
    let keys = join_keys
        .iter()
        .map(|key| quote_ident(key))
        .collect::<Vec<_>>()
        .join(", ");
    let sort =
        super::stable_order_terms(order, primary_key, |key| format!("t.{}", quote_ident(key)))
            .join(", ");
    let outer =
        super::stable_order_terms(order, primary_key, |key| format!("p.{}", quote_ident(key)))
            .join(", ");
    format!(
        "SELECT row_to_json(p) FROM (SELECT t.*, t.ctid::text || '@' || t.tableoid::text || '@' || \
         t.xmin::text AS \"__ctid__\" FROM (SELECT {keys} FROM {target} t ORDER BY {sort} LIMIT $1 OFFSET $2) page \
         JOIN {target} t USING ({keys})) p ORDER BY {outer}"
    )
}

pub(super) struct TablePage<'a> {
    pub(super) after: Option<&'a super::PageBoundary>,
    pub(super) schema: &'a str,
    pub(super) table: &'a str,
    pub(super) where_sql: &'a str,
    pub(super) order_by: Option<&'a str>,
    pub(super) order_desc: bool,
    pub(super) is_view: bool,
    pub(super) limit: i64,
    pub(super) offset: i64,
    pub(super) server: PgServer,
}

impl TablePage<'_> {
    pub(super) async fn read<C: tokio_postgres::GenericClient + Sync>(
        &self,
        conn: &C,
        rollback_to: Option<&'static str>,
    ) -> Result<TableData, String> {
        self.read_cached(conn, rollback_to, None).await
    }

    async fn read_cached<C: tokio_postgres::GenericClient + Sync>(
        &self,
        conn: &C,
        rollback_to: Option<&'static str>,
        cache: Option<&BrowseMetaCache>,
    ) -> Result<TableData, String> {
        let (columns, data_rows) = self.query_rows_cached(conn, rollback_to, cache).await?;
        let rows: Vec<serde_json::Value> = data_rows
            .iter()
            .map(|row| row.get::<_, super::exact_number::ExactJson>(0).0)
            .collect();
        Ok(TableData { columns, rows })
    }

    async fn read_json_cached<C: tokio_postgres::GenericClient + Sync>(
        &self,
        conn: &C,
        rollback_to: Option<&'static str>,
        cache: Option<&BrowseMetaCache>,
    ) -> Result<String, String> {
        use super::json_stream::{write_columns_header, write_table_data_footer};
        let (columns, data_rows) = self.query_rows_cached(conn, rollback_to, cache).await?;
        let mut out = String::with_capacity(64 + data_rows.len() * columns.len().max(1) * 20);
        write_columns_header(&mut out, &columns);
        for (index, row) in data_rows.iter().enumerate() {
            if index > 0 {
                out.push(',');
            }
            let raw = row.get::<_, super::exact_number::ExactJsonRaw>(0).0;
            out.push_str(&raw);
        }
        write_table_data_footer(&mut out);
        Ok(out)
    }

    async fn query_rows_cached<C: tokio_postgres::GenericClient + Sync>(
        &self,
        conn: &C,
        rollback_to: Option<&'static str>,
        cache: Option<&BrowseMetaCache>,
    ) -> Result<(Vec<String>, Vec<tokio_postgres::Row>), String> {
        let (schema, table, where_sql) = (self.schema, self.table, self.where_sql);
        let (limit, offset, is_view) = (self.limit, self.offset, self.is_view);
        let deep = self.server == PgServer::Native
            && !is_view
            && offset >= 4096
            && limit > 0
            && limit <= 1000
            && where_sql.is_empty();
        let explicit_order = self.order_by.is_some() || deep;
        let cache_key = (schema.to_string(), table.to_string(), explicit_order);
        let mut from_cache = false;
        let mut meta = cache.and_then(|store| {
            let guard = store.lock().ok()?;
            let entry = guard.get(&cache_key)?;
            if entry.loaded_at.elapsed() < BROWSE_META_TTL {
                from_cache = true;
                Some(entry.clone())
            } else {
                None
            }
        });
        loop {
            let current = match meta.take() {
                Some(entry) => entry,
                None => {
                    let column_rows = conn
                        .query(&self.server.columns_sql(explicit_order), &[&schema, &table])
                        .await
                        .map_err(map_pg_err)?;
                    let built = PgBrowseMeta {
                        has_row_ids: has_row_ids(&column_rows),
                        can_deep_join: column_rows.first().is_some_and(|row| row.get::<_, bool>(5)),
                        columns: column_rows
                            .iter()
                            .map(|row| PgBrowseColumn {
                                name: row.get(0),
                                data_type: row.get(1),
                                pk_default: row.get(2),
                                pk_explicit: row.get(4),
                                text_sortable: row.get(6),
                            })
                            .collect(),
                        loaded_at: std::time::Instant::now(),
                    };
                    if let Some(store) = cache {
                        if let Ok(mut guard) = store.lock() {
                            if guard.len() >= BROWSE_META_MAX {
                                guard.retain(|_, v| v.loaded_at.elapsed() < BROWSE_META_TTL);
                            }
                            guard.insert(cache_key.clone(), built.clone());
                        }
                    }
                    from_cache = false;
                    built
                }
            };
            let columns: Vec<String> = current.columns.iter().map(|c| c.name.clone()).collect();
            let order = self
                .order_by
                .filter(|column| columns.iter().any(|name| name == column))
                .map(|column| (column, self.order_desc));
            let pk_for = |explicit: bool| -> Vec<String> {
                current
                    .columns
                    .iter()
                    .filter(|col| {
                        if explicit {
                            col.pk_explicit
                        } else {
                            col.pk_default
                        }
                    })
                    .map(|col| col.name.clone())
                    .collect()
            };
            let primary_key = pk_for(order.is_some());
            let with_ctid = !is_view && current.has_row_ids;
            let join_keys = if deep && current.can_deep_join {
                pk_for(true)
            } else {
                Vec::new()
            };
            let boundary = self.after.filter(|a| {
                join_keys.len() == 1
                    && join_keys[0] == a.key
                    && primary_key == join_keys
                    && current.columns.iter().any(|col| {
                        col.name == a.key
                            && matches!(col.data_type.as_str(), "integer" | "bigint" | "smallint")
                    })
            });
            let mut params: Vec<&(dyn tokio_postgres::types::ToSql + Sync)> = vec![&limit, &offset];
            let seek = boundary.and_then(|a| {
                let key = format!("t.{}", quote_ident(&a.key));
                let predicate = match order {
                    Some((name, desc)) if name != a.key => {
                        let text_sort = current.columns.iter().any(|col| {
                            col.name == name
                                && col.text_sortable
                                && matches!(col.data_type.as_str(), "text" | "character varying")
                        });
                        if !text_sort {
                            return None;
                        }
                        let value = a.sort_text.as_ref()?;
                        params = vec![&limit, &a.value, value];
                        let col = format!("t.{}", quote_ident(name));
                        if desc {
                            format!("{col} <= $3::text AND ({col} < $3::text OR {key} > $2::bigint)")
                        } else {
                            format!("({col}, {key}) > ($3::text, $2::bigint)")
                        }
                    }
                    _ => {
                        params = vec![&limit, &a.value];
                        let cmp = if order.is_some_and(|(_, desc)| desc) {
                            "<"
                        } else {
                            ">"
                        };
                        format!("{key} {cmp} $2::bigint")
                    }
                };
                let sort = super::stable_order_terms(order, &primary_key, |col| {
                    format!("t.{}", quote_ident(col))
                })
                .join(", ");
                let outer = super::stable_order_terms(order, &primary_key, |col| {
                    format!("p.{}", quote_ident(col))
                })
                .join(", ");
                let target = relation_name(schema, table);
                Some(format!("SELECT row_to_json(p) FROM (SELECT t.*, t.ctid::text || '@' || t.tableoid::text || '@' || t.xmin::text AS \"__ctid__\" FROM {target} t WHERE {predicate} ORDER BY {sort} LIMIT $1) p ORDER BY {outer}"))
            });
            let sql = seek.unwrap_or_else(|| {
                if join_keys.is_empty() {
                    table_page_sql(schema, table, where_sql, order, with_ctid, &primary_key)
                } else {
                    deep_page_sql(schema, table, order, &primary_key, &join_keys)
                }
            });
            let data_rows = match conn.query(&sql, &params).await {
                Ok(rows) => rows,
                Err(e)
                    if from_cache
                        && matches!(
                            e.code(),
                            Some(&tokio_postgres::error::SqlState::UNDEFINED_COLUMN)
                                | Some(&tokio_postgres::error::SqlState::INVALID_COLUMN_REFERENCE)
                        ) =>
                {
                    if let Some(rollback) = rollback_to {
                        conn.batch_execute(rollback).await.map_err(map_pg_err)?;
                    }
                    if let Some(store) = cache {
                        if let Ok(mut guard) = store.lock() {
                            guard.remove(&cache_key);
                        }
                    }
                    continue;
                }
                Err(e)
                    if with_ctid
                        && matches!(
                            e.code(),
                            Some(&tokio_postgres::error::SqlState::UNDEFINED_COLUMN)
                                | Some(&tokio_postgres::error::SqlState::INVALID_COLUMN_REFERENCE)
                        ) =>
                {
                    if let Some(rollback) = rollback_to {
                        conn.batch_execute(rollback).await.map_err(map_pg_err)?;
                    }
                    let sql = table_page_sql(schema, table, where_sql, order, false, &primary_key);
                    conn.query(&sql, &[&limit, &offset])
                        .await
                        .map_err(map_pg_err)?
                }
                Err(e) => return Err(map_pg_err(e)),
            };
            return Ok((columns, data_rows));
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) enum PgServer {
    Native,
    Cockroach,
    #[default]
    Compatible,
}

impl PgServer {
    fn from_version(version: &str) -> Self {
        if version.starts_with("CockroachDB") {
            Self::Cockroach
        } else if version.starts_with("PostgreSQL ")
            && ![
                "Redshift",
                "Greenplum",
                "Yugabyte",
                "YB-",
                "Materialize",
                "QuestDB",
                "RisingWave",
            ]
            .iter()
            .any(|product| version.contains(product))
        {
            Self::Native
        } else {
            Self::Compatible
        }
    }

    pub(crate) async fn detect(
        conn: &tokio_postgres::Client,
    ) -> Result<Self, tokio_postgres::Error> {
        let version = conn.query_one("SELECT version()", &[]).await?;
        Ok(Self::from_version(version.get(0)))
    }

    pub(crate) fn columns_sql(self, explicit_order: bool) -> String {
        let tie_key = if explicit_order && self == Self::Native {
            "COALESCE(pk.indisvalid AND \
              (c.relkind = 'p' OR (c.relkind = 'r' AND NOT EXISTS ( \
                SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhparent = c.oid \
              ))) AND EXISTS ( \
                SELECT 1 FROM pg_catalog.pg_constraint k \
                WHERE k.conindid = pk.indexrelid AND k.conrelid = c.oid \
                  AND k.contype = 'p' AND NOT k.condeferrable AND a.attnum = ANY(k.conkey) \
              ), false)"
        } else {
            "false"
        };
        let late_lookup = if self == Self::Native && explicit_order {
            "c.relkind = 'r' AND NOT c.relrowsecurity AND NOT c.relhassubclass"
        } else {
            "false"
        };
        let sql = format!(
            "SELECT a.attname::text, \
                format_type(CASE WHEN ty.typtype = 'd' THEN ty.typbasetype ELSE a.atttypid END, NULL), \
                COALESCE(a.attnum = ANY(pk.indkey), false), c.relkind = 'f', {tie_key}, {late_lookup}, a.attnotnull \
             FROM pg_catalog.pg_attribute a \
             JOIN pg_catalog.pg_class c ON c.oid = a.attrelid \
             JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
             JOIN pg_catalog.pg_type ty ON ty.oid = a.atttypid \
             LEFT JOIN pg_catalog.pg_index pk ON pk.indrelid = c.oid AND pk.indisprimary \
             WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped \
               AND NOT COALESCE((to_jsonb(a) ->> 'attishidden')::boolean, false) \
             ORDER BY a.attnum"
        );
        visible_columns(&sql, self == Self::Cockroach).into_owned()
    }
}

const HIDDEN_ATTRIBUTE_FILTER: &str =
    "AND NOT COALESCE((to_jsonb(a) ->> 'attishidden')::boolean, false) ";
const HIDDEN_COLUMN_FILTER: &str = "AND COALESCE(to_jsonb(c) ->> 'is_hidden', 'NO') <> 'YES' ";

const NATIVE_TABLE_COLUMNS_SQL: &str = "SELECT n.nspname, c.relname, a.attname, \
     CASE WHEN t.typtype = 'd' THEN CASE WHEN bt.typelem <> 0 AND bt.typlen = -1 THEN 'ARRAY' \
       WHEN nbt.nspname = 'pg_catalog' THEN pg_catalog.format_type(t.typbasetype, NULL) \
       ELSE 'USER-DEFINED' END \
     WHEN t.typelem <> 0 AND t.typlen = -1 THEN 'ARRAY' \
     WHEN nt.nspname = 'pg_catalog' THEN pg_catalog.format_type(a.atttypid, NULL) \
     ELSE 'USER-DEFINED' END \
     FROM pg_catalog.pg_attribute a \
     JOIN pg_catalog.pg_class c ON c.oid = a.attrelid \
     JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
     JOIN pg_catalog.pg_type t ON t.oid = a.atttypid \
     JOIN pg_catalog.pg_namespace nt ON nt.oid = t.typnamespace \
     LEFT JOIN (pg_catalog.pg_type bt JOIN pg_catalog.pg_namespace nbt ON nbt.oid = bt.typnamespace) \
       ON t.typtype = 'd' AND t.typbasetype = bt.oid \
     WHERE c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped \
       AND n.nspname NOT IN ('pg_catalog', 'information_schema') \
       AND n.oid <> pg_catalog.pg_my_temp_schema() AND NOT pg_catalog.pg_is_other_temp_schema(n.oid) \
       AND (pg_catalog.pg_has_role(c.relowner, 'USAGE') \
         OR pg_catalog.has_column_privilege(c.oid, a.attnum, 'SELECT, INSERT, UPDATE, REFERENCES')) \
     ORDER BY n.nspname, c.relname, a.attnum";

const NATIVE_SCHEMA_TABLE_COLUMNS_SQL: &str = "SELECT n.nspname, c.relname, a.attname, \
     CASE WHEN t.typtype = 'd' THEN CASE WHEN bt.typelem <> 0 AND bt.typlen = -1 THEN 'ARRAY' \
       WHEN nbt.nspname = 'pg_catalog' THEN pg_catalog.format_type(t.typbasetype, NULL) \
       ELSE 'USER-DEFINED' END \
     WHEN t.typelem <> 0 AND t.typlen = -1 THEN 'ARRAY' \
     WHEN nt.nspname = 'pg_catalog' THEN pg_catalog.format_type(a.atttypid, NULL) \
     ELSE 'USER-DEFINED' END \
     FROM pg_catalog.pg_attribute a \
     JOIN pg_catalog.pg_class c ON c.oid = a.attrelid \
     JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
     JOIN pg_catalog.pg_type t ON t.oid = a.atttypid \
     JOIN pg_catalog.pg_namespace nt ON nt.oid = t.typnamespace \
     LEFT JOIN (pg_catalog.pg_type bt JOIN pg_catalog.pg_namespace nbt ON nbt.oid = bt.typnamespace) \
       ON t.typtype = 'd' AND t.typbasetype = bt.oid \
     WHERE c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped \
       AND n.nspname = $1 \
       AND (pg_catalog.pg_has_role(c.relowner, 'USAGE') \
         OR pg_catalog.has_column_privilege(c.oid, a.attnum, 'SELECT, INSERT, UPDATE, REFERENCES')) \
     ORDER BY n.nspname, c.relname, a.attnum";

const NATIVE_ER_COLUMNS_SQL: &str = "SELECT n.nspname, c.relname, a.attname, \
     CASE WHEN t.typtype = 'd' THEN CASE WHEN bt.typelem <> 0 AND bt.typlen = -1 THEN 'ARRAY' \
       WHEN nbt.nspname = 'pg_catalog' THEN pg_catalog.format_type(t.typbasetype, NULL) \
       ELSE 'USER-DEFINED' END \
     WHEN t.typelem <> 0 AND t.typlen = -1 THEN 'ARRAY' \
     WHEN nt.nspname = 'pg_catalog' THEN pg_catalog.format_type(a.atttypid, NULL) \
     ELSE 'USER-DEFINED' END, \
     CASE WHEN a.attnotnull OR (t.typtype = 'd' AND t.typnotnull) THEN 'NO' ELSE 'YES' END, \
     COALESCE(a.attnum = ANY(pk.conkey), false) \
     FROM pg_catalog.pg_attribute a \
     JOIN pg_catalog.pg_class c ON c.oid = a.attrelid \
     JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
     JOIN pg_catalog.pg_type t ON t.oid = a.atttypid \
     JOIN pg_catalog.pg_namespace nt ON nt.oid = t.typnamespace \
     LEFT JOIN (pg_catalog.pg_type bt JOIN pg_catalog.pg_namespace nbt ON nbt.oid = bt.typnamespace) \
       ON t.typtype = 'd' AND t.typbasetype = bt.oid \
     LEFT JOIN pg_catalog.pg_constraint pk ON pk.conrelid = c.oid AND pk.contype = 'p' \
     WHERE c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped \
       AND n.nspname = $1 \
       AND (pg_catalog.pg_has_role(c.relowner, 'USAGE') \
         OR pg_catalog.has_column_privilege(c.oid, a.attnum, 'SELECT, INSERT, UPDATE, REFERENCES')) \
     ORDER BY n.nspname, c.relname, a.attnum";

pub(crate) fn visible_columns(sql: &str, cockroach: bool) -> std::borrow::Cow<'_, str> {
    if cockroach {
        sql.into()
    } else {
        sql.replace(HIDDEN_ATTRIBUTE_FILTER, "")
            .replace(HIDDEN_COLUMN_FILTER, "")
            .into()
    }
}

pub(crate) fn has_row_ids(rows: &[tokio_postgres::Row]) -> bool {
    !rows.first().is_some_and(|row| row.get::<_, bool>(3))
}

pub(crate) const LOCK_GUARD: &str = "lock_timeout = '5s'";
pub(crate) const STREAM_IDLE_GUARD: &str = "idle_in_transaction_session_timeout = '5min'";
pub(crate) const TRANSACTION_IDLE_GUARD: &str = "idle_in_transaction_session_timeout = '30min'";

pub(crate) const COCKROACH_TRANSACTIONAL_DDL: &str =
    "SELECT set_config('autocommit_before_ddl', 'off', true) WHERE version() LIKE 'CockroachDB%'";

pub(crate) async fn is_cockroach(conn: &tokio_postgres::Client) -> bool {
    conn.query_one("SELECT version() LIKE 'CockroachDB%'", &[])
        .await
        .is_ok_and(|row| row.get::<_, bool>(0))
}

async fn cockroach_hint(conn: &tokio_postgres::Client, error: String, hint: &str) -> String {
    if is_cockroach(conn).await {
        format!("CockroachDB: {hint}")
    } else {
        error
    }
}

const COCKROACH_REPLICATION: &str =
    "Publikationen und Subskriptionen gibt es nicht; Änderungsfeeds über CREATE CHANGEFEED.";

const COCKROACH_SESSIONS_SQL: &str = "SELECT pg_backend_pid::int4, user_name, current_database(), \
        COALESCE(application_name, ''), split_part(client_address, ':', 1), lower(status), \
        COALESCE(left(active_queries, 4000), ''), active_query_start::text, NULL::text, NULL::text, \
        session_id = current_setting('session_id'), ARRAY[]::int4[], NULL::int4, \
        session_start::text, NULL::text, kv_txn, NULL::text, 'client backend' \
     FROM crdb_internal.cluster_sessions WHERE session_end IS NULL \
     ORDER BY active_query_start NULLS LAST";

const COCKROACH_LOCKS_SQL: &str = "SELECT COALESCE(s.pg_backend_pid, 0)::int4, 'row', \
        l.database_name || '.' || l.schema_name || '.' || l.table_name, l.lock_strength, l.granted \
     FROM crdb_internal.cluster_locks l \
     LEFT JOIN crdb_internal.cluster_sessions s ON s.kv_txn = l.txn_id::text AND s.session_end IS NULL \
     ORDER BY 1, l.granted DESC";

const COCKROACH_METRICS_SQL: &str = "SELECT \
        (SELECT count(*) FROM crdb_internal.cluster_sessions WHERE session_end IS NULL)::int8, \
        NULL::int8, \
        (SELECT count(*) FROM crdb_internal.cluster_queries \
            WHERE session_id <> current_setting('session_id'))::int8, \
        (SELECT count(*) FROM crdb_internal.cluster_locks WHERE NOT granted)::int8, \
        0::int8, 0::int8, 0::int8, 0::int8, 0::int8, 0::int8, NULL::int8, NULL::int8, \
        version(), NULL::int8, current_setting('TimeZone'), \
        current_setting('default_transaction_isolation'), false, NULL::float8";

async fn database_size(conn: &tokio_postgres::Client) -> Option<i64> {
    let row = conn
        .query_one(
            "SELECT current_database(), pg_database_size(current_database())::bigint",
            &[],
        )
        .await
        .ok()?;
    let size: i64 = row.get(1);
    if size > 0 || !is_cockroach(conn).await {
        return Some(size);
    }
    let schemas = cockroach_schema_sizes(conn, &row.get::<_, String>(0)).await?;
    Some(schemas.values().sum())
}

async fn cockroach_schema_sizes(
    conn: &tokio_postgres::Client,
    database: &str,
) -> Option<std::collections::HashMap<String, i64>> {
    let rows = conn
        .query(
            &format!(
                "SELECT schema_name, COALESCE(sum((span_stats ->> 'live_bytes')::int8), 0)::int8 \
                 FROM [SHOW RANGES FROM DATABASE {} WITH TABLES, DETAILS] GROUP BY schema_name",
                quote_ident(database)
            ),
            &[],
        )
        .await
        .ok()?;
    Some(rows.iter().map(|row| (row.get(0), row.get(1))).collect())
}

pub(crate) fn session_guards(settings: &[&str]) -> String {
    settings
        .iter()
        .map(|setting| format!("SET LOCAL {setting}"))
        .chain(std::iter::once(COCKROACH_TRANSACTIONAL_DDL.to_string()))
        .collect::<Vec<_>>()
        .join("; ")
}

async fn cancellable_export<T>(
    conn: &tokio_postgres::Client,
    ssl: &super::connection::PgTls,
    job_id: &str,
    query: impl std::future::Future<Output = Result<T, tokio_postgres::Error>>,
) -> Result<T, String> {
    tokio::pin!(query);
    let cancelled = async {
        while !super::export::is_cancelled(job_id) {
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    };
    tokio::select! {
        result = &mut query => return result.map_err(map_pg_err),
        _ = cancelled => {}
    }
    let _ = conn
        .cancel_token()
        .cancel_query(super::connection::tls_connector(ssl)?)
        .await;
    query.await.map_err(map_pg_err)
}

pub(crate) fn capped_count_sql(schema: &str, table: &str, where_clause: &str, cap: i64) -> String {
    format!(
        "SELECT (SELECT count(*) FROM (SELECT 1 FROM {}.{}{where_clause} LIMIT {}) AS l8db_capped), \
         (SELECT reltuples::bigint FROM pg_catalog.pg_class WHERE oid = to_regclass($1))",
        quote_ident(schema),
        quote_ident(table),
        cap.saturating_add(1),
    )
}

pub(crate) fn relation_name(schema: &str, table: &str) -> String {
    format!("{}.{}", quote_ident(schema), quote_ident(table))
}

pub(crate) fn capped_count(
    count: i64,
    estimate: Option<i64>,
    cap: i64,
    filtered: bool,
) -> RowCount {
    if count <= cap {
        return RowCount::exact(count);
    }
    RowCount {
        count,
        exact: false,
        estimate: estimate.filter(|value| !filtered && *value > cap),
    }
}

#[async_trait]
impl DatabaseAdapter for PostgresAdapter {
    async fn test_connection(&self) -> Result<(), String> {
        let conn = super::execution::connect_postgres(&self.config, &self.ssl).await?;
        self.timed(conn.cancel_token(), async {
            conn.simple_query("SELECT 1")
                .await
                .map(|_| ())
                .map_err(map_pg_err)
        })
        .await
    }

    async fn list_databases(&self) -> Result<Vec<String>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            conn.query(
                "SELECT datname FROM pg_database \
                 WHERE datistemplate = false AND datallowconn = true \
                 AND NOT (datname = 'system' AND version() LIKE 'CockroachDB%') \
                 ORDER BY datname",
                &[],
            )
            .await
            .map_err(map_pg_err)
            .map(|rows| rows.into_iter().map(|row| row.get(0)).collect())
        })
        .await
    }

    async fn list_schemas(&self) -> Result<Vec<String>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            conn.query(
                "SELECT schema_name FROM information_schema.schemata \
                 WHERE schema_name <> 'information_schema' \
                   AND schema_name NOT LIKE 'pg\\_%' \
                   AND schema_name NOT IN ('crdb_internal', 'timescaledb_information', 'timescaledb_experimental') \
                   AND schema_name NOT LIKE '\\_timescaledb\\_%' \
                 ORDER BY schema_name",
                &[],
            )
            .await
            .map_err(map_pg_err)
            .map(|rows| rows.into_iter().map(|row| row.get(0)).collect())
        })
        .await
    }

    async fn list_tables(&self, schema: Option<&str>) -> Result<Vec<TableInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let query = match schema {
                Some(schema) => {
                    conn.query(
                        "SELECT table_schema, table_name \
                         FROM information_schema.tables \
                         WHERE table_type IN ('BASE TABLE', 'FOREIGN') AND table_schema = $1 \
                         ORDER BY table_name",
                        &[&schema],
                    )
                    .await
                }
                None => {
                    conn.query(
                        "SELECT table_schema, table_name \
                         FROM information_schema.tables \
                         WHERE table_type IN ('BASE TABLE', 'FOREIGN') \
                           AND table_schema NOT IN ('pg_catalog', 'information_schema', 'crdb_internal', \
                               'timescaledb_information', 'timescaledb_experimental') \
                           AND table_schema NOT LIKE '\\_timescaledb\\_%' \
                         ORDER BY table_schema, table_name",
                        &[],
                    )
                    .await
                }
            };
            query.map_err(map_pg_err).map(|rows| {
                rows.into_iter()
                    .map(|row| TableInfo {
                        schema: row.get(0),
                        name: row.get(1),
                    })
                    .collect()
            })
        })
        .await
    }

    async fn list_columns(
        &self,
        schema: Option<&str>,
        table: Option<&str>,
        table_type: Option<&str>,
    ) -> Result<Vec<ColumnInfo>, String> {
        let conn = self.get_meta().await?;
        let type_filter = table_type.unwrap_or("BASE TABLE");
        self.timed(conn.cancel_token(), async {
            let result = match (schema, table) {
                (Some(s), Some(t)) => {
                    conn.query(
                        &*visible_columns(
                            "SELECT c.table_schema, c.table_name, c.column_name, c.data_type \
                         FROM information_schema.columns c \
                         WHERE c.table_schema = $1 AND c.table_name = $2 \
                           AND COALESCE(to_jsonb(c) ->> 'is_hidden', 'NO') <> 'YES' \
                         ORDER BY c.ordinal_position",
                            self.cockroach(&conn).await,
                        ),
                        &[&s, &t],
                    )
                    .await
                }
                (Some(s), None)
                    if type_filter == "BASE TABLE"
                        && self.server(&conn).await == PgServer::Native =>
                {
                    conn.query(NATIVE_SCHEMA_TABLE_COLUMNS_SQL, &[&s]).await
                }
                (Some(s), None) => {
                    conn.query(
                        &*visible_columns(
                            "SELECT c.table_schema, c.table_name, c.column_name, c.data_type \
                         FROM information_schema.columns c \
                         JOIN information_schema.tables t \
                           ON c.table_schema = t.table_schema AND c.table_name = t.table_name \
                         WHERE t.table_type = $1 AND c.table_schema = $2 \
                           AND COALESCE(to_jsonb(c) ->> 'is_hidden', 'NO') <> 'YES' \
                         ORDER BY c.table_schema, c.table_name, c.ordinal_position",
                            self.cockroach(&conn).await,
                        ),
                        &[&type_filter, &s],
                    )
                    .await
                }
                _ if type_filter == "BASE TABLE"
                    && self.server(&conn).await == PgServer::Native =>
                {
                    conn.query(NATIVE_TABLE_COLUMNS_SQL, &[]).await
                }
                _ => {
                    conn.query(
                        &*visible_columns(
                            "SELECT c.table_schema, c.table_name, c.column_name, c.data_type \
                         FROM information_schema.columns c \
                         JOIN information_schema.tables t \
                           ON c.table_schema = t.table_schema AND c.table_name = t.table_name \
                         WHERE t.table_type = $1 \
                           AND c.table_schema NOT IN ('pg_catalog', 'information_schema') \
                           AND COALESCE(to_jsonb(c) ->> 'is_hidden', 'NO') <> 'YES' \
                         ORDER BY c.table_schema, c.table_name, c.ordinal_position",
                            self.cockroach(&conn).await,
                        ),
                        &[&type_filter],
                    )
                    .await
                }
            };
            result.map_err(map_pg_err).map(|rows| {
                rows.into_iter()
                    .map(|row| ColumnInfo {
                        schema: row.get(0),
                        table: row.get(1),
                        name: row.get(2),
                        data_type: row.get(3),
                    })
                    .collect()
            })
        })
        .await
    }

    async fn search_columns(
        &self,
        schema: Option<&str>,
        term: &str,
        limit: i64,
    ) -> Result<Vec<ColumnMatch>, String> {
        let conn = self.get_meta().await?;
        let pattern = like_pattern(term);
        self.timed(conn.cancel_token(), async {
            conn.query(
                &*visible_columns("SELECT c.table_schema, c.table_name, c.column_name, c.data_type, t.table_type \
                 FROM information_schema.columns c \
                 JOIN information_schema.tables t \
                   ON c.table_schema = t.table_schema AND c.table_name = t.table_name \
                 WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema') \
                   AND ($2::text IS NULL OR c.table_schema = $2) \
                   AND c.column_name ILIKE $1 \
                   AND COALESCE(to_jsonb(c) ->> 'is_hidden', 'NO') <> 'YES' \
                 ORDER BY c.table_schema, c.table_name, c.ordinal_position \
                 LIMIT $3", self.cockroach(&conn).await),
                &[&pattern, &schema, &limit],
            )
            .await
            .map_err(map_pg_err)
            .map(|rows| {
                rows.into_iter()
                    .map(|row| ColumnMatch {
                        schema: row.get(0),
                        table: row.get(1),
                        column: row.get(2),
                        data_type: row.get(3),
                        object_type: row.get(4),
                    })
                    .collect()
            })
        })
        .await
    }

    async fn search_source(
        &self,
        schema: Option<&str>,
        term: &str,
        limit: i64,
    ) -> Result<SourceSearch, String> {
        let conn = self.get_meta().await?;
        let pattern = like_pattern(term);
        let rows = self
            .timed(conn.cancel_token(), async {
                conn.query(
                    "SELECT n.nspname, p.proname, p.oid::text, \
                            pg_get_function_identity_arguments(p.oid), \
                            CASE WHEN p.prokind = 'p' THEN 'procedure'::text \
                                 ELSE 'routine'::text END, p.prosrc \
                     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace \
                     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') \
                       AND ($2::text IS NULL OR n.nspname = $2) \
                       AND p.prosrc ILIKE $1 \
                     UNION ALL \
                     SELECT c.nspname, c.relname, c.oid::text, ''::text, \
                            CASE WHEN c.relkind = 'm' THEN 'materialized_view'::text \
                                 ELSE 'view'::text END, \
                            pg_get_viewdef(c.oid, true) \
                     FROM (SELECT n.nspname, c.relname, c.oid, c.relkind \
                           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
                           WHERE c.relkind IN ('v', 'm') \
                             AND n.nspname NOT IN ('pg_catalog', 'information_schema') \
                             AND ($2::text IS NULL OR n.nspname = $2) \
                           OFFSET 0) c \
                     WHERE pg_get_viewdef(c.oid, true) ILIKE $1 \
                     ORDER BY 1, 2 \
                     LIMIT $3",
                    &[&pattern, &schema, &limit],
                )
                .await
                .map_err(map_pg_err)
            })
            .await?;
        let full = rows.len() as i64 >= limit;
        let matches: Vec<SourceMatch> = rows
            .into_iter()
            .filter_map(|row| {
                let source: String = row.get(5);
                SourceMatch::from_text(
                    row.get(0),
                    row.get(1),
                    row.get(2),
                    row.get(3),
                    row.get(4),
                    &source,
                    term,
                )
            })
            .collect();
        Ok(SourceSearch::new(matches, full))
    }

    async fn list_used_by(&self, schema: &str, name: &str) -> Result<Vec<DependencyInfo>, String> {
        let conn = self.get_meta().await?;
        let oid_row = conn
            .query_opt(
                "SELECT c.oid::text FROM pg_class c \
                 JOIN pg_namespace n ON n.oid = c.relnamespace \
                 WHERE n.nspname = $1 AND c.relname = $2",
                &[&schema, &name],
            )
            .await
            .map_err(|e| {
                format!(
                    "Systemkatalog nicht lesbar (fehlende Leserechte?): {}",
                    map_pg_err(e)
                )
            })?;
        let Some(oid_row) = oid_row else {
            return Err(format!(
                "Objekt {schema}.{name} wurde nicht gefunden oder ist für diesen Benutzer nicht sichtbar."
            ));
        };
        let oid: String = oid_row.get(0);

        let mut out: Vec<DependencyInfo> = Vec::new();

        let views = self
            .timed(conn.cancel_token(), async {
                conn.query(
                    "SELECT DISTINCT dn.nspname, dc.relname, dc.oid::text, \
                            CASE dc.relkind WHEN 'm' THEN 'materialized_view'::text \
                                 ELSE 'view'::text END \
                     FROM pg_depend d \
                     JOIN pg_rewrite r ON r.oid = d.objid \
                     JOIN pg_class dc ON dc.oid = r.ev_class \
                     JOIN pg_namespace dn ON dn.oid = dc.relnamespace \
                     WHERE d.refobjid = $1::text::oid \
                       AND d.classid = 'pg_rewrite'::regclass \
                       AND dc.relkind IN ('v', 'm') \
                       AND dc.oid <> $1::text::oid \
                     ORDER BY 1, 2",
                    &[&oid],
                )
                .await
                .map_err(|e| {
                    format!(
                        "Abhängige Views nicht lesbar (fehlende Leserechte?): {}",
                        map_pg_err(e)
                    )
                })
            })
            .await?;
        for row in views {
            out.push(DependencyInfo {
                owner: row.get(0),
                name: row.get(1),
                object_type: row.get(3),
                status: "gültig".to_string(),
                relation: "View-Definition".to_string(),
                oid: row.get(2),
                detail: String::new(),
            });
        }

        let fks = self
            .timed(conn.cancel_token(), async {
                conn.query(
                    "SELECT n.nspname, c.relname, c.oid::text, con.conname \
                     FROM pg_constraint con \
                     JOIN pg_class c ON c.oid = con.conrelid \
                     JOIN pg_namespace n ON n.oid = c.relnamespace \
                     WHERE con.contype = 'f' AND con.confrelid = $1::text::oid \
                     ORDER BY 1, 2",
                    &[&oid],
                )
                .await
                .map_err(|e| {
                    format!(
                        "Fremdschlüssel nicht lesbar (fehlende Leserechte?): {}",
                        map_pg_err(e)
                    )
                })
            })
            .await?;
        for row in fks {
            let constraint: String = row.get(3);
            out.push(DependencyInfo {
                owner: row.get(0),
                name: row.get(1),
                object_type: "table".to_string(),
                status: "gültig".to_string(),
                relation: "Fremdschlüssel".to_string(),
                oid: row.get(2),
                detail: constraint,
            });
        }

        let triggers = self
            .timed(conn.cancel_token(), async {
                conn.query(
                    "SELECT n.nspname, t.tgname, np.nspname, p.proname \
                     FROM pg_trigger t \
                     JOIN pg_class c ON c.oid = t.tgrelid \
                     JOIN pg_namespace n ON n.oid = c.relnamespace \
                     JOIN pg_proc p ON p.oid = t.tgfoid \
                     JOIN pg_namespace np ON np.oid = p.pronamespace \
                     WHERE t.tgrelid = $1::text::oid AND NOT t.tgisinternal \
                     ORDER BY 2",
                    &[&oid],
                )
                .await
                .map_err(|e| {
                    format!(
                        "Trigger nicht lesbar (fehlende Leserechte?): {}",
                        map_pg_err(e)
                    )
                })
            })
            .await?;
        for row in triggers {
            let fn_schema: String = row.get(2);
            let fn_name: String = row.get(3);
            out.push(DependencyInfo {
                owner: row.get(0),
                name: row.get(1),
                object_type: "trigger".to_string(),
                status: "gültig".to_string(),
                relation: "Trigger".to_string(),
                oid: String::new(),
                detail: format!("{fn_schema}.{fn_name}()"),
            });
        }

        drop(conn);
        let matches = self
            .search_source(None, name, 200)
            .await
            .unwrap_or_default()
            .matches;
        for m in matches {
            if m.schema == schema && m.name == name {
                continue;
            }
            if out
                .iter()
                .any(|dep| dep.owner == m.schema && dep.name == m.name)
            {
                continue;
            }
            out.push(DependencyInfo {
                owner: m.schema,
                name: m.name,
                object_type: m.object_type,
                status: "gültig".to_string(),
                relation: "Quelltext".to_string(),
                oid: m.oid,
                detail: format!("Zeile {}: {}", m.line, m.snippet.trim()),
            });
        }

        Ok(out)
    }

    async fn list_scheduler_jobs(&self) -> Result<Vec<SchedulerJobInfo>, String> {
        let conn = self.get_meta().await?;
        let installed = conn
            .query_opt("SELECT 1 FROM pg_extension WHERE extname = 'pg_cron'", &[])
            .await
            .map_err(map_pg_err)?;
        if installed.is_none() {
            return Err(PG_CRON_MISSING.to_string());
        }
        let with_details = conn
            .query(
                "SELECT j.jobid::text, j.jobname, j.schedule, j.command, j.active, \
                        to_char(r.start_time, 'YYYY-MM-DD HH24:MI:SS'), r.status, r.return_message \
                 FROM cron.job j \
                 LEFT JOIN LATERAL ( \
                     SELECT d.start_time, d.status, d.return_message \
                     FROM cron.job_run_details d \
                     WHERE d.jobid = j.jobid \
                     ORDER BY d.start_time DESC LIMIT 1 \
                 ) r ON true \
                 ORDER BY j.jobid",
                &[],
            )
            .await;
        let rows = match with_details {
            Ok(rows) => rows,
            Err(_) => conn
                .query(
                    "SELECT jobid::text, jobname, schedule, command, active, \
                            NULL::text, NULL::text, NULL::text \
                     FROM cron.job ORDER BY jobid",
                    &[],
                )
                .await
                .map_err(|e| {
                    format!(
                        "pg_cron-Jobs sind nicht lesbar (fehlende Rechte auf cron.job?): {}",
                        map_pg_err(e)
                    )
                })?,
        };
        Ok(rows
            .into_iter()
            .map(|row| {
                let id: String = row.get(0);
                let name: Option<String> = row.get(1);
                let status: Option<String> = row.get(6);
                let message: Option<String> = row.get(7);
                let failed = status
                    .as_deref()
                    .map(|s| !s.eq_ignore_ascii_case("succeeded"))
                    .unwrap_or(false);
                SchedulerJobInfo {
                    owner: String::new(),
                    name: name.unwrap_or_else(|| format!("job {id}")),
                    enabled: row.get(4),
                    state: if row.get::<_, bool>(4) {
                        "AKTIV".to_string()
                    } else {
                        "INAKTIV".to_string()
                    },
                    schedule: row.get(2),
                    command: row.get(3),
                    last_run: row.get(5),
                    last_status: status,
                    last_error: if failed { message } else { None },
                    next_run: None,
                    id,
                }
            })
            .collect())
    }

    async fn set_scheduler_job_enabled(&self, job_id: &str, enabled: bool) -> Result<(), String> {
        self.ensure_writable()?;
        let conn = self.get_meta().await?;
        conn.execute(
            "SELECT cron.alter_job(job_id := $1::text::bigint, active := $2)",
            &[&job_id, &enabled],
        )
        .await
        .map_err(|e| {
            format!(
                "Job konnte nicht geändert werden (pg_cron vorhanden und Rechte gesetzt?): {}",
                map_pg_err(e)
            )
        })?;
        Ok(())
    }

    async fn run_scheduler_job(&self, job_id: &str) -> Result<(), String> {
        self.ensure_writable()?;
        let conn = self.get_meta().await?;
        let row = conn
            .query_opt(
                "SELECT command FROM cron.job WHERE jobid = $1::text::bigint",
                &[&job_id],
            )
            .await
            .map_err(map_pg_err)?;
        let Some(row) = row else {
            return Err(format!("pg_cron-Job {job_id} existiert nicht mehr."));
        };
        let command: String = row.get(0);
        conn.batch_execute(&command)
            .await
            .map_err(|e| format!("Job-Kommando fehlgeschlagen: {}", map_pg_err(e)))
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
    ) -> Result<TableData, String> {
        self.browse_rows(
            schema,
            table,
            filter,
            limit,
            offset,
            order_by,
            order_desc,
            is_view,
            allow_raw_filter,
            None,
        )
        .await
    }

    async fn fetch_rows_after(
        &self,
        r: &super::transaction::TransactionTableRead,
        after: &super::PageBoundary,
    ) -> Result<TableData, String> {
        self.browse_rows(
            &r.schema,
            &r.table,
            r.filter.as_deref(),
            r.limit,
            r.offset,
            r.order_by.as_deref(),
            r.order_desc,
            r.is_view,
            r.allow_raw,
            Some(after),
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
        self.browse_rows_json(
            schema,
            table,
            filter,
            limit,
            offset,
            order_by,
            order_desc,
            is_view,
            allow_raw_filter,
            None,
        )
        .await
    }

    async fn fetch_rows_after_json(
        &self,
        r: &super::transaction::TransactionTableRead,
        after: &super::PageBoundary,
    ) -> Result<String, String> {
        self.browse_rows_json(
            &r.schema,
            &r.table,
            r.filter.as_deref(),
            r.limit,
            r.offset,
            r.order_by.as_deref(),
            r.order_desc,
            r.is_view,
            r.allow_raw,
            Some(after),
        )
        .await
    }

    async fn export_table_csv(
        &self,
        request: &super::export::TableExportRequest,
        progress: &(dyn Fn(i64) + Send + Sync),
    ) -> Result<super::export::TableExportOutcome, String> {
        use super::export;

        use super::export_formats::{FileFormat, RowSink, SinkSpec};
        if request.format == FileFormat::Csv {
            export::validate_csv_options(&request.options)?;
        }
        let where_clause =
            super::where_clause_in(request.filter.as_deref(), request.allow_raw_filter, false)?;

        let conn = super::execution::connect_postgres(&self.config, &self.ssl).await?;
        let column_rows = conn
            .query(
                &self.server(&conn).await.columns_sql(false),
                &[&request.schema.as_str(), &request.table.as_str()],
            )
            .await
            .map_err(map_pg_err)?;
        let columns: Vec<String> = column_rows.iter().map(|row| row.get(0)).collect();
        let column_types: Vec<String> = column_rows.iter().map(|row| row.get(1)).collect();
        if columns.is_empty() {
            return Err("Keine Spalten für den Export gefunden.".to_string());
        }

        let order_clause = match request.order_by.as_deref() {
            Some(column) if columns.iter().any(|name| name == column) => {
                let direction = if request.order_desc { "DESC" } else { "ASC" };
                format!(" ORDER BY t.{} {direction}", quote_ident(column))
            }
            _ => String::new(),
        };
        let sql = format!(
            "DECLARE l8db_export NO SCROLL CURSOR FOR SELECT to_jsonb(t) FROM {}.{} AS t{}{}",
            quote_ident(&request.schema),
            quote_ident(&request.table),
            where_clause,
            order_clause,
        );

        begin_guarded(
            &conn,
            "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
            &[STREAM_IDLE_GUARD],
        )
        .await
        .map_err(map_pg_err)?;

        let max_rows = export::effective_max_rows(request.max_rows);
        let kinds =
            super::export_formats::parquet_kinds(&columns, &column_types, &[], &request.masks);
        let sink_path = request.path.clone();
        let sink_columns = columns.clone();
        let sink_options = request.options.clone();
        let sink_title = request.table.clone();
        let sink_format = request.format;
        let writer = tokio::task::spawn_blocking(move || {
            RowSink::create(SinkSpec {
                format: sink_format,
                path: &sink_path,
                columns: &sink_columns,
                kinds,
                csv: Some(&sink_options),
                title: Some(&sink_title),
            })
        })
        .await
        .map_err(|e| format!("Export-Task fehlgeschlagen: {e}"))?;
        let mut writer = match writer {
            Ok(writer) => writer,
            Err(e) => {
                let _ = conn.batch_execute("COMMIT").await;
                return Err(e);
            }
        };

        let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<serde_json::Value>>(4);
        let commit_flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let commit_worker = commit_flag.clone();
        let worker_columns = columns.clone();
        let worker_masks = request.masks.clone();
        let worker_options = request.options.clone();
        let writer_handle = tokio::task::spawn_blocking(move || -> Result<(), String> {
            while let Some(batch) = rx.blocking_recv() {
                for value in &batch {
                    if let Err(err) = writer.write_row(
                        &worker_columns,
                        value,
                        &worker_masks,
                        Some(&worker_options),
                    ) {
                        writer.abort();
                        return Err(err);
                    }
                }
            }
            if commit_worker.load(std::sync::atomic::Ordering::Acquire) {
                writer.finish()
            } else {
                writer.abort();
                Ok(())
            }
        });

        let mut total: i64 = 0;
        let mut truncated = false;
        let mut failure: Option<String> = None;
        let mut cancelled = false;
        let shuffle_seed = std::hash::BuildHasher::hash_one(
            &std::collections::hash_map::RandomState::new(),
            &request.job_id,
        );

        if let Err(e) =
            cancellable_export(&conn, &self.ssl, &request.job_id, conn.query(&sql, &[])).await
        {
            failure = Some(e);
        }

        while failure.is_none() && !cancelled {
            if export::is_cancelled(&request.job_id) {
                cancelled = true;
                break;
            }
            let remaining = max_rows - total;
            let batch = (remaining + 1).min(export::EXPORT_BATCH_ROWS);
            let fetch = format!("FETCH FORWARD {batch} FROM l8db_export");
            let data_rows = match cancellable_export(
                &conn,
                &self.ssl,
                &request.job_id,
                conn.query(&fetch, &[]),
            )
            .await
            {
                Ok(rows) => rows,
                Err(e) => {
                    failure = Some(e);
                    break;
                }
            };
            let fetched = data_rows.len() as i64;
            let mut values: Vec<serde_json::Value> = data_rows
                .iter()
                .take(remaining as usize)
                .map(|row| row.get::<_, super::exact_number::ExactJson>(0).0)
                .collect();
            for mask in request
                .masks
                .iter()
                .filter(|mask| mask.mode == super::masking::MaskMode::Shuffle)
            {
                super::masking::shuffle_column(
                    &mut values,
                    &mask.column,
                    shuffle_seed ^ total as u64,
                );
            }
            if tx.send(values).await.is_err() {
                break;
            }
            total += fetched.min(remaining);
            truncated = fetched > remaining;
            progress(total);
            if truncated || fetched < batch {
                break;
            }
        }

        if let Err(error) = conn.batch_execute("ROLLBACK").await {
            failure.get_or_insert_with(|| map_pg_err(error));
        }

        let should_commit =
            !cancelled && !export::is_cancelled(&request.job_id) && failure.is_none();
        if should_commit {
            commit_flag.store(true, std::sync::atomic::Ordering::Release);
        }
        drop(tx);
        let write_result = writer_handle
            .await
            .map_err(|e| format!("Export-Task fehlgeschlagen: {e}"))?;

        if cancelled || export::is_cancelled(&request.job_id) {
            export::clear_cancel(&request.job_id);
            return Err("Export abgebrochen.".to_string());
        }
        if let Some(message) = failure {
            return Err(message);
        }
        write_result?;
        Ok(export::TableExportOutcome {
            rows: total,
            path: request.path.clone(),
            truncated,
        })
    }

    async fn count_rows(
        &self,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        allow_raw_filter: bool,
    ) -> Result<i64, String> {
        let where_sql = super::where_clause_in(filter, allow_raw_filter, false)?;
        let mut conn = self.get_meta().await?;
        let token = conn.cancel_token();
        let guarded = !where_sql.is_empty() && matches!(conn, AdapterConnection::Pooled(_));
        self.timed(token, async {
            let sql = format!(
                "SELECT COUNT(*) FROM {}.{}{}",
                quote_ident(schema),
                quote_ident(table),
                where_sql,
            );
            let row = if guarded {
                let tx = conn
                    .build_transaction()
                    .read_only(true)
                    .start()
                    .await
                    .map_err(map_pg_err)?;
                tx.query_one(&sql, &[]).await
            } else {
                conn.query_one(&sql, &[]).await
            };
            row.map_err(map_pg_err).map(|row| row.get::<_, i64>(0))
        })
        .await
    }

    async fn count_rows_capped(
        &self,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        allow_raw_filter: bool,
        cap: i64,
    ) -> Result<RowCount, String> {
        let where_sql = super::where_clause_in(filter, allow_raw_filter, false)?;
        let sql = capped_count_sql(schema, table, &where_sql, cap);
        let name = relation_name(schema, table);
        let mut conn = self.get_meta().await?;
        let token = conn.cancel_token();
        let guarded = !where_sql.is_empty() && matches!(conn, AdapterConnection::Pooled(_));
        self.timed(token, async {
            let row = if guarded {
                let tx = conn
                    .build_transaction()
                    .read_only(true)
                    .start()
                    .await
                    .map_err(map_pg_err)?;
                tx.query_one(&sql, &[&name]).await
            } else {
                conn.query_one(&sql, &[&name]).await
            }
            .map_err(map_pg_err)?;
            Ok(capped_count(
                row.get(0),
                row.get(1),
                cap,
                !where_sql.is_empty(),
            ))
        })
        .await
    }

    async fn update_row(
        &self,
        schema: &str,
        table: &str,
        ctid: &str,
        updates: &std::collections::HashMap<String, Option<String>>,
    ) -> Result<(), String> {
        self.ensure_writable()?;
        let row_id = super::transaction::PgRowId::parse(ctid)?;

        let conn = self.get_conn().await?;
        self.timed(conn.cancel_token(), async {
            let col_rows = conn
                .query(arrays::COLUMNS_SQL, &[&schema, &table])
                .await
                .map_err(map_pg_err)?;
            if col_rows.is_empty() {
                return Err(format!("Tabelle {schema}.{table} nicht gefunden"));
            }

            let set_parts = arrays::update_assignments(&arrays::columns(&col_rows), updates)?;

            if set_parts.is_empty() {
                return Ok(());
            }

            let sql = format!(
                "UPDATE {}.{} SET {} WHERE {}",
                quote_ident(schema),
                quote_ident(table),
                set_parts.join(", "),
                row_id.filter(schema, table),
            );

            match conn.execute(sql.as_str(), &[]).await.map_err(map_pg_err)? {
                0 => Err(super::transaction::PG_ROW_GONE.to_string()),
                _ => Ok(()),
            }
        })
        .await
    }

    async fn execute_query(&self, sql: &str) -> Result<QueryResult, String> {
        if let Some(session) = &self.session {
            let conn = session.lock().await?;
            let outcome = super::execution::postgres(
                &conn,
                &self.ssl,
                Some(session),
                server_output::pg_run_query(&conn, sql, false),
            )
            .await;
            return session.finish(outcome);
        }
        if let Some(client) =
            server_output::pg_session(&self.pool_key, &self.config, &self.ssl).await?
        {
            let conn = client.lock().await?;
            let outcome = super::execution::postgres(
                &conn,
                &self.ssl,
                Some(&client),
                server_output::pg_run_query(&conn, sql, self.read_only),
            )
            .await;
            return client.finish(outcome);
        }
        if self.read_only {
            read_only_batch_guard(sql)?;
        }
        let conn = super::execution::connect_postgres(&self.config, &self.ssl).await?;
        if self.read_only {
            conn.simple_query(READ_ONLY_BEGIN)
                .await
                .map_err(map_pg_err)?;
        }
        let stop = self.cap_stop(sql, super::execution::row_limit() < usize::MAX);
        let outcome = self
            .controlled(&conn, run_capped_query(&conn, sql, stop.as_ref()))
            .await;
        if self.read_only && !stop.is_some_and(|stop| stop.requested()) {
            let _ = conn.simple_query("ROLLBACK").await;
        }
        outcome
    }

    async fn execute_pooled_query(&self, sql: &str) -> Result<QueryResult, String> {
        if self.session.is_some() || self.read_only || !single_read_statement(sql) {
            return self.execute_query(sql).await;
        }
        let idle = self
            .pool_state
            .shared(&format!("{}#dashboard", self.pool_key), || async {
                Ok::<IdlePool, String>(Default::default())
            })
            .await?;
        let reused = {
            let mut clients = idle.clients.lock().unwrap_or_else(|e| e.into_inner());
            clients.retain(|(client, since)| {
                !client.is_closed() && since.elapsed().is_ok_and(|age| age < IDLE_TTL)
            });
            clients.pop().map(|(client, _)| client)
        };
        let fresh = reused.is_none();
        let conn = match reused {
            Some(conn) => conn,
            None => super::execution::connect_postgres(&self.config, &self.ssl).await?,
        };
        let stop = self.cap_stop(sql, super::execution::row_limit() < usize::MAX);
        let (begin, outcome) = tokio::join!(
            conn.simple_query(POOLED_BEGIN),
            self.controlled(&conn, run_capped_query(&conn, sql, stop.as_ref())),
        );
        if begin.is_err() && conn.is_closed() && !fresh {
            return self.execute_query(sql).await;
        }
        let stopped = stop.is_some_and(|stop| stop.requested());
        if begin.is_ok() && !conn.is_closed() && !stopped && !super::execution::interrupted() {
            let reset = match begin.as_deref().map(pooled_on_cockroach) {
                Ok(true) => "ROLLBACK; RESET ALL",
                _ => "ROLLBACK",
            };
            let _ = futures_util::FutureExt::now_or_never(conn.simple_query(reset));
            let mut clients = idle.clients.lock().unwrap_or_else(|e| e.into_inner());
            if clients.len() < MAX_IDLE {
                clients.push((conn, std::time::SystemTime::now()));
                drop(clients);
                if idle
                    .sweeper_active
                    .compare_exchange(
                        false,
                        true,
                        std::sync::atomic::Ordering::AcqRel,
                        std::sync::atomic::Ordering::Acquire,
                    )
                    .is_ok()
                {
                    let weak = std::sync::Arc::downgrade(&idle);
                    tokio::spawn(async move {
                        loop {
                            tokio::time::sleep(IDLE_TTL).await;
                            let Some(pool) = weak.upgrade() else {
                                break;
                            };
                            let mut guard = pool.clients.lock().unwrap_or_else(|e| e.into_inner());
                            guard.retain(|(client, since)| {
                                !client.is_closed()
                                    && since.elapsed().is_ok_and(|age| age < IDLE_TTL)
                            });
                            if guard.is_empty() {
                                pool.sweeper_active
                                    .store(false, std::sync::atomic::Ordering::Release);
                                break;
                            }
                        }
                    });
                }
            }
        }
        match outcome {
            Err(error) if error.contains("SQLSTATE 25006") => self.execute_query(sql).await,
            outcome => outcome,
        }
    }

    async fn execute_query_json(
        &self,
        sql: &str,
        cap: Option<usize>,
    ) -> Result<super::RawQueryResult, String> {
        if self.session.is_some() {
            let result = match cap {
                Some(cap) => {
                    super::execution::with_row_limit(cap + 1, self.execute_query(sql)).await?
                }
                None => self.execute_query(sql).await?,
            };
            return super::RawQueryResult::from_query_result(result, cap);
        }
        if let Some(client) =
            server_output::pg_session(&self.pool_key, &self.config, &self.ssl).await?
        {
            let conn = client.lock().await?;
            let outcome = match cap {
                Some(cap) => {
                    super::execution::with_row_limit(
                        cap + 1,
                        super::execution::postgres(
                            &conn,
                            &self.ssl,
                            Some(&client),
                            server_output::pg_run_query(&conn, sql, self.read_only),
                        ),
                    )
                    .await
                }
                None => {
                    super::execution::postgres(
                        &conn,
                        &self.ssl,
                        Some(&client),
                        server_output::pg_run_query(&conn, sql, self.read_only),
                    )
                    .await
                }
            };
            let result = client.finish(outcome)?;
            return super::RawQueryResult::from_query_result(result, cap);
        }
        if self.read_only {
            read_only_batch_guard(sql)?;
        }
        let conn = super::execution::connect_postgres(&self.config, &self.ssl).await?;
        if self.read_only {
            conn.simple_query(READ_ONLY_BEGIN)
                .await
                .map_err(map_pg_err)?;
        }
        let stop = self.cap_stop(sql, cap.is_some());
        let outcome = self
            .controlled(&conn, run_simple_query_json(&conn, sql, cap, stop.as_ref()))
            .await;
        if self.read_only && !stop.is_some_and(|stop| stop.requested()) {
            let _ = conn.simple_query("ROLLBACK").await;
        }
        outcome
    }

    async fn execute_pooled_query_json(
        &self,
        sql: &str,
        cap: Option<usize>,
    ) -> Result<super::RawQueryResult, String> {
        if self.session.is_some() || self.read_only || !single_read_statement(sql) {
            return self.execute_query_json(sql, cap).await;
        }
        let idle = self
            .pool_state
            .shared(&format!("{}#dashboard", self.pool_key), || async {
                Ok::<IdlePool, String>(Default::default())
            })
            .await?;
        let reused = {
            let mut clients = idle.clients.lock().unwrap_or_else(|e| e.into_inner());
            clients.retain(|(client, since)| {
                !client.is_closed() && since.elapsed().is_ok_and(|age| age < IDLE_TTL)
            });
            clients.pop().map(|(client, _)| client)
        };
        let fresh = reused.is_none();
        let conn = match reused {
            Some(conn) => conn,
            None => super::execution::connect_postgres(&self.config, &self.ssl).await?,
        };
        let stop = self.cap_stop(sql, cap.is_some());
        let (begin, outcome) = tokio::join!(
            conn.simple_query(POOLED_BEGIN),
            self.controlled(&conn, run_simple_query_json(&conn, sql, cap, stop.as_ref())),
        );
        if begin.is_err() && conn.is_closed() && !fresh {
            return self.execute_query_json(sql, cap).await;
        }
        let stopped = stop.is_some_and(|stop| stop.requested());
        if begin.is_ok() && !conn.is_closed() && !stopped && !super::execution::interrupted() {
            let reset = match begin.as_deref().map(pooled_on_cockroach) {
                Ok(true) => "ROLLBACK; RESET ALL",
                _ => "ROLLBACK",
            };
            let _ = futures_util::FutureExt::now_or_never(conn.simple_query(reset));
            let mut clients = idle.clients.lock().unwrap_or_else(|e| e.into_inner());
            if clients.len() < MAX_IDLE {
                clients.push((conn, std::time::SystemTime::now()));
                drop(clients);
                if idle
                    .sweeper_active
                    .compare_exchange(
                        false,
                        true,
                        std::sync::atomic::Ordering::AcqRel,
                        std::sync::atomic::Ordering::Acquire,
                    )
                    .is_ok()
                {
                    let weak = std::sync::Arc::downgrade(&idle);
                    tokio::spawn(async move {
                        loop {
                            tokio::time::sleep(IDLE_TTL).await;
                            let Some(pool) = weak.upgrade() else {
                                break;
                            };
                            let mut guard = pool.clients.lock().unwrap_or_else(|e| e.into_inner());
                            guard.retain(|(client, since)| {
                                !client.is_closed()
                                    && since.elapsed().is_ok_and(|age| age < IDLE_TTL)
                            });
                            if guard.is_empty() {
                                pool.sweeper_active
                                    .store(false, std::sync::atomic::Ordering::Release);
                                break;
                            }
                        }
                    });
                }
            }
        }
        match outcome {
            Err(error) if error.contains("SQLSTATE 25006") => {
                self.execute_query_json(sql, cap).await
            }
            outcome => outcome,
        }
    }

    async fn execute_query_with_params(
        &self,
        sql: &str,
        params: &[Option<String>],
    ) -> Result<QueryResult, String> {
        if let Some(session) = &self.session {
            let conn = session.lock().await?;
            let outcome = super::execution::postgres(
                &conn,
                &self.ssl,
                Some(session),
                run_params_query(&conn, sql, params),
            )
            .await;
            return session.finish(outcome);
        }
        let conn = super::execution::connect_postgres(&self.config, &self.ssl).await?;
        if self.read_only {
            conn.simple_query(READ_ONLY_BEGIN)
                .await
                .map_err(map_pg_err)?;
        }
        let outcome = self
            .controlled(&conn, run_params_query(&conn, sql, params))
            .await;
        if self.read_only {
            let _ = conn.simple_query("ROLLBACK").await;
        }
        outcome
    }

    async fn list_views(&self, schema: Option<&str>) -> Result<Vec<TableInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let query = match schema {
                Some(schema) => {
                    conn.query(
                        "SELECT table_schema, table_name \
                         FROM information_schema.views \
                         WHERE table_schema = $1 \
                         ORDER BY table_name",
                        &[&schema],
                    )
                    .await
                }
                None => {
                    conn.query(
                        "SELECT table_schema, table_name \
                         FROM information_schema.views \
                         WHERE table_schema NOT IN ('pg_catalog', 'information_schema', 'crdb_internal', \
                               'timescaledb_information', 'timescaledb_experimental') \
                           AND table_schema NOT LIKE '\\_timescaledb\\_%' \
                         ORDER BY table_schema, table_name",
                        &[],
                    )
                    .await
                }
            };
            query.map_err(map_pg_err).map(|rows| {
                rows.into_iter()
                    .map(|row| TableInfo {
                        schema: row.get(0),
                        name: row.get(1),
                    })
                    .collect()
            })
        })
        .await
    }

    async fn get_view_definition(&self, schema: &str, view: &str) -> Result<String, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            conn.query_one(
                "SELECT pg_get_viewdef(c.oid, true) \
                 FROM pg_class c \
                 JOIN pg_namespace n ON n.oid = c.relnamespace \
                 WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('v', 'm')",
                &[&schema, &view],
            )
            .await
            .map_err(map_pg_err)
            .map(|row| row.get::<_, String>(0))
        })
        .await
    }

    async fn get_table_ddl(&self, schema: &str, table: &str) -> Result<String, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            Ok(load_table_ddl(&*conn, schema, table)
                .await?
                .create_sql(schema, table, true))
        })
        .await
    }

    async fn update_view_definition(
        &self,
        schema: &str,
        view: &str,
        body: &str,
        dry_run: bool,
    ) -> Result<(), String> {
        self.ensure_writable()?;
        let conn = self.get_meta().await?;
        let options: Vec<String> = self
            .timed(conn.cancel_token(), async {
                conn.query(
                    "SELECT unnest(c.reloptions) FROM pg_class c \
                     JOIN pg_namespace n ON n.oid = c.relnamespace \
                     WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind = 'v'",
                    &[&schema, &view],
                )
                .await
                .map_err(map_pg_err)
                .map(|rows| rows.iter().map(|r| r.get::<_, String>(0)).collect())
            })
            .await?;
        drop(conn);
        let ddl = format!(
            "CREATE OR REPLACE VIEW {}.{}{} AS {}",
            quote_ident(schema),
            quote_ident(view),
            view_options_clause(&options),
            body
        );
        self.run_ddl(&[ddl], !dry_run).await
    }

    async fn list_functions(&self, schema: Option<&str>) -> Result<Vec<FunctionInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let query = match schema {
                Some(schema) => {
                    conn.query(
                        "SELECT n.nspname, p.proname, \
                                pg_catalog.pg_get_function_identity_arguments(p.oid), \
                                pg_catalog.pg_get_function_result(p.oid), \
                                l.lanname, \
                                p.oid::text \
                         FROM pg_catalog.pg_proc p \
                         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace \
                         JOIN pg_catalog.pg_language l ON l.oid = p.prolang \
                         WHERE n.nspname = $1 AND p.prokind <> 'p' \
                         ORDER BY p.proname",
                        &[&schema],
                    )
                    .await
                }
                None => {
                    conn.query(
                        "SELECT n.nspname, p.proname, \
                                pg_catalog.pg_get_function_identity_arguments(p.oid), \
                                pg_catalog.pg_get_function_result(p.oid), \
                                l.lanname, \
                                p.oid::text \
                         FROM pg_catalog.pg_proc p \
                         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace \
                         JOIN pg_catalog.pg_language l ON l.oid = p.prolang \
                         WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') \
                               AND p.prokind <> 'p' \
                         ORDER BY n.nspname, p.proname",
                        &[],
                    )
                    .await
                }
            };
            query.map_err(map_pg_err).map(|rows| {
                rows.into_iter()
                    .map(|row| FunctionInfo {
                        schema: row.get(0),
                        name: row.get(1),
                        identity_args: row.get(2),
                        return_type: row.get(3),
                        language: row.get(4),
                        oid: row.get(5),
                    })
                    .collect()
            })
        })
        .await
    }

    async fn get_function_definition(&self, oid: &str) -> Result<String, String> {
        let conn = self.get_meta().await?;
        let oid_val: u32 = oid.parse().map_err(|_| format!("Ungültige OID: {oid}"))?;
        self.timed(conn.cancel_token(), async {
            conn.query_one("SELECT pg_get_functiondef($1::oid)", &[&oid_val])
                .await
                .map_err(map_pg_err)
                .map(|row| row.get::<_, String>(0))
        })
        .await
    }

    async fn list_procedures(&self, schema: Option<&str>) -> Result<Vec<FunctionInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let query = match schema {
                Some(schema) => {
                    conn.query(
                        "SELECT n.nspname, p.proname, \
                                pg_catalog.pg_get_function_identity_arguments(p.oid), \
                                l.lanname, p.oid::text \
                         FROM pg_catalog.pg_proc p \
                         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace \
                         JOIN pg_catalog.pg_language l ON l.oid = p.prolang \
                         WHERE n.nspname = $1 AND p.prokind = 'p' \
                         ORDER BY p.proname",
                        &[&schema],
                    )
                    .await
                }
                None => {
                    conn.query(
                        "SELECT n.nspname, p.proname, \
                                pg_catalog.pg_get_function_identity_arguments(p.oid), \
                                l.lanname, p.oid::text \
                         FROM pg_catalog.pg_proc p \
                         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace \
                         JOIN pg_catalog.pg_language l ON l.oid = p.prolang \
                         WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') \
                               AND p.prokind = 'p' \
                         ORDER BY n.nspname, p.proname",
                        &[],
                    )
                    .await
                }
            };
            query.map_err(map_pg_err).map(|rows| {
                rows.into_iter()
                    .map(|row| FunctionInfo {
                        schema: row.get(0),
                        name: row.get(1),
                        identity_args: row.get(2),
                        return_type: "PROCEDURE".to_string(),
                        language: row.get(3),
                        oid: row.get(4),
                    })
                    .collect()
            })
        })
        .await
    }

    async fn compile_object(&self, oid: &str, object_type: &str) -> Result<CompileResult, String> {
        self.ensure_writable()?;
        if !matches!(object_type, "function" | "procedure" | "routine") {
            return Err(format!(
                "Objekttyp {object_type} kann in PostgreSQL nicht kompiliert werden"
            ));
        }
        let oid_val: u32 = oid.parse().map_err(|_| format!("Ungültige OID: {oid}"))?;
        let mut conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async move {
            let definition: String = conn
                .query_one("SELECT pg_get_functiondef($1::oid)", &[&oid_val])
                .await
                .map_err(map_pg_err)?
                .get(0);
            let tx = conn.transaction().await.map_err(map_pg_err)?;
            match tx.batch_execute(&definition).await {
                Ok(()) => {
                    tx.commit().await.map_err(map_pg_err)?;
                    Ok(CompileResult {
                        status: "VALID".to_string(),
                        message: None,
                        line: None,
                        position: None,
                    })
                }
                Err(err) => {
                    let position = err.as_db_error().and_then(|db| match db.position() {
                        Some(tokio_postgres::error::ErrorPosition::Original(p)) => Some(*p as i32),
                        Some(tokio_postgres::error::ErrorPosition::Internal {
                            position, ..
                        }) => Some(*position as i32),
                        None => None,
                    });
                    let message = map_pg_err(err);
                    let _ = tx.rollback().await;
                    Ok(CompileResult {
                        status: "INVALID".to_string(),
                        line: position.map(|p| line_of_position(&definition, p)),
                        position,
                        message: Some(message),
                    })
                }
            }
        })
        .await
    }

    async fn list_invalid_objects(
        &self,
        _schema: Option<&str>,
    ) -> Result<Vec<InvalidObjectInfo>, String> {
        Ok(Vec::new())
    }

    async fn list_compile_errors(
        &self,
        _schema: Option<&str>,
    ) -> Result<Vec<CompileErrorInfo>, String> {
        Ok(Vec::new())
    }

    async fn compile_invalid_objects(
        &self,
        _schema: Option<&str>,
    ) -> Result<Vec<InvalidCompileOutcome>, String> {
        Ok(Vec::new())
    }

    async fn list_extensions(&self) -> Result<Vec<ExtensionInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            conn.query(
                "SELECT e.extname, \
                        e.extversion, \
                        n.nspname, \
                        c.description \
                 FROM pg_extension e \
                 JOIN pg_namespace n ON n.oid = e.extnamespace \
                 LEFT JOIN pg_description c \
                   ON c.objoid = e.oid \
                   AND c.classoid = 'pg_extension'::regclass \
                 ORDER BY e.extname",
                &[],
            )
            .await
            .map_err(map_pg_err)
            .map(|rows| {
                rows.into_iter()
                    .map(|row| ExtensionInfo {
                        name: row.get(0),
                        version: row.get(1),
                        schema: row.get(2),
                        description: row.get(3),
                    })
                    .collect()
            })
        })
        .await
    }

    async fn list_proxy_users(&self) -> Result<Vec<ProxyUserInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let rows = conn
                .query(
                    "SELECT rolname, rolcanlogin, rolsuper OR rolbypassrls FROM pg_roles \
                     WHERE rolname <> session_user AND rolname NOT LIKE 'pg\\_%' \
                       AND pg_has_role(session_user, oid, \
                           CASE WHEN current_setting('server_version_num')::int >= 160000 \
                                THEN 'SET' ELSE 'MEMBER' END) \
                     ORDER BY rolname",
                    &[],
                )
                .await;
            let rows = match rows {
                Ok(rows) => rows,
                Err(e) => {
                    return Err(cockroach_hint(
                        &conn,
                        map_pg_err(e),
                        "Proxy-Benutzer werden nicht unterstützt (kein Rollenwechsel beim Verbindungsaufbau).",
                    )
                    .await)
                }
            };
            Ok(rows
                .iter()
                .map(|row| ProxyUserInfo {
                    name: row.get(0),
                    category: if row.get(1) { "user" } else { "role" },
                    bypasses_rls: row.get(2),
                })
                .collect())
        })
        .await
    }

    async fn list_roles(&self) -> Result<Vec<RoleInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let role_rows = conn
                .query(
                    "SELECT r.rolname, r.oid::text, r.rolsuper, r.rolcanlogin, \
                            r.rolcreatedb, r.rolcreaterole, r.rolreplication, \
                            r.rolbypassrls, r.rolconnlimit, \
                            r.rolvaliduntil::text \
                     FROM pg_roles r \
                     ORDER BY r.rolname",
                    &[],
                )
                .await
                .map_err(map_pg_err)?;

            let membership_rows = conn
                .query(
                    "SELECT m.oid::text, g.rolname \
                     FROM pg_auth_members am \
                     JOIN pg_roles m ON m.oid = am.member \
                     JOIN pg_roles g ON g.oid = am.roleid",
                    &[],
                )
                .await
                .map_err(map_pg_err)?;

            let mut member_of_map: std::collections::HashMap<String, Vec<String>> =
                std::collections::HashMap::new();
            let mut members_map: std::collections::HashMap<String, Vec<String>> =
                std::collections::HashMap::new();

            for row in &membership_rows {
                let member_oid: String = row.get(0);
                let group_name: String = row.get(1);
                member_of_map
                    .entry(member_oid)
                    .or_default()
                    .push(group_name.clone());

                let member_name: String = role_rows
                    .iter()
                    .find(|r| r.get::<_, String>(1) == row.get::<_, String>(0))
                    .map(|r| r.get::<_, String>(0))
                    .unwrap_or_default();
                if !member_name.is_empty() {
                    members_map.entry(group_name).or_default().push(member_name);
                }
            }

            let roles = role_rows
                .into_iter()
                .map(|row| {
                    let oid: String = row.get(1);
                    let name: String = row.get(0);
                    RoleInfo {
                        name: name.clone(),
                        oid: oid.clone(),
                        superuser: row.get(2),
                        can_login: row.get(3),
                        create_db: row.get(4),
                        create_role: row.get(5),
                        replication: row.get(6),
                        bypass_rls: row.get(7),
                        conn_limit: row.get(8),
                        valid_until: row.get(9),
                        member_of: member_of_map.remove(&oid).unwrap_or_default(),
                        members: members_map.remove(&name).unwrap_or_default(),
                    }
                })
                .collect();

            Ok(roles)
        })
        .await
    }

    async fn create_role(&self, options: &CreateRoleOptions) -> Result<(), String> {
        self.ensure_writable()?;
        check_pg_identifier(&options.name)?;
        let password = self
            .role_password(&options.name, options.password.as_deref())
            .await?;
        self.run_ddl(&create_role_statements(options, password.as_deref()), true)
            .await
    }

    async fn alter_role(&self, options: &AlterRoleOptions) -> Result<(), String> {
        self.ensure_writable()?;
        let password = self
            .role_password(&options.name, options.password.as_deref())
            .await?;
        let statements = alter_role_statements(options, password.as_deref());
        if statements.is_empty() {
            return Ok(());
        }
        self.run_ddl(&statements, true).await
    }

    async fn drop_role(&self, name: &str) -> Result<(), String> {
        self.ensure_writable()?;
        let conn = self.get_conn().await?;
        self.timed(conn.cancel_token(), async {
            let sql = format!("DROP ROLE {}", quote_ident(name));
            conn.execute(sql.as_str(), &[]).await.map_err(map_pg_err)?;
            Ok(())
        })
        .await
    }

    async fn drop_table(&self, schema: &str, table: &str) -> Result<(), String> {
        self.ensure_writable()?;
        let sql = format!("DROP TABLE {}.{}", quote_ident(schema), quote_ident(table));
        self.run_ddl(&[sql], true).await
    }

    async fn truncate_table(&self, schema: &str, table: &str) -> Result<(), String> {
        self.ensure_writable()?;
        let sql = format!(
            "TRUNCATE TABLE {}.{}",
            quote_ident(schema),
            quote_ident(table)
        );
        self.run_ddl(&[sql], true).await
    }

    async fn list_table_columns_detailed(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<DetailedColumnInfo>, String> {
        Ok(self
            .describe_table_columns(schema, table)
            .await?
            .columns
            .into_iter()
            .map(|metadata| metadata.column)
            .collect())
    }

    async fn describe_table_columns(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<TableColumnDetails, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let server = self.server(&conn).await;
            let unlogged = if server == PgServer::Native {
                "cl.relkind = 'r' AND cl.relpersistence = 'u'"
            } else {
                "false"
            };
            let sql = format!("SELECT a.attname AS column_name, \
                        CASE WHEN ty.typtype = 'd' OR (a.atttypid IN ('varchar'::regtype, 'bpchar'::regtype, 'bit'::regtype, 'varbit'::regtype) AND a.atttypmod > 0) \
                             THEN format_type(a.atttypid, NULL) \
                             ELSE format_type(a.atttypid, a.atttypmod) END AS data_type, \
                        CASE WHEN a.attnotnull THEN 'NO' ELSE 'YES' END AS is_nullable, \
                        CASE WHEN a.attgenerated = '' THEN pg_get_expr(d.adbin, d.adrelid) END AS column_default, \
                        a.attnum::int4 AS ordinal_position, \
                        (CASE WHEN ty.typtype = 'd' OR a.atttypmod <= 0 THEN NULL \
                             WHEN a.atttypid IN ('varchar'::regtype, 'bpchar'::regtype) THEN a.atttypmod - 4 \
                             WHEN a.atttypid IN ('bit'::regtype, 'varbit'::regtype) THEN a.atttypmod END)::int4 AS character_maximum_length, \
                        COALESCE(a.attnum = ANY (pk.conkey), false) AS is_primary_key, \
                        col_description(a.attrelid, a.attnum) AS comment, \
                        ({unlogged}) AS unlogged \
                 FROM pg_catalog.pg_class cl \
                 JOIN pg_catalog.pg_namespace n ON n.oid = cl.relnamespace \
                 LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = cl.oid \
                   AND a.attnum > 0 AND NOT a.attisdropped \
                   AND NOT COALESCE((to_jsonb(a) ->> 'attishidden')::boolean, false) \
                 LEFT JOIN pg_catalog.pg_type ty ON ty.oid = a.atttypid \
                 LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum \
                 LEFT JOIN pg_catalog.pg_constraint pk ON pk.conrelid = cl.oid AND pk.contype = 'p' \
                 WHERE n.nspname = $1 AND cl.relname = $2 AND cl.relkind IN ('r', 'p', 'v', 'm', 'f') \
                 ORDER BY a.attnum");
            let rows = conn.query(
                &*visible_columns(&sql, server == PgServer::Cockroach),
                &[&schema, &table],
            ).await.map_err(map_pg_err)?;
            let unlogged = rows.first().is_some_and(|row| row.get("unlogged"));
            let columns = rows.iter().filter_map(|r| {
                let name: String = r.get::<_, Option<String>>("column_name")?;
                let nullable: String = r.get("is_nullable");
                let ordinal: i32 = r.get("ordinal_position");
                Some(DetailedColumnInfo {
                    name,
                    data_type: r.get("data_type"),
                    is_nullable: nullable == "YES",
                    column_default: r.get("column_default"),
                    is_primary_key: r.get("is_primary_key"),
                    ordinal_position: ordinal,
                    character_maximum_length: r.get("character_maximum_length"),
                    comment: r.get("comment"),
                }.into())
            }).collect();
            Ok(TableColumnDetails { columns, unlogged, clickhouse_engine: None })
        }).await
    }

    async fn list_import_columns(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<super::ImportColumnInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let rows = conn
                .query(
                    &*visible_columns(
                        "SELECT a.attname AS name, \
                            format_type(a.atttypid, a.atttypmod) AS data_type, \
                            NOT a.attnotnull AS is_nullable, \
                            (a.atthasdef AND a.attgenerated = '') AS has_default, \
                            (a.attidentity <> '') AS is_identity, \
                            (a.attgenerated <> '') AS is_generated, \
                            a.attnum::int4 AS ordinal_position \
                     FROM pg_attribute a \
                     JOIN pg_class c ON c.oid = a.attrelid \
                     JOIN pg_namespace n ON n.oid = c.relnamespace \
                     WHERE n.nspname = $1 AND c.relname = $2 \
                       AND a.attnum > 0 AND NOT a.attisdropped \
                       AND NOT COALESCE((to_jsonb(a) ->> 'attishidden')::boolean, false) \
                     ORDER BY a.attnum",
                        self.cockroach(&conn).await,
                    ),
                    &[&schema, &table],
                )
                .await
                .map_err(map_pg_err)?;
            if rows.is_empty() {
                return Err(format!("Tabelle {schema}.{table} wurde nicht gefunden."));
            }
            Ok(rows
                .iter()
                .map(|r| super::ImportColumnInfo {
                    name: r.get("name"),
                    data_type: r.get("data_type"),
                    is_nullable: r.get("is_nullable"),
                    has_default: r.get("has_default"),
                    is_identity: r.get("is_identity"),
                    is_generated: r.get("is_generated"),
                    ordinal_position: r.get("ordinal_position"),
                })
                .collect())
        })
        .await
    }

    async fn csv_import(
        &self,
        request: &super::CsvImportRequest,
    ) -> Result<super::CsvImportOutcome, String> {
        self.ensure_writable()?;
        super::import::validate_request(request)?;
        let mut plan = super::import::prepare_plan(
            super::import::Dialect::Postgres,
            self,
            &request.schema,
            &request.table,
            &request.columns,
            request.conflict.as_ref(),
        )
        .await?;
        plan.xmax = !is_cockroach(&*self.get_meta().await?).await;
        let session = super::import::PgTx::open(&self.config, &self.ssl).await?;
        super::import::run_import(plan, Box::new(session), request).await
    }

    async fn add_column(
        &self,
        schema: &str,
        table: &str,
        column: &AddColumnRequest,
    ) -> Result<(), String> {
        self.ensure_writable()?;
        check_pg_identifier(&column.name)?;
        let mut sql = format!(
            "ALTER TABLE {}.{} ADD COLUMN {} {}",
            quote_ident(schema),
            quote_ident(table),
            quote_ident(&column.name),
            column.data_type
        );
        if !column.is_nullable {
            sql.push_str(" NOT NULL");
        }
        if let Some(ref def) = column.default_value {
            sql.push_str(&format!(" DEFAULT {def}"));
        }
        self.run_ddl(&[sql], true).await
    }

    async fn alter_column(
        &self,
        schema: &str,
        table: &str,
        changes: &AlterColumnRequest,
    ) -> Result<(), String> {
        self.ensure_writable()?;
        if let Some(ref new_name) = changes.new_name {
            check_pg_identifier(new_name)?;
        }
        self.run_ddl(&alter_column_statements(schema, table, changes), true)
            .await
    }

    async fn drop_column(&self, schema: &str, table: &str, column: &str) -> Result<(), String> {
        self.ensure_writable()?;
        let sql = format!(
            "ALTER TABLE {}.{} DROP COLUMN {}",
            quote_ident(schema),
            quote_ident(table),
            quote_ident(column)
        );
        self.run_ddl(&[sql], true).await
    }

    async fn drop_column_cascade(
        &self,
        schema: &str,
        table: &str,
        column: &str,
    ) -> Result<(), String> {
        self.ensure_writable()?;
        let sql = format!(
            "ALTER TABLE {}.{} DROP COLUMN {} CASCADE",
            quote_ident(schema),
            quote_ident(table),
            quote_ident(column)
        );
        self.run_ddl(&[sql], true).await
    }

    async fn list_role_privileges(&self, role_name: &str) -> Result<RolePrivileges, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let schema_rows = conn
                .query(privileges::SCHEMA_PRIVILEGES_SQL, &[&role_name])
                .await
                .map_err(map_pg_err)?;

            let schemas: Vec<SchemaPrivileges> = schema_rows
                .iter()
                .map(|row| SchemaPrivileges {
                    schema: row.get(0),
                    usage: row.get(1),
                    create: row.get(2),
                })
                .collect();

            let table_rows = conn
                .query(privileges::TABLE_PRIVILEGES_SQL, &[&role_name])
                .await
                .map_err(map_pg_err)?;

            let tables: Vec<TablePrivileges> = table_rows
                .iter()
                .map(|row| TablePrivileges {
                    schema: row.get(0),
                    table: row.get(1),
                    object_type: row.get(2),
                    select: row.get(3),
                    insert: row.get(4),
                    update: row.get(5),
                    delete: row.get(6),
                    truncate: row.get(7),
                    references: row.get(8),
                    trigger: row.get(9),
                    column_privileges: row.get(10),
                })
                .collect();

            Ok(RolePrivileges { schemas, tables })
        })
        .await
    }

    async fn modify_privilege(&self, change: &PrivilegeChange) -> Result<(), String> {
        self.ensure_writable()?;
        let valid_privileges = [
            "SELECT",
            "INSERT",
            "UPDATE",
            "DELETE",
            "TRUNCATE",
            "REFERENCES",
            "TRIGGER",
            "USAGE",
            "CREATE",
            "ALL PRIVILEGES",
        ];
        let priv_upper = change.privilege.to_uppercase();
        if !valid_privileges.contains(&priv_upper.as_str()) {
            return Err(format!("Ungültiges Privileg: {}", change.privilege));
        }

        let valid_object_types = ["schema", "table", "view", "materialized_view", "sequence"];
        if !valid_object_types.contains(&change.object_type.as_str()) {
            return Err(format!("Ungültiger Objekttyp: {}", change.object_type));
        }
        if !privilege_fits(&change.object_type, &priv_upper) {
            return Err(format!(
                "{priv_upper} gibt es für {} nicht.",
                match change.object_type.as_str() {
                    "schema" => "Schemas (nur USAGE, CREATE)",
                    "sequence" => "Sequenzen (nur USAGE, SELECT, UPDATE)",
                    _ => "Tabellen und Views",
                }
            ));
        }

        let conn = self.get_conn().await?;
        self.timed(conn.cancel_token(), async {
            let sql = match change.object_type.as_str() {
                "schema" => {
                    let schema = change
                        .schema
                        .as_deref()
                        .ok_or_else(|| "Schema fehlt".to_string())?;
                    if change.grant {
                        format!(
                            "GRANT {} ON SCHEMA {} TO {}",
                            priv_upper,
                            quote_ident(schema),
                            quote_ident(&change.role_name)
                        )
                    } else {
                        format!(
                            "REVOKE {} ON SCHEMA {} FROM {}",
                            priv_upper,
                            quote_ident(schema),
                            quote_ident(&change.role_name)
                        )
                    }
                }
                _ => {
                    let schema = change
                        .schema
                        .as_deref()
                        .ok_or_else(|| "Schema fehlt".to_string())?;
                    let table = change
                        .table
                        .as_deref()
                        .ok_or_else(|| "Tabelle fehlt".to_string())?;
                    if change.grant {
                        format!(
                            "GRANT {} ON {} TO {}",
                            priv_upper,
                            format!("{}.{}", quote_ident(schema), quote_ident(table)),
                            quote_ident(&change.role_name)
                        )
                    } else {
                        format!(
                            "REVOKE {} ON {} FROM {}",
                            priv_upper,
                            format!("{}.{}", quote_ident(schema), quote_ident(table)),
                            quote_ident(&change.role_name)
                        )
                    }
                }
            };
            conn.execute(sql.as_str(), &[]).await.map_err(map_pg_err)?;
            Ok(())
        })
        .await
    }

    async fn validate_sql(&self, sql: &str) -> Result<(), String> {
        if ends_transaction(sql) {
            return Err("Prüfen nicht möglich: Das SQL beendet die Transaktion (COMMIT/ROLLBACK) und würde Änderungen dauerhaft speichern.".into());
        }
        let mut conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let mut result = guarded_transaction(&mut conn, &[sql], true, false).await;
            if let Some(temp_sql) = result
                .as_ref()
                .err()
                .filter(|e| {
                    e.as_db_error().map(|d| d.code())
                        == Some(&tokio_postgres::error::SqlState::INSUFFICIENT_PRIVILEGE)
                })
                .and_then(|_| routine_ddl_in_pg_temp(sql))
            {
                result = guarded_transaction(&mut conn, &[&temp_sql], true, false).await;
            }
            result.map_err(map_pg_err)
        })
        .await
    }

    async fn describe_query_columns(
        &self,
        sql: &str,
    ) -> Result<Vec<super::QueryColumnSource>, String> {
        let trimmed = sql.trim().trim_end_matches(';').trim();
        if trimmed.is_empty() {
            return Err("Leere Abfrage".to_string());
        }
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let statement = conn.prepare(trimmed).await.map_err(map_pg_err)?;
            let oids: Vec<u32> = statement
                .columns()
                .iter()
                .filter_map(|column| column.table_oid())
                .collect();
            let mut origins = std::collections::HashMap::new();
            if !oids.is_empty() {
                for row in conn
                    .query(
                        "SELECT c.oid, n.nspname, c.relname, a.attnum, a.attname \
                         FROM pg_class c \
                         JOIN pg_namespace n ON n.oid = c.relnamespace \
                         JOIN pg_attribute a ON a.attrelid = c.oid \
                         WHERE c.oid = ANY($1) AND a.attnum > 0 AND NOT a.attisdropped",
                        &[&oids],
                    )
                    .await
                    .map_err(map_pg_err)?
                {
                    let oid: u32 = row.get(0);
                    let attnum: i16 = row.get(3);
                    origins.insert(
                        (oid, attnum),
                        (
                            row.get::<_, String>(1),
                            row.get::<_, String>(2),
                            row.get::<_, String>(4),
                        ),
                    );
                }
            }
            let names = super::unique_column_names(
                statement
                    .columns()
                    .iter()
                    .map(|column| column.name().to_string())
                    .collect(),
            );
            Ok(statement
                .columns()
                .iter()
                .zip(names)
                .map(|(column, name)| {
                    let origin = column
                        .table_oid()
                        .zip(column.column_id())
                        .and_then(|key| origins.get(&key));
                    super::QueryColumnSource {
                        name,
                        data_type: column.type_().name().to_string(),
                        schema: origin.map(|origin| origin.0.clone()),
                        table: origin.map(|origin| origin.1.clone()),
                        column: origin.map(|origin| origin.2.clone()),
                    }
                })
                .collect())
        })
        .await
    }

    async fn list_foreign_keys(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<ForeignKeyInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let direct: Vec<ForeignKeyInfo> = conn
                .query(
                    "SELECT \
                         con.conname, \
                         ns_from.nspname, \
                         cl_from.relname, \
                         att_from.attname, \
                         ns_to.nspname, \
                         cl_to.relname, \
                         att_to.attname \
                     FROM ( \
                         SELECT c.oid FROM pg_class c \
                         JOIN pg_namespace n ON n.oid = c.relnamespace \
                         WHERE n.nspname = $1 AND c.relname = $2 \
                     ) target \
                     JOIN pg_constraint con \
                         ON con.conrelid = target.oid OR con.confrelid = target.oid \
                     JOIN pg_class cl_from ON con.conrelid = cl_from.oid \
                     JOIN pg_namespace ns_from ON cl_from.relnamespace = ns_from.oid \
                     JOIN pg_class cl_to ON con.confrelid = cl_to.oid \
                     JOIN pg_namespace ns_to ON cl_to.relnamespace = ns_to.oid \
                     CROSS JOIN LATERAL unnest(con.conkey, con.confkey) \
                         WITH ORDINALITY AS u(from_attnum, to_attnum, ord) \
                     JOIN pg_attribute att_from \
                         ON att_from.attrelid = con.conrelid AND att_from.attnum = u.from_attnum \
                     JOIN pg_attribute att_to \
                         ON att_to.attrelid = con.confrelid AND att_to.attnum = u.to_attnum \
                     WHERE con.contype = 'f' \
                     ORDER BY con.conname, u.ord",
                    &[&schema, &table],
                )
                .await
                .map_err(map_pg_err)?
                .into_iter()
                .map(|row| ForeignKeyInfo {
                    constraint_name: row.get(0),
                    from_schema: row.get(1),
                    from_table: row.get(2),
                    from_column: row.get(3),
                    to_schema: row.get(4),
                    to_table: row.get(5),
                    to_column: row.get(6),
                })
                .collect();
            if !direct.is_empty() {
                return Ok(direct);
            }
            let kind: Option<String> = conn
                .query_opt(
                    "SELECT c.relkind::text FROM pg_class c \
                     JOIN pg_namespace n ON n.oid = c.relnamespace \
                     WHERE n.nspname = $1 AND c.relname = $2",
                    &[&schema, &table],
                )
                .await
                .map_err(map_pg_err)?
                .map(|row| row.get(0));
            if !matches!(kind.as_deref(), Some("v") | Some("m")) {
                return Ok(direct);
            }
            let view_cols: std::collections::HashSet<String> = conn
                .query(
                    "SELECT a.attname FROM pg_attribute a \
                     JOIN pg_class c ON c.oid = a.attrelid \
                     JOIN pg_namespace n ON n.oid = c.relnamespace \
                     WHERE n.nspname = $1 AND c.relname = $2 \
                       AND a.attnum > 0 AND NOT a.attisdropped",
                    &[&schema, &table],
                )
                .await
                .map_err(map_pg_err)?
                .into_iter()
                .map(|row| row.get(0))
                .collect();
            if view_cols.is_empty() {
                return Ok(vec![]);
            }
            let base_tables: Vec<(String, String)> = conn
                .query(
                    "SELECT DISTINCT ns.nspname, cl.relname \
                     FROM pg_depend d \
                     JOIN pg_rewrite r ON r.oid = d.objid \
                     JOIN pg_class vc ON vc.oid = r.ev_class \
                     JOIN pg_namespace vns ON vns.oid = vc.relnamespace \
                     JOIN pg_class cl ON cl.oid = d.refobjid \
                     JOIN pg_namespace ns ON ns.oid = cl.relnamespace \
                     WHERE vns.nspname = $1 AND vc.relname = $2 \
                       AND cl.relkind IN ('r', 'p', 'f') \
                       AND d.refobjid <> vc.oid",
                    &[&schema, &table],
                )
                .await
                .map_err(map_pg_err)?
                .into_iter()
                .map(|row| (row.get(0), row.get(1)))
                .collect();
            if base_tables.len() != 1 {
                return Ok(vec![]);
            }
            let (base_schema, base_table) = &base_tables[0];
            let base_fks = conn
                .query(
                    "SELECT \
                         con.conname, \
                         att_from.attname, \
                         ns_to.nspname, \
                         cl_to.relname, \
                         att_to.attname \
                     FROM pg_constraint con \
                     JOIN pg_class cl_from ON con.conrelid = cl_from.oid \
                     JOIN pg_namespace ns_from ON cl_from.relnamespace = ns_from.oid \
                     JOIN pg_class cl_to ON con.confrelid = cl_to.oid \
                     JOIN pg_namespace ns_to ON cl_to.relnamespace = ns_to.oid \
                     CROSS JOIN LATERAL unnest(con.conkey, con.confkey) \
                         WITH ORDINALITY AS u(from_attnum, to_attnum, ord) \
                     JOIN pg_attribute att_from \
                         ON att_from.attrelid = con.conrelid AND att_from.attnum = u.from_attnum \
                     JOIN pg_attribute att_to \
                         ON att_to.attrelid = con.confrelid AND att_to.attnum = u.to_attnum \
                     WHERE con.contype = 'f' \
                       AND ns_from.nspname = $1 AND cl_from.relname = $2 \
                     ORDER BY con.conname, u.ord",
                    &[base_schema, base_table],
                )
                .await
                .map_err(map_pg_err)?;
            Ok(infer_view_foreign_keys(
                schema,
                table,
                &view_cols,
                base_tables.len(),
                base_fks
                    .into_iter()
                    .map(|row| (row.get(0), row.get(1), row.get(2), row.get(3), row.get(4))),
            ))
        })
        .await
    }

    async fn get_er_schema(&self, schema: Option<&str>) -> Result<ERSchema, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let schema_filter = schema.unwrap_or("public");
            let server = self.server(&conn).await;
            let cockroach = server == PgServer::Cockroach;

            let fk_sql = "SELECT \
                         con.conname, \
                         ns_from.nspname, \
                         cl_from.relname, \
                         att_from.attname, \
                         ns_to.nspname, \
                         cl_to.relname, \
                         att_to.attname \
                     FROM pg_constraint con \
                     JOIN pg_class cl_from ON con.conrelid = cl_from.oid \
                     JOIN pg_namespace ns_from ON cl_from.relnamespace = ns_from.oid \
                     JOIN pg_class cl_to ON con.confrelid = cl_to.oid \
                     JOIN pg_namespace ns_to ON cl_to.relnamespace = ns_to.oid \
                     CROSS JOIN LATERAL unnest(con.conkey, con.confkey) \
                         WITH ORDINALITY AS u(from_attnum, to_attnum, ord) \
                     JOIN pg_attribute att_from \
                         ON att_from.attrelid = con.conrelid AND att_from.attnum = u.from_attnum \
                     JOIN pg_attribute att_to \
                         ON att_to.attrelid = con.confrelid AND att_to.attnum = u.to_attnum \
                     WHERE con.contype = 'f' \
                       AND (ns_from.nspname = $1 OR ns_to.nspname = $1) \
                     ORDER BY con.conname, u.ord";

            let params: &[&(dyn tokio_postgres::types::ToSql + Sync)] = &[&schema_filter];
            let (col_rows, fk_rows) = if server == PgServer::Native {
                let col_fut = conn.query(NATIVE_ER_COLUMNS_SQL, params);
                let fk_fut = conn.query(fk_sql, params);
                tokio::try_join!(col_fut, fk_fut).map_err(map_pg_err)?
            } else {
                let primary_keys = if cockroach {
                    "SELECT ku.table_schema, ku.table_name, ku.column_name \
                     FROM information_schema.table_constraints tc \
                     JOIN information_schema.key_column_usage ku \
                       ON tc.constraint_name = ku.constraint_name \
                      AND tc.table_schema = ku.table_schema \
                     WHERE tc.constraint_type = 'PRIMARY KEY'"
                } else {
                    "SELECT n.nspname AS table_schema, cl.relname AS table_name, a.attname AS column_name \
                     FROM pg_catalog.pg_constraint co \
                     JOIN pg_catalog.pg_class cl ON cl.oid = co.conrelid \
                     JOIN pg_catalog.pg_namespace n ON n.oid = cl.relnamespace \
                     JOIN pg_catalog.pg_attribute a \
                       ON a.attrelid = co.conrelid AND a.attnum = ANY(co.conkey) \
                     WHERE co.contype = 'p' AND n.nspname = $1"
                };
                let raw_col_sql = format!(
                    "SELECT c.table_schema, c.table_name, c.column_name, c.data_type, c.is_nullable, \
                         CASE WHEN pk.column_name IS NOT NULL THEN true ELSE false END AS is_pk \
                     FROM information_schema.columns c \
                     JOIN information_schema.tables t \
                       ON c.table_schema = t.table_schema AND c.table_name = t.table_name \
                     LEFT JOIN ({primary_keys}) pk ON pk.table_schema = c.table_schema \
                         AND pk.table_name = c.table_name \
                         AND pk.column_name = c.column_name \
                     WHERE t.table_type = 'BASE TABLE' AND c.table_schema = $1 \
                       AND COALESCE(to_jsonb(c) ->> 'is_hidden', 'NO') <> 'YES' \
                     ORDER BY c.table_schema, c.table_name, c.ordinal_position"
                );
                let col_sql = visible_columns(&raw_col_sql, cockroach);
                let col_fut = conn.query(col_sql.as_ref(), params);
                let fk_fut = conn.query(fk_sql, params);
                tokio::try_join!(col_fut, fk_fut).map_err(map_pg_err)?
            };

            let mut tables: Vec<ERTable> = Vec::new();
            for row in &col_rows {
                let tbl_schema: &str = row.get(0);
                let tbl_name: &str = row.get(1);
                let col = ERColumn {
                    name: row.get(2),
                    data_type: row.get(3),
                    is_nullable: row.get::<_, &str>(4) == "YES",
                    is_primary_key: row.get(5),
                };

                if tables
                    .last()
                    .is_none_or(|last| last.schema != tbl_schema || last.name != tbl_name)
                {
                    tables.push(ERTable {
                        schema: tbl_schema.to_string(),
                        name: tbl_name.to_string(),
                        columns: vec![col],
                    });
                } else if let Some(last) = tables.last_mut() {
                    last.columns.push(col);
                }
            }

            let foreign_keys: Vec<ForeignKeyInfo> = fk_rows
                .into_iter()
                .map(|row| ForeignKeyInfo {
                    constraint_name: row.get(0),
                    from_schema: row.get(1),
                    from_table: row.get(2),
                    from_column: row.get(3),
                    to_schema: row.get(4),
                    to_table: row.get(5),
                    to_column: row.get(6),
                })
                .collect();

            Ok(ERSchema {
                tables,
                foreign_keys,
            })
        })
        .await
    }

    async fn list_triggers(&self, schema: &str, table: &str) -> Result<Vec<TriggerInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            conn.query(
                "SELECT \
                     t.tgname, \
                     n.nspname, \
                     c.relname, \
                     COALESCE(NULLIF(concat_ws(' OR ', \
                         CASE WHEN t.tgtype::int & 4 = 4 THEN 'INSERT' END, \
                         CASE WHEN t.tgtype::int & 16 = 16 THEN 'UPDATE' END, \
                         CASE WHEN t.tgtype::int & 8 = 8 THEN 'DELETE' END, \
                         CASE WHEN t.tgtype::int & 32 = 32 THEN 'TRUNCATE' END \
                     ), ''), 'UNKNOWN'), \
                     CASE \
                         WHEN t.tgtype::int & 2 = 2 THEN 'BEFORE' \
                         WHEN t.tgtype::int & 64 = 64 THEN 'INSTEAD OF' \
                         ELSE 'AFTER' \
                     END, \
                     CASE \
                         WHEN t.tgtype::int & 1 = 1 THEN 'ROW' \
                         ELSE 'STATEMENT' \
                     END, \
                     pn.nspname, \
                     p.proname, \
                     CASE t.tgenabled \
                         WHEN 'O' THEN 'ORIGIN' \
                         WHEN 'D' THEN 'DISABLED' \
                         WHEN 'R' THEN 'REPLICA' \
                         WHEN 'A' THEN 'ALWAYS' \
                         ELSE 'ENABLED' \
                     END, \
                     pg_get_triggerdef(t.oid) \
                 FROM pg_trigger t \
                 JOIN pg_class c ON t.tgrelid = c.oid \
                 JOIN pg_namespace n ON c.relnamespace = n.oid \
                 JOIN pg_proc p ON t.tgfoid = p.oid \
                 JOIN pg_namespace pn ON p.pronamespace = pn.oid \
                 WHERE NOT t.tgisinternal \
                   AND n.nspname = $1 \
                   AND c.relname = $2 \
                 ORDER BY t.tgname",
                &[&schema, &table],
            )
            .await
            .map_err(map_pg_err)
            .map(|rows| {
                rows.into_iter()
                    .map(|row| TriggerInfo {
                        trigger_name: row.get(0),
                        table_schema: row.get(1),
                        table_name: row.get(2),
                        event: row.get(3),
                        timing: row.get(4),
                        orientation: row.get(5),
                        function_schema: row.get(6),
                        function_name: row.get(7),
                        enabled: row.get(8),
                        definition: row.get(9),
                    })
                    .collect()
            })
        })
        .await
    }

    async fn list_sequences(&self, schema: Option<&str>) -> Result<Vec<SequenceInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let query = match schema {
                Some(s) => {
                    conn.query(
                        "SELECT schemaname, sequencename, data_type::text, \
                                start_value::text, min_value::text, max_value::text, \
                                increment_by::text, cycle, last_value::text \
                         FROM pg_sequences \
                         WHERE schemaname = $1 \
                         ORDER BY sequencename",
                        &[&s],
                    )
                    .await
                }
                None => {
                    conn.query(
                        "SELECT schemaname, sequencename, data_type::text, \
                                start_value::text, min_value::text, max_value::text, \
                                increment_by::text, cycle, last_value::text \
                         FROM pg_sequences \
                         WHERE schemaname NOT IN ('pg_catalog', 'information_schema') \
                         ORDER BY schemaname, sequencename",
                        &[],
                    )
                    .await
                }
            };
            query.map_err(map_pg_err).map(|rows| {
                rows.into_iter()
                    .map(|row| SequenceInfo {
                        schema: row.get(0),
                        name: row.get(1),
                        data_type: row.get(2),
                        start_value: row.get(3),
                        min_value: row.get(4),
                        max_value: row.get(5),
                        increment_by: row.get(6),
                        cycle: row.get(7),
                        last_value: row.get(8),
                    })
                    .collect()
            })
        })
        .await
    }

    async fn alter_sequence(
        &self,
        schema: &str,
        name: &str,
        changes: &AlterSequenceRequest,
    ) -> Result<(), String> {
        self.ensure_writable()?;
        let mut parts: Vec<String> = Vec::new();
        if let Some(ref inc) = changes.increment_by {
            parts.push(format!("INCREMENT BY {}", inc.trim()));
        }
        match &changes.min_value {
            Some(v) if !v.trim().is_empty() => parts.push(format!("MINVALUE {}", v.trim())),
            Some(_) => parts.push("NO MINVALUE".to_string()),
            None => {}
        }
        match &changes.max_value {
            Some(v) if !v.trim().is_empty() => parts.push(format!("MAXVALUE {}", v.trim())),
            Some(_) => parts.push("NO MAXVALUE".to_string()),
            None => {}
        }
        if let Some(cycle) = changes.cycle {
            parts.push(if cycle {
                "CYCLE".to_string()
            } else {
                "NO CYCLE".to_string()
            });
        }
        if let Some(ref restart) = changes.restart_with {
            if !restart.trim().is_empty() {
                parts.push(format!("RESTART WITH {}", restart.trim()));
            }
        }
        if parts.is_empty() {
            return Ok(());
        }
        let sql = format!(
            "ALTER SEQUENCE {}.{} {}",
            quote_ident(schema),
            quote_ident(name),
            parts.join(" ")
        );
        self.run_ddl(&[sql], true).await
    }

    async fn table_comment(&self, schema: &str, table: &str) -> Result<Option<String>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            conn.query_opt(
                "SELECT obj_description(c.oid, 'pg_class') FROM pg_class c \
                 JOIN pg_namespace n ON n.oid = c.relnamespace \
                 WHERE n.nspname = $1 AND c.relname = $2",
                &[&schema, &table],
            )
            .await
            .map_err(map_pg_err)
            .map(|row| row.and_then(|r| r.get::<_, Option<String>>(0)))
        })
        .await
    }

    async fn list_indexes(&self, schema: &str, table: &str) -> Result<Vec<IndexInfo>, String> {
        self.list_indexes_impl(schema, table).await
    }

    async fn list_constraints(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<ConstraintInfo>, String> {
        self.list_constraints_impl(schema, table).await
    }

    async fn column_value_options(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<super::constraints::ColumnValueOptions>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let rows = conn
                .query(
                    "SELECT a.attname::text, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) \
                     FROM pg_attribute a \
                     JOIN pg_class c ON c.oid = a.attrelid \
                     JOIN pg_namespace n ON n.oid = c.relnamespace \
                     JOIN pg_type t ON t.oid = a.atttypid \
                     JOIN pg_enum e ON e.enumtypid = COALESCE(NULLIF(t.typbasetype, 0), t.oid) \
                     WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped \
                     GROUP BY a.attname, a.attnum ORDER BY a.attnum",
                    &[&schema, &table],
                )
                .await
                .map_err(map_pg_err)?;
            Ok(rows
                .iter()
                .map(|r| super::constraints::ColumnValueOptions {
                    column: r.get(0),
                    values: r.get(1),
                })
                .collect())
        })
        .await
    }

    async fn install_extension(&self, name: &str, schema: Option<&str>) -> Result<(), String> {
        self.ensure_writable()?;
        let conn = self.get_conn().await?;
        self.timed(conn.cancel_token(), async {
            let sql = match schema {
                Some(s) => format!(
                    "CREATE EXTENSION IF NOT EXISTS {} SCHEMA {}",
                    quote_ident(name),
                    quote_ident(s)
                ),
                None => format!("CREATE EXTENSION IF NOT EXISTS {}", quote_ident(name)),
            };
            conn.execute(sql.as_str(), &[]).await.map_err(map_pg_err)?;
            Ok(())
        })
        .await
    }

    async fn uninstall_extension(&self, name: &str, cascade: bool) -> Result<(), String> {
        self.ensure_writable()?;
        let conn = self.get_conn().await?;
        self.timed(conn.cancel_token(), async {
            let sql = drop_extension_sql(name, cascade);
            conn.execute(sql.as_str(), &[]).await.map_err(map_pg_err)?;
            Ok(())
        })
        .await
    }

    async fn list_available_extensions(&self) -> Result<Vec<AvailableExtensionInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let rows = conn.query(
                "SELECT ae.name, ae.default_version, ae.comment, \
                        (SELECT true FROM pg_extension e WHERE e.extname = ae.name) IS NOT NULL AS installed \
                 FROM pg_available_extensions ae \
                 ORDER BY ae.name",
                &[],
            ).await.map_err(map_pg_err)?;
            Ok(rows.into_iter().map(|row| AvailableExtensionInfo {
                name: row.get(0),
                default_version: row.get::<_, String>(1),
                comment: row.get(2),
                installed: row.get(3),
            }).collect())
        }).await
    }

    async fn execute_script(&self, sql: &str) -> Result<Vec<super::ScriptStatementResult>, String> {
        self.execute_script_impl(sql).await
    }

    async fn set_server_output(&self, enabled: bool) -> Result<(), String> {
        server_output::set_enabled(&self.pool_key, enabled);
        Ok(())
    }

    async fn take_server_output(&self) -> Result<Vec<ServerMessage>, String> {
        Ok(server_output::take(&self.pool_key))
    }

    async fn preview_create_table_ddl(
        &self,
        req: &super::CreateTableRequest,
    ) -> Result<String, String> {
        Self::build_create_table_sql(req)
    }

    async fn create_table(&self, req: &super::CreateTableRequest) -> Result<(), String> {
        self.ensure_writable()?;
        self.run_ddl(&[Self::build_create_table_sql(req)?], true)
            .await
    }

    async fn schema_catalog(
        &self,
        schema: &str,
        types: &[String],
    ) -> Result<Vec<super::schema_catalog::CatalogObject>, String> {
        self.schema_catalog_impl(schema, types).await
    }

    async fn list_schema_copy_objects(
        &self,
        source_schema: &str,
        target_schema: &str,
        object_type: &str,
    ) -> Result<Vec<super::SchemaObjectEntry>, String> {
        let source = self
            .schema_copy_definitions(source_schema, object_type)
            .await?;
        let target = self
            .schema_copy_definitions(target_schema, object_type)
            .await?;
        let mut entries: Vec<super::SchemaObjectEntry> = Vec::with_capacity(source.len());
        for (name, definition) in source {
            let rewritten =
                requalify_copy_definition(object_type, &definition, source_schema, target_schema);
            let existing = target
                .iter()
                .find(|(other, _)| other == &name)
                .map(|(_, def)| def.clone());
            let (status, target_definition) = match existing {
                None => ("missing".to_string(), String::new()),
                Some(def) => {
                    let same = normalize_definition(&requalify_copy_definition(
                        object_type,
                        &definition,
                        source_schema,
                        SCHEMA_COPY_PLACEHOLDER,
                    )) == normalize_definition(&requalify_copy_definition(
                        object_type,
                        &def,
                        target_schema,
                        SCHEMA_COPY_PLACEHOLDER,
                    ));
                    let status = if same { "identical" } else { "different" };
                    (status.to_string(), def)
                }
            };
            entries.push(super::SchemaObjectEntry {
                name,
                object_type: object_type.to_string(),
                status,
                source_definition: rewritten,
                target_definition,
            });
        }
        Ok(entries)
    }

    async fn preview_schema_object_copy(
        &self,
        source_schema: &str,
        target_schema: &str,
        object_type: &str,
        name: &str,
    ) -> Result<String, String> {
        self.schema_copy_ddl(source_schema, target_schema, object_type, name)
            .await
    }

    async fn execute_schema_object_copy(
        &self,
        source_schema: &str,
        target_schema: &str,
        object_type: &str,
        name: &str,
    ) -> Result<String, String> {
        self.ensure_writable()?;
        let existing = self
            .schema_copy_definitions(target_schema, object_type)
            .await?;
        if existing.iter().any(|(other, _)| other == name) {
            return Err(format!(
                "Namenskonflikt: {name} existiert bereits im Zielschema {target_schema}."
            ));
        }
        if object_type == "table" {
            return self
                .copy_table_structure(source_schema, target_schema, name)
                .await;
        }
        let ddl = self
            .schema_copy_ddl(source_schema, target_schema, object_type, name)
            .await?;
        let conn = self.get_conn().await?;
        conn.simple_query("BEGIN").await.map_err(map_pg_err)?;
        if let Err(err) = conn.simple_query(ddl.as_str()).await {
            let _ = conn.simple_query("ROLLBACK").await;
            return Err(map_pg_err(err));
        }
        conn.simple_query("COMMIT").await.map_err(map_pg_err)?;
        Ok(ddl)
    }

    async fn copy_schema_table_data(
        &self,
        source_schema: &str,
        target_schema: &str,
        name: &str,
        limit: i64,
    ) -> Result<crate::db::SchemaDataCopy, String> {
        self.ensure_writable()?;
        if source_schema.is_empty() || target_schema.is_empty() {
            return Err("Quell- und Zielschema müssen gewählt sein.".to_string());
        }
        if source_schema == target_schema {
            return Err("Quell- und Zielschema sind identisch.".to_string());
        }
        if limit <= 0 {
            return Err("Die Zeilenbegrenzung muss größer als 0 sein.".to_string());
        }
        let limit = limit.min(SCHEMA_COPY_MAX_ROWS);
        let mut conn = self.get_conn().await?;
        self.timed(conn.cancel_token(), async move {
            let tx = conn.transaction().await.map_err(map_pg_err)?;
            tx.batch_execute(EMPTY_SEARCH_PATH)
                .await
                .map_err(map_pg_err)?;
            let columns_sql = "SELECT a.attname::text, a.attgenerated <> '', a.attidentity = 'a', \
                    pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname), \
                    a.atttypid, format_type(a.atttypid, a.atttypmod) \
                 FROM pg_attribute a \
                 JOIN pg_class c ON c.oid = a.attrelid \
                 JOIN pg_namespace n ON n.oid = c.relnamespace \
                 WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped \
                 ORDER BY a.attnum";
            let source_columns = tx
                .query(columns_sql, &[&source_schema, &name])
                .await
                .map_err(map_pg_err)?;
            if source_columns.is_empty() {
                return Err(format!(
                    "Tabelle {source_schema}.{name} hat keine Spalten oder existiert nicht."
                ));
            }
            let target_columns = tx
                .query(columns_sql, &[&target_schema, &name])
                .await
                .map_err(map_pg_err)?;
            if target_columns.is_empty() {
                return Err(format!(
                    "Tabelle {target_schema}.{name} existiert nicht. Zuerst die Struktur kopieren."
                ));
            }
            let shared: Vec<(&tokio_postgres::Row, &tokio_postgres::Row)> = target_columns
                .iter()
                .filter(|column| !column.get::<_, bool>(1))
                .filter_map(|column| {
                    source_columns
                        .iter()
                        .find(|other| other.get::<_, String>(0) == column.get::<_, String>(0))
                        .map(|other| (column, other))
                })
                .collect();
            if shared.is_empty() {
                return Err(format!(
                    "Keine gemeinsamen Spalten zwischen {source_schema}.{name} und {target_schema}.{name}."
                ));
            }
            let overriding = if shared.iter().any(|(column, _)| column.get::<_, bool>(2)) {
                " OVERRIDING SYSTEM VALUE"
            } else {
                ""
            };
            let columns = shared
                .iter()
                .map(|(column, _)| quote_ident(&column.get::<_, String>(0)))
                .collect::<Vec<_>>()
                .join(", ");
            let values = shared
                .iter()
                .map(|(column, source)| {
                    let ident = quote_ident(&column.get::<_, String>(0));
                    if column.get::<_, u32>(4) == source.get::<_, u32>(4) {
                        ident
                    } else {
                        format!("{ident}::text::{}", column.get::<_, String>(5))
                    }
                })
                .collect::<Vec<_>>()
                .join(", ");
            let table = format!("{}.{}", quote_ident(target_schema), quote_ident(name));
            let foreign_keys = tx
                .query(
                    "SELECT con.conname::text, pg_get_constraintdef(con.oid), con.convalidated \
                     FROM pg_constraint con \
                     JOIN pg_class c ON c.oid = con.conrelid \
                     JOIN pg_namespace n ON n.oid = c.relnamespace \
                     WHERE n.nspname = $1 AND c.relname = $2 AND con.contype = 'f' \
                     ORDER BY con.conname",
                    &[&target_schema, &name],
                )
                .await
                .map_err(map_pg_err)?;
            for fk in &foreign_keys {
                tx.batch_execute(&format!(
                    "ALTER TABLE {table} DROP CONSTRAINT {}",
                    quote_ident(&fk.get::<_, String>(0))
                ))
                .await
                .map_err(map_pg_err)?;
            }
            let sql = format!(
                "INSERT INTO {table} ({columns}){overriding} SELECT {values} FROM {}.{} LIMIT {limit}",
                quote_ident(source_schema),
                quote_ident(name),
            );
            let affected = tx.execute(sql.as_str(), &[]).await.map_err(map_pg_err)?;
            let mut unvalidated = Vec::new();
            for fk in &foreign_keys {
                let constraint = quote_ident(&fk.get::<_, String>(0));
                tx.batch_execute(&format!(
                    "ALTER TABLE {table} ADD CONSTRAINT {constraint} {}",
                    not_valid(&fk.get::<_, String>(1))
                ))
                .await
                .map_err(map_pg_err)?;
                if fk.get::<_, bool>(2)
                    && !try_in_savepoint(
                        &tx,
                        &format!("ALTER TABLE {table} VALIDATE CONSTRAINT {constraint}"),
                    )
                    .await?
                {
                    unvalidated.push(fk.get::<_, String>(0));
                }
            }
            for (column, _) in &shared {
                if let Some(sequence) = column.get::<_, Option<String>>(3) {
                    tx.execute(
                        format!(
                            "SELECT setval($1::text::regclass, m) FROM (SELECT max({})::bigint AS m FROM {table}) s WHERE m IS NOT NULL",
                            quote_ident(&column.get::<_, String>(0))
                        )
                        .as_str(),
                        &[&sequence],
                    )
                    .await
                    .map_err(map_pg_err)?;
                }
            }
            tx.commit().await.map_err(map_pg_err)?;
            Ok(crate::db::SchemaDataCopy {
                rows: affected,
                unvalidated,
            })
        })
        .await
    }

    async fn preview_object_ddl(&self, req: &ObjectDdlRequest) -> Result<String, String> {
        build_object_ddl(req)
    }

    async fn execute_object_ddl(&self, req: &ObjectDdlRequest) -> Result<(), String> {
        self.ensure_writable()?;
        let ddl = build_object_ddl(req)?;
        let mut conn = self.get_conn().await?;
        self.timed(conn.cancel_token(), async move {
            let cockroach = is_cockroach(&conn).await;
            let tx = conn.transaction().await.map_err(map_pg_err)?;
            if cockroach {
                tx.batch_execute(COCKROACH_TRANSACTIONAL_DDL)
                    .await
                    .map_err(map_pg_err)?;
            }
            tx.batch_execute(&ddl).await.map_err(map_pg_err)?;
            tx.commit().await.map_err(map_pg_err)?;
            Ok(())
        })
        .await
    }

    async fn object_audit_info(
        &self,
        schema: &str,
        name: &str,
        object_type: &str,
    ) -> Result<ObjectAuditInfo, String> {
        let conn = self.get_meta().await?;
        let schema = schema.to_string();
        let name = name.to_string();
        let object_type = object_type.to_string();
        self.timed(conn.cancel_token(), async move {
            let base = conn
                .query_opt(
                    "SELECT c.oid, pg_get_userbyid(c.relowner)::text AS owner,                      pg_size_pretty(pg_total_relation_size(c.oid))::text AS size,                      c.reltuples::bigint AS row_estimate, c.relkind::text AS relkind                      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace                      WHERE n.nspname = $1 AND c.relname = $2",
                    &[&schema, &name],
                )
                .await
                .map_err(map_pg_err)?;
            let Some(base) = base else {
                return Err(format!("Objekt {schema}.{name} wurde nicht gefunden."));
            };
            let oid: u32 = base.get("oid");
            let relkind: String = base.get("relkind");
            let resolved_type = match relkind.as_str() {
                "r" | "p" => "table".to_string(),
                "v" => "view".to_string(),
                "m" => "materialized_view".to_string(),
                _ => object_type.clone(),
            };
            let mut info = ObjectAuditInfo {
                schema: schema.clone(),
                name: name.clone(),
                object_type: resolved_type,
                owner: base.get("owner"),
                size: base.get("size"),
                row_estimate: base.get("row_estimate"),
                ..ObjectAuditInfo::default()
            };
            info.notes.push(
                "PostgreSQL protokolliert keine Erstell- oder Änderungszeit für Relationen;                  stattdessen werden die Statistikzeitpunkte angezeigt."
                    .to_string(),
            );

            match conn
                .query_opt(
                    "SELECT n_live_tup, last_vacuum::text AS last_vacuum,                      last_autovacuum::text AS last_autovacuum, last_analyze::text AS last_analyze,                      last_autoanalyze::text AS last_autoanalyze                      FROM pg_stat_all_tables WHERE schemaname = $1 AND relname = $2",
                    &[&schema, &name],
                )
                .await
            {
                Ok(Some(row)) => {
                    let live: Option<i64> = row.get("n_live_tup");
                    if let Some(live) = live {
                        info.row_estimate = Some(live);
                    }
                    info.last_vacuum = row.get("last_vacuum");
                    info.last_autovacuum = row.get("last_autovacuum");
                    info.last_analyze = row.get("last_analyze");
                    info.last_autoanalyze = row.get("last_autoanalyze");
                    info.changed_at = info
                        .last_analyze
                        .clone()
                        .or_else(|| info.last_autoanalyze.clone());
                }
                Ok(None) => {}
                Err(err) => info
                    .notes
                    .push(format!("Statistiken nicht lesbar: {}", map_pg_err(err))),
            }

            match conn
                .query(
                    "SELECT dn.nspname::text AS schema, dc.relname::text AS name,                      CASE dc.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized_view'                      ELSE 'table' END AS object_type                      FROM pg_depend d                      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass                      JOIN pg_class dc ON dc.oid = r.ev_class                      JOIN pg_namespace dn ON dn.oid = dc.relnamespace                      WHERE d.refobjid = $1 AND dc.oid <> $1                      UNION                      SELECT fn.nspname::text, fc.relname::text, 'foreign_key'                      FROM pg_constraint con                      JOIN pg_class fc ON fc.oid = con.conrelid                      JOIN pg_namespace fn ON fn.oid = fc.relnamespace                      WHERE con.contype = 'f' AND con.confrelid = $1 AND fc.oid <> $1                      ORDER BY 1, 2",
                    &[&oid],
                )
                .await
            {
                Ok(rows) => {
                    info.dependents = rows
                        .iter()
                        .map(|row| ObjectDependent {
                            schema: row.get("schema"),
                            name: row.get("name"),
                            object_type: row.get("object_type"),
                        })
                        .collect();
                }
                Err(err) => info
                    .notes
                    .push(format!("Abhängigkeiten nicht lesbar: {}", map_pg_err(err))),
            }

            Ok(info)
        })
        .await
    }

    async fn explain_query(&self, sql: &str, analyze: bool) -> Result<serde_json::Value, String> {
        let trimmed = sql.trim();
        if trimmed.is_empty() {
            return Err("Kein SQL für EXPLAIN angegeben.".to_string());
        }
        if trimmed.trim_end_matches(';').trim().is_empty() {
            return Err("Kein SQL für EXPLAIN angegeben.".to_string());
        }
        let options = if analyze {
            "ANALYZE, BUFFERS, FORMAT JSON"
        } else {
            "FORMAT JSON"
        };
        let statement = format!("EXPLAIN ({options}) {trimmed}");
        let cockroach = format!("EXPLAIN {}{trimmed}", if analyze { "ANALYZE " } else { "" });
        let text_plan = |rows: Vec<tokio_postgres::Row>| {
            serde_json::Value::String(
                rows.iter()
                    .map(|row| row.get::<_, String>(0))
                    .collect::<Vec<_>>()
                    .join("\n"),
            )
        };
        let mut conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            if !analyze || self.session.is_some() {
                return match conn.query_one(statement.as_str(), &[]).await {
                    Ok(row) => Ok(row.get::<_, serde_json::Value>(0)),
                    Err(_) if !analyze && is_cockroach(&conn).await => conn
                        .query(cockroach.as_str(), &[])
                        .await
                        .map(text_plan)
                        .map_err(map_pg_err),
                    Err(e) => Err(map_pg_err(e)),
                };
            }
            let tx = conn.transaction().await.map_err(map_pg_err)?;
            let error = match tx.query_one(statement.as_str(), &[]).await {
                Ok(row) => {
                    tx.rollback().await.map_err(map_pg_err)?;
                    return Ok(row.get::<_, serde_json::Value>(0));
                }
                Err(e) => e,
            };
            let _ = tx.rollback().await;
            if !is_cockroach(&conn).await {
                return Err(map_pg_err(error));
            }
            let tx = conn.transaction().await.map_err(map_pg_err)?;
            let rows = tx
                .query(cockroach.as_str(), &[])
                .await
                .map_err(map_pg_err)?;
            tx.rollback().await.map_err(map_pg_err)?;
            Ok(text_plan(rows))
        })
        .await
    }

    async fn list_materialized_views(
        &self,
        schema: Option<&str>,
    ) -> Result<Vec<super::MatviewInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let rows = match schema {
                Some(schema) => {
                    conn.query(
                        "SELECT schemaname, matviewname, ispopulated, definition \
                         FROM pg_matviews WHERE schemaname = $1 \
                           AND has_table_privilege(quote_ident(schemaname) || '.' || quote_ident(matviewname), 'SELECT') \
                         ORDER BY matviewname",
                        &[&schema],
                    )
                    .await
                }
                None => {
                    conn.query(
                        "SELECT schemaname, matviewname, ispopulated, definition \
                         FROM pg_matviews \
                         WHERE schemaname NOT IN ('pg_catalog', 'information_schema') \
                           AND has_table_privilege(quote_ident(schemaname) || '.' || quote_ident(matviewname), 'SELECT') \
                         ORDER BY schemaname, matviewname",
                        &[],
                    )
                    .await
                }
            };
            rows.map_err(map_pg_err).map(|rows| {
                rows.into_iter()
                    .map(|row| super::MatviewInfo {
                        schema: row.get(0),
                        name: row.get(1),
                        is_populated: row.get(2),
                        definition: row.get(3),
                    })
                    .collect()
            })
        })
        .await
    }

    async fn refresh_materialized_view(
        &self,
        schema: &str,
        name: &str,
        concurrently: bool,
    ) -> Result<(), String> {
        self.ensure_writable()?;
        let modifier = if concurrently { " CONCURRENTLY" } else { "" };
        let sql = format!(
            "REFRESH MATERIALIZED VIEW{} {}.{}",
            modifier,
            quote_ident(schema),
            quote_ident(name),
        );
        self.run_ddl(&[sql], true).await
    }

    async fn drop_materialized_view(&self, schema: &str, name: &str) -> Result<(), String> {
        self.ensure_writable()?;
        let sql = format!(
            "DROP MATERIALIZED VIEW {}.{}",
            quote_ident(schema),
            quote_ident(name),
        );
        self.run_ddl(&[sql], true).await
    }

    async fn create_materialized_view(
        &self,
        req: &super::CreateMatviewRequest,
    ) -> Result<(), String> {
        self.ensure_writable()?;
        let query = req.query.trim();
        if query.is_empty() {
            return Err("Die SELECT-Abfrage darf nicht leer sein.".to_string());
        }
        if query.contains(';') {
            return Err("Nur eine einzelne SELECT-Abfrage ist erlaubt.".to_string());
        }
        let data = if req.with_data {
            "WITH DATA"
        } else {
            "WITH NO DATA"
        };
        let sql = format!(
            "CREATE MATERIALIZED VIEW {}.{} AS {} {}",
            quote_ident(&req.schema),
            quote_ident(&req.name),
            query,
            data,
        );
        self.run_ddl(&[sql], true).await
    }

    async fn get_table_rls(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<super::TableRlsInfo, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let flags: (bool, bool) = conn
                .query_one(
                    "SELECT c.relrowsecurity, c.relforcerowsecurity \
                     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
                     WHERE n.nspname = $1 AND c.relname = $2",
                    &[&schema, &table],
                )
                .await
                .map_err(|_| format!("Tabelle {schema}.{table} nicht gefunden."))
                .map(|row| (row.get(0), row.get(1)))?;
            let policy_rows = conn
                .query(
                    "SELECT p.polname, p.polcmd, p.polroles, \
                            pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid) \
                     FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid \
                     JOIN pg_namespace n ON n.oid = c.relnamespace \
                     WHERE n.nspname = $1 AND c.relname = $2 ORDER BY p.polname",
                    &[&schema, &table],
                )
                .await
                .map_err(map_pg_err)?;
            let mut role_oids: Vec<u32> = Vec::new();
            for row in &policy_rows {
                let oids: Vec<u32> = row.get(2);
                role_oids.extend(oids.iter().filter(|oid| **oid != 0));
            }
            role_oids.sort_unstable();
            role_oids.dedup();
            let role_names: std::collections::HashMap<u32, String> = if role_oids.is_empty() {
                std::collections::HashMap::new()
            } else {
                conn.query(
                    "SELECT oid, rolname FROM pg_authid WHERE oid = ANY($1)",
                    &[&role_oids],
                )
                .await
                .map_err(map_pg_err)?
                .iter()
                .map(|row| (row.get::<_, u32>(0), row.get::<_, String>(1)))
                .collect()
            };
            let policies = policy_rows
                .iter()
                .map(|row| {
                    let cmd: i8 = row.get(1);
                    let command = match cmd as u8 as char {
                        'r' => "SELECT",
                        'a' => "INSERT",
                        'w' => "UPDATE",
                        'd' => "DELETE",
                        _ => "ALL",
                    }
                    .to_string();
                    let oids: Vec<u32> = row.get(2);
                    let mut roles: Vec<String> = oids
                        .iter()
                        .map(|oid| {
                            if *oid == 0 {
                                "PUBLIC".to_string()
                            } else {
                                role_names.get(oid).cloned().unwrap_or_else(|| format!("oid:{oid}"))
                            }
                        })
                        .collect();
                    roles.sort();
                    super::PolicyInfo {
                        name: row.get(0),
                        command,
                        roles,
                        using_expr: row.get(3),
                        check_expr: row.get(4),
                    }
                })
                .collect();
            Ok(super::TableRlsInfo {
                rls_enabled: flags.0,
                force_rls: flags.1,
                policies,
            })
        })
        .await
    }

    async fn set_table_rls(
        &self,
        schema: &str,
        table: &str,
        enabled: bool,
        force: bool,
    ) -> Result<(), String> {
        self.ensure_writable()?;
        let target = format!("{}.{}", quote_ident(schema), quote_ident(table));
        let mode = if enabled { "ENABLE" } else { "DISABLE" };
        let force_mode = if force { "FORCE" } else { "NO FORCE" };
        self.run_ddl(
            &[
                format!("ALTER TABLE {target} {mode} ROW LEVEL SECURITY"),
                format!("ALTER TABLE {target} {force_mode} ROW LEVEL SECURITY"),
            ],
            true,
        )
        .await
    }

    async fn create_policy(
        &self,
        schema: &str,
        table: &str,
        policy: &super::CreatePolicyRequest,
    ) -> Result<(), String> {
        self.ensure_writable()?;
        let name = policy.name.trim();
        if name.is_empty() {
            return Err("Der Policy-Name darf nicht leer sein.".to_string());
        }
        let command = policy.command.trim().to_uppercase();
        if !["ALL", "SELECT", "INSERT", "UPDATE", "DELETE"].contains(&command.as_str()) {
            return Err(format!("Ungültiger Policy-Befehl: {}", policy.command));
        }
        for role in &policy.roles {
            if role == "PUBLIC" || role == "CURRENT_USER" || role == "SESSION_USER" {
                continue;
            }
            let valid = !role.is_empty()
                && role
                    .chars()
                    .next()
                    .is_some_and(|c| c.is_alphabetic() || c == '_')
                && role
                    .chars()
                    .all(|c| c.is_alphanumeric() || c == '_' || c == '$');
            if !valid {
                return Err(format!("Ungültiger Rollenname: {role}"));
            }
        }
        let to = if policy.roles.is_empty() {
            "PUBLIC".to_string()
        } else {
            policy
                .roles
                .iter()
                .map(|r| {
                    if r == "PUBLIC" || r == "CURRENT_USER" || r == "SESSION_USER" {
                        r.clone()
                    } else {
                        quote_ident(r)
                    }
                })
                .collect::<Vec<_>>()
                .join(", ")
        };
        let mut sql = format!(
            "CREATE POLICY {} ON {}.{} FOR {} TO {}",
            quote_ident(name),
            quote_ident(schema),
            quote_ident(table),
            command,
            to,
        );
        if let Some(expr) = policy
            .using_expr
            .as_deref()
            .map(str::trim)
            .filter(|e| !e.is_empty())
        {
            sql.push_str(&format!(" USING ({expr})"));
        }
        if let Some(expr) = policy
            .check_expr
            .as_deref()
            .map(str::trim)
            .filter(|e| !e.is_empty())
        {
            sql.push_str(&format!(" WITH CHECK ({expr})"));
        }
        self.run_ddl(&[sql], true).await
    }

    async fn drop_policy(&self, schema: &str, table: &str, name: &str) -> Result<(), String> {
        self.ensure_writable()?;
        let sql = format!(
            "DROP POLICY {} ON {}.{}",
            quote_ident(name),
            quote_ident(schema),
            quote_ident(table),
        );
        self.run_ddl(&[sql], true).await
    }

    async fn get_partition_info(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<super::PartitionInfo, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let row = conn
                .query_one(
                    "SELECT c.relkind, p.partstrat, pg_get_partkeydef(c.oid) \
                     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
                     LEFT JOIN pg_partitioned_table p ON p.partrelid = c.oid \
                     WHERE n.nspname = $1 AND c.relname = $2",
                    &[&schema, &table],
                )
                .await
                .map_err(|_| format!("Tabelle {schema}.{table} nicht gefunden."))?;
            let relkind: i8 = row.get(0);
            let is_partitioned = relkind as u8 as char == 'p';
            let strategy: Option<String> =
                row.get::<_, Option<i8>>(1).map(|s| match s as u8 as char {
                    'r' => "RANGE".to_string(),
                    'l' => "LIST".to_string(),
                    'h' => "HASH".to_string(),
                    other => other.to_string(),
                });
            let partition_key: Option<String> = row.get(2);
            let partitions = if is_partitioned {
                conn.query(
                    "SELECT n.nspname, c.relname FROM pg_inherits i \
                     JOIN pg_class c ON c.oid = i.inhrelid \
                     JOIN pg_namespace n ON n.oid = c.relnamespace \
                     WHERE i.inhparent = format('%I.%I', $1::text, $2::text)::regclass \
                     ORDER BY c.relname",
                    &[&schema, &table],
                )
                .await
                .map_err(map_pg_err)?
                .iter()
                .map(|row| super::PartitionChild {
                    schema: row.get(0),
                    name: row.get(1),
                })
                .collect()
            } else {
                Vec::new()
            };
            Ok(super::PartitionInfo {
                is_partitioned,
                strategy,
                partition_key,
                partitions,
                read_only: false,
            })
        })
        .await
    }

    async fn detach_partition(
        &self,
        parent_schema: &str,
        parent_table: &str,
        child_schema: &str,
        child_table: &str,
    ) -> Result<(), String> {
        self.ensure_writable()?;
        let sql = format!(
            "ALTER TABLE {}.{} DETACH PARTITION {}.{}",
            quote_ident(parent_schema),
            quote_ident(parent_table),
            quote_ident(child_schema),
            quote_ident(child_table),
        );
        self.run_ddl(&[sql], true).await
    }

    async fn attach_partition(
        &self,
        parent_schema: &str,
        parent_table: &str,
        child_schema: &str,
        child_table: &str,
        bound: &str,
    ) -> Result<(), String> {
        self.ensure_writable()?;
        let trimmed = bound.trim();
        if trimmed.len() < 10 || !trimmed[..10].eq_ignore_ascii_case("for values") {
            return Err("Die Partition-Bindung muss mit FOR VALUES beginnen.".to_string());
        }
        let lowered = trimmed.to_lowercase();
        for token in [";", "--", "/*", "*/"] {
            if lowered.contains(token) {
                return Err("Die Partition-Bindung enthält unzulässige Zeichen.".to_string());
            }
        }
        let sql = format!(
            "ALTER TABLE {}.{} ATTACH PARTITION {}.{} {}",
            quote_ident(parent_schema),
            quote_ident(parent_table),
            quote_ident(child_schema),
            quote_ident(child_table),
            trimmed,
        );
        self.run_ddl(&[sql], true).await
    }

    async fn list_publications(&self) -> Result<Vec<super::PublicationInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let rows = conn
                .query(
                    "SELECT p.pubname, r.rolname, p.puballtables, p.pubinsert, p.pubupdate, p.pubdelete, p.pubtruncate \
                     FROM pg_publication p JOIN pg_roles r ON r.oid = p.pubowner \
                     ORDER BY p.pubname",
                    &[],
                )
                .await
                .map_err(map_pg_err)?;
            let mut publications = Vec::new();
            for row in &rows {
                let name: String = row.get(0);
                let tables: Vec<String> = conn
                    .query(
                        "SELECT schemaname || '.' || tablename FROM pg_publication_tables \
                         WHERE pubname = $1 ORDER BY 1",
                        &[&name],
                    )
                    .await
                    .map_err(map_pg_err)?
                    .iter()
                    .map(|table_row| table_row.get(0))
                    .collect();
                publications.push(super::PublicationInfo {
                    name,
                    owner: row.get(1),
                    all_tables: row.get(2),
                    insert: row.get(3),
                    update: row.get(4),
                    delete: row.get(5),
                    truncate: row.get(6),
                    tables,
                });
            }
            Ok(publications)
        })
        .await
    }

    async fn create_publication(
        &self,
        req: &super::CreatePublicationRequest,
    ) -> Result<(), String> {
        self.ensure_writable()?;
        let name = req.name.trim();
        if name.is_empty() {
            return Err("Der Publikations-Name darf nicht leer sein.".to_string());
        }
        if !req.for_all_tables && req.tables.is_empty() {
            return Err(
                "Entweder FOR ALL TABLES oder mindestens eine Tabelle angeben.".to_string(),
            );
        }
        let mut ops = Vec::new();
        if req.publish_insert {
            ops.push("insert");
        }
        if req.publish_update {
            ops.push("update");
        }
        if req.publish_delete {
            ops.push("delete");
        }
        if req.publish_truncate {
            ops.push("truncate");
        }
        if ops.is_empty() {
            return Err(
                "Mindestens eine Operation (insert/update/delete/truncate) wählen.".to_string(),
            );
        }
        let conn = self.get_conn().await?;
        self.timed(conn.cancel_token(), async {
            let target = if req.for_all_tables {
                "FOR ALL TABLES".to_string()
            } else {
                let tables = req
                    .tables
                    .iter()
                    .map(|t| format!("{}.{}", quote_ident(&t.schema), quote_ident(&t.table)))
                    .collect::<Vec<_>>()
                    .join(", ");
                format!("FOR TABLE {tables}")
            };
            let sql = format!(
                "CREATE PUBLICATION {} {} WITH (publish = '{}')",
                quote_ident(name),
                target,
                ops.join(","),
            );
            if let Err(e) = conn.execute(sql.as_str(), &[]).await {
                return Err(cockroach_hint(&conn, map_pg_err(e), COCKROACH_REPLICATION).await);
            }
            Ok(())
        })
        .await
    }

    async fn drop_publication(&self, name: &str) -> Result<(), String> {
        self.ensure_writable()?;
        let conn = self.get_conn().await?;
        self.timed(conn.cancel_token(), async {
            let sql = format!("DROP PUBLICATION {}", quote_ident(name));
            if let Err(e) = conn.execute(sql.as_str(), &[]).await {
                return Err(cockroach_hint(&conn, map_pg_err(e), COCKROACH_REPLICATION).await);
            }
            Ok(())
        })
        .await
    }

    async fn list_subscriptions(&self) -> Result<Vec<super::SubscriptionInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let readable: bool = conn
                .query_one(
                    "SELECT has_column_privilege('pg_catalog.pg_subscription', 'subconninfo', 'SELECT')",
                    &[],
                )
                .await
                .map_err(map_pg_err)?
                .get(0);
            conn.query(
                &format!(
                    "SELECT subname, subenabled, {}, subslotname, subpublications \
                     FROM pg_subscription \
                     WHERE subdbid = (SELECT oid FROM pg_database WHERE datname = current_database()) \
                     ORDER BY subname",
                    if readable { "subconninfo" } else { "NULL::text" }
                ),
                &[],
            )
            .await
            .map_err(map_pg_err)
            .map(|rows| {
                rows.into_iter()
                    .map(|row| {
                        let raw: Option<String> = row.get(2);
                        super::SubscriptionInfo {
                            name: row.get(0),
                            enabled: row.get(1),
                            connection_string: raw
                                .map(|raw| redact_connection_string(&raw))
                                .unwrap_or_else(|| "(keine Leseberechtigung)".into()),
                            slot_name: row.get(3),
                            publications: row.get(4),
                        }
                    })
                    .collect()
            })
        })
        .await
    }

    async fn create_subscription(
        &self,
        req: &super::CreateSubscriptionRequest,
    ) -> Result<(), String> {
        self.ensure_writable()?;
        let name = req.name.trim();
        if name.is_empty() {
            return Err("Der Subskriptions-Name darf nicht leer sein.".to_string());
        }
        if req.publications.is_empty() {
            return Err("Mindestens eine Publikation angeben.".to_string());
        }
        if req.connection_string.trim().is_empty() {
            return Err("Der Connection-String darf nicht leer sein.".to_string());
        }
        let connection = escape_string_literal(&req.connection_string);
        let conn = self.get_conn().await?;
        self.timed(conn.cancel_token(), async {
            let publications = req
                .publications
                .iter()
                .map(|p| quote_ident(p))
                .collect::<Vec<_>>()
                .join(", ");
            let mut options = vec![format!(
                "enabled = {}",
                if req.enabled && req.connect {
                    "true"
                } else {
                    "false"
                }
            )];
            options.push(format!(
                "connect = {}",
                if req.connect { "true" } else { "false" }
            ));
            if let Some(slot) = req
                .slot_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                options.push(format!("slot_name = {}", quote_literal(slot)));
            }
            let sql = format!(
                "CREATE SUBSCRIPTION {} CONNECTION {} PUBLICATION {} WITH ({})",
                quote_ident(name),
                connection,
                publications,
                options.join(", "),
            );
            if let Err(e) = conn.execute(sql.as_str(), &[]).await {
                return Err(cockroach_hint(&conn, map_pg_err(e), COCKROACH_REPLICATION).await);
            }
            Ok(())
        })
        .await
    }

    async fn drop_subscription(&self, name: &str) -> Result<(), String> {
        self.ensure_writable()?;
        let conn = self.get_conn().await?;
        self.timed(conn.cancel_token(), async {
            let sql = format!("DROP SUBSCRIPTION {}", quote_ident(name));
            if let Err(e) = conn.execute(sql.as_str(), &[]).await {
                return Err(cockroach_hint(&conn, map_pg_err(e), COCKROACH_REPLICATION).await);
            }
            Ok(())
        })
        .await
    }

    async fn list_sessions(&self) -> Result<Vec<super::SessionInfo>, String> {
        session_monitor::list_sessions(self).await
    }

    async fn cancel_session(&self, pid: i32) -> Result<bool, String> {
        self.ensure_writable()?;
        if pid <= 0 {
            return Err("Ungültige Prozess-ID.".to_string());
        }
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            match conn.query_one("SELECT pg_cancel_backend($1)", &[&pid]).await {
                Err(_) if is_cockroach(&conn).await => {
                    conn.execute(
                        "CANCEL QUERIES IF EXISTS (SELECT q.query_id FROM crdb_internal.cluster_queries q \
                         JOIN crdb_internal.cluster_sessions s ON s.session_id = q.session_id \
                         WHERE s.pg_backend_pid = $1::int4 AND s.session_end IS NULL)",
                        &[&pid],
                    )
                    .await
                    .map(|count| count > 0)
                    .map_err(map_pg_err)
                }
                result => result.map_err(map_pg_err).map(|row| row.get(0)),
            }
        })
        .await
    }

    async fn terminate_session(&self, pid: i32) -> Result<bool, String> {
        self.ensure_writable()?;
        if pid <= 0 {
            return Err("Ungültige Prozess-ID.".to_string());
        }
        let conn = self.get_meta().await?;
        let own: i32 = conn
            .query_one("SELECT pg_backend_pid()::int4", &[])
            .await
            .map_err(map_pg_err)
            .map(|row| row.get(0))?;
        if own == pid {
            return Err("Die eigene Sitzung kann nicht beendet werden.".to_string());
        }
        self.timed(conn.cancel_token(), async {
            match conn.query_one("SELECT pg_terminate_backend($1)", &[&pid]).await {
                Err(_) if is_cockroach(&conn).await => {
                    conn.execute(
                        "CANCEL SESSIONS IF EXISTS (SELECT session_id FROM crdb_internal.cluster_sessions \
                         WHERE pg_backend_pid = $1::int4 AND session_end IS NULL)",
                        &[&pid],
                    )
                    .await
                    .map(|count| count > 0)
                    .map_err(map_pg_err)
                }
                result => result.map_err(map_pg_err).map(|row| row.get(0)),
            }
        })
        .await
    }

    async fn list_locks(&self) -> Result<Vec<super::LockInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let rows = conn.query(
                "SELECT l.pid, l.locktype, \
                        CASE WHEN l.relation IS NOT NULL THEN n.nspname || '.' || c.relname ELSE NULL END, \
                        l.mode, l.granted \
                 FROM pg_locks l \
                 LEFT JOIN pg_class c ON c.oid = l.relation \
                 LEFT JOIN pg_namespace n ON n.oid = c.relnamespace \
                 ORDER BY l.pid, l.granted DESC",
                &[],
            )
            .await;
            let rows = match rows {
                Ok(rows) if rows.is_empty() && is_cockroach(&conn).await => {
                    conn.query(COCKROACH_LOCKS_SQL, &[]).await
                }
                rows => rows,
            };
            rows.map_err(map_pg_err).map(|rows| {
                rows.into_iter()
                    .map(|row| super::LockInfo {
                        pid: row.get(0),
                        lock_type: row.get(1),
                        relation: row.get(2),
                        mode: row.get(3),
                        granted: row.get(4),
                    })
                    .collect()
            })
        })
        .await
    }

    async fn list_enums(&self, schema: Option<&str>) -> Result<Vec<super::EnumInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let rows = match schema {
                Some(schema) => {
                    conn.query(
                        "SELECT n.nspname, t.typname, e.enumlabel::text \
                         FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace \
                         JOIN pg_enum e ON e.enumtypid = t.oid \
                         WHERE n.nspname = $1 ORDER BY t.typname, e.enumsortorder",
                        &[&schema],
                    )
                    .await
                }
                None => {
                    conn.query(
                        "SELECT n.nspname, t.typname, e.enumlabel::text \
                         FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace \
                         JOIN pg_enum e ON e.enumtypid = t.oid \
                         WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') \
                           AND n.nspname NOT LIKE 'pg\\_temp\\_%' \
                         ORDER BY n.nspname, t.typname, e.enumsortorder",
                        &[],
                    )
                    .await
                }
            };
            rows.map_err(map_pg_err).map(|rows| {
                let mut enums: Vec<super::EnumInfo> = Vec::new();
                for row in &rows {
                    let schema: String = row.get(0);
                    let name: String = row.get(1);
                    let value: String = row.get(2);
                    match enums
                        .iter_mut()
                        .find(|e| e.schema == schema && e.name == name)
                    {
                        Some(entry) => entry.values.push(value),
                        None => enums.push(super::EnumInfo {
                            schema,
                            name,
                            values: vec![value],
                        }),
                    }
                }
                enums
            })
        })
        .await
    }

    async fn create_schema(&self, name: &str) -> Result<(), String> {
        self.ensure_writable()?;
        let name = name.trim();
        if name.is_empty() {
            return Err("Der Schema-Name darf nicht leer sein.".to_string());
        }
        let conn = self.get_conn().await?;
        self.timed(conn.cancel_token(), async {
            let sql = format!("CREATE SCHEMA {}", quote_ident(name));
            conn.execute(sql.as_str(), &[]).await.map_err(map_pg_err)?;
            Ok(())
        })
        .await
    }

    async fn drop_schema(&self, name: &str, cascade: bool) -> Result<(), String> {
        self.ensure_writable()?;
        let lowered = name.trim().to_lowercase();
        if ["pg_catalog", "information_schema", "public", "pg_toast"].contains(&lowered.as_str()) {
            return Err(format!("Das Schema {name} darf nicht gelöscht werden."));
        }
        let suffix = if cascade { " CASCADE" } else { "" };
        let sql = format!("DROP SCHEMA {}{suffix}", quote_ident(name));
        self.run_ddl(&[sql], true).await
    }

    async fn live_metrics(&self, include_details: bool) -> Result<super::LiveMetrics, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let base = async {
                match conn.query_one(
                "SELECT \
                    (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend')::bigint, \
                    current_setting('max_connections')::bigint, \
                    (SELECT count(*) FROM pg_stat_activity WHERE backend_type = 'client backend' \
                        AND state = 'active' AND pid <> pg_backend_pid())::bigint, \
                    (SELECT count(*) FROM pg_locks WHERE NOT granted)::bigint, \
                    COALESCE(d.xact_commit, 0)::bigint, COALESCE(d.xact_rollback, 0)::bigint, \
                    COALESCE(d.tup_returned, 0)::bigint, \
                    COALESCE(d.tup_inserted + d.tup_updated + d.tup_deleted, 0)::bigint, \
                    COALESCE(d.blks_read, 0)::bigint, COALESCE(d.blks_hit, 0)::bigint, \
                    d.temp_bytes::bigint, d.deadlocks::bigint, \
                    current_setting('server_version'), \
                    EXTRACT(EPOCH FROM now() - pg_postmaster_start_time())::bigint, \
                    current_setting('TimeZone'), current_setting('default_transaction_isolation'), \
                    pg_is_in_recovery(), \
                    CASE WHEN pg_is_in_recovery() \
                        THEN (EXTRACT(EPOCH FROM now() - pg_last_xact_replay_timestamp()) * 1000)::float8 END \
                 FROM (SELECT 1) one \
                 LEFT JOIN pg_stat_database d ON d.datname = current_database()",
                &[],
            ).await {
                    Err(_) if is_cockroach(&conn).await => {
                        conn.query_one(COCKROACH_METRICS_SQL, &[]).await
                    }
                    row => row,
                }
            };
            let size = async {
                if !include_details {
                    return None;
                }
                database_size(&conn).await
            };
            let cpu = async {
                conn.query_one(
                    "SELECT CASE WHEN (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) \
                        OR EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'pg_read_server_files' \
                            AND pg_has_role(current_user, oid, 'MEMBER')) \
                     THEN pg_read_file('/proc/stat', 0, 512, true) END",
                    &[],
                )
                .await
                .ok()
                .and_then(|row| row.get::<_, Option<String>>(0))
                .and_then(|text| super::parse_proc_stat_cpu(&text))
            };
            let queries = async {
                let available: bool = conn
                    .query_one(
                        "SELECT to_regclass('pg_stat_statements') IS NOT NULL \
                            AND current_setting('shared_preload_libraries') LIKE '%pg_stat_statements%'",
                        &[],
                    )
                    .await
                    .ok()?
                    .get(0);
                if !available {
                    return None;
                }
                conn.query_one(
                    "SELECT \
                        COALESCE(sum(calls) FILTER (WHERE query ~* '^\\s*(select|with|table|values|show)\\M'), 0)::bigint, \
                        COALESCE(sum(calls) FILTER (WHERE query ~* '^\\s*(insert|update|delete|merge|copy)\\M'), 0)::bigint, \
                        COALESCE(sum(calls), 0)::bigint \
                     FROM pg_stat_statements \
                     WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())",
                    &[],
                )
                .await
                .ok()
                .map(|row| {
                    let read: i64 = row.get(0);
                    let write: i64 = row.get(1);
                    let total: i64 = row.get(2);
                    (read, write, (total - read - write).max(0))
                })
            };
            let replication = async {
                conn.query(
                    "SELECT COALESCE(NULLIF(application_name, ''), client_addr::text, pid::text), \
                        client_addr::text, COALESCE(state, ''), sync_state, \
                        (EXTRACT(EPOCH FROM write_lag) * 1000)::float8, \
                        (EXTRACT(EPOCH FROM flush_lag) * 1000)::float8, \
                        (EXTRACT(EPOCH FROM replay_lag) * 1000)::float8, \
                        CASE WHEN pg_is_in_recovery() THEN NULL \
                            ELSE (pg_current_wal_lsn() - replay_lsn)::bigint END \
                     FROM pg_stat_replication ORDER BY 1",
                    &[],
                )
                .await
                .map(|rows| {
                    rows.iter()
                        .map(|row| super::ReplicationStat {
                            name: row.get(0),
                            client_addr: row.get(1),
                            state: row.get(2),
                            sync_state: row.get(3),
                            write_lag_ms: row.get(4),
                            flush_lag_ms: row.get(5),
                            replay_lag_ms: row.get(6),
                            lag_bytes: row.get(7),
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default()
            };
            let table_io = async {
                if !include_details {
                    return Vec::new();
                }
                conn.query(
                    "SELECT schemaname || '.' || relname, \
                        COALESCE(heap_blks_read, 0)::bigint, COALESCE(heap_blks_hit, 0)::bigint, \
                        COALESCE(idx_blks_read, 0)::bigint, COALESCE(idx_blks_hit, 0)::bigint \
                     FROM pg_statio_user_tables \
                     ORDER BY COALESCE(heap_blks_read, 0) + COALESCE(idx_blks_read, 0) DESC, \
                        COALESCE(heap_blks_hit, 0) + COALESCE(idx_blks_hit, 0) DESC \
                     LIMIT 10",
                    &[],
                )
                .await
                .map(|rows| {
                    rows.iter()
                        .map(|row| super::TableIoStat {
                            name: row.get(0),
                            heap_read: row.get(1),
                            heap_hit: row.get(2),
                            idx_read: row.get(3),
                            idx_hit: row.get(4),
                        })
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default()
            };
            let (base, size, cpu, queries, replication, table_io) =
                tokio::join!(base, size, cpu, queries, replication, table_io);
            let row = base.map_err(map_pg_err)?;
            Ok(super::LiveMetrics {
                connections: row.get(0),
                max_connections: row.get(1),
                active_sessions: row.get(2),
                waiting_locks: row.get(3),
                database_size_bytes: size,
                commits: row.get(4),
                rollbacks: row.get(5),
                queries_read: queries.map(|q| q.0),
                queries_write: queries.map(|q| q.1),
                queries_other: queries.map(|q| q.2),
                rows_read: row.get(6),
                rows_written: row.get(7),
                blocks_read: row.get(8),
                blocks_hit: row.get(9),
                temp_bytes: row.get(10),
                deadlocks: row.get(11),
                cpu_busy: cpu.map(|c| c.0),
                cpu_total: cpu.map(|c| c.1),
                server_version: row.get(12),
                uptime_seconds: row.get(13),
                timezone: row.get(14),
                default_isolation: row.get(15),
                in_recovery: row.get(16),
                replay_delay_ms: row.get(17),
                replication,
                table_io,
            })
        })
        .await
    }

    async fn get_database_overview(&self) -> Result<super::DatabaseOverview, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let db_fut = conn.query_one(
                "SELECT db, sz, pg_size_pretty(sz) \
                 FROM (SELECT current_database() AS db, pg_database_size(current_database()) AS sz) s",
                &[],
            );
            let schema_fut = conn.query(
                "SELECT n.nspname, COUNT(c.oid), COALESCE(SUM(pg_relation_size(c.oid)), 0)::bigint \
                 FROM pg_namespace n \
                 LEFT JOIN pg_class c ON c.relnamespace = n.oid AND c.relkind IN ('r', 'm', 'p') \
                 WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast') \
                   AND n.nspname NOT LIKE 'pg\\_temp\\_%' \
                 GROUP BY n.nspname ORDER BY 3 DESC",
                &[],
            );
            let (row, schema_rows) = tokio::try_join!(db_fut, schema_fut).map_err(map_pg_err)?;
            let mut schemas: Vec<super::SchemaSize> = schema_rows
                .iter()
                .map(|row| super::SchemaSize {
                    schema: row.get(0),
                    table_count: row.get(1),
                    size_bytes: row.get(2),
                })
                .collect();
            let database: String = row.get(0);
            let mut size_bytes: i64 = row.get(1);
            let mut size_pretty: String = row.get(2);
            if size_bytes == 0 && is_cockroach(&conn).await {
                if let Some(sizes) = cockroach_schema_sizes(&conn, &database).await {
                    for schema in &mut schemas {
                        schema.size_bytes = sizes.get(&schema.schema).copied().unwrap_or(0);
                    }
                    schemas.sort_by_key(|schema| std::cmp::Reverse(schema.size_bytes));
                    size_bytes = sizes.values().sum();
                    size_pretty = conn
                        .query_one("SELECT pg_size_pretty($1::int8)", &[&size_bytes])
                        .await
                        .map_err(map_pg_err)?
                        .get(0);
                }
            }
            Ok(super::DatabaseOverview {
                database,
                size_bytes,
                size_pretty,
                schemas,
            })
        })
        .await
    }
}

const SCHEMA_COPY_MAX_ROWS: i64 = 100_000;

fn normalize_definition(definition: &str) -> String {
    definition
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

struct TableConstraint {
    name: String,
    kind: String,
    definition: String,
    referenced: Option<(String, String)>,
}

struct TableDdl {
    columns: Vec<String>,
    constraints: Vec<TableConstraint>,
    indexes: Vec<String>,
    unlogged: bool,
    options: Option<String>,
    partition_key: Option<String>,
    partition_of: Option<String>,
    security: Vec<String>,
    comments: Vec<String>,
    triggers: Vec<String>,
}

impl TableDdl {
    fn create_sql(&self, schema: &str, table: &str, foreign_keys: bool) -> String {
        let parts: Vec<String> = self
            .columns
            .iter()
            .cloned()
            .chain(
                self.constraints
                    .iter()
                    .filter(|constraint| foreign_keys || constraint.kind != "f")
                    .map(|constraint| {
                        format!(
                            "CONSTRAINT {} {}",
                            quote_ident(&constraint.name),
                            constraint.definition
                        )
                    }),
            )
            .collect();
        let unlogged = if self.unlogged { "UNLOGGED " } else { "" };
        let target = format!("{}.{}", quote_ident(schema), quote_ident(table));
        let mut ddl = match self.partition_of.as_ref().filter(|_| foreign_keys) {
            Some(partition) => format!("CREATE {unlogged}TABLE {target} {partition}"),
            None => format!(
                "CREATE {unlogged}TABLE {target} (\n  {}\n)",
                parts.join(",\n  ")
            ),
        };
        if let Some(key) = self.partition_key.as_ref().filter(|_| foreign_keys) {
            ddl.push_str(&format!(" PARTITION BY {key}"));
        }
        if let Some(options) = &self.options {
            ddl.push_str(&format!(" WITH ({options})"));
        }
        ddl.push_str(";\n");
        let triggers = if foreign_keys {
            &self.triggers[..]
        } else {
            &[]
        };
        for statement in self
            .indexes
            .iter()
            .chain(&self.security)
            .chain(triggers)
            .chain(&self.comments)
        {
            ddl.push_str(&format!("\n{statement};\n"));
        }
        ddl
    }
}

async fn load_table_ddl<C: tokio_postgres::GenericClient + Sync>(
    conn: &C,
    schema: &str,
    table: &str,
) -> Result<TableDdl, String> {
    let columns = conn
        .query(
            "SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, \
                    pg_get_expr(d.adbin, d.adrelid), a.attidentity::text, a.attgenerated::text, \
                    a.attidentity = '' AND pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname) IS NOT NULL, \
                    CASE WHEN a.attcollation <> 0 AND a.attcollation <> t.typcollation THEN \
                      (SELECT quote_ident(cn.nspname) || '.' || quote_ident(co.collname) FROM pg_catalog.pg_collation co \
                       JOIN pg_catalog.pg_namespace cn ON cn.oid = co.collnamespace WHERE co.oid = a.attcollation) END, \
                    CASE WHEN a.attidentity <> '' THEN ( \
                      SELECT concat_ws(' ', CASE WHEN s.seqstart <> 1 THEN 'START WITH ' || s.seqstart END, \
                                            CASE WHEN s.seqincrement <> 1 THEN 'INCREMENT BY ' || s.seqincrement END) \
                      FROM pg_catalog.pg_sequence s \
                      WHERE s.seqrelid = pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname)::regclass) END \
             FROM pg_attribute a \
             JOIN pg_class c ON c.oid = a.attrelid \
             JOIN pg_namespace n ON n.oid = c.relnamespace \
             JOIN pg_type t ON t.oid = a.atttypid \
             LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum \
             WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped \
             ORDER BY a.attnum",
            &[&schema, &table],
        )
        .await
        .map_err(map_pg_err)?;
    if columns.is_empty() {
        return Err(format!("Tabelle {schema}.{table} nicht gefunden"));
    }
    let columns = columns
        .iter()
        .map(|r| {
            let data_type: String = r.get(1);
            let serial = r.get::<_, bool>(6);
            let data_type = match (serial, data_type.as_str()) {
                (true, "integer") => "serial".to_string(),
                (true, "bigint") => "bigserial".to_string(),
                (true, "smallint") => "smallserial".to_string(),
                _ => data_type,
            };
            let mut def = format!("{} {data_type}", quote_ident(&r.get::<_, String>(0)));
            if let Some(collation) = r.get::<_, Option<String>>(7) {
                def.push_str(&format!(" COLLATE {collation}"));
            }
            let default: Option<String> = r.get::<_, Option<String>>(3).filter(|_| !serial);
            let identity: String = r.get(4);
            let generated: String = r.get(5);
            let sequence = r
                .get::<_, Option<String>>(8)
                .filter(|s| !s.is_empty())
                .map(|s| format!(" ({s})"))
                .unwrap_or_default();
            match (identity.as_str(), generated.as_str(), default) {
                ("a", _, _) => def.push_str(&format!(" GENERATED ALWAYS AS IDENTITY{sequence}")),
                ("d", _, _) => {
                    def.push_str(&format!(" GENERATED BY DEFAULT AS IDENTITY{sequence}"))
                }
                (_, "s", Some(expr)) => {
                    def.push_str(&format!(" GENERATED ALWAYS AS ({expr}) STORED"))
                }
                (_, "v", Some(expr)) => {
                    def.push_str(&format!(" GENERATED ALWAYS AS ({expr}) VIRTUAL"))
                }
                (_, _, Some(expr)) => def.push_str(&format!(" DEFAULT {expr}")),
                _ => {}
            }
            if r.get::<_, bool>(2) {
                def.push_str(" NOT NULL");
            }
            def
        })
        .collect();
    let constraints = conn
        .query(
            "SELECT con.conname, pg_get_constraintdef(con.oid), con.contype::text, rn.nspname::text, rc.relname::text \
             FROM pg_constraint con \
             JOIN pg_class c ON c.oid = con.conrelid \
             JOIN pg_namespace n ON n.oid = c.relnamespace \
             LEFT JOIN pg_class rc ON rc.oid = con.confrelid \
             LEFT JOIN pg_namespace rn ON rn.oid = rc.relnamespace \
             WHERE n.nspname = $1 AND c.relname = $2 AND con.contype IN ('p', 'u', 'c', 'f', 'x') \
             ORDER BY position(con.contype::text IN 'pucfx'), con.conname",
            &[&schema, &table],
        )
        .await
        .map_err(map_pg_err)?
        .iter()
        .map(|r| TableConstraint {
            name: r.get(0),
            definition: r.get(1),
            kind: r.get(2),
            referenced: r
                .get::<_, Option<String>>(3)
                .zip(r.get::<_, Option<String>>(4)),
        })
        .collect();
    let indexes = conn
        .query(
            "SELECT pg_get_indexdef(i.indexrelid) \
             FROM pg_index i \
             JOIN pg_class c ON c.oid = i.indrelid \
             JOIN pg_namespace n ON n.oid = c.relnamespace \
             JOIN pg_class ic ON ic.oid = i.indexrelid \
             WHERE n.nspname = $1 AND c.relname = $2 \
               AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conindid = i.indexrelid AND k.conrelid = i.indrelid) \
             ORDER BY ic.relname",
            &[&schema, &table],
        )
        .await
        .map_err(map_pg_err)?
        .iter()
        .map(|r| r.get(0))
        .collect();
    let target = format!("{}.{}", quote_ident(schema), quote_ident(table));
    let relation = conn
        .query_one(
            "SELECT c.relpersistence = 'u', array_to_string(c.reloptions, ', '), \
                    CASE WHEN c.relkind = 'p' THEN pg_get_partkeydef(c.oid) END, \
                    CASE WHEN c.relispartition THEN 'PARTITION OF ' || \
                      (SELECT format('%I.%I', pn.nspname, pc.relname) FROM pg_inherits i \
                       JOIN pg_class pc ON pc.oid = i.inhparent JOIN pg_namespace pn ON pn.oid = pc.relnamespace \
                       WHERE i.inhrelid = c.oid LIMIT 1) || ' ' || pg_get_expr(c.relpartbound, c.oid) END, \
                    c.relrowsecurity, c.relforcerowsecurity, obj_description(c.oid, 'pg_class') \
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
             WHERE n.nspname = $1 AND c.relname = $2",
            &[&schema, &table],
        )
        .await
        .map_err(map_pg_err)?;
    let mut security = Vec::new();
    if relation.get::<_, bool>(4) {
        security.push(format!("ALTER TABLE {target} ENABLE ROW LEVEL SECURITY"));
    }
    if relation.get::<_, bool>(5) {
        security.push(format!("ALTER TABLE {target} FORCE ROW LEVEL SECURITY"));
    }
    let policies = conn
        .query(
            "SELECT p.polname::text, p.polpermissive, p.polcmd::text, \
                    (SELECT string_agg(role, ', ' ORDER BY role) FROM ( \
                       SELECT CASE WHEN u.r = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(u.r)) END AS role \
                       FROM unnest(p.polroles) AS u(r)) roles), \
                    pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid) \
             FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace \
             WHERE n.nspname = $1 AND c.relname = $2 ORDER BY p.polname",
            &[&schema, &table],
        )
        .await
        .map_err(map_pg_err)?;
    for r in &policies {
        let roles: Option<String> = r.get(3);
        security.push(catalog::policy_ddl(
            &r.get::<_, String>(0),
            &target,
            r.get(1),
            &r.get::<_, String>(2),
            roles.as_deref().unwrap_or("PUBLIC"),
            r.get::<_, Option<String>>(4).as_deref(),
            r.get::<_, Option<String>>(5).as_deref(),
        ));
    }
    let triggers = conn
        .query(
            "SELECT pg_get_triggerdef(t.oid, true) FROM pg_trigger t \
             JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace \
             WHERE n.nspname = $1 AND c.relname = $2 AND NOT t.tgisinternal AND t.tgparentid = 0 \
             ORDER BY t.tgname",
            &[&schema, &table],
        )
        .await
        .map_err(map_pg_err)?
        .iter()
        .map(|r| r.get(0))
        .collect();
    let mut comments: Vec<String> = relation
        .get::<_, Option<String>>(6)
        .map(|text| format!("COMMENT ON TABLE {target} IS {}", quote_literal(&text)))
        .into_iter()
        .collect();
    comments.extend(
        conn.query(
            "SELECT a.attname::text, d.description FROM pg_description d \
             JOIN pg_class c ON c.oid = d.objoid AND d.classoid = 'pg_class'::regclass \
             JOIN pg_namespace n ON n.oid = c.relnamespace \
             JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = d.objsubid \
             WHERE n.nspname = $1 AND c.relname = $2 AND d.objsubid > 0 ORDER BY a.attnum",
            &[&schema, &table],
        )
        .await
        .map_err(map_pg_err)?
        .iter()
        .map(|r| {
            format!(
                "COMMENT ON COLUMN {target}.{} IS {}",
                quote_ident(&r.get::<_, String>(0)),
                quote_literal(&r.get::<_, String>(1))
            )
        }),
    );
    Ok(TableDdl {
        columns,
        constraints,
        indexes,
        unlogged: relation.get(0),
        options: relation
            .get::<_, Option<String>>(1)
            .filter(|o| !o.is_empty()),
        partition_key: relation.get(2),
        partition_of: relation.get(3),
        security,
        comments,
        triggers,
    })
}

struct TableCopyPlan {
    create: String,
    foreign_keys: Vec<String>,
    incoming: Vec<(String, String)>,
}

impl TableCopyPlan {
    fn script(&self) -> String {
        let mut sql = self.create.clone();
        for statement in self
            .foreign_keys
            .iter()
            .chain(self.incoming.iter().map(|(add, _)| add))
        {
            sql.push_str(&format!("\n{statement};\n"));
        }
        sql
    }
}

fn not_valid(definition: &str) -> String {
    let definition = definition.trim_end();
    if definition.ends_with(" NOT VALID") {
        definition.to_string()
    } else {
        format!("{definition} NOT VALID")
    }
}

async fn relation_exists<C: tokio_postgres::GenericClient + Sync>(
    conn: &C,
    schema: &str,
    name: &str,
) -> Result<bool, String> {
    conn.query_one(
        "SELECT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'p'))",
        &[&schema, &name],
    )
    .await
    .map(|row| row.get(0))
    .map_err(map_pg_err)
}

async fn table_copy_plan<C: tokio_postgres::GenericClient + Sync>(
    conn: &C,
    source: &str,
    target: &str,
    name: &str,
) -> Result<TableCopyPlan, String> {
    let ddl = load_table_ddl(conn, source, name).await?;
    let table = format!("{}.{}", quote_ident(target), quote_ident(name));
    let create = requalify_outside_literals(&ddl.create_sql(target, name, false), source, target);
    let mut foreign_keys = Vec::new();
    for constraint in ddl.constraints.iter().filter(|c| c.kind == "f") {
        let available = match &constraint.referenced {
            Some((schema, referenced)) if schema == source => {
                referenced == name || relation_exists(conn, target, referenced).await?
            }
            _ => true,
        };
        if available {
            foreign_keys.push(format!(
                "ALTER TABLE {table} ADD CONSTRAINT {} {}",
                quote_ident(&constraint.name),
                requalify_outside_literals(&constraint.definition, source, target)
            ));
        }
    }
    let incoming = conn
        .query(
            "SELECT c.relname::text, con.conname::text, pg_get_constraintdef(con.oid) \
             FROM pg_constraint con \
             JOIN pg_class c ON c.oid = con.conrelid \
             JOIN pg_namespace n ON n.oid = c.relnamespace \
             JOIN pg_class rc ON rc.oid = con.confrelid \
             JOIN pg_namespace rn ON rn.oid = rc.relnamespace \
             WHERE con.contype = 'f' AND n.nspname = $1 AND rn.nspname = $1 \
               AND rc.relname = $2 AND c.relname <> $2 \
               AND EXISTS (SELECT 1 FROM pg_class tc JOIN pg_namespace tn ON tn.oid = tc.relnamespace \
                 WHERE tn.nspname = $3 AND tc.relname = c.relname AND tc.relkind IN ('r', 'p')) \
               AND NOT EXISTS (SELECT 1 FROM pg_constraint tk JOIN pg_class tc ON tc.oid = tk.conrelid \
                 JOIN pg_namespace tn ON tn.oid = tc.relnamespace \
                 WHERE tn.nspname = $3 AND tc.relname = c.relname AND tk.conname = con.conname) \
             ORDER BY 1, 2",
            &[&source, &name, &target],
        )
        .await
        .map_err(map_pg_err)?
        .iter()
        .map(|row| {
            let child = format!(
                "{}.{}",
                quote_ident(target),
                quote_ident(&row.get::<_, String>(0))
            );
            let constraint = quote_ident(&row.get::<_, String>(1));
            let definition = requalify_outside_literals(&row.get::<_, String>(2), source, target);
            (
                format!(
                    "ALTER TABLE {child} ADD CONSTRAINT {constraint} {}",
                    not_valid(&definition)
                ),
                format!("ALTER TABLE {child} VALIDATE CONSTRAINT {constraint}"),
            )
        })
        .collect();
    Ok(TableCopyPlan {
        create,
        foreign_keys,
        incoming,
    })
}

async fn try_in_savepoint(tx: &tokio_postgres::Transaction<'_>, sql: &str) -> Result<bool, String> {
    tx.batch_execute("SAVEPOINT l8db_schema_copy")
        .await
        .map_err(map_pg_err)?;
    let release = match tx.batch_execute(sql).await {
        Ok(()) => "RELEASE SAVEPOINT l8db_schema_copy",
        Err(_) => "ROLLBACK TO SAVEPOINT l8db_schema_copy; RELEASE SAVEPOINT l8db_schema_copy",
    };
    tx.batch_execute(release).await.map_err(map_pg_err)?;
    Ok(release.starts_with("RELEASE"))
}

impl PostgresAdapter {
    async fn schema_copy_definitions(
        &self,
        schema: &str,
        object_type: &str,
    ) -> Result<Vec<(String, String)>, String> {
        let sql = match object_type {
            "table" => {
                "SELECT c.relname AS name, \
                        COALESCE((SELECT string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) \
                            || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END, E'\\n' ORDER BY a.attnum) \
                            FROM pg_attribute a \
                            WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped), '') AS definition \
                 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
                 WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND NOT c.relispartition ORDER BY c.relname"
            }
            "view" => {
                "SELECT c.relname AS name, pg_get_viewdef(c.oid, true) AS definition \
                 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace \
                 WHERE n.nspname = $1 AND c.relkind IN ('v', 'm') ORDER BY c.relname"
            }
            "routine" => {
                "SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS name, \
                        pg_get_functiondef(p.oid) AS definition \
                 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace \
                 WHERE n.nspname = $1 AND p.prokind IN ('f', 'p') ORDER BY 1"
            }
            other => return Err(format!("Unbekannter Objekttyp: {other}")),
        };
        if schema.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let rows = conn.query(sql, &[&schema]).await.map_err(map_pg_err)?;
            Ok(rows
                .iter()
                .map(|row| {
                    let name: String = row.get("name");
                    let definition: Option<String> = row.get("definition");
                    (name, definition.unwrap_or_default())
                })
                .collect())
        })
        .await
    }

    async fn routine_definition(&self, schema: &str, signature: &str) -> Result<String, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let rows = conn
                .query(
                    "SELECT pg_get_functiondef(p.oid) AS definition \
                     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace \
                     WHERE n.nspname = $1 AND p.prokind IN ('f', 'p') \
                       AND p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' = $2",
                    &[&schema, &signature],
                )
                .await
                .map_err(map_pg_err)?;
            let row = rows
                .first()
                .ok_or_else(|| format!("Routine {schema}.{signature} nicht gefunden."))?;
            Ok(row.get::<_, String>("definition"))
        })
        .await
    }

    async fn copy_table_structure(
        &self,
        source_schema: &str,
        target_schema: &str,
        name: &str,
    ) -> Result<String, String> {
        if source_schema.is_empty() || target_schema.is_empty() {
            return Err("Quell- und Zielschema müssen gewählt sein.".to_string());
        }
        let mut conn = self.get_conn().await?;
        self.timed(conn.cancel_token(), async move {
            let cockroach = is_cockroach(&conn).await;
            let tx = conn.transaction().await.map_err(map_pg_err)?;
            tx.batch_execute(&with_cockroach_ddl(EMPTY_SEARCH_PATH, cockroach))
                .await
                .map_err(map_pg_err)?;
            let plan = table_copy_plan(&tx, source_schema, target_schema, name).await?;
            tx.batch_execute(&plan.create).await.map_err(map_pg_err)?;
            let mut executed = plan.create.clone();
            for statement in &plan.foreign_keys {
                tx.batch_execute(statement).await.map_err(map_pg_err)?;
                executed.push_str(&format!("\n{statement};\n"));
            }
            for (add, validate) in &plan.incoming {
                if try_in_savepoint(&tx, add).await? {
                    try_in_savepoint(&tx, validate).await?;
                    executed.push_str(&format!("\n{add};\n"));
                }
            }
            tx.commit().await.map_err(map_pg_err)?;
            Ok(executed)
        })
        .await
    }

    async fn schema_copy_ddl(
        &self,
        source_schema: &str,
        target_schema: &str,
        object_type: &str,
        name: &str,
    ) -> Result<String, String> {
        if source_schema.is_empty() || target_schema.is_empty() {
            return Err("Quell- und Zielschema müssen gewählt sein.".to_string());
        }
        match object_type {
            "table" => {
                let mut conn = self.get_conn().await?;
                self.timed(conn.cancel_token(), async move {
                    let tx = conn.transaction().await.map_err(map_pg_err)?;
                    tx.batch_execute(EMPTY_SEARCH_PATH)
                        .await
                        .map_err(map_pg_err)?;
                    Ok(table_copy_plan(&tx, source_schema, target_schema, name)
                        .await?
                        .script())
                })
                .await
            }
            "view" => {
                let definition = self.get_view_definition(source_schema, name).await?;
                let body = requalify_outside_literals(
                    definition.trim().trim_end_matches(';'),
                    source_schema,
                    target_schema,
                );
                let conn = self.get_meta().await?;
                let materialized: bool = self
                    .timed(conn.cancel_token(), async {
                        conn.query_one(
                            "SELECT c.relkind = 'm' FROM pg_class c \
                             JOIN pg_namespace n ON n.oid = c.relnamespace \
                             WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('v', 'm')",
                            &[&source_schema, &name],
                        )
                        .await
                        .map_err(map_pg_err)
                        .map(|row| row.get(0))
                    })
                    .await?;
                Ok(format!(
                    "CREATE {}VIEW {}.{} AS\n{}",
                    if materialized { "MATERIALIZED " } else { "" },
                    quote_ident(target_schema),
                    quote_ident(name),
                    body
                ))
            }
            "routine" => {
                let definition = self.routine_definition(source_schema, name).await?;
                Ok(super::requalify_schema(
                    &definition,
                    source_schema,
                    target_schema,
                ))
            }
            other => Err(format!("Unbekannter Objekttyp: {other}")),
        }
    }
}

impl PostgresAdapter {
    async fn list_indexes_impl(&self, schema: &str, table: &str) -> Result<Vec<IndexInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let rows = conn.query(
                "SELECT i.relname, ix.indisunique, ix.indisprimary, a.attname, am.amname, pg_get_indexdef(i.oid) \
                 FROM pg_class c \
                 JOIN pg_namespace n ON n.oid = c.relnamespace \
                 JOIN pg_index ix ON ix.indrelid = c.oid \
                 JOIN pg_class i ON i.oid = ix.indexrelid \
                 JOIN pg_am am ON am.oid = i.relam \
                 CROSS JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ordinality) \
                 JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum AND a.attnum > 0 \
                 WHERE n.nspname = $1 AND c.relname = $2 \
                 ORDER BY ix.indisprimary DESC, ix.indisunique DESC, i.relname, k.ordinality",
                &[&schema, &table],
            ).await.map_err(map_pg_err)?;

            let mut indexes: Vec<IndexInfo> = Vec::new();
            for row in &rows {
                let name: String = row.get(0);
                let col: String = row.get(3);
                if let Some(idx) = indexes.iter_mut().find(|i| i.name == name) {
                    idx.columns.push(col);
                } else {
                    indexes.push(IndexInfo {
                        name,
                        is_unique: row.get(1),
                        is_primary: row.get(2),
                        columns: vec![col],
                        index_type: row.get(4),
                        definition: row.get(5),
                    });
                }
            }
            Ok(indexes)
        }).await
    }

    async fn list_constraints_impl(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<ConstraintInfo>, String> {
        let conn = self.get_meta().await?;
        self.timed(conn.cancel_token(), async {
            let rows = conn.query(
                "SELECT con.conname, \
                        CASE con.contype \
                            WHEN 'p' THEN 'PRIMARY KEY' \
                            WHEN 'u' THEN 'UNIQUE' \
                            WHEN 'f' THEN 'FOREIGN KEY' \
                            WHEN 'c' THEN 'CHECK' \
                            WHEN 'x' THEN 'EXCLUDE' \
                            ELSE con.contype::text \
                        END, \
                        COALESCE(a.attname, ''), \
                        pg_get_constraintdef(con.oid) \
                 FROM pg_constraint con \
                 JOIN pg_class c ON c.oid = con.conrelid \
                 JOIN pg_namespace n ON n.oid = c.relnamespace \
                 LEFT JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ordinality) ON true \
                 LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum \
                 WHERE n.nspname = $1 AND c.relname = $2 \
                 ORDER BY con.contype, con.conname, k.ordinality",
                &[&schema, &table],
            ).await.map_err(map_pg_err)?;

            let mut constraints: Vec<ConstraintInfo> = Vec::new();
            for row in &rows {
                let name: String = row.get(0);
                let col: String = row.get(2);
                if let Some(con) = constraints.iter_mut().find(|c| c.name == name) {
                    if !col.is_empty() && !con.columns.contains(&col) {
                        con.columns.push(col);
                    }
                } else {
                    constraints.push(ConstraintInfo {
                        name,
                        constraint_type: row.get(1),
                        columns: if col.is_empty() { vec![] } else { vec![col] },
                        definition: row.get(3),
                    });
                }
            }
            Ok(constraints)
        }).await
    }

    async fn execute_script_impl(
        &self,
        sql: &str,
    ) -> Result<Vec<super::ScriptStatementResult>, String> {
        let mut results = Vec::new();
        for statement in super::sql_script::split_postgres(sql) {
            let outcome = self.execute_query(&statement).await;
            let failed = outcome.is_err();
            results.push(super::ScriptStatementResult {
                statement,
                success: outcome.is_ok(),
                rows_affected: outcome
                    .as_ref()
                    .ok()
                    .and_then(|result| result.rows_affected),
                error: outcome.err(),
            });
            if failed {
                break;
            }
        }
        Ok(results)
    }

    fn build_create_table_sql(req: &super::CreateTableRequest) -> Result<String, String> {
        let mut parts: Vec<String> = Vec::new();

        for col in &req.columns {
            let mut def = format!("{} {}", quote_ident(&col.name), col.data_type);
            if !col.is_nullable {
                def.push_str(" NOT NULL");
            }
            if let Some(d) = &col.default_value {
                if !d.is_empty() {
                    def.push_str(&format!(" DEFAULT {d}"));
                }
            }
            if col.is_unique && !col.is_primary_key {
                def.push_str(" UNIQUE");
            }
            parts.push(def);
        }

        parts.extend(super::primary_key_clause(req, quote_ident));
        parts.extend(super::constraints::table_clauses(
            super::constraints::ConstraintDialect::Postgres,
            req,
        )?);

        let if_not_exists = if req.if_not_exists {
            "IF NOT EXISTS "
        } else {
            ""
        };
        Ok(format!(
            "CREATE TABLE {}{}.{} (\n  {}\n)",
            if_not_exists,
            quote_ident(&req.schema),
            quote_ident(&req.name),
            parts.join(",\n  "),
        ))
    }
}

#[path = "postgres_bind.rs"]
mod bind;

#[path = "postgres_array.rs"]
pub(crate) mod arrays;

#[path = "postgres_catalog.rs"]
mod catalog;

#[path = "postgres_session_monitor.rs"]
mod session_monitor;

#[path = "postgres_privileges.rs"]
mod privileges;

pub async fn run_params_query(
    client: &tokio_postgres::Client,
    sql: &str,
    params: &[Option<String>],
) -> Result<QueryResult, String> {
    use tokio_postgres::types::ToSql;

    let trimmed = sql.trim().trim_end_matches(';').trim();
    if trimmed.is_empty() {
        return Err("Leere Abfrage".to_string());
    }
    let start = std::time::Instant::now();
    let text_params: Vec<_> = params.iter().map(bind::TextParameter).collect();
    let values: Vec<&(dyn ToSql + Sync)> = text_params
        .iter()
        .map(|value| value as &(dyn ToSql + Sync))
        .collect();

    let statement = client.prepare(trimmed).await.map_err(map_pg_err)?;
    if statement.columns().is_empty() {
        let affected = client
            .execute(&statement, &values)
            .await
            .map_err(map_pg_err)?;
        return Ok(QueryResult {
            columns: Vec::new(),
            rows: Vec::new(),
            rows_affected: Some(affected),
            execution_time_ms: start.elapsed().as_millis() as u64,
            truncated: false,
        });
    }

    let columns = super::unique_column_names(
        statement
            .columns()
            .iter()
            .map(|column| column.name().to_string())
            .collect(),
    );
    let wrapped = bind_wrapped_sql(trimmed, columns.len());
    let wrapped_statement = client.prepare(&wrapped).await.map_err(map_pg_err)?;
    let limit = super::execution::row_limit();
    let stream = client
        .query_raw(&wrapped_statement, values.iter().copied())
        .await
        .map_err(map_pg_err)?;
    futures_util::pin_mut!(stream);
    let mut rows = Vec::new();
    let mut count: u64 = 0;
    let mut truncated = false;
    while let Some(row) = stream.try_next().await.map_err(map_pg_err)? {
        if rows.len() < limit {
            rows.push(bind_row(
                &columns,
                row.get::<_, super::exact_number::ExactJson>(0).0,
            ));
            count += 1;
        } else {
            truncated = true;
            break;
        }
    }

    Ok(QueryResult {
        columns,
        rows,
        rows_affected: Some(count),
        execution_time_ms: start.elapsed().as_millis() as u64,
        truncated,
    })
}

fn escape_string_literal(value: &str) -> String {
    format!("E'{}'", value.replace('\\', "\\\\").replace('\'', "''"))
}

fn bind_wrapped_sql(sql: &str, width: usize) -> String {
    let aliases = (0..width)
        .map(|index| format!("c{index}"))
        .collect::<Vec<_>>()
        .join(", ");
    format!("WITH __l8_bind({aliases}) AS ({sql}) SELECT to_jsonb(__l8_bind) FROM __l8_bind")
}

fn bind_row(columns: &[String], mut values: serde_json::Value) -> serde_json::Value {
    serde_json::Value::Object(
        columns
            .iter()
            .enumerate()
            .map(|(index, column)| {
                let value = values
                    .get_mut(format!("c{index}"))
                    .map(serde_json::Value::take)
                    .unwrap_or(serde_json::Value::Null);
                (column.clone(), value)
            })
            .collect(),
    )
}

fn routine_ddl_in_pg_temp(sql: &str) -> Option<String> {
    static RE: std::sync::LazyLock<Option<regex::Regex>> = std::sync::LazyLock::new(|| {
        regex::Regex::new(
            r#"(?is)\bCREATE\s+(?:OR\s+REPLACE\s+)?(FUNCTION|PROCEDURE)\s+(?:(?:"(?:[^"]|"")+"|[a-z_][\w$]*)\s*\.\s*)?("(?:[^"]|"")+"|[a-z_][\w$]*)"#,
        )
        .ok()
    });
    let re = RE.as_ref()?;
    let m = re.captures(sql)?;
    let whole = m.get(0)?;
    Some(format!(
        "{}CREATE {} pg_temp.{}{}",
        &sql[..whole.start()],
        &m[1],
        &m[2],
        &sql[whole.end()..]
    ))
}

#[cfg(all(test, debug_assertions))]
#[path = "postgres_page_live_tests.rs"]
mod page_live_tests;

#[cfg(test)]
#[path = "postgres_cap_tests.rs"]
mod cap_tests;

#[cfg(all(test, debug_assertions))]
#[path = "postgres_table_persistence_live_tests.rs"]
mod table_persistence_live_tests;

#[cfg(test)]
mod tests {
    use super::{
        alter_column_statements, alter_role_statements, bind_row, bind_wrapped_sql, capped_count,
        check_pg_identifier, create_role_statements, ends_transaction, escape_string_literal,
        hashed_role_password, infer_view_foreign_keys, like_pattern, read_only_batch_guard,
        requalify_outside_literals, routine_ddl_in_pg_temp, session_guards, single_read_statement,
        source_hits, source_line_text, view_options_clause, PostgresAdapter, SimpleResult,
    };
    use crate::db::{AlterColumnRequest, AlterRoleOptions, CreateRoleOptions};

    #[test]
    fn identifiers_are_limited_to_63_bytes() {
        assert!(check_pg_identifier(&"x".repeat(63)).is_ok());
        assert!(check_pg_identifier(&"ä".repeat(32)).is_err());
    }

    #[test]
    fn type_change_uses_optional_using_expression() {
        let changes = AlterColumnRequest {
            old_name: "n".into(),
            new_name: None,
            data_type: Some("integer".into()),
            set_not_null: None,
            new_default: None,
            drop_default: false,
            using: Some(" n::integer ".into()),
        };
        assert_eq!(
            alter_column_statements("public", "t", &changes),
            ["ALTER TABLE \"public\".\"t\" ALTER COLUMN \"n\" TYPE integer USING n::integer"]
        );
    }

    #[test]
    fn role_passwords_are_sent_hashed() {
        let scram = hashed_role_password("bob", "geheim", "scram-sha-256", 170000);
        assert!(scram.starts_with("SCRAM-SHA-256$4096:"));
        assert!(!scram.contains("geheim"));
        assert_eq!(
            hashed_role_password("bob", "geheim", "md5", 170000),
            postgres_protocol::password::md5(b"geheim", "bob")
        );
        let create = create_role_statements(
            &CreateRoleOptions {
                name: "bob".into(),
                password: Some("geheim".into()),
                superuser: false,
                can_login: true,
                create_db: false,
                create_role: false,
                replication: false,
                bypass_rls: false,
                conn_limit: None,
                valid_until: Some("2030-01-01T00:00:00+01:00".into()),
                member_of: vec!["readers".into()],
            },
            Some("SCRAM-SHA-256$x"),
        );
        assert_eq!(
            create,
            [
                "CREATE ROLE \"bob\" WITH LOGIN PASSWORD 'SCRAM-SHA-256$x' VALID UNTIL '2030-01-01T00:00:00+01:00'",
                "GRANT \"readers\" TO \"bob\"",
            ]
        );
        let alter = alter_role_statements(
            &AlterRoleOptions {
                name: "bob".into(),
                password: None,
                superuser: None,
                can_login: Some(false),
                create_db: None,
                create_role: None,
                replication: None,
                bypass_rls: None,
                conn_limit: None,
                valid_until: None,
                clear_valid_until: false,
                grant_roles: vec![],
                revoke_roles: vec!["readers".into()],
            },
            None,
        );
        assert_eq!(
            alter,
            [
                "ALTER ROLE \"bob\" WITH NOLOGIN",
                "REVOKE \"readers\" FROM \"bob\"",
            ]
        );
    }
    use crate::db::RowCount;

    #[test]
    fn view_replace_keeps_reloptions() {
        assert_eq!(view_options_clause(&[]), "");
        assert_eq!(
            view_options_clause(&[
                "security_invoker=true".to_string(),
                "check_option=cascaded".to_string()
            ]),
            " WITH (\"security_invoker\"='true', \"check_option\"='cascaded')"
        );
    }

    #[test]
    fn escaped_literal_survives_quotes_and_backslashes_in_any_string_mode() {
        assert_eq!(escape_string_literal("plain"), "E'plain'");
        assert_eq!(
            escape_string_literal(r"password='it\'s' x\y"),
            r"E'password=''it\\''s'' x\\y'"
        );
        assert_eq!(
            escape_string_literal("'; DROP TABLE t; --"),
            "E'''; DROP TABLE t; --'"
        );
    }

    #[test]
    fn bound_rows_keep_every_duplicate_column() {
        assert_eq!(
            bind_wrapped_sql("SELECT 1, 2", 2),
            "WITH __l8_bind(c0, c1) AS (SELECT 1, 2) SELECT to_jsonb(__l8_bind) FROM __l8_bind"
        );
        let columns = vec![
            "?column?".to_string(),
            "?column?1".to_string(),
            "x".to_string(),
        ];
        assert_eq!(
            bind_row(&columns, serde_json::json!({"c0": 3, "c1": 4, "c2": null})),
            serde_json::json!({"?column?": 3, "?column?1": 4, "x": null})
        );
        assert_eq!(
            bind_row(&columns, serde_json::json!({"c0": "a"})),
            serde_json::json!({"?column?": "a", "?column?1": null, "x": null})
        );
    }

    #[test]
    fn capped_count_reports_lower_bound_and_estimate_only_when_unfiltered() {
        assert_eq!(capped_count(10, Some(9), 100, false), RowCount::exact(10));
        assert_eq!(capped_count(100, None, 100, true), RowCount::exact(100));
        let over = capped_count(101, Some(2_000_000), 100, false);
        assert_eq!(
            (over.count, over.exact, over.estimate),
            (101, false, Some(2_000_000))
        );
        assert_eq!(capped_count(101, Some(2_000_000), 100, true).estimate, None);
        assert_eq!(capped_count(101, Some(50), 100, false).estimate, None);
        assert_eq!(capped_count(101, Some(-1), 100, false).estimate, None);
    }

    #[test]
    fn validation_rejects_statements_that_end_the_transaction() {
        for sql in [
            "UPDATE t SET a = 1; COMMIT",
            "-- note\ncommit;",
            "/* x */ END",
            "insert into t values (1);\nROLLBACK;",
            "abort",
            "PREPARE TRANSACTION 'x'",
        ] {
            assert!(ends_transaction(sql), "{sql}");
        }
        for sql in [
            "UPDATE t SET note = 'COMMIT; ROLLBACK'",
            "CREATE FUNCTION f() RETURNS void AS $$ BEGIN COMMIT; END $$ LANGUAGE plpgsql",
            "SELECT 1 -- COMMIT",
            "DO $$ BEGIN RAISE NOTICE 'x'; END $$",
            "BEGIN",
        ] {
            assert!(!ends_transaction(sql), "{sql}");
        }
    }

    #[test]
    fn schema_requalify_skips_literals_and_quoted_identifiers() {
        let sql = "CREATE TABLE \"dst\".t (url text CHECK ((url ~~ 'https://public.example.com/%'::text)), \
                   m public.mood, \"public.x\" int, e text DEFAULT E'public.\\'public.x', \
                   d text DEFAULT $q$public.y$q$, n text DEFAULT nextval('public.s'::regclass), \
                   a$public.b int, \"Public\".z int, PUBLIC.w int, k int REFERENCES \"public\".p(id), q int REFERENCES x.public.z);\n\
                   CREATE INDEX i ON public.t USING btree (a) WHERE (url <> U&'public.x'::text) -- public.c\n;";
        assert_eq!(
            requalify_outside_literals(sql, "public", "dst"),
            "CREATE TABLE \"dst\".t (url text CHECK ((url ~~ 'https://public.example.com/%'::text)), \
                   m \"dst\".mood, \"public.x\" int, e text DEFAULT E'public.\\'public.x', \
                   d text DEFAULT $q$public.y$q$, n text DEFAULT nextval('public.s'::regclass), \
                   a$public.b int, \"Public\".z int, \"dst\".w int, k int REFERENCES \"dst\".p(id), q int REFERENCES x.public.z);\n\
                   CREATE INDEX i ON \"dst\".t USING btree (a) WHERE (url <> U&'public.x'::text) -- public.c\n;"
        );
        assert_eq!(
            requalify_outside_literals(
                "CHECK ((mail ~~ '%@app.de'::text)) AND app.f(x)",
                "app",
                "neu"
            ),
            "CHECK ((mail ~~ '%@app.de'::text)) AND \"neu\".f(x)"
        );
        assert_eq!(
            requalify_outside_literals("\"My S\".t, my.t", "My S", "o\"k"),
            "\"o\"\"k\".t, my.t"
        );
        assert_eq!(requalify_outside_literals("app.t", "app", "app"), "app.t");
    }

    #[test]
    fn transaction_end_detection_follows_the_postgres_lexer() {
        for sql in LEXER_HIDDEN_COMMITS {
            assert!(ends_transaction(sql), "{sql}");
        }
        for sql in LEXER_NO_COMMITS {
            assert!(!ends_transaction(sql), "{sql}");
        }
        for sql in [
            "PREPARE /* x */ TRANSACTION 'x'",
            "Rollback To Savepoint s",
            r"SELECT 'a\''; COMMIT; SELECT 1 AS x",
            "SELECT 1; \u{3b1}x; ABORT",
        ] {
            assert!(ends_transaction(sql), "{sql}");
        }
        assert!(read_only_batch_guard("SELECT 1; COMMIT").is_err());
        assert!(read_only_batch_guard("SELECT 'COMMIT'; SELECT 2").is_ok());
    }

    #[test]
    fn only_single_read_statements_use_pooled_connections() {
        for sql in [
            "SELECT 1",
            "  -- c\n with t as (select 1) select * from t;",
            "VALUES (1)",
            "TABLE x",
            "SELECT 'a; SET x = 1'",
        ] {
            assert!(single_read_statement(sql), "{sql}");
        }
        for sql in [
            "SET search_path = x",
            "SELECT 1; SET search_path = x",
            "BEGIN; SELECT 1",
            "EXPLAIN SELECT 1",
            "",
        ] {
            assert!(!single_read_statement(sql), "{sql}");
        }
        for sql in LEXER_HIDDEN_COMMITS {
            assert!(!single_read_statement(sql), "{sql}");
        }
    }

    const LEXER_HIDDEN_COMMITS: [&str; 12] = [
        "SELECT 1 AS a$x$; COMMIT; SELECT 1 AS b$x$",
        "SELECT ARRAY[1]; COMMIT; SELECT ARRAY[2]",
        r"SELECT E'\''; COMMIT; SELECT 1",
        r"SELECT '\'; COMMIT; SELECT '\'",
        "SELECT E'a'\n'\\''; COMMIT; SELECT 1",
        "SELECT E'a' -- c\n  '\\''; COMMIT; SELECT 1",
        r"SELECT U&'d\0061t\+000061'; COMMIT; SELECT 1",
        "SELECT B'101', X'1F'; COMMIT; SELECT 1",
        "SELECT x'1F', 'a''b'; COMMIT; SELECT 1",
        "/* a /* b */ c */ SELECT 1; /**/COMMIT",
        r#"SELECT "a;""b" FROM (SELECT 1 AS "a;""b") t; COMMIT"#,
        "SELECT 1 AS \"\u{e4}\"; COMMIT; SELECT 1 AS a$1",
    ];

    const LEXER_NO_COMMITS: [&str; 8] = [
        "/* /* */ COMMIT; */ SELECT 1",
        r"SELECT E'\'; COMMIT; SELECT 1'",
        "SELECT 'a'\n'b; COMMIT; c'",
        "SELECT $tag$ ; COMMIT; $tag$",
        "SELECT $a$ $b$; COMMIT; $b$ $a$",
        r#"SELECT "x;COMMIT" FROM (SELECT 1 AS "x;COMMIT") t"#,
        "SELECT 1 --; COMMIT\n",
        "SELECT 1 COMMIT",
    ];

    #[test]
    fn simple_result_keeps_only_the_first_result_set() {
        let names = |list: &[&str]| list.iter().map(|n| n.to_string()).collect::<Vec<_>>();
        let values = |list: &[Option<&str>]| {
            list.iter()
                .map(|v| v.map(str::to_string))
                .collect::<Vec<_>>()
        };
        let start = std::time::Instant::now();

        let mut wide = SimpleResult::default();
        wide.describe(names(&["a", "b"]));
        wide.row(values(&[Some("1"), Some("2")]));
        wide.complete(1);
        wide.describe(names(&["c"]));
        wide.row(values(&[Some("3")]));
        wide.complete(1);
        let wide = wide.finish(start);
        assert_eq!(wide.columns, vec!["a", "b"]);
        assert_eq!(wide.rows, vec![serde_json::json!({"a": "1", "b": "2"})]);

        let mut narrow = SimpleResult::default();
        narrow.describe(names(&["a"]));
        narrow.row(values(&[Some("1")]));
        narrow.complete(1);
        narrow.describe(names(&["b", "c"]));
        narrow.row(values(&[Some("2"), Some("3")]));
        narrow.complete(1);
        let narrow = narrow.finish(start);
        assert_eq!(narrow.columns, vec!["a"]);
        assert_eq!(narrow.rows, vec![serde_json::json!({"a": "1"})]);

        let mut empty = SimpleResult::default();
        empty.complete(0);
        empty.describe(names(&["a"]));
        empty.complete(0);
        empty.describe(names(&["b"]));
        empty.row(values(&[Some("2")]));
        empty.complete(1);
        let empty = empty.finish(start);
        assert_eq!(empty.columns, vec!["a"]);
        assert!(empty.rows.is_empty());
        assert_eq!(empty.rows_affected, Some(1));

        let mut ragged = SimpleResult::default();
        ragged.describe(names(&["x", "x", "y"]));
        ragged.row(values(&[Some("1"), None]));
        let ragged = ragged.finish(start);
        assert_eq!(ragged.columns, vec!["x", "x1", "y"]);
        assert_eq!(
            ragged.rows,
            vec![serde_json::json!({"x": "1", "x1": null, "y": null})]
        );

        let mut capped = SimpleResult {
            limit: Some(2),
            ..SimpleResult::default()
        };
        capped.describe(names(&["a"]));
        for value in ["1", "2", "3"] {
            capped.row(values(&[Some(value)]));
        }
        capped.complete(3);
        let capped = capped.finish(start);
        assert_eq!(capped.rows.len(), 2);
        assert_eq!(capped.rows_affected, Some(3));

        let mut dml = SimpleResult::default();
        dml.complete(5);
        let dml = dml.finish(start);
        assert!(dml.columns.is_empty() && dml.rows.is_empty());
        assert_eq!(dml.rows_affected, Some(5));
    }

    #[test]
    fn session_guards_are_transaction_local() {
        assert_eq!(
            session_guards(&[
                "lock_timeout = '5s'",
                "idle_in_transaction_session_timeout = '5min'"
            ]),
            format!("SET LOCAL lock_timeout = '5s'; SET LOCAL idle_in_transaction_session_timeout = '5min'; {}", super::COCKROACH_TRANSACTIONAL_DDL)
        );
    }

    #[test]
    fn fallback_transactions_run_cockroach_settings_only_on_cockroach() {
        assert_eq!(super::with_cockroach_ddl("BEGIN", false), "BEGIN");
        assert_eq!(
            super::with_cockroach_ddl("BEGIN", true),
            format!("BEGIN; {}", super::COCKROACH_TRANSACTIONAL_DDL)
        );
    }

    #[test]
    fn copy_with_inline_data_explains_stdin() {
        assert!(
            super::copy_hint("COPY t FROM STDIN;\n1\n\\.", "Syntaxfehler: x".into())
                .starts_with("COPY … FROM STDIN/TO STDOUT wird hier nicht unterstützt.")
        );
        assert_eq!(
            super::copy_hint("SELECT 'copy from stdin'", "Syntaxfehler: x".into()),
            "Syntaxfehler: x"
        );
    }

    #[test]
    fn native_page_keys_only_use_native_explicit_sort_metadata() {
        use super::PgServer;
        for version in [
            "PostgreSQL 8.0.2 on x86_64, Redshift",
            "PostgreSQL 12.12 (Greenplum Database 7.0.0)",
            "PostgreSQL 15.12-YB-2025.1.0",
            "PostgreSQL 11.2-Yugabyte",
            "PostgreSQL 9.5.0 on x86_64-pc-linux-gnu (Materialize v0.130.1)",
            "PostgreSQL 12.3, compiled by Visual C++ build 1914, 64-bit, QuestDB",
            "PostgreSQL 13.14.0-RisingWave-2.1.0",
            "CockroachDB CCL v25.1",
            "",
        ] {
            assert!(!PgServer::from_version(version)
                .columns_sql(true)
                .contains("k.conkey"));
        }
        let native = PgServer::from_version("PostgreSQL 17.11 (Homebrew)");
        assert!(native.columns_sql(true).contains("k.conkey"));
        assert!(!native.columns_sql(false).contains("k.conkey"));
    }

    #[test]
    fn hidden_column_filters_stay_out_of_postgres_redshift_and_greenplum() {
        let plain = super::PgServer::Compatible.columns_sql(false);
        assert!(!plain.contains("to_jsonb"), "{plain}");
        assert!(
            plain.contains("NOT a.attisdropped ORDER BY a.attnum"),
            "{plain}"
        );
        assert!(super::PgServer::Cockroach
            .columns_sql(false)
            .contains("attishidden"));
        let source = include_str!("postgres.rs");
        let mut sites = 0;
        for (at, _) in source.match_indices(concat!("COALESCE((to_", "jsonb(a)")) {
            assert!(source[at - 8..].starts_with(super::HIDDEN_ATTRIBUTE_FILTER.trim_end()));
            sites += 1;
        }
        for (at, _) in source.match_indices(concat!("COALESCE(to_", "jsonb(c)")) {
            assert!(source[at - 4..].starts_with(super::HIDDEN_COLUMN_FILTER.trim_end()));
            sites += 1;
        }
        assert_eq!(sites, 10);
    }

    #[test]
    fn routine_ddl_is_rewritten_into_pg_temp() {
        assert_eq!(
            routine_ddl_in_pg_temp(
                "-- x\nCREATE OR REPLACE FUNCTION public.admin_overview() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;"
            )
            .unwrap(),
            "-- x\nCREATE FUNCTION pg_temp.admin_overview() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;"
        );
        assert_eq!(
            routine_ddl_in_pg_temp("create procedure \"Admin\".\"Proc X\"() language sql as ''")
                .unwrap(),
            "CREATE procedure pg_temp.\"Proc X\"() language sql as ''"
        );
        assert!(routine_ddl_in_pg_temp("CREATE VIEW v AS SELECT 1").is_none());
    }

    #[test]
    fn like_pattern_escapes_wildcards() {
        assert_eq!(like_pattern("a_b%c"), "%a\\_b\\%c%");
        assert_eq!(like_pattern("name"), "%name%");
    }

    #[test]
    fn view_fk_inference_requires_a_single_base_table() {
        let view_cols = ["user_id".to_string()].into_iter().collect();
        let row = [(
            "orders_user_fk".to_string(),
            "user_id".to_string(),
            "public".to_string(),
            "users".to_string(),
            "id".to_string(),
        )];
        assert!(
            infer_view_foreign_keys("public", "orders_v", &view_cols, 2, row.clone()).is_empty()
        );
        let inferred = infer_view_foreign_keys("public", "orders_v", &view_cols, 1, row);
        assert_eq!(inferred.len(), 1);
        assert_eq!(inferred[0].from_table, "orders_v");
        assert_eq!(inferred[0].from_column, "user_id");
        assert_eq!(inferred[0].to_table, "users");
    }

    #[test]
    fn source_hits_report_every_line_and_occurrences() {
        let src =
            "BEGIN\n  SELECT kunde_id FROM kunde WHERE kunde_id = 1;\n  RETURN kunde_id;\nEND";
        let (lines, occurrences) = source_hits(src, "KUNDE_ID").expect("match");
        assert_eq!(lines.iter().map(|hit| hit.line).collect::<Vec<_>>(), [2, 3]);
        assert_eq!(occurrences, 3);
        assert!(lines[0].text.starts_with("SELECT kunde_id"));
        assert!(source_hits(src, "fehlt").is_none());
        let long = format!("{}kunde_id", "x ".repeat(400));
        assert!(source_line_text(&long, "KUNDE_ID").ends_with("kunde_id"));
    }

    #[test]
    fn build_create_table_sql_renders_columns_and_primary_key() {
        use crate::db::{ColumnDefinition, CreateTableRequest};

        let req = CreateTableRequest {
            schema: "public".to_string(),
            name: "kunde".to_string(),
            if_not_exists: true,
            columns: vec![
                ColumnDefinition {
                    name: "id".to_string(),
                    data_type: "bigserial".to_string(),
                    is_nullable: false,
                    default_value: None,
                    is_primary_key: true,
                    is_unique: false,
                },
                ColumnDefinition {
                    name: "email".to_string(),
                    data_type: "text".to_string(),
                    is_nullable: false,
                    default_value: None,
                    is_primary_key: false,
                    is_unique: true,
                },
                ColumnDefinition {
                    name: "created_at".to_string(),
                    data_type: "timestamptz".to_string(),
                    is_nullable: true,
                    default_value: Some("now()".to_string()),
                    is_primary_key: false,
                    is_unique: false,
                },
            ],
            ..Default::default()
        };

        let ddl = PostgresAdapter::build_create_table_sql(&req).unwrap();
        assert!(ddl.starts_with("CREATE TABLE IF NOT EXISTS \"public\".\"kunde\" ("));
        assert!(ddl.contains("\"id\" bigserial NOT NULL"));
        assert!(ddl.contains("\"email\" text NOT NULL UNIQUE"));
        assert!(ddl.contains("\"created_at\" timestamptz DEFAULT now()"));
        assert!(ddl.contains("PRIMARY KEY (\"id\")"));
        assert!(!ddl.contains("\"id\" bigserial NOT NULL UNIQUE"));
    }

    use crate::db::{pool::create_pool_state, DatabaseAdapter};

    #[tokio::test]
    #[ignore]
    async fn table_ddl_round_trips() {
        let adapter = lab_adapter();
        adapter.execute_query("DROP TABLE IF EXISTS ddl_child; DROP TABLE IF EXISTS ddl_parent; CREATE TABLE ddl_parent (id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, code varchar(12) UNIQUE NOT NULL); CREATE TABLE ddl_child (id bigserial PRIMARY KEY, parent_id int REFERENCES ddl_parent(id) ON DELETE CASCADE, price numeric(10,2) CHECK (price > 0), tags text[] DEFAULT '{}', total numeric GENERATED ALWAYS AS (price * 2) STORED); CREATE INDEX ddl_child_parent ON ddl_child (parent_id) WHERE price > 1").await.unwrap();
        let ddl = adapter.get_table_ddl("public", "ddl_child").await.unwrap();
        adapter.execute_query("DROP TABLE ddl_child").await.unwrap();
        adapter.execute_query(&ddl).await.unwrap();
        let again = adapter.get_table_ddl("public", "ddl_child").await.unwrap();
        adapter
            .execute_query("DROP TABLE ddl_child; DROP TABLE ddl_parent")
            .await
            .unwrap();
        assert_eq!(ddl, again);
        assert!(
            ddl.contains("REFERENCES ddl_parent(id) ON DELETE CASCADE"),
            "{ddl}"
        );
        assert!(ddl.contains("CREATE INDEX ddl_child_parent"), "{ddl}");
    }

    #[tokio::test]
    #[ignore]
    async fn validate_sql_checks_foreign_owned_function() {
        let adapter = lab_adapter();
        adapter
            .validate_sql(
                "CREATE OR REPLACE FUNCTION public.admin_overview() RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETURN 2; END $$",
            )
            .await
            .unwrap();
        let err = adapter
            .validate_sql(
                "CREATE OR REPLACE FUNCTION public.admin_overview() RETURNS integer LANGUAGE plpgsql AS $$ BEGIN RETRN 2; END $$",
            )
            .await
            .unwrap_err();
        assert!(err.contains("syntax error"), "{err}");
    }

    #[tokio::test]
    #[ignore]
    async fn export_cursor_limits_and_cancellation() {
        use crate::db::export::{self, CsvExportOptions, TableExportRequest};
        let adapter = lab_adapter();
        adapter.execute_query("DROP TABLE IF EXISTS export_cursor_test; CREATE TABLE export_cursor_test AS SELECT n AS id FROM generate_series(1, 1002) n").await.unwrap();
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("export.csv");
        let mut request = TableExportRequest {
            job_id: "export-cursor-test".into(),
            schema: "public".into(),
            table: "export_cursor_test".into(),
            filter: None,
            allow_raw_filter: false,
            order_by: Some("id".into()),
            order_desc: false,
            path: path.to_str().unwrap().into(),
            masks: vec![],
            max_rows: None,
            format: Default::default(),
            options: CsvExportOptions {
                delimiter: ",".into(),
                quote: "\"".into(),
                header: true,
                null_text: String::new(),
                line_ending: "\n".into(),
                bom: false,
                escape_formulas: true,
            },
        };
        for limit in [1, 1000, 1001] {
            for count in [limit - 1, limit, limit + 1] {
                request.max_rows = Some(limit);
                request.filter = Some(format!("id <= {count}"));
                let result = adapter.export_table_csv(&request, &|_| {}).await.unwrap();
                assert_eq!(result.truncated, count > limit);
                assert_eq!(result.rows, count.min(limit));
                assert_eq!(
                    std::fs::read_to_string(&path).unwrap().lines().count() as i64,
                    result.rows + 1
                );
            }
        }
        request.filter = None;
        request.max_rows = None;
        std::fs::write(&path, "sentinel").unwrap();
        let result = adapter
            .export_table_csv(&request, &|_| export::request_cancel("export-cursor-test"))
            .await;
        assert!(result.unwrap_err().contains("abgebrochen"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "sentinel");
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
        adapter
            .execute_query("DROP TABLE export_cursor_test")
            .await
            .unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn csv_conflict_strategies_are_atomic() {
        use crate::db::{CsvConflict, CsvImportRequest};
        let adapter = lab_adapter();
        adapter.execute_query("DROP TABLE IF EXISTS csv_conflict_test; CREATE TABLE csv_conflict_test (a int, b int, value text UNIQUE, PRIMARY KEY (a,b)); INSERT INTO csv_conflict_test VALUES (1,1,'old')").await.unwrap();
        let mut request = CsvImportRequest {
            decimal_comma: None,
            file: None,
            schema: "public".into(),
            table: "csv_conflict_test".into(),
            columns: vec!["a".into(), "b".into(), "value".into()],
            rows: vec![vec![Some("1".into()), Some("1".into()), Some("new".into())]],
            conflict: None,
        };
        assert!(adapter.csv_import(&request).await.unwrap().error.is_some());
        request.conflict = Some(CsvConflict {
            constraint: "csv_conflict_test_pkey".into(),
            update_columns: vec![],
        });
        assert_eq!(adapter.csv_import(&request).await.unwrap().skipped_rows, 1);
        request.conflict.as_mut().unwrap().update_columns = vec!["value".into()];
        let result = adapter.csv_import(&request).await.unwrap();
        assert_eq!(result.updated_rows, 1);
        assert_eq!(result.inserted_rows, 0);
        request
            .rows
            .push(vec![Some("2".into()), Some("1".into()), Some("new".into())]);
        request.rows[0][2] = Some("changed".into());
        request
            .rows
            .push(vec![Some("3".into()), Some("1".into()), Some("new".into())]);
        let result = adapter.csv_import(&request).await.unwrap();
        assert!(result.error.is_some());
        assert_eq!(result.updated_rows, 0);
        assert_eq!(
            adapter
                .execute_query("SELECT value FROM csv_conflict_test")
                .await
                .unwrap()
                .rows[0]["value"],
            "new"
        );
        adapter
            .execute_query("DROP TABLE csv_conflict_test")
            .await
            .unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn csv_stream_large_import_and_late_error() {
        use std::io::Write;
        let adapter = lab_adapter();
        adapter.execute_query("DROP TABLE IF EXISTS csv_stream_test; CREATE TABLE csv_stream_test(id int PRIMARY KEY, value text)").await.unwrap();
        let mut file = tempfile::NamedTempFile::new().unwrap();
        writeln!(file, "id,value").unwrap();
        for n in 0..100_000 {
            writeln!(file, "{n},\"{}\nline\"", "x".repeat(120)).unwrap();
        }
        let source = super::super::csv_stream::CsvFileSource {
            path: file.path().to_str().unwrap().into(),
            delimiter: ",".into(),
            quote: "\"".into(),
            has_header: true,
            empty_as_null: true,
            indices: vec![0, 1],
            ..Default::default()
        };
        let request = crate::db::CsvImportRequest {
            decimal_comma: None,
            file: Some(source),
            conflict: None,
            schema: "public".into(),
            table: "csv_stream_test".into(),
            columns: vec!["id".into(), "value".into()],
            rows: vec![],
        };
        let start = std::time::Instant::now();
        let result = adapter.csv_import(&request).await.unwrap();
        assert_eq!(result.inserted_rows, 100_000);
        assert!(file.as_file().metadata().unwrap().len() > 10 * 1024 * 1024);
        println!("100000 CSV rows imported in {:?}", start.elapsed());
        adapter
            .execute_query("TRUNCATE csv_stream_test")
            .await
            .unwrap();
        writeln!(file, "invalid,last").unwrap();
        assert!(adapter.csv_import(&request).await.unwrap().error.is_some());
        assert_eq!(
            adapter
                .execute_query("SELECT count(*) AS n FROM csv_stream_test")
                .await
                .unwrap()
                .rows[0]["n"],
            "0"
        );
        file.as_file()
            .set_len(file.as_file().metadata().unwrap().len() - "invalid,last\n".len() as u64)
            .unwrap();
        let cancelled = super::super::execution::with_progress(
            |_| {
                super::super::execution::cancel("stream-cancel").unwrap();
            },
            super::super::execution::run(
                Some(super::super::execution::ExecutionOptions {
                    job_id: Some("stream-cancel".into()),
                    ..Default::default()
                }),
                true,
                adapter.csv_import(&request),
            ),
        )
        .await;
        assert!(cancelled.is_err() || cancelled.unwrap().error.is_some());
        assert_eq!(
            adapter
                .execute_query("SELECT count(*) AS n FROM csv_stream_test")
                .await
                .unwrap()
                .rows[0]["n"],
            "0"
        );
        adapter
            .execute_query("DROP TABLE csv_stream_test")
            .await
            .unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn export_cursor_benchmark() {
        use crate::db::export::{self, CsvExportOptions, TableExportRequest};
        let adapter = lab_adapter();
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("benchmark.csv");
        let options = CsvExportOptions {
            delimiter: ",".into(),
            quote: "\"".into(),
            header: true,
            null_text: String::new(),
            line_ending: "\n".into(),
            bom: false,
            escape_formulas: true,
        };
        for count in [100_000, 1_000_000] {
            adapter.execute_query(&format!("DROP TABLE IF EXISTS export_benchmark; CREATE TABLE export_benchmark AS SELECT n AS id, repeat('x',64) AS value FROM generate_series(1,{count}) n; CREATE UNIQUE INDEX ON export_benchmark(id); ANALYZE export_benchmark")).await.unwrap();
            let client = super::super::execution::connect_postgres(&adapter.config, &adapter.ssl)
                .await
                .unwrap();
            client
                .batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
                .await
                .unwrap();
            let start = std::time::Instant::now();
            let mut writer =
                export::CsvFileWriter::create(path.to_str().unwrap(), &options).unwrap();
            let columns = vec!["id".into(), "value".into()];
            writer.write_header(&columns).unwrap();
            for offset in (0..count).step_by(1000) {
                let rows = client.query("SELECT to_jsonb(t) FROM export_benchmark t ORDER BY id, ctid LIMIT 1000 OFFSET $1", &[&(offset as i64)]).await.unwrap();
                for row in rows {
                    writer
                        .write_line(&export::csv_row_line(&columns, &row.get(0), &[], &options))
                        .unwrap();
                }
            }
            client.batch_execute("ROLLBACK").await.unwrap();
            writer.finish().unwrap();
            let offset_time = start.elapsed();
            let start = std::time::Instant::now();
            let result = adapter
                .export_table_csv(
                    &TableExportRequest {
                        job_id: "benchmark".into(),
                        schema: "public".into(),
                        table: "export_benchmark".into(),
                        filter: None,
                        allow_raw_filter: false,
                        order_by: Some("id".into()),
                        order_desc: false,
                        path: path.to_str().unwrap().into(),
                        options: options.clone(),
                        masks: vec![],
                        max_rows: None,
                        format: Default::default(),
                    },
                    &|_| {},
                )
                .await
                .unwrap();
            assert_eq!(result.rows, count as i64);
            assert!(!result.truncated);
            println!(
                "CSV benchmark {count} rows: OFFSET {:?}; cursor {:?}",
                offset_time,
                start.elapsed()
            );
        }
        adapter
            .execute_query("DROP TABLE export_benchmark")
            .await
            .unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn lab_table_rows_keep_exact_numbers() {
        let adapter = lab_adapter();
        adapter
            .execute_query("DROP TABLE IF EXISTS l8db_exact; DROP SEQUENCE IF EXISTS l8db_exact_seq; CREATE SEQUENCE l8db_exact_seq; CREATE TABLE l8db_exact (id bigint PRIMARY KEY, amount numeric, ratio numeric, doc jsonb, f float8, raw json); INSERT INTO l8db_exact VALUES (9007199254740993, 12345678901234567890.123456789, 12.50, '{\"n\": 1}', 1.7976931348623157e308, '{\"big\":9007199254740993,\"dup\":1,\"dup\":2}')")
            .await
            .unwrap();
        let data = adapter
            .fetch_rows(
                "public",
                "l8db_exact",
                None,
                10,
                0,
                None,
                false,
                false,
                false,
            )
            .await
            .unwrap();
        let row = &data.rows[0];
        assert_eq!(row["id"], serde_json::json!("9007199254740993"));
        assert_eq!(
            row["amount"],
            serde_json::json!("12345678901234567890.123456789")
        );
        assert_eq!(row["ratio"], serde_json::json!("12.50"));
        assert_eq!(row["doc"], serde_json::json!({"n": 1}));
        assert_eq!(row["f"], serde_json::json!(1.7976931348623157e308));
        assert_eq!(
            row["raw"],
            serde_json::json!("{\"big\":9007199254740993,\"dup\":1,\"dup\":2}")
        );
        let side_effect = Some("nextval('l8db_exact_seq') > 0");
        assert!(adapter
            .fetch_rows(
                "public",
                "l8db_exact",
                side_effect,
                10,
                0,
                None,
                false,
                false,
                false
            )
            .await
            .unwrap_err()
            .contains("read-only"));
        assert!(adapter
            .count_rows("public", "l8db_exact", side_effect, false)
            .await
            .is_err());
        assert!(adapter
            .count_rows_capped("public", "l8db_exact", side_effect, false, 1000)
            .await
            .is_err());
        let filtered = adapter
            .fetch_rows(
                "public",
                "l8db_exact",
                Some("ratio > 1"),
                10,
                0,
                None,
                false,
                false,
                false,
            )
            .await
            .unwrap();
        assert_eq!(filtered.rows.len(), 1);
        assert!(
            filtered.rows[0]["__ctid__"]
                .as_str()
                .unwrap()
                .matches('@')
                .count()
                == 2
        );
        let last = adapter
            .execute_query("SELECT last_value::text AS v, is_called FROM l8db_exact_seq")
            .await
            .unwrap();
        assert_eq!(last.rows[0]["is_called"], "f");
        adapter
            .execute_query("DROP TABLE l8db_exact; DROP SEQUENCE l8db_exact_seq")
            .await
            .unwrap();
    }

    #[test]
    fn privileges_match_the_object_type() {
        assert!(!super::privilege_fits("schema", "SELECT"));
        assert!(super::privilege_fits("schema", "USAGE"));
        assert!(super::privilege_fits("schema", "ALL PRIVILEGES"));
        assert!(!super::privilege_fits("table", "USAGE"));
        assert!(super::privilege_fits("table", "TRIGGER"));
        assert!(!super::privilege_fits("sequence", "INSERT"));
        assert!(super::privilege_fits("sequence", "USAGE"));
    }

    fn lab_connection_string() -> String {
        std::env::var("L8DB_E2E_PG_URL")
            .unwrap_or_else(|_| "postgresql://postgres:testpw@127.0.0.1:5433/testdb".to_string())
    }

    fn lab_adapter() -> PostgresAdapter {
        PostgresAdapter::from_connection_string(&lab_connection_string(), None, create_pool_state())
            .expect("adapter")
    }

    async fn lab_is_cockroach(adapter: &PostgresAdapter) -> bool {
        adapter
            .execute_query("SELECT version() AS v")
            .await
            .ok()
            .and_then(|r| {
                r.rows
                    .first()
                    .and_then(|row| row["v"].as_str().map(|v| v.starts_with("CockroachDB")))
            })
            .unwrap_or(false)
    }

    async fn skipped_on_cockroach(adapter: &PostgresAdapter, test: &str) -> bool {
        let cockroach = lab_is_cockroach(adapter).await;
        if cockroach {
            eprintln!(
                "übersprungen auf CockroachDB: {test} prüft PostgreSQL-Verhalten; CockroachDB prüft cockroach_features_work_or_say_why_not"
            );
        }
        cockroach
    }

    #[tokio::test]
    #[ignore]
    async fn schema_copy_keeps_materialized_views_and_hides_unreadable_ones() {
        let adapter = lab_adapter();
        adapter
            .execute_query(
                "DROP SCHEMA IF EXISTS l8db_w6_src CASCADE; DROP SCHEMA IF EXISTS l8db_w6_dst CASCADE; \
                 DROP ROLE IF EXISTS l8db_w6_reader; \
                 CREATE SCHEMA l8db_w6_src; CREATE SCHEMA l8db_w6_dst; \
                 CREATE TABLE l8db_w6_src.t (id int); INSERT INTO l8db_w6_src.t VALUES (1), (2); \
                 CREATE TABLE l8db_w6_dst.t (id int); INSERT INTO l8db_w6_dst.t VALUES (7); \
                 CREATE MATERIALIZED VIEW l8db_w6_src.mv AS SELECT count(*) AS n FROM l8db_w6_src.t; \
                 CREATE ROLE l8db_w6_reader LOGIN PASSWORD 'w6'; \
                 GRANT USAGE ON SCHEMA l8db_w6_src TO l8db_w6_reader",
            )
            .await
            .unwrap();
        let listed = adapter
            .list_schema_copy_objects("l8db_w6_src", "l8db_w6_dst", "view")
            .await;
        let ddl = adapter
            .preview_schema_object_copy("l8db_w6_src", "l8db_w6_dst", "view", "mv")
            .await;
        let copied = adapter
            .execute_schema_object_copy("l8db_w6_src", "l8db_w6_dst", "view", "mv")
            .await;
        let target = adapter.execute_query("SELECT n FROM l8db_w6_dst.mv").await;
        let mut reader_url = url::Url::parse(&lab_connection_string()).unwrap();
        reader_url.set_username("l8db_w6_reader").unwrap();
        reader_url.set_password(Some("w6")).unwrap();
        let reader =
            PostgresAdapter::from_connection_string(reader_url.as_str(), None, create_pool_state())
                .unwrap();
        let hidden = reader.list_materialized_views(Some("l8db_w6_src")).await;
        let visible = adapter.list_materialized_views(Some("l8db_w6_src")).await;
        adapter
            .execute_query(
                "DROP SCHEMA l8db_w6_src CASCADE; DROP SCHEMA l8db_w6_dst CASCADE; \
                 DROP ROLE l8db_w6_reader",
            )
            .await
            .unwrap();
        let listed = listed.unwrap();
        assert!(listed
            .iter()
            .any(|e| e.name == "mv" && e.status == "missing"));
        assert!(ddl
            .unwrap()
            .starts_with("CREATE MATERIALIZED VIEW \"l8db_w6_dst\".\"mv\" AS"));
        copied.unwrap();
        assert_eq!(target.unwrap().rows[0]["n"], serde_json::json!("1"));
        assert!(hidden.unwrap().is_empty());
        assert_eq!(visible.unwrap().len(), 1);
    }

    #[tokio::test]
    #[ignore]
    async fn foreign_tables_page_without_row_ids() {
        let adapter = lab_adapter();
        adapter
            .execute_query(
                "CREATE EXTENSION IF NOT EXISTS file_fdw; \
                 DROP SERVER IF EXISTS l8db_rv2_files CASCADE; \
                 CREATE SERVER l8db_rv2_files FOREIGN DATA WRAPPER file_fdw; \
                 CREATE FOREIGN TABLE public.l8db_rv2_ft (line text) SERVER l8db_rv2_files \
                 OPTIONS (filename '/etc/hostname')",
            )
            .await
            .unwrap();
        let page = adapter
            .fetch_rows(
                "public",
                "l8db_rv2_ft",
                None,
                100,
                0,
                None,
                false,
                false,
                false,
            )
            .await;
        let columns = adapter
            .list_columns(Some("public"), Some("l8db_rv2_ft"), None)
            .await;
        adapter
            .execute_query("DROP SERVER l8db_rv2_files CASCADE")
            .await
            .unwrap();
        let page = page.unwrap();
        assert_eq!(page.columns, vec!["line"]);
        assert_eq!(page.rows.len(), 1);
        assert!(page.rows[0].get("__ctid__").is_none());
        assert_eq!(columns.unwrap().len(), 1);
        let table = adapter
            .fetch_rows("pg_catalog", "pg_am", None, 1, 0, None, false, false, false)
            .await
            .unwrap();
        assert!(table.rows[0].get("__ctid__").is_some());
    }

    #[tokio::test]
    #[ignore]
    async fn notices_are_captured_per_statement_without_the_output_toggle() {
        use crate::db::commands::{output_sink, take_output};
        use crate::db::server_output::capture;
        let url = lab_connection_string();
        let pool = create_pool_state();
        let adapter = PostgresAdapter::from_connection_string(&url, None, pool.clone()).unwrap();
        let take = || take_output(crate::db::DatabaseKind::Postgres, &url, None, pool.clone());
        take().await.unwrap();
        let mut statement_ms = Vec::new();
        let mut take_ms = Vec::new();
        for _ in 0..5 {
            let started = std::time::Instant::now();
            capture(
                output_sink(&url, None),
                adapter.execute_query(
                    "DO $$BEGIN FOR i IN 1..5000 LOOP RAISE NOTICE 'n %', i; END LOOP; END$$",
                ),
            )
            .await
            .unwrap();
            statement_ms.push(started.elapsed().as_secs_f64() * 1000.0);
            let started = std::time::Instant::now();
            let messages = take().await.unwrap();
            take_ms.push(started.elapsed().as_secs_f64() * 1000.0);
            assert_eq!(messages.len(), 2000);
            assert_eq!(messages[0].message, "n 3001");
            assert_eq!(messages[1999].message, "n 5000");
            assert_eq!(messages[1999].level, "NOTICE");
        }
        statement_ms.sort_by(f64::total_cmp);
        take_ms.sort_by(f64::total_cmp);
        eprintln!(
            "performance postgres-notice-capture: notices=5000 retained=2000 statement_median_ms={:.1} statement_max_ms={:.1} take_median_ms={:.3} take_max_ms={:.3} runs=5",
            statement_ms[2], statement_ms[4], take_ms[2], take_ms[4]
        );
        assert!(take_ms[4] < 20.0, "{take_ms:?}");

        let error = capture(
            output_sink(&url, None),
            adapter.execute_query(
                "DO $$BEGIN RAISE WARNING 'vorher'; RAISE EXCEPTION 'kaputt'; END$$",
            ),
        )
        .await
        .unwrap_err();
        assert!(error.contains("kaputt"), "{error}");
        let messages = take().await.unwrap();
        assert_eq!(messages.len(), 1, "{messages:?}");
        assert_eq!(
            (messages[0].level.as_str(), messages[0].message.as_str()),
            ("WARNING", "vorher")
        );

        adapter
            .execute_query("DO $$BEGIN RAISE NOTICE 'ohne Ziel'; END$$")
            .await
            .unwrap();
        assert!(take().await.unwrap().is_empty());

        adapter.set_server_output(true).await.unwrap();
        capture(
            output_sink(&url, None),
            adapter.execute_query("DO $$BEGIN RAISE INFO 'sitzung'; END$$"),
        )
        .await
        .unwrap();
        let messages = take().await.unwrap();
        adapter.set_server_output(false).await.unwrap();
        assert_eq!(messages.len(), 1, "{messages:?}");
        assert_eq!(
            (messages[0].level.as_str(), messages[0].message.as_str()),
            ("INFO", "sitzung")
        );

        let tx = crate::db::transaction::create_transaction_state();
        let id = tx
            .begin(crate::db::DatabaseKind::Postgres, &url, None, &pool)
            .await
            .unwrap();
        tx.execute(&id, "DO $$BEGIN RAISE NOTICE 'in tx'; END$$")
            .await
            .unwrap();
        let output = tx.server_output(&id).await.unwrap();
        assert_eq!(output.len(), 1, "{output:?}");
        assert_eq!(
            (output[0].level.as_str(), output[0].message.as_str()),
            ("NOTICE", "in tx")
        );
        assert!(take().await.unwrap().is_empty());
        tx.rollback(&id).await.unwrap();
        assert!(tx.server_output(&id).await.is_err());
    }

    #[tokio::test]
    #[ignore]
    async fn qol_cancel_isolates_server_output_and_transaction_sessions() {
        use crate::db::execution::{self, ExecutionOptions};
        let adapter = lab_adapter();
        adapter.set_server_output(true).await.unwrap();
        let before = adapter
            .execute_query("SELECT pg_backend_pid() AS pid")
            .await
            .unwrap()
            .rows[0]["pid"]
            .clone();
        let cancel = async {
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
            assert!(execution::cancel("pg-output-cancel").unwrap());
        };
        let query = execution::run(
            Some(ExecutionOptions {
                job_id: Some("pg-output-cancel".into()),
                ..Default::default()
            }),
            true,
            adapter.execute_query("SELECT pg_sleep(10)"),
        );
        let (result, _) = tokio::join!(query, cancel);
        assert!(result.unwrap_err().contains("vom Server abgebrochen"));
        let after = adapter
            .execute_query("SELECT pg_backend_pid() AS pid")
            .await
            .unwrap()
            .rows[0]["pid"]
            .clone();
        assert_ne!(before, after);
        adapter.set_server_output(false).await.unwrap();

        let manager = crate::db::transaction::create_transaction_state();
        let tx = manager
            .begin(
                crate::db::DatabaseKind::Postgres,
                &lab_connection_string(),
                None,
                &create_pool_state(),
            )
            .await
            .unwrap();
        let query = execution::run(
            Some(ExecutionOptions {
                job_id: Some("pg-tx-cancel".into()),
                ..Default::default()
            }),
            true,
            manager.execute(&tx, "SELECT pg_sleep(10)"),
        );
        let cancel = async {
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
            assert!(execution::cancel("pg-tx-cancel").unwrap());
        };
        let (result, _) = tokio::join!(query, cancel);
        assert!(result.unwrap_err().contains("vom Server abgebrochen"));
        assert!(manager
            .execute(&tx, "SELECT 1")
            .await
            .unwrap_err()
            .contains("zurückrollen"));
        assert!(manager.commit(&tx).await.is_err());
        assert!(manager.list_active_ids().await.contains(&tx));
        manager.rollback(&tx).await.unwrap();
        assert!(adapter.execute_query("SELECT 1").await.is_ok());
    }

    #[tokio::test]
    #[ignore]
    async fn qol_timeout_five_and_sixty_seconds_have_different_effects() {
        use crate::db::execution::{self, ExecutionOptions};
        let adapter = lab_adapter();
        let started = std::time::Instant::now();
        let result = execution::run(
            Some(ExecutionOptions {
                query_timeout: Some(5),
                ..Default::default()
            }),
            true,
            adapter.execute_query("SELECT pg_sleep(6)"),
        )
        .await;
        assert!(result
            .unwrap_err()
            .contains("Query-Timeout nach 5 Sekunden"));
        assert!(started.elapsed() >= std::time::Duration::from_secs(5));
        assert!(execution::run(
            Some(ExecutionOptions {
                query_timeout: Some(60),
                ..Default::default()
            }),
            true,
            adapter.execute_query("SELECT pg_sleep(6)")
        )
        .await
        .is_ok());
    }

    #[tokio::test]
    #[ignore]
    async fn qol_csv_failure_rolls_back_all_rows() {
        let adapter = lab_adapter();
        adapter.execute_query("DROP TABLE IF EXISTS public.l8db_qol_csv; CREATE TABLE public.l8db_qol_csv(id int NOT NULL, name text)").await.unwrap();
        let outcome = adapter
            .csv_import(&crate::db::CsvImportRequest {
                decimal_comma: None,
                file: None,
                conflict: None,
                schema: "public".into(),
                table: "l8db_qol_csv".into(),
                columns: vec!["id".into(), "name".into()],
                rows: vec![
                    vec![Some("1".into()), Some("a;b".into())],
                    vec![Some("invalid".into()), Some("two".into())],
                ],
            })
            .await
            .unwrap();
        assert_eq!(outcome.inserted_rows, 0);
        assert_eq!(outcome.failed_row, Some(2));
        assert!(outcome.error.unwrap().contains("vollständig zurückgerollt"));
        let result = adapter
            .execute_query("SELECT count(*) AS count FROM public.l8db_qol_csv")
            .await
            .unwrap();
        assert_eq!(result.rows[0]["count"], "0");
        adapter
            .execute_query("DROP TABLE public.l8db_qol_csv")
            .await
            .unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn qol_script_preserves_literals_and_stops_on_failure() {
        let adapter = lab_adapter();
        adapter.execute_query("DROP TABLE IF EXISTS public.l8db_qol_script; CREATE TABLE public.l8db_qol_script(v text)").await.unwrap();
        let outcome = adapter.execute_script("INSERT INTO public.l8db_qol_script VALUES ('a;b'); SELECT broken_column; INSERT INTO public.l8db_qol_script VALUES ('not-run');").await.unwrap();
        assert_eq!(outcome.len(), 2);
        assert!(outcome[0].success);
        assert!(!outcome[1].success);
        let rows = adapter
            .execute_query("SELECT v FROM public.l8db_qol_script")
            .await
            .unwrap()
            .rows;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["v"], "a;b");
        adapter
            .execute_query("DROP TABLE public.l8db_qol_script")
            .await
            .unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn streamed_query_results_preserve_rows_across_execution_paths() {
        let adapter = lab_adapter();
        let sql = "SELECT n, NULL::text AS missing, repeat('row-', 32) AS payload FROM generate_series(1, 10000) n";
        let direct = adapter.execute_query(sql).await.expect("direct query");
        assert_eq!(direct.rows.len(), 10000);
        assert_eq!(direct.columns, vec!["n", "missing", "payload"]);
        assert_eq!(direct.rows[0]["n"], "1");
        assert_eq!(direct.rows[9999]["n"], "10000");
        assert!(direct.rows[0]["missing"].is_null());
        assert_eq!(direct.rows_affected, Some(10000));

        let connection = adapter.get_conn().await.expect("connection");
        let output = super::super::server_output::pg_run_query(&connection, sql, false)
            .await
            .expect("output query");
        assert_eq!(direct.columns, output.columns);
        assert_eq!(direct.rows, output.rows);
        drop(connection);

        let transactions = super::super::transaction::create_transaction_state();
        let tx = transactions
            .begin(
                super::super::provider::DatabaseKind::Postgres,
                &lab_connection_string(),
                None,
                &create_pool_state(),
            )
            .await
            .expect("begin");
        let transactional = transactions
            .execute(&tx, sql)
            .await
            .expect("transaction query");
        assert_eq!(direct.rows, transactional.rows);
        transactions.rollback(&tx).await.expect("rollback");

        assert!(adapter
            .execute_query("SELECT * FROM l8db_missing_stream_table")
            .await
            .is_err());
        assert_eq!(
            adapter
                .execute_query("SELECT 'ok' AS status")
                .await
                .expect("query after error")
                .rows[0]["status"],
            "ok"
        );
    }

    async fn lab_execute(adapter: &PostgresAdapter, sql: &str) {
        eprintln!("e2e-exec: {sql}");
        adapter.execute_query(sql).await.expect(sql);
    }

    async fn lab_cleanup_subscription(adapter: &PostgresAdapter, sub_db: &str, sub: &str) {
        let _ = adapter
            .execute_query(
                "SELECT pg_terminate_backend(active_pid) FROM pg_replication_slots WHERE active_pid IS NOT NULL",
            )
            .await;
        let _ = adapter
            .execute_query(&format!(
                "SELECT pg_drop_replication_slot('{sub}') WHERE EXISTS (SELECT 1 FROM pg_replication_slots WHERE slot_name = '{sub}' AND NOT active)"
            ))
            .await;
        let _ = adapter
            .execute_query(&format!(
                "SELECT pg_create_logical_replication_slot('{sub}', 'pgoutput') WHERE NOT EXISTS (SELECT 1 FROM pg_replication_slots WHERE slot_name = '{sub}')"
            ))
            .await;
        if let Ok(stale) = PostgresAdapter::from_connection_string(
            &lab_connection_string(),
            Some(sub_db),
            create_pool_state(),
        ) {
            if stale.drop_subscription(sub).await.is_err() {
                let _ = stale
                    .execute_query(&format!("ALTER SUBSCRIPTION {sub} DISABLE"))
                    .await;
                let _ = stale
                    .execute_query(&format!("ALTER SUBSCRIPTION {sub} SET (slot_name = NONE)"))
                    .await;
                let _ = stale.drop_subscription(sub).await;
            }
        }
        let _ = adapter
            .execute_query(&format!(
                "SELECT pg_drop_replication_slot('{sub}') WHERE EXISTS (SELECT 1 FROM pg_replication_slots WHERE slot_name = '{sub}' AND NOT active)"
            ))
            .await;
    }

    fn lab_read_only_adapter() -> PostgresAdapter {
        let base = lab_connection_string();
        let separator = if base.contains('?') { "&" } else { "?" };
        let url = format!("{base}{separator}options=-c%20default_transaction_read_only%3Don");
        PostgresAdapter::from_connection_string(&url, None, create_pool_state()).expect("adapter")
    }

    #[tokio::test]
    #[ignore]
    async fn read_only_connection_rejects_writes() {
        let writer = lab_adapter();
        lab_execute(&writer, "DROP TABLE IF EXISTS l8db_read_only_probe").await;
        lab_execute(&writer, "CREATE TABLE l8db_read_only_probe (id int)").await;
        lab_execute(&writer, "INSERT INTO l8db_read_only_probe VALUES (1)").await;

        let reader = lab_read_only_adapter();
        assert!(reader.execute_query("SELECT 1").await.is_ok());
        assert!(reader
            .execute_query("INSERT INTO l8db_read_only_probe VALUES (2)")
            .await
            .is_err());
        assert!(reader
            .execute_query(
                "WITH w AS (INSERT INTO l8db_read_only_probe VALUES (3) RETURNING id) SELECT * FROM w"
            )
            .await
            .is_err());
        let _ = reader
            .execute_query("SET default_transaction_read_only = off")
            .await;
        assert!(reader
            .execute_query("INSERT INTO l8db_read_only_probe VALUES (4)")
            .await
            .is_err());
        assert!(reader
            .drop_table("public", "l8db_read_only_probe")
            .await
            .is_err());
        assert!(reader
            .truncate_table("public", "l8db_read_only_probe")
            .await
            .is_err());
        assert!(reader
            .update_row(
                "public",
                "l8db_read_only_probe",
                "(0,1)",
                &std::collections::HashMap::from([("id".to_string(), Some("9".to_string()))]),
            )
            .await
            .is_err());

        let rows = reader
            .execute_query("SELECT count(*) AS c FROM l8db_read_only_probe")
            .await
            .expect("count");
        assert_eq!(rows.rows.len(), 1);
        lab_execute(&writer, "DROP TABLE IF EXISTS l8db_read_only_probe").await;
    }

    #[tokio::test]
    #[ignore]
    async fn proxy_user_sees_rows_through_rls() {
        let admin = lab_adapter();
        if lab_is_cockroach(&admin).await {
            let url = format!("{}&proxy_user=root", lab_connection_string());
            let proxy = PostgresAdapter::from_connection_string(&url, None, create_pool_state())
                .unwrap()
                .test_connection()
                .await
                .unwrap_err();
            assert!(proxy.starts_with("Proxy-Benutzer nicht möglich"), "{proxy}");
            return;
        }
        for sql in [
            "DROP TABLE IF EXISTS l8db_rls_probe",
            "DROP ROLE IF EXISTS l8db_rls_viewer",
            "CREATE ROLE l8db_rls_viewer NOLOGIN",
            "CREATE TABLE l8db_rls_probe (owner text, v int)",
            "INSERT INTO l8db_rls_probe VALUES ('l8db_rls_viewer', 1), ('someone_else', 2), ('someone_else', 3)",
            "ALTER TABLE l8db_rls_probe ENABLE ROW LEVEL SECURITY",
            "CREATE POLICY own_rows ON l8db_rls_probe USING (owner = current_user)",
            "GRANT SELECT ON l8db_rls_probe TO l8db_rls_viewer",
        ] {
            lab_execute(&admin, sql).await;
        }
        let base = lab_connection_string();
        let separator = if base.contains('?') { "&" } else { "?" };
        let proxied = PostgresAdapter::from_connection_string(
            &format!("{base}{separator}proxy_user=l8db_rls_viewer"),
            None,
            create_pool_state(),
        )
        .expect("adapter");
        proxied.test_connection().await.expect("proxy connection");
        assert_eq!(
            admin
                .count_rows("public", "l8db_rls_probe", None, false)
                .await
                .unwrap(),
            3
        );
        assert_eq!(
            proxied
                .count_rows("public", "l8db_rls_probe", None, false)
                .await
                .unwrap(),
            1
        );
        let _ = proxied.execute_query("RESET ROLE").await;
        assert_eq!(
            proxied
                .count_rows("public", "l8db_rls_probe", None, false)
                .await
                .unwrap(),
            1
        );
        assert!(proxied
            .execute_query("INSERT INTO l8db_rls_probe VALUES ('l8db_rls_viewer', 4)")
            .await
            .is_err());
        let denied = PostgresAdapter::from_connection_string(
            &format!("{base}{separator}proxy_user=l8db_missing_role"),
            None,
            create_pool_state(),
        )
        .expect("adapter");
        let error = denied.test_connection().await.unwrap_err();
        assert!(error.contains("l8db_missing_role"), "{error}");
        lab_execute(&admin, "DROP TABLE IF EXISTS l8db_rls_probe").await;
        lab_execute(&admin, "DROP ROLE IF EXISTS l8db_rls_viewer").await;
    }

    #[tokio::test]
    #[ignore]
    async fn connection_test_rejects_changed_password() {
        let state = create_pool_state();
        let value = lab_connection_string();
        let valid = PostgresAdapter::from_connection_string(&value, None, state.clone()).unwrap();
        valid.list_schemas().await.expect("warm metadata pool");
        valid.test_connection().await.expect("valid credentials");
        let mut wrong = url::Url::parse(&value).unwrap();
        wrong
            .set_password(Some("l8db-intentionally-invalid-password"))
            .unwrap();
        let invalid = PostgresAdapter::from_connection_string(wrong.as_str(), None, state).unwrap();
        assert!(invalid.test_connection().await.is_err());
        assert_ne!(valid.pool_key, invalid.pool_key);
    }

    #[tokio::test]
    #[ignore]
    async fn explain_returns_json_plan() {
        let adapter = PostgresAdapter::from_connection_string(
            &lab_connection_string(),
            None,
            create_pool_state(),
        )
        .expect("adapter");
        if skipped_on_cockroach(&adapter, "explain_returns_json_plan").await {
            return;
        }
        let plan = adapter
            .explain_query("SELECT 1 AS one", false)
            .await
            .expect("explain");
        let first = plan
            .as_array()
            .and_then(|items| items.first())
            .expect("plan array");
        assert!(first.get("Plan").is_some(), "{plan}");
    }

    #[tokio::test]
    #[ignore]
    async fn explain_analyze_reports_actual_rows() {
        let adapter = PostgresAdapter::from_connection_string(
            &lab_connection_string(),
            None,
            create_pool_state(),
        )
        .expect("adapter");
        if skipped_on_cockroach(&adapter, "explain_analyze_reports_actual_rows").await {
            return;
        }
        let plan = adapter
            .explain_query("SELECT generate_series(1, 10) AS n", true)
            .await
            .expect("explain analyze");
        let node = plan
            .as_array()
            .and_then(|items| items.first())
            .and_then(|item| item.get("Plan"))
            .expect("plan node");
        assert_eq!(
            node.get("Actual Rows").and_then(|v| v.as_f64()),
            Some(10.0),
            "{node}"
        );
    }

    #[tokio::test]
    #[ignore]
    async fn matview_lifecycle() {
        use crate::db::CreateMatviewRequest;
        let adapter = lab_adapter();
        lab_execute(&adapter, "DROP MATERIALIZED VIEW IF EXISTS public.e2e_mv").await;
        adapter
            .create_materialized_view(&CreateMatviewRequest {
                schema: "public".to_string(),
                name: "e2e_mv".to_string(),
                query: "SELECT generate_series(1, 5) AS n".to_string(),
                with_data: true,
            })
            .await
            .expect("create");
        let views = adapter
            .list_materialized_views(Some("public"))
            .await
            .expect("list");
        let found = views.iter().find(|v| v.name == "e2e_mv").expect("found");
        assert!(found.is_populated);
        adapter
            .refresh_materialized_view("public", "e2e_mv", false)
            .await
            .expect("refresh");
        adapter
            .drop_materialized_view("public", "e2e_mv")
            .await
            .expect("drop");
        let views = adapter
            .list_materialized_views(Some("public"))
            .await
            .expect("list");
        assert!(views.iter().all(|v| v.name != "e2e_mv"));
    }

    #[tokio::test]
    #[ignore]
    async fn rls_lifecycle() {
        use crate::db::CreatePolicyRequest;
        let adapter = lab_adapter();
        lab_execute(&adapter, "DROP TABLE IF EXISTS public.e2e_rls").await;
        lab_execute(&adapter, "CREATE TABLE public.e2e_rls (id int, owner text)").await;
        lab_execute(&adapter, "DROP POLICY IF EXISTS e2e_pol ON public.e2e_rls").await;
        let info = adapter
            .get_table_rls("public", "e2e_rls")
            .await
            .expect("info");
        assert!(!info.rls_enabled);
        assert!(info.policies.is_empty());
        adapter
            .set_table_rls("public", "e2e_rls", true, false)
            .await
            .expect("enable");
        adapter
            .create_policy(
                "public",
                "e2e_rls",
                &CreatePolicyRequest {
                    name: "e2e_pol".to_string(),
                    command: "SELECT".to_string(),
                    roles: vec!["PUBLIC".to_string()],
                    using_expr: Some("true".to_string()),
                    check_expr: None,
                },
            )
            .await
            .expect("create policy");
        let info = adapter
            .get_table_rls("public", "e2e_rls")
            .await
            .expect("info");
        assert!(info.rls_enabled);
        assert_eq!(info.policies.len(), 1);
        assert_eq!(info.policies[0].command, "SELECT");
        assert_eq!(info.policies[0].roles, vec!["PUBLIC".to_string()]);
        adapter
            .drop_policy("public", "e2e_rls", "e2e_pol")
            .await
            .expect("drop policy");
        adapter
            .set_table_rls("public", "e2e_rls", false, false)
            .await
            .expect("disable");
        lab_execute(&adapter, "DROP TABLE public.e2e_rls").await;
    }

    #[tokio::test]
    #[ignore]
    async fn partition_detach_attach() {
        let adapter = lab_adapter();
        lab_execute(&adapter, "DROP TABLE IF EXISTS public.e2e_part").await;
        lab_execute(
            &adapter,
            "CREATE TABLE public.e2e_part (id int, created date NOT NULL) PARTITION BY RANGE (created)",
        )
        .await;
        lab_execute(
            &adapter,
            "CREATE TABLE public.e2e_part_2024 PARTITION OF public.e2e_part FOR VALUES FROM ('2024-01-01') TO ('2025-01-01')",
        )
        .await;
        let info = adapter
            .get_partition_info("public", "e2e_part")
            .await
            .expect("info");
        assert!(info.is_partitioned);
        assert_eq!(info.strategy.as_deref(), Some("RANGE"));
        assert_eq!(info.partitions.len(), 1);
        adapter
            .detach_partition("public", "e2e_part", "public", "e2e_part_2024")
            .await
            .expect("detach");
        let info = adapter
            .get_partition_info("public", "e2e_part")
            .await
            .expect("info");
        assert!(info.partitions.is_empty());
        adapter
            .attach_partition(
                "public",
                "e2e_part",
                "public",
                "e2e_part_2024",
                "FOR VALUES FROM ('2024-01-01') TO ('2025-01-01')",
            )
            .await
            .expect("attach");
        let info = adapter
            .get_partition_info("public", "e2e_part")
            .await
            .expect("info");
        assert_eq!(info.partitions.len(), 1);
        let plain = adapter
            .get_partition_info("public", "e2e_part_2024")
            .await
            .expect("plain");
        assert!(!plain.is_partitioned);
        lab_execute(&adapter, "DROP TABLE public.e2e_part_2024").await;
        lab_execute(&adapter, "DROP TABLE public.e2e_part").await;
    }

    #[tokio::test]
    #[ignore]
    async fn publication_lifecycle() {
        use crate::db::{CreatePublicationRequest, PublicationTable};
        let adapter = lab_adapter();
        if skipped_on_cockroach(&adapter, "publication_lifecycle").await {
            return;
        }
        lab_execute(&adapter, "DROP PUBLICATION IF EXISTS e2e_pub").await;
        lab_execute(&adapter, "DROP TABLE IF EXISTS public.e2e_pub_t").await;
        lab_execute(
            &adapter,
            "CREATE TABLE public.e2e_pub_t (id int primary key, v text)",
        )
        .await;
        adapter
            .create_publication(&CreatePublicationRequest {
                name: "e2e_pub".to_string(),
                for_all_tables: false,
                tables: vec![PublicationTable {
                    schema: "public".to_string(),
                    table: "e2e_pub_t".to_string(),
                }],
                publish_insert: true,
                publish_update: true,
                publish_delete: false,
                publish_truncate: false,
            })
            .await
            .expect("create");
        let pubs = adapter.list_publications().await.expect("list");
        let found = pubs.iter().find(|p| p.name == "e2e_pub").expect("found");
        assert!(!found.all_tables);
        assert!(found.insert && found.update);
        assert!(!found.delete && !found.truncate);
        assert_eq!(found.tables, vec!["public.e2e_pub_t".to_string()]);
        adapter.drop_publication("e2e_pub").await.expect("drop");
        lab_execute(&adapter, "DROP TABLE public.e2e_pub_t").await;
    }

    #[tokio::test]
    #[ignore]
    async fn subscription_crud_disabled() {
        use crate::db::{CreatePublicationRequest, CreateSubscriptionRequest, PublicationTable};
        let adapter = lab_adapter();
        if skipped_on_cockroach(&adapter, "subscription_crud_disabled").await {
            return;
        }
        lab_cleanup_subscription(&adapter, "testsub", "e2e_sub").await;
        lab_execute(&adapter, "DROP PUBLICATION IF EXISTS e2e_pub2").await;
        lab_execute(&adapter, "DROP TABLE IF EXISTS public.e2e_pub_t2").await;
        lab_execute(
            &adapter,
            "CREATE TABLE public.e2e_pub_t2 (id int primary key, v text)",
        )
        .await;
        adapter
            .create_publication(&CreatePublicationRequest {
                name: "e2e_pub2".to_string(),
                for_all_tables: false,
                tables: vec![PublicationTable {
                    schema: "public".to_string(),
                    table: "e2e_pub_t2".to_string(),
                }],
                publish_insert: true,
                publish_update: true,
                publish_delete: true,
                publish_truncate: true,
            })
            .await
            .expect("create pub");
        lab_execute(
            &adapter,
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'testsub'",
        )
        .await;
        lab_cleanup_subscription(&adapter, "testsub", "e2e_sub").await;
        lab_execute(
            &adapter,
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'testsub'",
        )
        .await;
        lab_execute(&adapter, "DROP DATABASE IF EXISTS testsub").await;
        lab_execute(&adapter, "CREATE DATABASE testsub").await;
        let (client, connection) = lab_connection_string()
            .parse::<tokio_postgres::Config>()
            .expect("lab url")
            .connect(tokio_postgres::NoTls)
            .await
            .expect("publisher conn");
        tokio::spawn(async move {
            let _ = connection.await;
        });
        let row = client
            .query_one(
                "SELECT split_part(current_setting('unix_socket_directories'), ',', 1), current_setting('port'), current_database(), current_user::text",
                &[],
            )
            .await
            .expect("publisher settings");
        let publisher = format!(
            "host={} port={} dbname={} user={} password=testpw",
            row.get::<_, String>(0),
            row.get::<_, String>(1),
            row.get::<_, String>(2),
            row.get::<_, String>(3)
        );
        let sub_adapter = PostgresAdapter::from_connection_string(
            &lab_connection_string(),
            Some("testsub"),
            create_pool_state(),
        )
        .expect("sub adapter");
        lab_execute(
            &sub_adapter,
            "CREATE TABLE public.e2e_pub_t2 (id int primary key, v text)",
        )
        .await;
        sub_adapter
            .create_subscription(&CreateSubscriptionRequest {
                name: "e2e_sub".to_string(),
                connection_string: publisher,
                publications: vec!["e2e_pub2".to_string()],
                slot_name: None,
                enabled: false,
                connect: false,
            })
            .await
            .expect("create sub");
        let subs = sub_adapter.list_subscriptions().await.expect("list");
        let found = subs.iter().find(|s| s.name == "e2e_sub").expect("found");
        assert!(!found.enabled);
        assert_eq!(found.publications, vec!["e2e_pub2".to_string()]);
        assert!(!found.connection_string.contains("testpw"));
        lab_execute(
            &adapter,
            "SELECT pg_create_logical_replication_slot('e2e_sub', 'pgoutput')",
        )
        .await;
        sub_adapter
            .drop_subscription("e2e_sub")
            .await
            .expect("drop sub");
        lab_execute(&adapter, "SELECT pg_drop_replication_slot('e2e_sub') WHERE EXISTS (SELECT 1 FROM pg_replication_slots WHERE slot_name = 'e2e_sub' AND NOT active)").await;
        lab_execute(&adapter, "DROP PUBLICATION e2e_pub2").await;
        lab_execute(&adapter, "DROP TABLE public.e2e_pub_t2").await;
        lab_execute(
            &adapter,
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'testsub'",
        )
        .await;
        lab_execute(&adapter, "DROP DATABASE testsub").await;
    }

    #[tokio::test]
    #[ignore]
    async fn live_metrics_reports_monotonic_counters() {
        let adapter = lab_adapter();
        if skipped_on_cockroach(&adapter, "live_metrics_reports_monotonic_counters").await {
            return;
        }
        let first = adapter.live_metrics(true).await.expect("metrics");
        assert!(first.connections >= 1);
        assert!(first.max_connections.unwrap_or(0) >= first.connections);
        assert!(first.database_size_bytes.unwrap_or(0) > 0);
        assert!(!first.server_version.is_empty());
        assert!(first.default_isolation.is_some());
        lab_execute(&adapter, "SELECT 1").await;
        let started = std::time::Instant::now();
        let second = adapter.live_metrics(false).await.expect("metrics");
        assert!(started.elapsed() < std::time::Duration::from_secs(2));
        assert!(second.database_size_bytes.is_none());
        assert!(second.table_io.is_empty());
        assert!(second.commits >= first.commits);
        assert!(second.blocks_hit >= first.blocks_hit);
        let sessions = adapter.list_sessions().await.expect("sessions");
        let own = sessions.iter().find(|s| s.is_self).expect("own session");
        assert!(own.backend_start.is_some());
        assert_eq!(own.backend_type.as_deref(), Some("client backend"));
    }

    #[tokio::test]
    #[ignore = "requires L8DB_E2E_CRDB_URL (CockroachDB)"]
    async fn cockroach_features_work_or_say_why_not() {
        use crate::db::{CreatePublicationRequest, CsvConflict, CsvImportRequest};
        let Ok(url) = std::env::var("L8DB_E2E_CRDB_URL") else {
            eprintln!("übersprungen: L8DB_E2E_CRDB_URL fehlt");
            return;
        };
        let adapter =
            PostgresAdapter::from_connection_string(&url, None, create_pool_state()).unwrap();
        lab_execute(
            &adapter,
            "DROP TABLE IF EXISTS l8db_crdb_probe; \
             CREATE TABLE l8db_crdb_probe (id INT8 PRIMARY KEY, name STRING); \
             DROP TABLE IF EXISTS l8db_crdb_nopk; CREATE TABLE l8db_crdb_nopk (v INT8); \
             INSERT INTO l8db_crdb_nopk VALUES (1), (2)",
        )
        .await;

        let page = adapter
            .fetch_rows(
                "public",
                "l8db_crdb_nopk",
                None,
                10,
                0,
                None,
                false,
                false,
                false,
            )
            .await
            .unwrap();
        assert_eq!(page.columns, ["v"]);
        assert_eq!(page.rows.len(), 2);
        let detailed = adapter
            .list_table_columns_detailed("public", "l8db_crdb_nopk")
            .await
            .unwrap();
        assert_eq!(detailed.len(), 1);
        assert!(!adapter
            .list_schemas()
            .await
            .unwrap()
            .contains(&"crdb_internal".to_string()));

        let (config, ssl) = crate::db::connection::parse_connection(&url, None).unwrap();
        let client = crate::db::execution::connect_postgres(&config, &ssl)
            .await
            .unwrap();
        super::begin_guarded(&client, "BEGIN", &[super::TRANSACTION_IDLE_GUARD])
            .await
            .unwrap();
        client
            .batch_execute(
                "CREATE TABLE l8db_crdb_ddl (id INT8); INSERT INTO l8db_crdb_ddl VALUES (1)",
            )
            .await
            .unwrap();
        client.batch_execute("ROLLBACK").await.unwrap();
        let kept: bool = client
            .query_one("SELECT to_regclass('l8db_crdb_ddl') IS NOT NULL", &[])
            .await
            .unwrap()
            .get(0);
        assert!(!kept, "DDL im Skript muss mit zurückgerollt werden");

        let request = |rows: Vec<(i64, &str)>, updates: Option<Vec<String>>| CsvImportRequest {
            decimal_comma: None,
            file: None,
            schema: "public".into(),
            table: "l8db_crdb_probe".into(),
            columns: vec!["id".into(), "name".into()],
            rows: rows
                .into_iter()
                .map(|(id, name)| vec![Some(id.to_string()), Some(name.into())])
                .collect(),
            conflict: updates.map(|update_columns| CsvConflict {
                constraint: "l8db_crdb_probe_pkey".into(),
                update_columns,
            }),
        };
        let first = adapter
            .csv_import(&request(vec![(1, "a"), (2, "b")], None))
            .await
            .unwrap();
        assert_eq!((first.inserted_rows, first.error), (2, None));
        let skip = adapter
            .csv_import(&request(vec![(2, "x"), (3, "c")], Some(vec![])))
            .await
            .unwrap();
        assert_eq!((skip.inserted_rows, skip.skipped_rows), (1, 1));
        let upsert = adapter
            .csv_import(&request(
                vec![(3, "z"), (4, "d")],
                Some(vec!["name".into()]),
            ))
            .await
            .unwrap();
        assert_eq!((upsert.inserted_rows, upsert.updated_rows), (1, 1));

        let sessions = adapter.list_sessions().await.unwrap();
        assert!(sessions.iter().any(|s| s.is_self), "{sessions:?}");
        adapter.list_locks().await.unwrap();
        let sleeper = crate::db::execution::connect_postgres(&config, &ssl)
            .await
            .unwrap();
        let pid: i32 = sleeper
            .query_one("SELECT pg_backend_pid()::int4", &[])
            .await
            .unwrap()
            .get(0);
        let sleep = tokio::spawn(async move { sleeper.query("SELECT pg_sleep(30)", &[]).await });
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        assert!(adapter.cancel_session(pid).await.unwrap());
        assert!(sleep.await.unwrap().is_err());
        adapter.terminate_session(pid).await.unwrap();

        let metrics = adapter.live_metrics(true).await.unwrap();
        assert!(metrics.server_version.starts_with("CockroachDB"));
        assert!(metrics.connections >= 1 && metrics.max_connections.is_none());
        assert!(metrics.database_size_bytes.is_some_and(|size| size > 0));
        assert!(adapter.get_database_overview().await.unwrap().size_bytes > 0);

        let plan = adapter
            .explain_query("SELECT * FROM l8db_crdb_probe WHERE id = 1", false)
            .await
            .unwrap();
        assert!(plan
            .as_str()
            .is_some_and(|text| text.contains("l8db_crdb_probe")));
        let analyzed = adapter
            .explain_query("SELECT generate_series(1, 10)", true)
            .await
            .unwrap();
        assert!(analyzed
            .as_str()
            .is_some_and(|text| text.contains("actual row count: 10")));

        let publication = adapter
            .create_publication(&CreatePublicationRequest {
                name: "l8db_crdb_pub".into(),
                for_all_tables: true,
                tables: vec![],
                publish_insert: true,
                publish_update: true,
                publish_delete: true,
                publish_truncate: true,
            })
            .await
            .unwrap_err();
        assert!(publication.starts_with("CockroachDB:"), "{publication}");
        let proxy = adapter.list_proxy_users().await.unwrap_err();
        assert!(proxy.starts_with("CockroachDB:"), "{proxy}");

        adapter
            .execute_pooled_query("SELECT set_config('search_path', 'pg_catalog', false)")
            .await
            .unwrap();
        let path = adapter
            .execute_pooled_query("SELECT current_setting('search_path') AS path")
            .await
            .unwrap();
        assert_ne!(path.rows[0]["path"], "pg_catalog");

        lab_execute(
            &adapter,
            "DROP TABLE l8db_crdb_probe; DROP TABLE l8db_crdb_nopk",
        )
        .await;
    }

    #[tokio::test]
    #[ignore]
    async fn sessions_and_locks() {
        let adapter = lab_adapter();
        if skipped_on_cockroach(&adapter, "sessions_and_locks").await {
            return;
        }
        let sessions = adapter.list_sessions().await.expect("sessions");
        assert!(sessions.iter().any(|s| s.is_self));
        assert!(adapter.cancel_session(-1).await.is_err());
        assert!(adapter.terminate_session(-1).await.is_err());
        let (client, connection) = lab_connection_string()
            .parse::<tokio_postgres::Config>()
            .expect("lab url")
            .connect(tokio_postgres::NoTls)
            .await
            .expect("spawn conn");
        tokio::spawn(async move {
            let _ = connection.await;
        });
        let pid: i32 = client
            .query_one("SELECT pg_backend_pid()", &[])
            .await
            .expect("pid")
            .get(0);
        let sleep =
            tokio::spawn(async move { client.query("SELECT pg_sleep(60)", &[]).await.map(|_| ()) });
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert!(adapter.cancel_session(pid).await.expect("cancel sleep"));
        let outcome = sleep.await.expect("join");
        assert!(outcome.is_err(), "sleep should have been cancelled");
        let locks = adapter.list_locks().await.expect("locks");
        assert!(!locks.is_empty());
    }

    #[tokio::test]
    #[ignore]
    async fn terminate_idle_backend() {
        if skipped_on_cockroach(&lab_adapter(), "terminate_idle_backend").await {
            return;
        }
        let (client, connection) = lab_connection_string()
            .parse::<tokio_postgres::Config>()
            .expect("lab url")
            .connect(tokio_postgres::NoTls)
            .await
            .expect("spawn conn");
        tokio::spawn(async move {
            let _ = connection.await;
        });
        let pid: i32 = client
            .query_one("SELECT pg_backend_pid()", &[])
            .await
            .expect("pid")
            .get(0);
        let adapter = lab_adapter();
        assert!(adapter.terminate_session(pid).await.expect("terminate"));
        assert!(
            adapter.terminate_session(pid).await.is_err()
                || adapter.terminate_session(pid).await.expect("retry") == false
        );
    }

    #[tokio::test]
    #[ignore]
    async fn enum_and_schema_lifecycle() {
        let adapter = lab_adapter();
        lab_execute(&adapter, "DROP TYPE IF EXISTS public.e2e_mood").await;
        lab_execute(&adapter, "DROP SCHEMA IF EXISTS e2e_schema CASCADE").await;
        lab_execute(
            &adapter,
            "CREATE TYPE public.e2e_mood AS ENUM ('gut', 'ok', 'schlecht')",
        )
        .await;
        let enums = adapter.list_enums(Some("public")).await.expect("enums");
        let found = enums.iter().find(|e| e.name == "e2e_mood").expect("found");
        assert_eq!(
            found.values,
            vec!["gut".to_string(), "ok".to_string(), "schlecht".to_string()]
        );
        adapter
            .create_schema("e2e_schema")
            .await
            .expect("create schema");
        let overview = adapter.get_database_overview().await.expect("overview");
        assert!(overview.size_bytes > 0);
        assert!(overview.schemas.iter().any(|s| s.schema == "e2e_schema"));
        assert!(adapter.drop_schema("public", false).await.is_err());
        lab_execute(&adapter, "DROP TYPE public.e2e_mood").await;
        adapter
            .drop_schema("e2e_schema", false)
            .await
            .expect("drop schema");
    }

    #[tokio::test]
    #[ignore]
    async fn multi_statement_batches_return_the_first_result_set() {
        let adapter = lab_adapter();
        for server_output in [false, true] {
            adapter.set_server_output(server_output).await.unwrap();
            let wide_first = adapter
                .execute_query("SELECT 1 AS a, 2 AS b; SELECT 3 AS c")
                .await
                .expect("wide first");
            assert_eq!(wide_first.columns, vec!["a", "b"]);
            assert_eq!(
                wide_first.rows,
                vec![serde_json::json!({"a": "1", "b": "2"})]
            );
            let narrow_first = adapter
                .execute_query("SELECT 1 AS a; SELECT 2 AS b, 3 AS c")
                .await
                .expect("narrow first");
            assert_eq!(narrow_first.columns, vec!["a"]);
            assert_eq!(narrow_first.rows, vec![serde_json::json!({"a": "1"})]);
            let empty_first = adapter
                .execute_query("SELECT 1 AS a WHERE false; SELECT 2 AS b")
                .await
                .expect("empty first");
            assert_eq!(empty_first.columns, vec!["a"]);
            assert!(empty_first.rows.is_empty());
            let after_utility = adapter
                .execute_query("SET search_path = public; SELECT 1 AS x, NULL AS x")
                .await
                .expect("after utility");
            assert_eq!(after_utility.columns, vec!["x", "x1"]);
            assert_eq!(
                after_utility.rows,
                vec![serde_json::json!({"x": "1", "x1": null})]
            );
        }
        adapter.set_server_output(false).await.unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn read_only_connection_rejects_batches_that_end_the_transaction() {
        let writer = lab_adapter();
        lab_execute(
            &writer,
            "DROP TABLE IF EXISTS l8db_read_only_batch; CREATE TABLE l8db_read_only_batch (id int); INSERT INTO l8db_read_only_batch VALUES (1)",
        )
        .await;
        let reader = lab_read_only_adapter();
        for server_output in [false, true] {
            reader.set_server_output(server_output).await.unwrap();
            for sql in [
                "SET default_transaction_read_only = off; COMMIT; INSERT INTO l8db_read_only_batch VALUES (2)",
                "COMMIT; BEGIN READ WRITE; DELETE FROM l8db_read_only_batch; COMMIT",
                "ROLLBACK; BEGIN READ WRITE; INSERT INTO l8db_read_only_batch VALUES (3); END",
                "SELECT 1 AS a$x$; ABORT; BEGIN READ WRITE; INSERT INTO l8db_read_only_batch VALUES (4); COMMIT; SELECT 1 AS b$x$",
                "SELECT ARRAY[1]; COMMIT; BEGIN READ WRITE; INSERT INTO l8db_read_only_batch VALUES (5); COMMIT; SELECT ARRAY[2]",
            ] {
                assert!(reader.execute_query(sql).await.is_err(), "{sql}");
                assert!(reader
                    .execute_query("INSERT INTO l8db_read_only_batch VALUES (9)")
                    .await
                    .is_err());
                let count = writer
                    .execute_query("SELECT count(*) AS c FROM l8db_read_only_batch")
                    .await
                    .expect("count");
                assert_eq!(count.rows[0]["c"], "1", "{sql}");
            }
            assert_eq!(
                reader
                    .execute_query("SELECT 'COMMIT; ROLLBACK' AS s; SELECT 2")
                    .await
                    .expect("literal")
                    .rows[0]["s"],
                "COMMIT; ROLLBACK"
            );
        }
        reader.set_server_output(false).await.unwrap();
        lab_execute(&writer, "DROP TABLE IF EXISTS l8db_read_only_batch").await;
    }

    #[tokio::test]
    #[ignore]
    async fn pooled_dashboard_queries_reuse_a_clean_connection() {
        use crate::db::execution::{self, ExecutionOptions};
        let adapter = lab_adapter();
        lab_execute(
            &adapter,
            "DROP TABLE IF EXISTS l8db_pooled; CREATE TABLE l8db_pooled (id int)",
        )
        .await;
        let first = adapter
            .execute_pooled_query("SELECT pg_backend_pid() AS pid")
            .await
            .unwrap();
        assert_eq!(first.rows_affected, Some(1));
        adapter
            .execute_pooled_query("SELECT set_config('search_path', 'pg_catalog', false)")
            .await
            .unwrap();
        assert!(adapter
            .execute_pooled_query("SELECT * FROM l8db_missing_table")
            .await
            .is_err());
        let reused = adapter
            .execute_pooled_query(
                "SELECT pg_backend_pid() AS pid, current_setting('search_path') AS path",
            )
            .await
            .unwrap();
        assert_eq!(reused.rows[0]["pid"], first.rows[0]["pid"]);
        assert_ne!(reused.rows[0]["path"], "pg_catalog");
        let cancel = async {
            tokio::time::sleep(std::time::Duration::from_millis(150)).await;
            assert!(execution::cancel("pg-pooled-cancel").unwrap());
        };
        let query = execution::run(
            Some(ExecutionOptions {
                job_id: Some("pg-pooled-cancel".into()),
                ..Default::default()
            }),
            true,
            adapter.execute_pooled_query("SELECT pg_sleep(10)"),
        );
        let (result, _) = tokio::join!(query, cancel);
        assert!(result.unwrap_err().contains("vom Server abgebrochen"));
        let after = adapter
            .execute_pooled_query("SELECT pg_backend_pid() AS pid")
            .await
            .unwrap();
        assert_ne!(after.rows[0]["pid"], first.rows[0]["pid"]);
        let written = adapter
            .execute_pooled_query(
                "WITH w AS (INSERT INTO l8db_pooled VALUES (1) RETURNING id) SELECT id FROM w",
            )
            .await
            .unwrap();
        assert_eq!(written.rows[0]["id"], "1");
        assert!(lab_read_only_adapter()
            .execute_pooled_query(
                "WITH w AS (INSERT INTO l8db_pooled VALUES (2) RETURNING id) SELECT id FROM w",
            )
            .await
            .is_err());
        let count = adapter
            .execute_pooled_query("SELECT count(*) AS c FROM l8db_pooled")
            .await
            .unwrap();
        assert_eq!(count.rows[0]["c"], "1");
        lab_execute(&adapter, "DROP TABLE l8db_pooled").await;
    }

    #[tokio::test]
    #[ignore]
    async fn schema_copy_preserves_types_constraints_and_indexes() {
        let adapter = lab_adapter();
        lab_execute(
            &adapter,
            "DROP SCHEMA IF EXISTS l8db_copy_src CASCADE; DROP SCHEMA IF EXISTS l8db_copy_dst CASCADE; \
             CREATE SCHEMA l8db_copy_src; CREATE SCHEMA l8db_copy_dst; \
             CREATE TYPE l8db_copy_src.mood AS ENUM ('ok', 'bad'); CREATE TYPE l8db_copy_dst.mood AS ENUM ('ok', 'bad'); \
             CREATE TABLE l8db_copy_src.parent (id serial PRIMARY KEY, code varchar(12) NOT NULL UNIQUE, amount numeric(10,2) CHECK (amount >= 0)); \
             CREATE TABLE l8db_copy_src.child (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, \
               parent_id int REFERENCES l8db_copy_src.parent(id) ON DELETE CASCADE, name varchar(50) NOT NULL DEFAULT 'x', \
               tags text[] DEFAULT '{}', grid int[][], mood l8db_copy_src.mood, created timestamptz(3) DEFAULT now(), \
               bits bit varying(8), UNIQUE (parent_id, name)); \
             CREATE INDEX child_name_idx ON l8db_copy_src.child (lower(name)) WHERE parent_id IS NOT NULL",
        )
        .await;
        for table in ["parent", "child"] {
            adapter
                .execute_schema_object_copy("l8db_copy_src", "l8db_copy_dst", "table", table)
                .await
                .unwrap_or_else(|err| panic!("{table}: {err}"));
        }
        let normalize = |ddl: &str| {
            ddl.replace("\"l8db_copy_dst\".", "l8db_copy_dst.")
                .replace(
                    "CREATE TABLE \"l8db_copy_src\".",
                    "CREATE TABLE l8db_copy_dst.",
                )
                .replace("l8db_copy_src.", "l8db_copy_dst.")
        };
        for table in ["parent", "child"] {
            let source = adapter.get_table_ddl("l8db_copy_src", table).await.unwrap();
            let target = adapter.get_table_ddl("l8db_copy_dst", table).await.unwrap();
            assert_eq!(normalize(&source), normalize(&target), "{table}");
        }
        let entries = adapter
            .list_schema_copy_objects("l8db_copy_src", "l8db_copy_dst", "table")
            .await
            .unwrap();
        assert!(
            entries.iter().all(|entry| entry.status == "identical"),
            "{entries:?}"
        );
        let fk = adapter
            .execute_query(
                "SELECT confrelid::regclass::text AS target FROM pg_constraint WHERE conrelid = 'l8db_copy_dst.child'::regclass AND contype = 'f'",
            )
            .await
            .unwrap();
        assert_eq!(fk.rows[0]["target"], "l8db_copy_dst.parent");
        lab_execute(
            &adapter,
            "INSERT INTO l8db_copy_dst.parent (code, amount) VALUES ('a', 1); INSERT INTO l8db_copy_dst.child (parent_id, name, mood) VALUES (1, 'n', 'ok')",
        )
        .await;
        assert!(adapter
            .execute_query("INSERT INTO l8db_copy_dst.parent (code, amount) VALUES ('b', -1)")
            .await
            .is_err());
        lab_execute(
            &adapter,
            "DROP SCHEMA l8db_copy_src CASCADE; DROP SCHEMA l8db_copy_dst CASCADE",
        )
        .await;
    }

    #[tokio::test]
    #[ignore]
    async fn schema_copy_from_search_path_schema_targets_the_copy() {
        let adapter = lab_adapter();
        lab_execute(
            &adapter,
            "DROP TABLE IF EXISTS public.l8db_cpx_child, public.l8db_cpx_parent CASCADE; \
             DROP TYPE IF EXISTS public.l8db_cpx_mood; DROP SCHEMA IF EXISTS l8db_cpx_dst CASCADE; \
             CREATE SCHEMA l8db_cpx_dst; CREATE TYPE public.l8db_cpx_mood AS ENUM ('ok', 'bad'); \
             CREATE TYPE l8db_cpx_dst.l8db_cpx_mood AS ENUM ('ok', 'bad'); \
             CREATE TABLE public.l8db_cpx_parent (id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY, \
               url text CHECK (url LIKE 'https://public.example.com/%')); \
             CREATE TABLE public.l8db_cpx_child (id bigserial PRIMARY KEY, \
               parent_id int REFERENCES public.l8db_cpx_parent(id), m l8db_cpx_mood, price numeric, \
               tax numeric GENERATED ALWAYS AS (price * 0.19) STORED, \
               half numeric GENERATED ALWAYS AS (price / 2) VIRTUAL); \
             INSERT INTO public.l8db_cpx_parent (url) SELECT 'https://public.example.com/' || g FROM generate_series(1, 5) g; \
             INSERT INTO public.l8db_cpx_child (parent_id, m, price) SELECT g, 'ok', g * 10 FROM generate_series(1, 5) g",
        )
        .await;
        for table in ["l8db_cpx_child", "l8db_cpx_parent"] {
            adapter
                .execute_schema_object_copy("public", "l8db_cpx_dst", "table", table)
                .await
                .unwrap_or_else(|err| panic!("{table}: {err}"));
        }
        let probe = adapter
            .execute_query(
                "SELECT (SELECT confrelid::regclass::text FROM pg_constraint \
                   WHERE conrelid = 'l8db_cpx_dst.l8db_cpx_child'::regclass AND contype = 'f') AS fk, \
                 (SELECT format_type(atttypid, atttypmod) FROM pg_attribute \
                   WHERE attrelid = 'l8db_cpx_dst.l8db_cpx_child'::regclass AND attname = 'm') AS mood, \
                 (SELECT pg_get_constraintdef(oid) FROM pg_constraint \
                   WHERE conrelid = 'l8db_cpx_dst.l8db_cpx_parent'::regclass AND contype = 'c') AS chk",
            )
            .await
            .unwrap();
        assert_eq!(probe.rows[0]["fk"], "l8db_cpx_dst.l8db_cpx_parent");
        assert_eq!(probe.rows[0]["mood"], "l8db_cpx_dst.l8db_cpx_mood");
        assert!(probe.rows[0]["chk"]
            .as_str()
            .unwrap()
            .contains("'https://public.example.com/%'"));
        assert_eq!(
            adapter
                .copy_schema_table_data("public", "l8db_cpx_dst", "l8db_cpx_parent", 2)
                .await
                .expect("parent data"),
            crate::db::SchemaDataCopy {
                rows: 2,
                unvalidated: vec![]
            }
        );
        assert_eq!(
            adapter
                .copy_schema_table_data("public", "l8db_cpx_dst", "l8db_cpx_child", 5)
                .await
                .expect("child data"),
            crate::db::SchemaDataCopy {
                rows: 5,
                unvalidated: vec!["l8db_cpx_child_parent_id_fkey".to_string()]
            }
        );
        let copied = adapter
            .execute_query(
                "SELECT (SELECT tax::text FROM l8db_cpx_dst.l8db_cpx_child WHERE id = 2) AS tax, \
                 (SELECT count(*)::text FROM pg_constraint WHERE conrelid = 'l8db_cpx_dst.l8db_cpx_child'::regclass AND contype = 'f') AS fks, \
                 (SELECT attgenerated::text FROM pg_attribute WHERE attrelid = 'l8db_cpx_dst.l8db_cpx_child'::regclass AND attname = 'half') AS half_kind, \
                 (SELECT half::text FROM l8db_cpx_dst.l8db_cpx_child WHERE id = 2) AS half",
            )
            .await
            .unwrap();
        assert_eq!(copied.rows[0]["tax"], "3.80");
        assert_eq!(copied.rows[0]["fks"], "1");
        assert_eq!(copied.rows[0]["half_kind"], "v");
        assert_eq!(copied.rows[0]["half"], "10.0000000000000000");
        let next = adapter
            .execute_query(
                "INSERT INTO l8db_cpx_dst.l8db_cpx_parent (url) VALUES ('https://public.example.com/x') RETURNING id",
            )
            .await
            .unwrap();
        assert_eq!(next.rows[0]["id"], "3");
        assert!(adapter
            .execute_query(
                "INSERT INTO l8db_cpx_dst.l8db_cpx_child (parent_id, price) VALUES (99, 1)"
            )
            .await
            .is_err());
        lab_execute(
            &adapter,
            "DROP TABLE public.l8db_cpx_child, public.l8db_cpx_parent; DROP TYPE public.l8db_cpx_mood; \
             DROP SCHEMA l8db_cpx_dst CASCADE",
        )
        .await;
    }

    #[tokio::test]
    #[ignore]
    async fn read_only_connection_rejects_switching_to_read_write() {
        let writer = lab_adapter();
        lab_execute(
            &writer,
            "DROP SEQUENCE IF EXISTS l8db_ro_switch_seq; DROP TABLE IF EXISTS l8db_ro_switch; \
             CREATE SEQUENCE l8db_ro_switch_seq; CREATE TABLE l8db_ro_switch (id int)",
        )
        .await;
        let reader = lab_read_only_adapter();
        for server_output in [false, true] {
            reader.set_server_output(server_output).await.unwrap();
            for sql in [
                "SET TRANSACTION READ WRITE; SELECT setval('l8db_ro_switch_seq', 4242); INSERT INTO l8db_ro_switch VALUES (1)",
                "SET transaction_read_only = off; SELECT setval('l8db_ro_switch_seq', 777)",
                "SET LOCAL transaction_read_only = off; INSERT INTO l8db_ro_switch VALUES (2)",
            ] {
                assert!(reader.execute_query(sql).await.is_err(), "{sql}");
                let state = writer
                    .execute_query(
                        "SELECT last_value::text AS v, (SELECT count(*) FROM l8db_ro_switch)::text AS n FROM l8db_ro_switch_seq",
                    )
                    .await
                    .unwrap();
                assert_eq!(state.rows[0]["v"], "1", "{sql}");
                assert_eq!(state.rows[0]["n"], "0", "{sql}");
            }
        }
        reader.set_server_output(false).await.unwrap();
        lab_execute(
            &writer,
            "DROP SEQUENCE l8db_ro_switch_seq; DROP TABLE l8db_ro_switch",
        )
        .await;
    }

    #[tokio::test]
    #[ignore]
    async fn bound_query_keeps_duplicate_column_names_apart() {
        let adapter = lab_adapter();
        let result = adapter
            .execute_query_with_params(
                "SELECT $1::int + 1, $1::int + 2, $1::int AS x, 'y' AS x",
                &[Some("2".to_string())],
            )
            .await
            .unwrap();
        assert_eq!(result.columns, ["?column?", "?column?1", "x", "x1"]);
        assert_eq!(result.rows.len(), 1);
        let row = &result.rows[0];
        assert_eq!(row["?column?"], serde_json::json!(3));
        assert_eq!(row["?column?1"], serde_json::json!(4));
        assert_eq!(row["x"], serde_json::json!(2));
        assert_eq!(row["x1"], serde_json::json!("y"));
        let empty = adapter
            .execute_query_with_params(
                "SELECT $1::int AS a, 2 AS a WHERE false",
                &[Some("1".into())],
            )
            .await
            .unwrap();
        assert_eq!(empty.columns, ["a", "a1"]);
        assert!(empty.rows.is_empty());
    }

    #[tokio::test]
    #[ignore]
    async fn zero_row_select_reports_its_columns() {
        let adapter = lab_adapter();
        let result = adapter
            .execute_query("SELECT 1 AS a, 2 AS b WHERE false")
            .await
            .unwrap();
        assert_eq!(result.columns, ["a", "b"]);
        assert!(result.rows.is_empty());
    }

    #[tokio::test]
    #[ignore]
    async fn materialized_view_rows_report_columns_and_honor_sorting() {
        let adapter = lab_adapter();
        lab_execute(
            &adapter,
            "DROP MATERIALIZED VIEW IF EXISTS l8db_mv_sort; DROP MATERIALIZED VIEW IF EXISTS l8db_mv_empty; \
             CREATE MATERIALIZED VIEW l8db_mv_sort AS SELECT * FROM (VALUES (1, 'b'), (2, 'a'), (3, 'c')) v(id, name); \
             CREATE MATERIALIZED VIEW l8db_mv_empty AS SELECT 1 AS id, 'x'::text AS name WHERE false",
        )
        .await;
        let sorted = adapter
            .fetch_rows(
                "public",
                "l8db_mv_sort",
                None,
                10,
                0,
                Some("name"),
                true,
                true,
                false,
            )
            .await
            .unwrap();
        assert_eq!(sorted.columns, ["id", "name"]);
        let names: Vec<_> = sorted.rows.iter().map(|r| r["name"].clone()).collect();
        assert_eq!(
            names,
            [
                serde_json::json!("c"),
                serde_json::json!("b"),
                serde_json::json!("a")
            ]
        );
        let empty = adapter
            .fetch_rows(
                "public",
                "l8db_mv_empty",
                None,
                10,
                0,
                None,
                false,
                true,
                false,
            )
            .await
            .unwrap();
        assert_eq!(empty.columns, ["id", "name"]);
        lab_execute(
            &adapter,
            "DROP MATERIALIZED VIEW l8db_mv_sort; DROP MATERIALIZED VIEW l8db_mv_empty",
        )
        .await;
    }

    #[tokio::test]
    #[ignore]
    async fn detailed_columns_report_precise_postgres_types() {
        let adapter = lab_adapter();
        lab_execute(
            &adapter,
            "DROP TABLE IF EXISTS l8db_types; DROP TYPE IF EXISTS l8db_mood; DROP DOMAIN IF EXISTS l8db_posint; \
             CREATE TYPE l8db_mood AS ENUM ('ok', 'sad'); \
             CREATE DOMAIN l8db_posint AS integer CHECK (VALUE > 0); \
             CREATE TABLE l8db_types (id serial PRIMARY KEY, amount numeric(12,3), tags text[], \
               codes varchar(20)[], mood l8db_mood, name varchar(40), flag char(2), bits bit(3), \
               at timestamp(3) with time zone, n l8db_posint, plain numeric, t text)",
        )
        .await;
        let columns = adapter
            .list_table_columns_detailed("public", "l8db_types")
            .await
            .unwrap();
        let types: Vec<(String, String, Option<i32>)> = columns
            .into_iter()
            .map(|c| (c.name, c.data_type, c.character_maximum_length))
            .collect();
        let id_type = if lab_is_cockroach(&adapter).await {
            "bigint"
        } else {
            "integer"
        };
        let expected = [
            ("id", id_type, None),
            ("amount", "numeric(12,3)", None),
            ("tags", "text[]", None),
            ("codes", "character varying(20)[]", None),
            ("mood", "l8db_mood", None),
            ("name", "character varying", Some(40)),
            ("flag", "character", Some(2)),
            ("bits", "bit", Some(3)),
            ("at", "timestamp(3) with time zone", None),
            ("n", "l8db_posint", None),
            ("plain", "numeric", None),
            ("t", "text", None),
        ];
        let expected: Vec<(String, String, Option<i32>)> = expected
            .iter()
            .map(|(n, t, l)| (n.to_string(), t.to_string(), *l))
            .collect();
        assert_eq!(types, expected);
        lab_execute(
            &adapter,
            "DROP TABLE l8db_types; DROP TYPE l8db_mood; DROP DOMAIN l8db_posint",
        )
        .await;
    }

    #[tokio::test]
    #[ignore]
    async fn subscription_connection_string_keeps_quotes_and_backslashes() {
        use crate::db::CreateSubscriptionRequest;
        let adapter = lab_adapter();
        let _ = adapter
            .execute_query("DROP SUBSCRIPTION IF EXISTS l8db_quote_sub")
            .await;
        let conninfo = r"host=127.0.0.1 dbname=testdb user=postgres password='it\'s a \\ pw'";
        adapter
            .create_subscription(&CreateSubscriptionRequest {
                name: "l8db_quote_sub".to_string(),
                connection_string: conninfo.to_string(),
                publications: vec!["l8db_none".to_string()],
                slot_name: None,
                enabled: false,
                connect: false,
            })
            .await
            .unwrap();
        let stored = adapter
            .execute_query(
                "SELECT subconninfo FROM pg_subscription WHERE subname = 'l8db_quote_sub'",
            )
            .await
            .unwrap();
        assert_eq!(stored.rows[0]["subconninfo"], serde_json::json!(conninfo));
        lab_execute(&adapter, "ALTER SUBSCRIPTION l8db_quote_sub SET (slot_name = NONE); DROP SUBSCRIPTION l8db_quote_sub").await;
    }
}
