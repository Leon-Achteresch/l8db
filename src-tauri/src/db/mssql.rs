use std::collections::HashMap;
use std::future::Future;
use std::ops::{Deref, DerefMut};
use std::panic::AssertUnwindSafe;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use chrono::Timelike;
use futures_util::{FutureExt, TryStreamExt};
use tiberius::{AuthMethod, Client, ColumnData, Config, EncryptionLevel, FromSql, QueryItem, Row};
use tokio::net::TcpStream;
use tokio_util::compat::{Compat, TokioAsyncWriteCompatExt};

use super::pool::PoolState;
use super::server_output::ServerMessage;
use super::{
    attach_row_keys, create_table_ddl, rows_to_objects, timed, unsupported, where_clause,
    AddColumnRequest, AlterColumnRequest, ColumnInfo, ConstraintInfo, CreateTableRequest,
    DatabaseAdapter, DatabaseOverview, DetailedColumnInfo, ForeignKeyInfo, FunctionInfo, IndexInfo,
    ProxyUserInfo, QueryResult, SchemaSize, SequenceInfo, SessionInfo, SslMode, TableData,
    TableInfo, TriggerInfo, TxSession,
};

mod indexes;

type MsClient = Client<Compat<TcpStream>>;
type IdleClients = Mutex<Vec<(MsClient, Instant)>>;
type SessionClients = Mutex<HashMap<String, (MsClient, Instant)>>;

const IDLE_MAX: usize = 8;
const IDLE_TTL: Duration = Duration::from_secs(300);
const SESSION_TTL: Duration = Duration::from_secs(60);
const SESSION_MAX: usize = 8;

pub struct MssqlAdapter {
    config: Config,
    browse: bool,
    pinned_instance: Option<String>,
    proxy_user: Option<String>,
    pool_state: PoolState,
    key: String,
}

struct PooledClient {
    client: Option<MsClient>,
    idle: Arc<IdleClients>,
}

impl PooledClient {
    fn discard(mut self) {
        self.client = None;
    }

    fn into_inner(mut self) -> Option<MsClient> {
        self.client.take()
    }
}

impl Deref for PooledClient {
    type Target = MsClient;
    fn deref(&self) -> &MsClient {
        self.client
            .as_ref()
            .expect("pooled client already released")
    }
}

impl DerefMut for PooledClient {
    fn deref_mut(&mut self) -> &mut MsClient {
        self.client
            .as_mut()
            .expect("pooled client already released")
    }
}

impl Drop for PooledClient {
    fn drop(&mut self) {
        let Some(client) = self.client.take() else {
            return;
        };
        let mut idle = self.idle.lock().unwrap_or_else(|e| e.into_inner());
        if idle.len() < IDLE_MAX {
            idle.push((client, Instant::now()));
        }
    }
}

pub fn quote(ident: &str) -> String {
    format!("[{}]", ident.replace(']', "]]"))
}

pub fn lit(value: &str) -> String {
    format!("N'{}'", value.replace('\'', "''"))
}

fn map_err(e: tiberius::error::Error) -> String {
    match e {
        tiberius::error::Error::Server(token) => {
            format!(
                "SQL Server {}: {} (Zeile {})",
                token.code(),
                token.message(),
                token.line()
            )
        }
        tiberius::error::Error::Tls(message) => tls_message(&message),
        other => format!("SQL Server: {other}"),
    }
}

fn tls_message(message: &str) -> String {
    let hint = if message.contains("closed via error") {
        "Der Server bricht den TLS-Handshake ab. Ohne Verschlüsselung verbinden: encrypt=false"
    } else {
        "Serverzertifikat nicht prüfbar. Zertifikat vertrauen: trust_server_certificate=true, oder ohne Verschlüsselung: encrypt=false"
    };
    format!("SQL Server: TLS-Verbindung fehlgeschlagen ({message}).\n  {hint}")
}

const UNREADABLE_TYPE: &str = "SQL Server: Das Ergebnis enthält eine Spalte, deren Datentyp der Treiber nicht lesen kann (geography, geometry, hierarchyid, sql_variant oder ein CLR-Typ). Spalte umwandeln, z. B. CAST(spalte AS NVARCHAR(MAX)) oder spalte.ToString().";

const BUILTIN_TYPES: &[&str] = &[
    "bigint",
    "binary",
    "bit",
    "char",
    "date",
    "datetime",
    "datetime2",
    "datetimeoffset",
    "decimal",
    "float",
    "image",
    "int",
    "money",
    "nchar",
    "ntext",
    "numeric",
    "nvarchar",
    "real",
    "rowversion",
    "smalldatetime",
    "smallint",
    "smallmoney",
    "sysname",
    "text",
    "time",
    "timestamp",
    "tinyint",
    "uniqueidentifier",
    "varbinary",
    "varchar",
    "xml",
];

async fn guarded<T>(future: impl Future<Output = Result<T, String>>) -> Result<T, String> {
    AssertUnwindSafe(future)
        .catch_unwind()
        .await
        .unwrap_or_else(|_| Err(UNREADABLE_TYPE.to_string()))
}

fn select_expression(name: &str, data_type: &str) -> String {
    let column = quote(name);
    let data_type = data_type
        .split('(')
        .next()
        .unwrap_or(data_type)
        .to_ascii_lowercase();
    match data_type.as_str() {
        "geography" | "geometry" => format!("{column}.STAsText() AS {column}"),
        "hierarchyid" => format!("{column}.ToString() AS {column}"),
        "sql_variant" => format!(
            "CASE WHEN SQL_VARIANT_PROPERTY({column}, 'BaseType') IN ('binary', 'varbinary') THEN CONVERT(NVARCHAR(4000), CAST({column} AS VARBINARY(8000)), 1) ELSE CAST({column} AS NVARCHAR(4000)) END AS {column}"
        ),
        "json" | "vector" => format!("CAST({column} AS NVARCHAR(MAX)) AS {column}"),
        "money" | "smallmoney" => format!("CAST({column} AS DECIMAL(19,4)) AS {column}"),
        _ if BUILTIN_TYPES.contains(&data_type.as_str()) => column,
        _ => format!("{column}.ToString() AS {column}"),
    }
}

fn numeric_text(value: i128, scale: u8) -> String {
    let sign = if value < 0 { "-" } else { "" };
    let digits = value.unsigned_abs().to_string();
    let scale = usize::from(scale);
    if scale == 0 {
        return format!("{sign}{digits}");
    }
    let padded = format!("{digits:0>width$}", width = scale + 1);
    let (whole, fraction) = padded.split_at(padded.len() - scale);
    format!("{sign}{whole}.{fraction}")
}

fn push_mssql_value_json(out: &mut String, data: &ColumnData<'static>) {
    use super::json_stream::{
        push_i64_digits, push_json_f64, push_json_hex_0x, push_json_i64_exact, push_json_string,
        push_json_value, push_u64_digits,
    };
    match data {
        ColumnData::U8(Some(v)) => push_u64_digits(out, u64::from(*v)),
        ColumnData::I16(Some(v)) => push_i64_digits(out, i64::from(*v)),
        ColumnData::I32(Some(v)) => push_i64_digits(out, i64::from(*v)),
        ColumnData::I64(Some(v)) => push_json_i64_exact(out, *v),
        ColumnData::F32(Some(f)) => {
            push_json_f64(out, f.to_string().parse().unwrap_or(f64::from(*f)));
        }
        ColumnData::F64(Some(f)) => push_json_f64(out, *f),
        ColumnData::Bit(Some(b)) => out.push_str(if *b { "true" } else { "false" }),
        ColumnData::String(Some(s)) => push_json_string(out, s.as_ref()),
        ColumnData::Binary(Some(b)) => push_json_hex_0x(out, b.as_ref()),
        ColumnData::U8(None)
        | ColumnData::I16(None)
        | ColumnData::I32(None)
        | ColumnData::I64(None)
        | ColumnData::F32(None)
        | ColumnData::F64(None)
        | ColumnData::Bit(None)
        | ColumnData::String(None)
        | ColumnData::Binary(None) => out.push_str("null"),
        other => push_json_value(out, &value_to_json(other)),
    }
}

fn value_to_json(data: &ColumnData<'static>) -> serde_json::Value {
    fn num(f: f64) -> serde_json::Value {
        serde_json::Number::from_f64(f)
            .map(serde_json::Value::Number)
            .unwrap_or_else(|| serde_json::Value::String(f.to_string()))
    }
    match data {
        ColumnData::U8(v) => v
            .map(serde_json::Value::from)
            .unwrap_or(serde_json::Value::Null),
        ColumnData::I16(v) => v
            .map(serde_json::Value::from)
            .unwrap_or(serde_json::Value::Null),
        ColumnData::I32(v) => v
            .map(serde_json::Value::from)
            .unwrap_or(serde_json::Value::Null),
        ColumnData::I64(v) => v
            .map(super::exact_number::int)
            .unwrap_or(serde_json::Value::Null),
        ColumnData::F32(v) => v
            .map(|f| num(f.to_string().parse().unwrap_or(f64::from(f))))
            .unwrap_or(serde_json::Value::Null),
        ColumnData::F64(v) => v.map(num).unwrap_or(serde_json::Value::Null),
        ColumnData::Bit(v) => v
            .map(serde_json::Value::Bool)
            .unwrap_or(serde_json::Value::Null),
        ColumnData::String(v) => v
            .as_ref()
            .map(|s| serde_json::Value::String(s.to_string()))
            .unwrap_or(serde_json::Value::Null),
        ColumnData::Guid(v) => v
            .map(|g| serde_json::Value::String(g.to_string()))
            .unwrap_or(serde_json::Value::Null),
        ColumnData::Binary(v) => v
            .as_ref()
            .map(|b| serde_json::Value::String(super::hex_0x(b)))
            .unwrap_or(serde_json::Value::Null),
        ColumnData::Numeric(v) => v
            .map(|n| serde_json::Value::String(numeric_text(n.value(), n.scale())))
            .unwrap_or(serde_json::Value::Null),
        ColumnData::Xml(v) => v
            .as_ref()
            .map(|x| serde_json::Value::String(x.as_ref().to_string()))
            .unwrap_or(serde_json::Value::Null),
        ColumnData::DateTime(_) | ColumnData::SmallDateTime(_) | ColumnData::DateTime2(_) => {
            chrono::NaiveDateTime::from_sql(data)
                .ok()
                .flatten()
                .map(|d| {
                    let digits = fraction_digits(data);
                    let d = if matches!(data, ColumnData::DateTime(_)) {
                        d.with_nanosecond(0).unwrap_or(d)
                            + chrono::Duration::milliseconds(
                                (d.nanosecond() as i64 + 500_000) / 1_000_000,
                            )
                    } else {
                        d
                    };
                    serde_json::Value::String(format!(
                        "{}{}",
                        d.format("%Y-%m-%d %H:%M:%S"),
                        fraction(d.nanosecond(), digits)
                    ))
                })
                .unwrap_or(serde_json::Value::Null)
        }
        ColumnData::Date(_) => chrono::NaiveDate::from_sql(data)
            .ok()
            .flatten()
            .map(|d| serde_json::Value::String(d.to_string()))
            .unwrap_or(serde_json::Value::Null),
        ColumnData::Time(_) => chrono::NaiveTime::from_sql(data)
            .ok()
            .flatten()
            .map(|d| {
                serde_json::Value::String(format!(
                    "{}{}",
                    d.format("%H:%M:%S"),
                    fraction(d.nanosecond(), fraction_digits(data))
                ))
            })
            .unwrap_or(serde_json::Value::Null),
        ColumnData::DateTimeOffset(_) => chrono::DateTime::<chrono::FixedOffset>::from_sql(data)
            .ok()
            .flatten()
            .map(|d| {
                serde_json::Value::String(format!(
                    "{}{}{}",
                    d.format("%Y-%m-%dT%H:%M:%S"),
                    fraction(d.nanosecond(), fraction_digits(data)),
                    d.format("%:z")
                ))
            })
            .unwrap_or(serde_json::Value::Null),
    }
}

fn fraction_digits(data: &ColumnData<'static>) -> u32 {
    match data {
        ColumnData::DateTime(_) => 3,
        ColumnData::DateTime2(Some(v)) => v.time().scale() as u32,
        ColumnData::Time(Some(v)) => v.scale() as u32,
        ColumnData::DateTimeOffset(Some(v)) => v.datetime2().time().scale() as u32,
        _ => 0,
    }
    .min(9)
}

fn fraction(nanos: u32, digits: u32) -> String {
    if digits == 0 {
        return String::new();
    }
    let value = (nanos % 1_000_000_000) / 10u32.pow(9 - digits);
    format!(".{value:0width$}", width = digits as usize)
}

fn create_or_alter(definition: &str) -> String {
    let trimmed = definition.trim_start();
    let mut words = trimmed.split_whitespace();
    let first = words.next().unwrap_or("");
    let second = words.next().unwrap_or("");
    if first.eq_ignore_ascii_case("CREATE") && !second.eq_ignore_ascii_case("OR") {
        format!("CREATE OR ALTER{}", &trimmed[first.len()..])
    } else {
        definition.to_string()
    }
}

fn text(row: &Row, index: usize) -> String {
    match value_to_json(
        &row.cells()
            .nth(index)
            .map(|(_, d)| d.clone())
            .unwrap_or(ColumnData::String(None)),
    ) {
        serde_json::Value::String(s) => s,
        serde_json::Value::Null => String::new(),
        other => other.to_string(),
    }
}

fn text_opt(row: &Row, index: usize) -> Option<String> {
    let value = text(row, index);
    if value.is_empty() {
        None
    } else {
        Some(value)
    }
}

fn int(row: &Row, index: usize) -> i64 {
    match value_to_json(
        &row.cells()
            .nth(index)
            .map(|(_, d)| d.clone())
            .unwrap_or(ColumnData::I64(None)),
    ) {
        serde_json::Value::Number(n) => n.as_i64().unwrap_or(0),
        serde_json::Value::Bool(b) => b as i64,
        serde_json::Value::String(s) => s.parse().unwrap_or(0),
        _ => 0,
    }
}

pub(super) fn code_words(sql: &str) -> Vec<String> {
    let chars: Vec<char> = sql.chars().collect();
    let mut words = Vec::new();
    let mut word = String::new();
    let mut i = 0;
    let flush = |word: &mut String, words: &mut Vec<String>| {
        if !word.is_empty() {
            words.push(std::mem::take(word).to_uppercase());
        }
    };
    while i < chars.len() {
        let c = chars[i];
        let next = chars.get(i + 1).copied();
        if c == '-' && next == Some('-') {
            flush(&mut word, &mut words);
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
        } else if c == '/' && next == Some('*') {
            flush(&mut word, &mut words);
            let mut depth = 0;
            while i < chars.len() {
                if chars[i] == '/' && chars.get(i + 1) == Some(&'*') {
                    depth += 1;
                    i += 2;
                } else if chars[i] == '*' && chars.get(i + 1) == Some(&'/') {
                    depth -= 1;
                    i += 2;
                    if depth == 0 {
                        break;
                    }
                } else {
                    i += 1;
                }
            }
        } else if matches!(c, '\'' | '"' | '[') {
            let close = if c == '[' { ']' } else { c };
            if c == '\'' && word.eq_ignore_ascii_case("N") {
                word.clear();
            }
            flush(&mut word, &mut words);
            words.push(String::new());
            i += 1;
            while i < chars.len() {
                if chars[i] == close {
                    if chars.get(i + 1) == Some(&close) {
                        i += 2;
                        continue;
                    }
                    break;
                }
                i += 1;
            }
            i += 1;
        } else if c.is_alphanumeric() || matches!(c, '_' | '@' | '#' | '$') {
            word.push(c);
            i += 1;
        } else {
            flush(&mut word, &mut words);
            i += 1;
        }
    }
    flush(&mut word, &mut words);
    words
}

#[cfg(windows)]
fn windows_auth(user: &str, password: &str) -> Result<AuthMethod, String> {
    if user.is_empty() {
        Ok(AuthMethod::Integrated)
    } else {
        Ok(AuthMethod::windows(user, password))
    }
}

#[cfg(not(windows))]
fn windows_auth(_user: &str, _password: &str) -> Result<AuthMethod, String> {
    Err("Windows-Authentifizierung ist nur unter Windows verfügbar.".to_string())
}

pub struct MssqlUrl {
    pub url: url::Url,
    pub host: String,
    pub port: u16,
    pub user: String,
    pub password: String,
    pub database: String,
    pub ssl: SslMode,
    pub access_token: Option<String>,
    pub trust: bool,
    pub trusted: bool,
    pub ca: Option<String>,
    pub application_name: Option<String>,
    pub instance: Option<String>,
}

pub fn parse_mssql_url(value: &str) -> Result<MssqlUrl, String> {
    let url = url::Url::parse(value.trim()).map_err(|_| "Ungültige SQL-Server-URL".to_string())?;
    if !matches!(url.scheme(), "mssql" | "sqlserver") {
        return Err("Eine mssql:// URL ist erforderlich".to_string());
    }
    let host = url.host_str().ok_or("Host fehlt")?.to_string();
    let port = url.port().unwrap_or(1433);
    let user = percent_decode(url.username());
    let password = percent_decode(url.password().unwrap_or(""));
    let database = percent_decode(url.path().trim_start_matches('/'));
    let mut ssl = SslMode::Prefer;
    let mut access_token = None;
    let mut trust = false;
    let mut trusted = false;
    let mut ca = None;
    let mut application_name = None;
    let mut instance = None;
    let mut authentication = String::new();
    for (key, value) in url.query_pairs() {
        match key.to_ascii_lowercase().as_str() {
            "sslmode" => {
                ssl = serde_json::from_value(serde_json::Value::String(value.into_owned()))
                    .map_err(|_| "Ungültiger SSL-Modus".to_string())?
            }
            "encrypt" => {
                ssl = match value.to_lowercase().as_str() {
                    "optional" => SslMode::Prefer,
                    "false" | "no" | "0" | "disable" | "disabled" => SslMode::Disable,
                    _ => SslMode::VerifyFull,
                }
            }
            "sslrootcert" | "trust_server_certificate_ca" | "trustservercertificateca"
                if !value.is_empty() =>
            {
                ca = Some(value.into_owned())
            }
            "trusted_connection"
            | "trustedconnection"
            | "integrated_security"
            | "integratedsecurity" => {
                trusted = matches!(value.to_lowercase().as_str(), "true" | "yes" | "1" | "sspi")
            }
            "trust_server_certificate" | "trustservercertificate" => {
                trust = matches!(value.to_lowercase().as_str(), "true" | "yes" | "1")
            }
            "application_name" | "app" => application_name = Some(value.into_owned()),
            "instance" | "instancename" if !value.is_empty() => instance = Some(value.into_owned()),
            super::cloud_auth::ACCESS_TOKEN_PARAM => access_token = Some(value.into_owned()),
            "authentication" => authentication = value.into_owned(),
            _ => {}
        }
    }
    let mode = authentication.to_ascii_lowercase();
    if !matches!(mode.as_str(), "" | "sqlpassword")
        && (access_token.is_none() || !mode.starts_with("activedirectory"))
    {
        return Err(format!(
            "authentication={authentication} wird nicht unterstützt. SQL-Login oder Entra-Zugriffstoken ({}) verwenden.",
            super::cloud_auth::ACCESS_TOKEN_PARAM
        ));
    }
    Ok(MssqlUrl {
        url,
        host,
        port,
        user,
        password,
        database,
        ssl,
        access_token,
        trust,
        trusted,
        ca,
        application_name,
        instance,
    })
}

pub fn endpoint(value: &str) -> Result<super::endpoint::EndpointIdentity, String> {
    let parsed = parse_mssql_url(value)?;
    let ssl = if parsed.access_token.is_some() {
        parsed.ssl.max(SslMode::Require)
    } else {
        parsed.ssl
    };
    Ok(super::endpoint::EndpointIdentity {
        host: parsed.host.trim_matches(['[', ']']).to_ascii_lowercase(),
        port: Some(parsed.port),
        transport: String::new(),
        tls: ssl >= SslMode::Require,
        verify: ssl >= SslMode::Require
            && (parsed.ca.is_some() || (ssl >= SslMode::VerifyCa && !parsed.trust)),
        database: parsed.database,
        schema: String::new(),
        user: parsed.user,
        params: super::endpoint::identity_params(&[
            ("instance", parsed.instance),
            (
                "integrated_security",
                parsed.trusted.then(|| "true".to_string()),
            ),
        ]),
    })
}

impl MssqlAdapter {
    pub fn new(
        connection_string: &str,
        database: Option<&str>,
        pool_state: PoolState,
        key: String,
    ) -> Result<Self, String> {
        let resolved = super::cloud_auth::resolve(connection_string.trim())?;
        let parsed = parse_mssql_url(&resolved)?;
        let mut config = Config::new();
        config.host(&parsed.host);
        let browse = parsed.instance.is_some() && parsed.url.port().is_none();
        if !browse {
            config.port(parsed.port);
        }
        if !parsed.user.is_empty() {
            config.authentication(AuthMethod::sql_server(&parsed.user, &parsed.password));
        }
        let db = database
            .filter(|d| !d.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| parsed.database.clone());
        if !db.is_empty() {
            config.database(db);
        }
        if let Some(name) = &parsed.application_name {
            config.application_name(name.clone());
        }
        if let Some(instance) = parsed.instance.as_ref().filter(|_| browse) {
            config.instance_name(instance.clone());
        }
        let mut ssl = parsed.ssl;
        if parsed.trusted {
            config.authentication(windows_auth(&parsed.user, &parsed.password)?);
        }
        if let Some(token) = parsed.access_token {
            config.authentication(AuthMethod::aad_token(token));
            ssl = ssl.max(SslMode::Require);
        }
        config.encryption(match ssl {
            SslMode::Disable => EncryptionLevel::NotSupported,
            SslMode::Prefer => EncryptionLevel::Off,
            SslMode::Require | SslMode::VerifyCa | SslMode::VerifyFull => EncryptionLevel::Required,
        });
        if let Some(ca) = parsed.ca {
            config.trust_cert_ca(ca);
        } else if parsed.trust || matches!(ssl, SslMode::Prefer | SslMode::Require) {
            config.trust_cert();
        }
        let url = parsed.url;
        Ok(Self {
            config,
            browse,
            pinned_instance: parsed.instance.filter(|_| !browse),
            proxy_user: super::connection::proxy_user(&url),
            pool_state,
            key,
        })
    }

    async fn connect(&self) -> Result<PooledClient, String> {
        let idle = self
            .pool_state
            .shared(&self.key, || async {
                Ok::<IdleClients, String>(Mutex::new(Vec::new()))
            })
            .await?;
        let reused = {
            let mut list = idle.lock().unwrap_or_else(|e| e.into_inner());
            list.retain(|(_, since)| since.elapsed() < IDLE_TTL);
            list.pop().map(|(client, _)| client)
        };
        let client = match reused {
            Some(client) => client,
            None => {
                super::execution::connect(async {
                    let tcp = if self.browse {
                        <TcpStream as tiberius::SqlBrowser>::connect_named(&self.config)
                            .await
                            .map_err(|e| browser_error(&self.config, e))?
                    } else {
                        TcpStream::connect(self.config.get_addr())
                            .await
                            .map_err(|e| format!("Verbindung fehlgeschlagen: {e}"))?
                    };
                    tcp.set_nodelay(true).ok();
                    let mut client = Client::connect(self.config.clone(), tcp.compat_write())
                        .await
                        .map_err(map_err)?;
                    if let Some(instance) = &self.pinned_instance {
                        check_instance(&mut client, instance).await?;
                    }
                    if let Some(user) = &self.proxy_user {
                        impersonate(&mut client, user).await?;
                    }
                    Ok(client)
                })
                .await?
            }
        };
        Ok(PooledClient {
            client: Some(client),
            idle,
        })
    }

    async fn sessions(&self) -> Result<Arc<SessionClients>, String> {
        self.pool_state
            .shared(&format!("{}#script-sessions", self.key), || async {
                Ok::<SessionClients, String>(Mutex::new(HashMap::new()))
            })
            .await
    }

    async fn execute_in_session(&self, session: &str, sql: &str) -> Result<QueryResult, String> {
        let sessions = self.sessions().await?;
        let parked = {
            let mut map = sessions.lock().unwrap_or_else(|e| e.into_inner());
            map.retain(|_, (_, since)| since.elapsed() < SESSION_TTL);
            map.remove(session).map(|(client, _)| client)
        };
        let mut client = match parked {
            Some(client) => client,
            None => self.dedicated().await?,
        };
        let result = run_query(&mut client, sql).await;
        if result.is_ok() || run_query(&mut client, "SELECT 1").await.is_ok() {
            let mut map = sessions.lock().unwrap_or_else(|e| e.into_inner());
            if map.len() < SESSION_MAX || map.contains_key(session) {
                map.insert(session.to_string(), (client, Instant::now()));
            }
        }
        result
    }

    async fn dedicated(&self) -> Result<MsClient, String> {
        self.connect()
            .await?
            .into_inner()
            .ok_or_else(|| "SQL Server: Verbindung nicht verfügbar".to_string())
    }

    async fn rows(&self, sql: &str) -> Result<Vec<Row>, String> {
        let mut client = self.connect().await?;
        let result = guarded(timed(async {
            let stream = client.simple_query(sql).await.map_err(map_err)?;
            stream.into_first_result().await.map_err(map_err)
        }))
        .await;
        if result.is_err() {
            client.discard();
        }
        result
    }

    async fn exec(&self, sql: &str) -> Result<u64, String> {
        let mut client = self.connect().await?;
        let result = guarded(timed(async {
            client
                .execute(sql, &[])
                .await
                .map_err(map_err)
                .map(|r| r.total())
        }))
        .await;
        if result.is_err() {
            client.discard();
        }
        result
    }

    fn object(schema: &str, name: &str) -> String {
        format!("{}.{}", quote(schema), quote(name))
    }

    fn create_table_statement(req: &CreateTableRequest) -> Result<String, String> {
        let sql = create_table_ddl(
            req,
            quote,
            true,
            Some(super::constraints::ConstraintDialect::Mssql),
        )?;
        Ok(if req.if_not_exists {
            format!(
                "IF OBJECT_ID({}) IS NULL {}",
                lit(&Self::object(&req.schema, &req.name)),
                sql.replacen("IF NOT EXISTS ", "", 1)
            )
        } else {
            sql
        })
    }
}

fn browser_error(config: &Config, e: tiberius::error::Error) -> String {
    let text = e.to_string();
    if !text.contains("SQL browser") {
        return format!("Verbindung fehlgeschlagen: {}", map_err(e));
    }
    let detail = text.trim_start_matches("Conversion error: ");
    format!(
        "Verbindung fehlgeschlagen: SQL Server Browser (UDP 1434) auf {} antwortet nicht. Port angeben (host:port) oder den Browser-Dienst starten.\n  {detail}",
        config.get_addr().trim_end_matches(":1434")
    )
}

async fn check_instance(client: &mut MsClient, wanted: &str) -> Result<(), String> {
    let row = client
        .simple_query(
            "SELECT CAST(ISNULL(SERVERPROPERTY('InstanceName'), 'MSSQLSERVER') AS NVARCHAR(128))",
        )
        .await
        .map_err(map_err)?
        .into_row()
        .await
        .map_err(map_err)?;
    let actual = row
        .as_ref()
        .and_then(|r| r.get::<&str, _>(0))
        .unwrap_or("MSSQLSERVER")
        .to_string();
    if actual.eq_ignore_ascii_case(wanted) {
        return Ok(());
    }
    Err(format!(
        "SQL Server: Instanz „{wanted}“ läuft nicht auf diesem Port (dort: {actual}). Port oder instance= anpassen."
    ))
}

async fn impersonate(client: &mut MsClient, user: &str) -> Result<(), String> {
    let login = format!("EXECUTE AS LOGIN = {}", lit(user));
    if client.execute(login, &[]).await.is_ok() {
        return Ok(());
    }
    client
        .execute(format!("EXECUTE AS USER = {}", lit(user)), &[])
        .await
        .map(|_| ())
        .map_err(|e| {
            format!(
                "Proxy-User {user} kann nicht übernommen werden: {}",
                map_err(e)
            )
        })
}

fn percent_decode(value: &str) -> String {
    url::form_urlencoded::parse(format!("v={}", value.replace('+', "%2B")).as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .unwrap_or_else(|| value.to_string())
}

const OPEN_TRANSACTION: &str =
    "Das SQL endet mit BEGIN TRAN ohne COMMIT.\n  Die offene Transaktion wurde zurückgerollt.";

async fn open_transactions(client: &mut MsClient) -> i64 {
    match run_query(client, "SELECT @@TRANCOUNT AS n").await {
        Ok(result) => result
            .rows
            .first()
            .and_then(|row| row["n"].as_i64())
            .unwrap_or(-1),
        Err(_) => -1,
    }
}

fn controls_transaction(sql: &str) -> bool {
    opens_transaction(sql)
        || code_words(sql)
            .iter()
            .any(|word| word == "COMMIT" || word == "ROLLBACK")
}

fn report_open_transaction(results: &mut [super::ScriptStatementResult]) {
    if let Some(last) = results.last_mut().filter(|result| result.success) {
        last.success = false;
        last.error = Some(OPEN_TRANSACTION.into());
    }
}

fn opens_transaction(sql: &str) -> bool {
    let words = code_words(sql);
    words.iter().enumerate().any(|(i, word)| {
        word == "IMPLICIT_TRANSACTIONS"
            || (word == "BEGIN"
                && words
                    .get(i + 1)
                    .is_some_and(|next| next.starts_with("TRAN") || next == "DISTRIBUTED"))
    })
}

fn type_sql(type_name: &str, max_length: i64, precision: i64, scale: i64) -> String {
    let size = |n: i64| {
        if max_length == -1 {
            "MAX".to_string()
        } else {
            n.to_string()
        }
    };
    match type_name {
        "varchar" | "char" | "varbinary" | "binary" => {
            format!("{type_name}({})", size(max_length))
        }
        "nvarchar" | "nchar" => format!("{type_name}({})", size(max_length / 2)),
        "decimal" | "numeric" => format!("{type_name}({precision}, {scale})"),
        "datetime2" | "time" | "datetimeoffset" => format!("{type_name}({scale})"),
        _ => type_name.to_string(),
    }
}

fn metadata_type(type_name: String) -> String {
    if type_name.eq_ignore_ascii_case("timestamp") || type_name.eq_ignore_ascii_case("rowversion") {
        "rowversion".to_string()
    } else {
        type_name
    }
}

fn sized_type(type_name: &str, precision: i64, scale: i64, fraction: i64) -> String {
    match type_name {
        "decimal" | "numeric" => format!("{type_name}({precision},{scale})"),
        "datetime2" | "time" | "datetimeoffset" => format!("{type_name}({fraction})"),
        _ => metadata_type(type_name.to_string()),
    }
}

fn atomic_batch(statements: &[String]) -> Option<String> {
    if statements.is_empty() {
        return None;
    }
    Some(format!(
        "SET XACT_ABORT ON; BEGIN TRANSACTION; {}; COMMIT TRANSACTION",
        statements.join("; ")
    ))
}

fn alter_column_type(requested: Option<&str>, current: &str, collation: Option<&str>) -> String {
    let requested = requested.map(str::trim).filter(|t| !t.is_empty());
    let data_type = requested.unwrap_or(current);
    let keeps_collation = match requested {
        None => true,
        Some(t) => {
            let lower = t.to_lowercase();
            let base: String = lower
                .chars()
                .take_while(|c| c.is_ascii_alphanumeric() || *c == '_')
                .collect();
            matches!(
                base.as_str(),
                "char" | "varchar" | "nchar" | "nvarchar" | "text" | "ntext"
            ) && !lower.split_whitespace().any(|w| w == "collate")
        }
    };
    match collation {
        Some(collation) if keeps_collation => format!("{data_type} COLLATE {collation}"),
        _ => data_type.to_string(),
    }
}

#[derive(PartialEq)]
enum SqlToken {
    Word(String),
    Quoted(String),
    Literal,
    Punct(char),
}

fn sql_tokens(sql: &str) -> Vec<SqlToken> {
    let chars: Vec<char> = sql.chars().collect();
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        let next = chars.get(i + 1).copied();
        if c.is_whitespace() {
            i += 1;
        } else if c == '-' && next == Some('-') {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
        } else if c == '/' && next == Some('*') {
            let mut depth = 0;
            while i < chars.len() {
                if chars[i] == '/' && chars.get(i + 1) == Some(&'*') {
                    depth += 1;
                    i += 2;
                } else if chars[i] == '*' && chars.get(i + 1) == Some(&'/') {
                    depth -= 1;
                    i += 2;
                    if depth == 0 {
                        break;
                    }
                } else {
                    i += 1;
                }
            }
        } else if c == '\'' || c == '[' || c == '"' {
            let close = if c == '[' { ']' } else { c };
            let mut content = String::new();
            i += 1;
            while i < chars.len() {
                if chars[i] == close {
                    if chars.get(i + 1) == Some(&close) {
                        content.push(close);
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                content.push(chars[i]);
                i += 1;
            }
            tokens.push(if c == '\'' {
                SqlToken::Literal
            } else {
                SqlToken::Quoted(content)
            });
        } else if c.is_alphanumeric() || matches!(c, '_' | '@' | '#' | '$') {
            let start = i;
            while i < chars.len()
                && (chars[i].is_alphanumeric() || matches!(chars[i], '_' | '@' | '#' | '$'))
            {
                i += 1;
            }
            let word: String = chars[start..i].iter().collect();
            if word.eq_ignore_ascii_case("N") && chars.get(i) == Some(&'\'') {
                continue;
            }
            tokens.push(SqlToken::Word(word.to_uppercase()));
        } else {
            tokens.push(SqlToken::Punct(c));
            i += 1;
        }
    }
    tokens
}

fn may_change_session(sql: &str) -> bool {
    let tokens = sql_tokens(sql);
    let word = |i: usize| match tokens.get(i) {
        Some(SqlToken::Word(w)) => Some(w.as_str()),
        _ => None,
    };
    let first = tokens
        .iter()
        .position(|t| *t != SqlToken::Punct(';'))
        .map(|i| &tokens[i]);
    let starts_statement = match first {
        None | Some(SqlToken::Punct('(')) => true,
        Some(SqlToken::Word(w)) => matches!(
            w.as_str(),
            "SELECT"
                | "WITH"
                | "INSERT"
                | "UPDATE"
                | "DELETE"
                | "MERGE"
                | "CREATE"
                | "ALTER"
                | "DROP"
                | "TRUNCATE"
                | "DECLARE"
                | "SET"
                | "PRINT"
                | "IF"
                | "WHILE"
                | "GRANT"
                | "REVOKE"
                | "DENY"
                | "WAITFOR"
                | "KILL"
                | "RAISERROR"
                | "THROW"
                | "CHECKPOINT"
                | "BACKUP"
                | "RESTORE"
                | "BULK"
                | "ENABLE"
                | "DISABLE"
        ),
        _ => false,
    };
    if !starts_statement {
        return true;
    }
    tokens.iter().enumerate().any(|(i, token)| match token {
        SqlToken::Quoted(name) => name.starts_with('#'),
        SqlToken::Word(w) if w.starts_with('#') => true,
        SqlToken::Word(w) => match w.as_str() {
            "USE" | "REVERT" | "SETUSER" | "EXEC" | "EXECUTE" | "BEGIN" | "COMMIT" | "ROLLBACK"
            | "SAVE" | "OPEN" | "DBCC" | "CURSOR" => true,
            "SET" => {
                let assigns = matches!(
                    tokens.get(i + 2),
                    Some(SqlToken::Punct(
                        '=' | '.' | '+' | '-' | '*' | '/' | '%' | '&' | '|' | '^'
                    ))
                );
                let variable = word(i + 1).is_some_and(|w| w.starts_with('@'));
                let referential = matches!(word(i + 1), Some("NULL" | "DEFAULT"));
                !(assigns || variable || referential)
            }
            _ => false,
        },
        _ => false,
    })
}

pub(super) fn starts_batch(sql: &str) -> bool {
    let words: Vec<String> = code_words(sql).into_iter().take(4).collect();
    let object = match words.first().map(String::as_str) {
        Some("CREATE") if words.get(1).map(String::as_str) == Some("OR") => words.get(3),
        Some("CREATE") | Some("ALTER") => words.get(1),
        _ => None,
    };
    object.is_some_and(|word| {
        matches!(
            word.as_str(),
            "SCHEMA" | "VIEW" | "PROC" | "PROCEDURE" | "FUNCTION" | "TRIGGER"
        )
    })
}

async fn run_query(client: &mut MsClient, sql: &str) -> Result<QueryResult, String> {
    client.take_info_messages();
    let result = run_statement(client, sql).await;
    for info in client.take_info_messages() {
        super::server_output::emit(info_message(info));
    }
    result
}

async fn run_query_json(
    client: &mut MsClient,
    sql: &str,
    cap: Option<usize>,
    table_columns: Option<&[String]>,
    pk: &[String],
) -> Result<super::RawQueryResult, String> {
    client.take_info_messages();
    let result = run_statement_json(client, sql, cap, table_columns, pk).await;
    for info in client.take_info_messages() {
        super::server_output::emit(info_message(info));
    }
    result
}

fn info_message(info: tiberius::TokenInfo) -> ServerMessage {
    if info.number == 0 {
        return ServerMessage {
            level: "OUTPUT".to_string(),
            message: info.message,
            detail: None,
        };
    }
    let procedure = if info.procedure.is_empty() {
        String::new()
    } else {
        format!(", Prozedur {}", info.procedure)
    };
    ServerMessage {
        level: "INFO".to_string(),
        message: info.message,
        detail: Some(format!(
            "Meldung {}, Ebene {}, Status {}{procedure}, Zeile {}",
            info.number, info.class, info.state, info.line
        )),
    }
}

async fn run_statement(client: &mut MsClient, sql: &str) -> Result<QueryResult, String> {
    let start = std::time::Instant::now();
    guarded(timed(async {
        let limit = super::execution::row_limit();
        let mut stream = client.simple_query(sql).await.map_err(map_err)?;
        let mut columns: Option<Vec<String>> = None;
        let mut data: Vec<Vec<serde_json::Value>> = Vec::new();
        let (mut truncated, mut extra) = (false, 0usize);
        while let Some(item) = stream.try_next().await.map_err(map_err)? {
            match item {
                QueryItem::Metadata(meta) if columns.is_none() => {
                    columns = Some(super::unique_column_names(
                        meta.columns()
                            .iter()
                            .map(|c| c.name().to_string())
                            .collect(),
                    ));
                }
                QueryItem::Metadata(_) => extra += 1,
                QueryItem::Row(row) if extra == 0 => {
                    if data.len() < limit {
                        data.push(row.cells().map(|(_, d)| value_to_json(d)).collect());
                    } else {
                        truncated = true;
                    }
                }
                QueryItem::Row(_) => {}
            }
        }
        let rows_affected = stream.rows_affected();
        if extra > 0 {
            super::server_output::emit(ServerMessage {
                level: "INFO".into(),
                message: match extra {
                    1 => "1 weitere Ergebnismenge wird nicht angezeigt.".into(),
                    n => format!("{n} weitere Ergebnismengen werden nicht angezeigt."),
                },
                detail: None,
            });
        }
        let columns = columns.unwrap_or_default();
        Ok(QueryResult {
            rows: rows_to_objects(&columns, data),
            rows_affected: if columns.is_empty() {
                rows_affected
            } else {
                None
            },
            columns,
            execution_time_ms: start.elapsed().as_millis() as u64,
            truncated,
        })
    }))
    .await
}

async fn run_statement_json(
    client: &mut MsClient,
    sql: &str,
    cap: Option<usize>,
    table_columns: Option<&[String]>,
    pk: &[String],
) -> Result<super::RawQueryResult, String> {
    use super::json_stream::{
        preencode_keys, push_json_string, write_columns_header, write_query_result_footer,
        write_table_data_footer,
    };
    let start = std::time::Instant::now();
    guarded(timed(async {
        let limit = cap.unwrap_or_else(super::execution::row_limit);
        let mut stream = client.simple_query(sql).await.map_err(map_err)?;
        let mut columns: Option<Vec<String>> = None;
        let mut encoded_keys: Vec<String> = Vec::new();
        let mut pk_indices: Vec<(String, usize)> = Vec::new();
        let mut pk_complete = false;
        let mut out = String::with_capacity(1024);
        let mut header_written = false;
        let mut row_count: usize = 0;
        let mut key_buf = String::new();
        let (mut truncated, mut extra) = (false, 0usize);
        while let Some(item) = stream.try_next().await.map_err(map_err)? {
            match item {
                QueryItem::Metadata(meta) if columns.is_none() => {
                    let cols = super::unique_column_names(
                        meta.columns()
                            .iter()
                            .map(|c| c.name().to_string())
                            .collect(),
                    );
                    encoded_keys = preencode_keys(&cols);
                    if !pk.is_empty() {
                        let mut mapped = Vec::with_capacity(pk.len());
                        for name in pk {
                            if let Some(pos) = cols.iter().position(|c| c == name) {
                                mapped.push((name.clone(), pos));
                            }
                        }
                        if mapped.len() == pk.len() {
                            pk_indices = mapped;
                            pk_complete = true;
                        }
                    }
                    let display = table_columns.filter(|c| !c.is_empty()).unwrap_or(&cols);
                    write_columns_header(&mut out, display);
                    header_written = true;
                    columns = Some(cols);
                }
                QueryItem::Metadata(_) => extra += 1,
                QueryItem::Row(row) if extra == 0 => {
                    if row_count < limit {
                        if row_count > 0 {
                            out.push(',');
                        }
                        out.push('{');
                        let cells: Vec<&ColumnData<'static>> =
                            row.cells().map(|(_, d)| d).collect();
                        for (key, cell) in encoded_keys.iter().zip(cells.iter()) {
                            out.push_str(key);
                            push_mssql_value_json(&mut out, cell);
                        }
                        if pk_complete {
                            key_buf.clear();
                            key_buf.push('{');
                            for (index, (name, pos)) in pk_indices.iter().enumerate() {
                                if index > 0 {
                                    key_buf.push(',');
                                }
                                push_json_string(&mut key_buf, name);
                                key_buf.push(':');
                                if let Some(cell) = cells.get(*pos) {
                                    push_mssql_value_json(&mut key_buf, cell);
                                } else {
                                    key_buf.push_str("null");
                                }
                            }
                            key_buf.push('}');
                            if !encoded_keys.is_empty() {
                                out.push(',');
                            }
                            out.push_str("\"__ctid__\":");
                            push_json_string(&mut out, &key_buf);
                        }
                        out.push('}');
                        row_count += 1;
                    } else {
                        truncated = true;
                    }
                }
                QueryItem::Row(_) => {}
            }
        }
        let rows_affected = stream.rows_affected();
        if extra > 0 {
            super::server_output::emit(ServerMessage {
                level: "INFO".into(),
                message: match extra {
                    1 => "1 weitere Ergebnismenge wird nicht angezeigt.".into(),
                    n => format!("{n} weitere Ergebnismengen werden nicht angezeigt."),
                },
                detail: None,
            });
        }
        let has_columns = columns.as_ref().is_some_and(|c| !c.is_empty());
        if !header_written {
            let empty: &[String] = &[];
            write_columns_header(&mut out, table_columns.unwrap_or(empty));
        }
        let effective_affected = if has_columns { None } else { rows_affected };
        if table_columns.is_some() {
            write_table_data_footer(&mut out);
        } else {
            write_query_result_footer(
                &mut out,
                effective_affected,
                start.elapsed().as_millis() as u64,
                truncated,
            );
        }
        Ok(super::RawQueryResult {
            json: out,
            row_count: row_count as u64,
            rows_affected: effective_affected,
            truncated,
        })
    }))
    .await
}

struct MssqlTx {
    client: MsClient,
    aborted: bool,
}

#[async_trait]
impl TxSession for MssqlTx {
    async fn execute(&mut self, sql: &str) -> Result<QueryResult, String> {
        if self.aborted {
            return Err(super::TX_ABORTED.into());
        }
        let result = run_query(&mut self.client, sql).await;
        if let Err(error) = &result {
            if open_transactions(&mut self.client).await == 0 {
                self.aborted = true;
                return Err(format!("{error}\n\n{}", super::TX_ABORTED));
            }
        }
        result
    }
    async fn commit(&mut self) -> Result<(), String> {
        if self.aborted {
            return Err(super::TX_ABORTED.into());
        }
        run_query(&mut self.client, "COMMIT").await.map(|_| ())
    }
    async fn rollback(&mut self) -> Result<(), String> {
        run_query(&mut self.client, "IF @@TRANCOUNT > 0 ROLLBACK")
            .await
            .map(|_| ())
    }
}

#[async_trait]
impl DatabaseAdapter for MssqlAdapter {
    async fn test_connection(&self) -> Result<(), String> {
        self.rows("SELECT 1").await.map(|_| ())
    }

    async fn list_proxy_users(&self) -> Result<Vec<ProxyUserInfo>, String> {
        let rows = self
            .rows(
                "SELECT name, 'login' FROM sys.server_principals WHERE type IN ('S','U') AND is_disabled = 0 AND name NOT LIKE '##%' \
                   AND name NOT LIKE 'NT AUTHORITY\\%' AND name NOT LIKE 'NT SERVICE\\%' AND name NOT LIKE 'BUILTIN\\%' AND name <> SUSER_SNAME() \
                 UNION ALL SELECT name, 'user' FROM sys.database_principals WHERE type IN ('S','U','E') AND principal_id > 4 AND name <> USER_NAME() \
                 ORDER BY 1, 2",
            )
            .await?;
        let mut users: Vec<ProxyUserInfo> = Vec::new();
        for row in &rows {
            let name = text(row, 0);
            if users.iter().any(|user| user.name == name) {
                continue;
            }
            users.push(ProxyUserInfo {
                name,
                category: if text(row, 1) == "login" {
                    "login"
                } else {
                    "user"
                },
                bypasses_rls: false,
            });
        }
        Ok(users)
    }

    async fn list_databases(&self) -> Result<Vec<String>, String> {
        Ok(self
            .rows("SELECT name FROM sys.databases WHERE state = 0 ORDER BY name")
            .await?
            .iter()
            .map(|r| text(r, 0))
            .collect())
    }

    async fn list_schemas(&self) -> Result<Vec<String>, String> {
        Ok(self
            .rows("SELECT name FROM sys.schemas WHERE schema_id < 16384 AND name NOT IN ('sys', 'INFORMATION_SCHEMA', 'guest') ORDER BY name")
            .await?
            .iter()
            .map(|r| text(r, 0))
            .collect())
    }

    async fn list_tables(&self, schema: Option<&str>) -> Result<Vec<TableInfo>, String> {
        let filter = schema
            .map(|s| format!(" WHERE s.name = {}", lit(s)))
            .unwrap_or_default();
        let sql = format!("SELECT s.name, t.name FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id{filter} ORDER BY s.name, t.name");
        Ok(self
            .rows(&sql)
            .await?
            .iter()
            .map(|r| TableInfo {
                schema: text(r, 0),
                name: text(r, 1),
            })
            .collect())
    }

    async fn list_columns(
        &self,
        schema: Option<&str>,
        table: Option<&str>,
        table_type: Option<&str>,
    ) -> Result<Vec<ColumnInfo>, String> {
        let kind = if table_type.is_some_and(|t| t.eq_ignore_ascii_case("view")) {
            "VIEW"
        } else {
            "BASE TABLE"
        };
        let mut sql = format!("SELECT c.TABLE_SCHEMA, c.TABLE_NAME, c.COLUMN_NAME, c.DATA_TYPE FROM INFORMATION_SCHEMA.COLUMNS c JOIN INFORMATION_SCHEMA.TABLES t ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME WHERE t.TABLE_TYPE = '{kind}'");
        if let Some(s) = schema {
            sql.push_str(&format!(" AND c.TABLE_SCHEMA = {}", lit(s)));
        }
        if let Some(t) = table {
            sql.push_str(&format!(" AND c.TABLE_NAME = {}", lit(t)));
        }
        sql.push_str(" ORDER BY c.TABLE_SCHEMA, c.TABLE_NAME, c.ORDINAL_POSITION");
        Ok(self
            .rows(&sql)
            .await?
            .iter()
            .map(|r| ColumnInfo {
                schema: text(r, 0),
                table: text(r, 1),
                name: text(r, 2),
                data_type: metadata_type(text(r, 3)),
            })
            .collect())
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
        let detailed = self.list_table_columns_detailed(schema, table).await?;
        let pk: Vec<String> = detailed
            .iter()
            .filter(|c| c.is_primary_key)
            .map(|c| c.name.clone())
            .collect();
        let select_list = if detailed.is_empty() {
            "*".to_string()
        } else {
            detailed
                .iter()
                .map(|c| select_expression(&c.name, &c.data_type))
                .collect::<Vec<_>>()
                .join(", ")
        };
        let columns: Vec<String> = detailed.into_iter().map(|c| c.name).collect();
        let order = order_by
            .filter(|col| columns.iter().any(|c| c == col))
            .map(|col| (col, order_desc));
        let terms = super::stable_order_terms(order, &pk, quote);
        let order_sql = if terms.is_empty() && super::filter_order_start(&where_sql).is_none() {
            " ORDER BY (SELECT NULL)".to_string()
        } else {
            super::order_clause(&where_sql, &terms)
        };
        let sql = format!(
            "SELECT {} FROM {}{}{} OFFSET {} ROWS FETCH NEXT {} ROWS ONLY",
            select_list,
            Self::object(schema, table),
            where_sql,
            order_sql,
            offset.max(0),
            limit.max(1)
        );
        let mut result = self.execute_query(&sql).await?;
        attach_row_keys(&mut result.rows, &pk);
        Ok(TableData {
            columns: if columns.is_empty() {
                result.columns
            } else {
                columns
            },
            rows: result.rows,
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
        let detailed = self.list_table_columns_detailed(schema, table).await?;
        let pk: Vec<String> = detailed
            .iter()
            .filter(|c| c.is_primary_key)
            .map(|c| c.name.clone())
            .collect();
        let select_list = if detailed.is_empty() {
            "*".to_string()
        } else {
            detailed
                .iter()
                .map(|c| select_expression(&c.name, &c.data_type))
                .collect::<Vec<_>>()
                .join(", ")
        };
        let columns: Vec<String> = detailed.into_iter().map(|c| c.name).collect();
        let order = order_by
            .filter(|col| columns.iter().any(|c| c == col))
            .map(|col| (col, order_desc));
        let terms = super::stable_order_terms(order, &pk, quote);
        let order_sql = if terms.is_empty() && super::filter_order_start(&where_sql).is_none() {
            " ORDER BY (SELECT NULL)".to_string()
        } else {
            super::order_clause(&where_sql, &terms)
        };
        let sql = format!(
            "SELECT {} FROM {}{}{} OFFSET {} ROWS FETCH NEXT {} ROWS ONLY",
            select_list,
            Self::object(schema, table),
            where_sql,
            order_sql,
            offset.max(0),
            limit.max(1)
        );
        let mut client = self.connect().await?;
        let result = run_query_json(&mut client, &sql, None, Some(&columns), &pk).await;
        if result.is_err() {
            client.discard();
        }
        result.map(|r| r.json)
    }

    async fn count_rows(
        &self,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        allow_raw_filter: bool,
    ) -> Result<i64, String> {
        let sql = format!(
            "SELECT COUNT_BIG(*) FROM {}{}",
            Self::object(schema, table),
            where_clause(filter, allow_raw_filter)?
        );
        Ok(self
            .rows(&sql)
            .await?
            .first()
            .map(|r| int(r, 0))
            .unwrap_or(0))
    }

    async fn count_rows_capped(
        &self,
        schema: &str,
        table: &str,
        filter: Option<&str>,
        allow_raw_filter: bool,
        cap: i64,
    ) -> Result<super::RowCount, String> {
        let kind = super::DatabaseKind::Mssql;
        let where_sql = where_clause(filter, allow_raw_filter)?;
        let target = Self::object(schema, table);
        let sql = super::capped_count_query(kind, &target, &where_sql, cap).unwrap_or_default();
        let count = self
            .rows(&sql)
            .await?
            .first()
            .map(|r| int(r, 0))
            .unwrap_or(0);
        let mut estimate = None;
        if count > cap && where_sql.is_empty() {
            if let Some(sql) = super::row_estimate_query(kind, schema, table, &target) {
                estimate = self
                    .rows(&sql)
                    .await
                    .ok()
                    .and_then(|rows| rows.first().map(|r| int(r, 0)));
            }
        }
        Ok(super::postgres::capped_count(
            count,
            estimate,
            cap,
            !where_sql.is_empty(),
        ))
    }

    async fn begin_transaction(&self) -> Result<Box<dyn TxSession>, String> {
        let mut client = self.dedicated().await?;
        run_query(&mut client, "BEGIN TRANSACTION").await?;
        Ok(Box::new(MssqlTx {
            client,
            aborted: false,
        }))
    }

    async fn execute_query(&self, sql: &str) -> Result<QueryResult, String> {
        if let Some(session) = super::execution::session_id() {
            return self.execute_in_session(&session, sql).await;
        }
        let mut client = self.connect().await?;
        let mut result = run_query(&mut client, sql).await;
        if result.is_ok() && opens_transaction(sql) && open_transactions(&mut client).await != 0 {
            let _ = run_query(&mut client, "IF @@TRANCOUNT > 0 ROLLBACK").await;
            result = Err(OPEN_TRANSACTION.into());
        }
        if result.is_err() || may_change_session(sql) {
            client.discard();
        }
        result
    }

    async fn execute_query_json(
        &self,
        sql: &str,
        cap: Option<usize>,
    ) -> Result<super::RawQueryResult, String> {
        if let Some(session) = super::execution::session_id() {
            let result = self.execute_in_session(&session, sql).await?;
            return super::RawQueryResult::from_query_result(result, cap);
        }
        let mut client = self.connect().await?;
        let mut result = run_query_json(&mut client, sql, cap, None, &[]).await;
        if result.is_ok() && opens_transaction(sql) && open_transactions(&mut client).await != 0 {
            let _ = run_query(&mut client, "IF @@TRANCOUNT > 0 ROLLBACK").await;
            result = Err(OPEN_TRANSACTION.into());
        }
        if result.is_err() || may_change_session(sql) {
            client.discard();
        }
        result
    }

    async fn execute_script(&self, sql: &str) -> Result<Vec<super::ScriptStatementResult>, String> {
        let mut results = Vec::new();
        let mut client = match super::execution::session_id() {
            Some(_) => None,
            None => Some(self.dedicated().await?),
        };
        for statement in super::sql_script::split_mssql(sql) {
            let result = match client.as_mut() {
                Some(client) => run_query(client, &statement).await,
                None => self.execute_query(&statement).await,
            };
            let failed = result.is_err();
            results.push(super::ScriptStatementResult {
                statement,
                success: !failed,
                rows_affected: result.as_ref().ok().and_then(|r| r.rows_affected),
                error: result.err(),
            });
            if failed {
                break;
            }
        }
        if let Some(client) = client.as_mut() {
            if results.iter().any(|r| opens_transaction(&r.statement))
                && open_transactions(client).await > 0
            {
                let _ = run_query(client, "IF @@TRANCOUNT > 0 ROLLBACK").await;
                report_open_transaction(&mut results);
            }
        }
        Ok(results)
    }

    async fn list_synonyms(&self, schema: Option<&str>) -> Result<Vec<super::SynonymInfo>, String> {
        let filter = schema
            .map(|s| format!(" WHERE s.name = {}", lit(s)))
            .unwrap_or_default();
        let sql = format!(
            "SELECT s.name, y.name, COALESCE(PARSENAME(y.base_object_name, 2), s.name), PARSENAME(y.base_object_name, 1), \
             CASE OBJECTPROPERTYEX(OBJECT_ID(y.base_object_name), 'BaseType') WHEN 'U' THEN 'table' WHEN 'V' THEN 'view' WHEN 'P' THEN 'procedure' WHEN 'FN' THEN 'function' WHEN 'IF' THEN 'function' WHEN 'TF' THEN 'function' ELSE '' END, \
             CASE WHEN PARSENAME(y.base_object_name, 4) IS NOT NULL OR PARSENAME(y.base_object_name, 3) <> DB_NAME() THEN COALESCE(PARSENAME(y.base_object_name, 4) + N'.', N'') + PARSENAME(y.base_object_name, 3) END, \
             CASE WHEN OBJECT_ID(y.base_object_name) IS NULL THEN 'INVALID' ELSE 'VALID' END \
             FROM sys.synonyms y JOIN sys.schemas s ON s.schema_id = y.schema_id{filter} ORDER BY s.name, y.name"
        );
        Ok(self
            .rows(&sql)
            .await?
            .iter()
            .map(|r| super::SynonymInfo {
                owner: text(r, 0),
                name: text(r, 1),
                target_owner: text(r, 2),
                target_name: text(r, 3),
                target_type: text(r, 4),
                db_link: text_opt(r, 5),
                status: text(r, 6),
            })
            .collect())
    }

    async fn list_views(&self, schema: Option<&str>) -> Result<Vec<TableInfo>, String> {
        let filter = schema
            .map(|s| format!(" WHERE s.name = {}", lit(s)))
            .unwrap_or_default();
        let sql = format!("SELECT s.name, v.name FROM sys.views v JOIN sys.schemas s ON s.schema_id = v.schema_id{filter} ORDER BY v.name");
        Ok(self
            .rows(&sql)
            .await?
            .iter()
            .map(|r| TableInfo {
                schema: text(r, 0),
                name: text(r, 1),
            })
            .collect())
    }

    async fn get_view_definition(&self, schema: &str, view: &str) -> Result<String, String> {
        let sql = format!(
            "SELECT OBJECT_DEFINITION(OBJECT_ID({}))",
            lit(&Self::object(schema, view))
        );
        self.rows(&sql)
            .await?
            .first()
            .map(|r| text(r, 0))
            .filter(|d| !d.is_empty())
            .ok_or_else(|| "View-Definition nicht verfügbar".to_string())
    }

    async fn get_table_ddl(&self, schema: &str, table: &str) -> Result<String, String> {
        let sql = format!(
            "SELECT c.name, TYPE_NAME(c.user_type_id), c.max_length, c.precision, c.scale, c.is_nullable, c.is_identity, \
             CAST(ic.seed_value AS NVARCHAR(40)), CAST(ic.increment_value AS NVARCHAR(40)), dc.definition, cc.definition, cc.is_persisted \
             FROM sys.columns c JOIN sys.tables t ON t.object_id = c.object_id JOIN sys.schemas s ON s.schema_id = t.schema_id \
             LEFT JOIN sys.identity_columns ic ON ic.object_id = c.object_id AND ic.column_id = c.column_id \
             LEFT JOIN sys.default_constraints dc ON dc.object_id = c.default_object_id \
             LEFT JOIN sys.computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id \
             WHERE s.name = {} AND t.name = {} ORDER BY c.column_id",
            lit(schema),
            lit(table)
        );
        let columns = self.rows(&sql).await?;
        if columns.is_empty() {
            return Err(format!("Tabelle {schema}.{table} nicht gefunden"));
        }
        let mut parts: Vec<String> = columns
            .iter()
            .map(|r| {
                let name = quote(&text(r, 0));
                if let Some(expr) = text_opt(r, 10) {
                    let persisted = if int(r, 11) == 1 { " PERSISTED" } else { "" };
                    return format!("{name} AS {expr}{persisted}");
                }
                let data_type = type_sql(&text(r, 1), int(r, 2), int(r, 3), int(r, 4));
                let mut def = format!("{name} {data_type}");
                if int(r, 6) == 1 {
                    def.push_str(&format!(" IDENTITY({}, {})", text(r, 7), text(r, 8)));
                }
                def.push_str(if int(r, 5) == 1 { " NULL" } else { " NOT NULL" });
                if let Some(default) = text_opt(r, 9) {
                    def.push_str(&format!(" DEFAULT {default}"));
                }
                def
            })
            .collect();
        let quote_all =
            |cols: &[String]| cols.iter().map(|c| quote(c)).collect::<Vec<_>>().join(", ");
        let constraints = self.list_constraints(schema, table).await?;
        for c in &constraints {
            let body = match c.constraint_type.as_str() {
                "PRIMARY KEY" | "UNIQUE" => {
                    format!("{} ({})", c.constraint_type, quote_all(&c.columns))
                }
                "CHECK" => c.definition.clone(),
                _ => continue,
            };
            parts.push(format!("CONSTRAINT {} {body}", quote(&c.name)));
        }
        let fks = self.list_foreign_keys(schema, table).await?;
        let mut names: Vec<&str> = fks.iter().map(|f| f.constraint_name.as_str()).collect();
        names.dedup();
        for name in names {
            let group: Vec<_> = fks.iter().filter(|f| f.constraint_name == name).collect();
            let from: Vec<String> = group.iter().map(|f| f.from_column.clone()).collect();
            let to: Vec<String> = group.iter().map(|f| f.to_column.clone()).collect();
            parts.push(format!(
                "CONSTRAINT {} FOREIGN KEY ({}) REFERENCES {} ({})",
                quote(name),
                quote_all(&from),
                Self::object(&group[0].to_schema, &group[0].to_table),
                quote_all(&to)
            ));
        }
        let mut ddl = format!(
            "CREATE TABLE {} (\n  {}\n);\n",
            Self::object(schema, table),
            parts.join(",\n  ")
        );
        for index in self.list_indexes(schema, table).await? {
            if index.is_primary || constraints.iter().any(|c| c.name == index.name) {
                continue;
            }
            if index.definition.is_empty() {
                return Err(format!(
                    "Indexdefinition für {} ist nicht vollständig verfügbar.",
                    index.name
                ));
            }
            ddl.push_str(&format!("\n{};\n", index.definition));
        }
        Ok(ddl)
    }

    async fn update_view_definition(
        &self,
        schema: &str,
        view: &str,
        body: &str,
        dry_run: bool,
    ) -> Result<(), String> {
        let ddl = format!(
            "CREATE OR ALTER VIEW {} {}",
            Self::object(schema, view),
            super::view_ddl::view_ddl_rest(body)
        );
        let mut client = self.dedicated().await?;
        timed(async {
            client
                .simple_query("BEGIN TRANSACTION")
                .await
                .map_err(map_err)?
                .into_results()
                .await
                .map_err(map_err)?;
            let result = match client.simple_query(&ddl).await.map_err(map_err) {
                Ok(stream) => stream.into_results().await.map_err(map_err).map(|_| ()),
                Err(e) => Err(e),
            };
            let end = if dry_run || result.is_err() {
                "ROLLBACK TRANSACTION"
            } else {
                "COMMIT TRANSACTION"
            };
            let _ = client.simple_query(end).await;
            result
        })
        .await
    }

    async fn list_functions(&self, schema: Option<&str>) -> Result<Vec<FunctionInfo>, String> {
        let filter = schema
            .map(|s| format!(" AND s.name = {}", lit(s)))
            .unwrap_or_default();
        let sql = format!("SELECT s.name, o.name, o.type_desc, o.object_id FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id WHERE o.type IN ('FN', 'IF', 'TF', 'P', 'AF', 'FS', 'FT', 'PC'){filter} ORDER BY o.name");
        Ok(self
            .rows(&sql)
            .await?
            .iter()
            .map(|r| FunctionInfo {
                schema: text(r, 0),
                name: text(r, 1),
                identity_args: String::new(),
                return_type: text(r, 2),
                language: "T-SQL".to_string(),
                oid: text(r, 3),
            })
            .collect())
    }

    async fn get_function_definition(&self, oid: &str) -> Result<String, String> {
        let id: i64 = oid.parse().map_err(|_| "Ungültige Objekt-ID".to_string())?;
        self.rows(&format!("SELECT OBJECT_DEFINITION({id})"))
            .await?
            .first()
            .map(|r| create_or_alter(&text(r, 0)))
            .filter(|d| !d.is_empty())
            .ok_or_else(|| "Definition nicht verfügbar".to_string())
    }

    async fn drop_table(&self, schema: &str, table: &str) -> Result<(), String> {
        self.exec(&format!("DROP TABLE {}", Self::object(schema, table)))
            .await
            .map(|_| ())
    }

    async fn truncate_table(&self, schema: &str, table: &str) -> Result<(), String> {
        self.exec(&format!("TRUNCATE TABLE {}", Self::object(schema, table)))
            .await
            .map(|_| ())
    }

    async fn list_table_columns_detailed(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<DetailedColumnInfo>, String> {
        let sql = format!(
            "SELECT c.COLUMN_NAME, c.DATA_TYPE, c.IS_NULLABLE, c.COLUMN_DEFAULT, c.ORDINAL_POSITION, c.CHARACTER_MAXIMUM_LENGTH, \
             CASE WHEN EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc JOIN INFORMATION_SCHEMA.KEY_COLUMN_USAGE k ON k.CONSTRAINT_NAME = tc.CONSTRAINT_NAME AND k.TABLE_SCHEMA = tc.TABLE_SCHEMA WHERE tc.CONSTRAINT_TYPE = 'PRIMARY KEY' AND k.TABLE_SCHEMA = c.TABLE_SCHEMA AND k.TABLE_NAME = c.TABLE_NAME AND k.COLUMN_NAME = c.COLUMN_NAME) THEN 1 ELSE 0 END, \
             (SELECT CAST(ep.value AS NVARCHAR(MAX)) FROM sys.extended_properties ep WHERE ep.class = 1 AND ep.name = 'MS_Description' AND ep.major_id = OBJECT_ID(QUOTENAME(c.TABLE_SCHEMA) + '.' + QUOTENAME(c.TABLE_NAME)) AND ep.minor_id = COLUMNPROPERTY(ep.major_id, c.COLUMN_NAME, 'ColumnId')) \
             , c.NUMERIC_PRECISION, c.NUMERIC_SCALE, c.DATETIME_PRECISION \
             FROM INFORMATION_SCHEMA.COLUMNS c WHERE c.TABLE_SCHEMA = {} AND c.TABLE_NAME = {} ORDER BY c.ORDINAL_POSITION",
            lit(schema),
            lit(table)
        );
        Ok(self
            .rows(&sql)
            .await?
            .iter()
            .map(|r| DetailedColumnInfo {
                name: text(r, 0),
                data_type: sized_type(&text(r, 1), int(r, 8), int(r, 9), int(r, 10)),
                is_nullable: text(r, 2) == "YES",
                column_default: text_opt(r, 3),
                ordinal_position: int(r, 4) as i32,
                character_maximum_length: text_opt(r, 5).and_then(|v| v.parse().ok()),
                is_primary_key: int(r, 6) == 1,
                comment: text_opt(r, 7).filter(|c| !c.is_empty()),
            })
            .collect())
    }

    async fn add_column(
        &self,
        schema: &str,
        table: &str,
        column: &AddColumnRequest,
    ) -> Result<(), String> {
        let mut sql = format!(
            "ALTER TABLE {} ADD {} {}",
            Self::object(schema, table),
            quote(&column.name),
            column.data_type
        );
        if !column.is_nullable {
            sql.push_str(" NOT NULL");
        }
        if let Some(d) = column.default_value.as_deref().filter(|d| !d.is_empty()) {
            sql.push_str(&format!(" DEFAULT {d}"));
        }
        self.exec(&sql).await.map(|_| ())
    }

    async fn alter_column(
        &self,
        schema: &str,
        table: &str,
        changes: &AlterColumnRequest,
    ) -> Result<(), String> {
        let object = Self::object(schema, table);
        let current = self
            .rows(&format!(
                "SELECT TYPE_NAME(c.user_type_id), c.max_length, c.precision, c.scale, c.collation_name, c.is_nullable, t.is_user_defined, SCHEMA_NAME(t.schema_id), \
                 c.is_xml_document, SCHEMA_NAME(x.schema_id), x.name, c.is_sparse, c.is_masked, mc.masking_function \
                 FROM sys.columns c JOIN sys.types t ON t.user_type_id = c.user_type_id \
                 LEFT JOIN sys.xml_schema_collections x ON x.xml_collection_id = c.xml_collection_id AND c.xml_collection_id <> 0 \
                 LEFT JOIN sys.masked_columns mc ON mc.object_id = c.object_id AND mc.column_id = c.column_id \
                 WHERE c.object_id = OBJECT_ID({}) AND c.name = {}",
                lit(&object),
                lit(&changes.old_name)
            ))
            .await?
            .into_iter()
            .next()
            .ok_or_else(|| format!("Unbekannte Spalte: {}", changes.old_name))?;
        let mut statements = Vec::new();
        if changes.data_type.is_some() || changes.set_not_null.is_some() {
            let user_defined = int(&current, 6) == 1;
            let xml_schema = text_opt(&current, 10).map(|name| {
                let facet = if int(&current, 8) == 1 {
                    "DOCUMENT"
                } else {
                    "CONTENT"
                };
                format!(
                    "xml({facet} {}.{})",
                    quote(&text(&current, 9)),
                    quote(&name)
                )
            });
            let current_type = if let Some(xml) = xml_schema {
                xml
            } else if user_defined {
                format!(
                    "{}.{}",
                    quote(&text(&current, 7)),
                    quote(&text(&current, 0))
                )
            } else {
                type_sql(
                    &text(&current, 0),
                    int(&current, 1),
                    int(&current, 2),
                    int(&current, 3),
                )
            };
            let collation = text_opt(&current, 4).filter(|_| !user_defined);
            let data_type = alter_column_type(
                changes.data_type.as_deref(),
                &current_type,
                collation.as_deref(),
            );
            let nullable = !changes.set_not_null.unwrap_or(int(&current, 5) != 1);
            let sparse = if int(&current, 11) == 1 {
                " SPARSE"
            } else {
                ""
            };
            let column = quote(&changes.old_name);
            let alter = format!(
                "ALTER TABLE {object} ALTER COLUMN {column} {data_type}{sparse} {}",
                if nullable { "NULL" } else { "NOT NULL" }
            );
            let mask = text_opt(&current, 13).filter(|_| int(&current, 12) == 1);
            statements.push(alter);
            if let Some(function) = mask {
                statements.push(format!(
                    "ALTER TABLE {object} ALTER COLUMN {column} ADD MASKED WITH (FUNCTION = {})",
                    lit(&function)
                ));
            }
        }
        if changes.drop_default || changes.new_default.is_some() {
            let existing = self
                .rows(&format!(
                    "SELECT d.name FROM sys.default_constraints d JOIN sys.columns c ON c.default_object_id = d.object_id WHERE d.parent_object_id = OBJECT_ID({}) AND c.name = {}",
                    lit(&object),
                    lit(&changes.old_name)
                ))
                .await?;
            for row in existing {
                statements.push(format!(
                    "ALTER TABLE {object} DROP CONSTRAINT {}",
                    quote(&text(&row, 0))
                ));
            }
            if let Some(d) = changes.new_default.as_deref().filter(|d| !d.is_empty()) {
                statements.push(format!(
                    "ALTER TABLE {object} ADD DEFAULT {d} FOR {}",
                    quote(&changes.old_name)
                ));
            }
        }
        if let Some(new_name) = changes
            .new_name
            .as_deref()
            .filter(|n| !n.is_empty() && *n != changes.old_name)
        {
            statements.push(format!(
                "EXEC sp_rename {}, {}, 'COLUMN'",
                lit(&format!("{object}.{}", quote(&changes.old_name))),
                lit(new_name)
            ));
        }
        if let Some(batch) = atomic_batch(&statements) {
            self.exec(&batch).await?;
        }
        Ok(())
    }

    async fn drop_column(&self, schema: &str, table: &str, column: &str) -> Result<(), String> {
        self.exec(&format!(
            "ALTER TABLE {} DROP COLUMN {}",
            Self::object(schema, table),
            quote(column)
        ))
        .await
        .map(|_| ())
    }

    async fn get_er_schema(&self, schema: Option<&str>) -> Result<super::ERSchema, String> {
        let filter = |column: &str| {
            schema
                .map(|s| format!(" WHERE {column} = {}", lit(s)))
                .unwrap_or_default()
        };
        let cols_sql = format!(
            "SELECT s.name, t.name, c.COLUMN_NAME, c.DATA_TYPE, c.IS_NULLABLE, \
             CASE WHEN pk.column_id IS NULL THEN 0 ELSE 1 END, \
             c.NUMERIC_PRECISION, c.NUMERIC_SCALE, c.DATETIME_PRECISION \
             FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id \
             JOIN INFORMATION_SCHEMA.COLUMNS c ON c.TABLE_SCHEMA = s.name AND c.TABLE_NAME = t.name \
             JOIN sys.columns sc ON sc.object_id = t.object_id AND sc.name = c.COLUMN_NAME \
             LEFT JOIN (SELECT ic.object_id, ic.column_id FROM sys.indexes i JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id WHERE i.is_primary_key = 1) pk \
             ON pk.object_id = sc.object_id AND pk.column_id = sc.column_id{} \
             ORDER BY s.name, t.name, c.ORDINAL_POSITION",
            filter("s.name")
        );
        let keys_sql = format!(
            "SELECT fk.name, ps.name, pt.name, pc.name, rs.name, rt.name, rc.name FROM sys.foreign_keys fk \
             JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id \
             JOIN sys.tables pt ON pt.object_id = fk.parent_object_id JOIN sys.schemas ps ON ps.schema_id = pt.schema_id \
             JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id \
             JOIN sys.tables rt ON rt.object_id = fk.referenced_object_id JOIN sys.schemas rs ON rs.schema_id = rt.schema_id \
             JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id{} \
             ORDER BY ps.name, pt.name, fk.name, fkc.constraint_column_id",
            filter("ps.name")
        );
        let (columns, keys) = tokio::try_join!(self.rows(&cols_sql), self.rows(&keys_sql))?;
        let mut tables: Vec<super::ERTable> = Vec::new();
        for r in &columns {
            let (owner, name) = (text(r, 0), text(r, 1));
            if tables
                .last()
                .is_none_or(|table| table.schema != owner || table.name != name)
            {
                tables.push(super::ERTable {
                    schema: owner,
                    name,
                    columns: Vec::new(),
                });
            }
            if let Some(table) = tables.last_mut() {
                table.columns.push(super::ERColumn {
                    name: text(r, 2),
                    data_type: sized_type(&text(r, 3), int(r, 6), int(r, 7), int(r, 8)),
                    is_nullable: text(r, 4) == "YES",
                    is_primary_key: int(r, 5) == 1,
                });
            }
        }
        Ok(super::ERSchema {
            tables,
            foreign_keys: keys
                .iter()
                .map(|r| ForeignKeyInfo {
                    constraint_name: text(r, 0),
                    from_schema: text(r, 1),
                    from_table: text(r, 2),
                    from_column: text(r, 3),
                    to_schema: text(r, 4),
                    to_table: text(r, 5),
                    to_column: text(r, 6),
                })
                .collect(),
        })
    }

    async fn list_foreign_keys(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<ForeignKeyInfo>, String> {
        let sql = format!(
            "SELECT fk.name, ps.name, pt.name, pc.name, rs.name, rt.name, rc.name FROM sys.foreign_keys fk \
             JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id \
             JOIN sys.tables pt ON pt.object_id = fk.parent_object_id JOIN sys.schemas ps ON ps.schema_id = pt.schema_id \
             JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id \
             JOIN sys.tables rt ON rt.object_id = fk.referenced_object_id JOIN sys.schemas rs ON rs.schema_id = rt.schema_id \
             JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id \
             WHERE ps.name = {} AND pt.name = {} ORDER BY fk.name, fkc.constraint_column_id",
            lit(schema),
            lit(table)
        );
        Ok(self
            .rows(&sql)
            .await?
            .iter()
            .map(|r| ForeignKeyInfo {
                constraint_name: text(r, 0),
                from_schema: text(r, 1),
                from_table: text(r, 2),
                from_column: text(r, 3),
                to_schema: text(r, 4),
                to_table: text(r, 5),
                to_column: text(r, 6),
            })
            .collect())
    }

    async fn list_triggers(&self, schema: &str, table: &str) -> Result<Vec<TriggerInfo>, String> {
        let sql = format!(
            "SELECT tr.name, STUFF((SELECT ' OR ' + te.type_desc FROM sys.trigger_events te WHERE te.object_id = tr.object_id FOR XML PATH('')), 1, 4, ''), \
             CASE WHEN tr.is_instead_of_trigger = 1 THEN 'INSTEAD OF' ELSE 'AFTER' END, tr.is_disabled, OBJECT_DEFINITION(tr.object_id) \
             FROM sys.triggers tr JOIN sys.tables t ON t.object_id = tr.parent_id JOIN sys.schemas s ON s.schema_id = t.schema_id WHERE s.name = {} AND t.name = {} ORDER BY tr.name",
            lit(schema),
            lit(table)
        );
        Ok(self
            .rows(&sql)
            .await?
            .iter()
            .map(|r| TriggerInfo {
                trigger_name: text(r, 0),
                table_schema: schema.to_string(),
                table_name: table.to_string(),
                event: text(r, 1),
                timing: text(r, 2),
                orientation: "STATEMENT".to_string(),
                function_schema: String::new(),
                function_name: String::new(),
                enabled: if int(r, 3) == 1 {
                    "D".to_string()
                } else {
                    "O".to_string()
                },
                definition: create_or_alter(&text(r, 4)),
            })
            .collect())
    }

    async fn table_comment(&self, schema: &str, table: &str) -> Result<Option<String>, String> {
        let sql = format!(
            "SELECT CAST(ep.value AS NVARCHAR(MAX)) FROM sys.extended_properties ep \
             JOIN sys.objects o ON o.object_id = ep.major_id JOIN sys.schemas s ON s.schema_id = o.schema_id \
             WHERE ep.class = 1 AND ep.minor_id = 0 AND ep.name = 'MS_Description' AND s.name = {} AND o.name = {}",
            lit(schema),
            lit(table)
        );
        Ok(self
            .rows(&sql)
            .await?
            .first()
            .map(|r| text(r, 0))
            .filter(|c| !c.is_empty()))
    }

    async fn list_indexes(&self, schema: &str, table: &str) -> Result<Vec<IndexInfo>, String> {
        Ok(self
            .list_index_metadata(schema, table)
            .await?
            .into_iter()
            .map(|entry| entry.index)
            .collect())
    }

    async fn list_index_metadata(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<super::index_metadata::IndexMetadata>, String> {
        let rows = self.rows(&indexes::query(schema, table)).await?;
        let catalog = rows
            .iter()
            .map(indexes::CatalogRow::read)
            .collect::<Result<Vec<_>, _>>()?;
        drop(rows);
        Ok(indexes::map_catalog(schema, table, catalog))
    }

    async fn list_constraints(
        &self,
        schema: &str,
        table: &str,
    ) -> Result<Vec<ConstraintInfo>, String> {
        let sql = format!(
            "SELECT tc.CONSTRAINT_NAME, tc.CONSTRAINT_TYPE, STUFF((SELECT ',' + k.COLUMN_NAME FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE k WHERE k.CONSTRAINT_NAME = tc.CONSTRAINT_NAME AND k.TABLE_SCHEMA = tc.TABLE_SCHEMA ORDER BY k.ORDINAL_POSITION FOR XML PATH('')), 1, 1, ''), \
             (SELECT cc.CHECK_CLAUSE FROM INFORMATION_SCHEMA.CHECK_CONSTRAINTS cc WHERE cc.CONSTRAINT_NAME = tc.CONSTRAINT_NAME AND cc.CONSTRAINT_SCHEMA = tc.CONSTRAINT_SCHEMA) \
             FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS tc WHERE tc.TABLE_SCHEMA = {} AND tc.TABLE_NAME = {} ORDER BY tc.CONSTRAINT_TYPE, tc.CONSTRAINT_NAME",
            lit(schema),
            lit(table)
        );
        Ok(self
            .rows(&sql)
            .await?
            .iter()
            .map(|r| {
                let columns: Vec<String> = text_opt(r, 2)
                    .map(|c| c.split(',').map(str::to_string).collect())
                    .unwrap_or_default();
                let constraint_type = text(r, 1);
                let definition = text_opt(r, 3)
                    .map(|check| format!("CHECK {check}"))
                    .unwrap_or_else(|| format!("{constraint_type} ({})", columns.join(", ")));
                ConstraintInfo {
                    name: text(r, 0),
                    constraint_type,
                    columns,
                    definition,
                }
            })
            .collect())
    }

    async fn list_sequences(&self, schema: Option<&str>) -> Result<Vec<SequenceInfo>, String> {
        let filter = schema
            .map(|s| format!(" WHERE s.name = {}", lit(s)))
            .unwrap_or_default();
        let sql = format!("SELECT s.name, q.name, TYPE_NAME(q.user_type_id), CAST(q.start_value AS NVARCHAR(40)), CAST(q.minimum_value AS NVARCHAR(40)), CAST(q.maximum_value AS NVARCHAR(40)), CAST(q.increment AS NVARCHAR(40)), q.is_cycling, CAST(q.current_value AS NVARCHAR(40)) FROM sys.sequences q JOIN sys.schemas s ON s.schema_id = q.schema_id{filter} ORDER BY q.name");
        Ok(self
            .rows(&sql)
            .await?
            .iter()
            .map(|r| SequenceInfo {
                schema: text(r, 0),
                name: text(r, 1),
                data_type: text(r, 2),
                start_value: text(r, 3),
                min_value: text(r, 4),
                max_value: text(r, 5),
                increment_by: text(r, 6),
                cycle: int(r, 7) == 1,
                last_value: text_opt(r, 8),
            })
            .collect())
    }

    async fn preview_create_table_ddl(&self, req: &CreateTableRequest) -> Result<String, String> {
        Self::create_table_statement(req)
    }

    async fn create_table(&self, req: &CreateTableRequest) -> Result<(), String> {
        let sql = Self::create_table_statement(req)?;
        self.exec(&sql).await.map(|_| ())
    }

    async fn explain_query(&self, sql: &str, analyze: bool) -> Result<serde_json::Value, String> {
        if analyze && controls_transaction(sql) {
            return Err(
                "Analyse ohne BEGIN TRAN, COMMIT oder ROLLBACK ausführen: Sie wird zurückgerollt."
                    .into(),
            );
        }
        let mut client = self.dedicated().await?;
        if analyze {
            return timed(async {
                let batch = format!(
                    "SET XACT_ABORT ON; BEGIN TRANSACTION; SET STATISTICS PROFILE ON;\n{}\n;SET STATISTICS PROFILE OFF",
                    sql.trim().trim_end_matches(';')
                );
                let sets = client
                    .simple_query(batch)
                    .await
                    .map_err(map_err)?
                    .into_results()
                    .await
                    .map_err(map_err);
                let _ = client
                    .simple_query("IF @@TRANCOUNT > 0 ROLLBACK")
                    .await
                    .map(|s| s.into_results());
                let profile: Vec<Row> = sets?
                    .into_iter()
                    .filter(|rows| {
                        rows.first().is_some_and(|row| {
                            let names: Vec<&str> = row.columns().iter().map(|c| c.name()).collect();
                            names.contains(&"Executes") && names.contains(&"StmtText")
                        })
                    })
                    .flatten()
                    .collect();
                let columns: Vec<String> = profile
                    .first()
                    .map(|r| r.columns().iter().map(|c| c.name().to_string()).collect())
                    .unwrap_or_default();
                let data = profile
                    .iter()
                    .map(|r| r.cells().map(|(_, d)| value_to_json(d)).collect())
                    .collect();
                Ok(serde_json::Value::Array(rows_to_objects(&columns, data)))
            })
            .await;
        }
        timed(async {
            client
                .simple_query("SET SHOWPLAN_ALL ON")
                .await
                .map_err(map_err)?
                .into_results()
                .await
                .map_err(map_err)?;
            let plan = client
                .simple_query(sql)
                .await
                .map_err(map_err)?
                .into_first_result()
                .await
                .map_err(map_err);
            let _ = client.simple_query("SET SHOWPLAN_ALL OFF").await;
            let rows = plan?;
            let columns: Vec<String> = rows
                .first()
                .map(|r| {
                    super::unique_column_names(
                        r.columns().iter().map(|c| c.name().to_string()).collect(),
                    )
                })
                .unwrap_or_default();
            let data: Vec<Vec<serde_json::Value>> = rows
                .iter()
                .map(|r| r.cells().map(|(_, d)| value_to_json(d)).collect())
                .collect();
            Ok(serde_json::Value::Array(rows_to_objects(&columns, data)))
        })
        .await
    }

    async fn list_locks(&self) -> Result<Vec<super::LockInfo>, String> {
        let sql = "SELECT TOP 5000 l.request_session_id, l.resource_type, \
                   CASE WHEN l.resource_type = 'OBJECT' THEN OBJECT_SCHEMA_NAME(l.resource_associated_entity_id, l.resource_database_id) + N'.' + OBJECT_NAME(l.resource_associated_entity_id, l.resource_database_id) \
                        WHEN l.resource_type IN ('KEY', 'PAGE', 'RID', 'HOBT') AND l.resource_database_id = DB_ID() THEN (SELECT OBJECT_SCHEMA_NAME(p.object_id) + N'.' + OBJECT_NAME(p.object_id) FROM sys.partitions p WHERE p.hobt_id = l.resource_associated_entity_id) \
                        WHEN l.resource_type = 'DATABASE' THEN DB_NAME(l.resource_database_id) END, \
                   l.request_mode, CASE WHEN l.request_status = 'GRANT' THEN 1 ELSE 0 END \
                   FROM sys.dm_tran_locks l ORDER BY l.request_session_id, CASE WHEN l.request_status = 'GRANT' THEN 0 ELSE 1 END";
        Ok(self
            .rows(sql)
            .await?
            .iter()
            .map(|r| super::LockInfo {
                pid: int(r, 0) as i32,
                lock_type: text(r, 1),
                relation: text_opt(r, 2),
                mode: text(r, 3),
                granted: int(r, 4) == 1,
            })
            .collect())
    }

    async fn list_sessions(&self) -> Result<Vec<SessionInfo>, String> {
        let sql = "SELECT s.session_id, s.login_name, ISNULL(DB_NAME(s.database_id), ''), ISNULL(s.program_name, ''), ISNULL(c.client_net_address, ''), ISNULL(s.status, ''), ISNULL(t.text, ''), CONVERT(NVARCHAR(30), r.start_time, 126), ISNULL(r.wait_type, ''), CASE WHEN s.session_id = @@SPID THEN 1 ELSE 0 END \
                   FROM sys.dm_exec_sessions s LEFT JOIN sys.dm_exec_connections c ON c.session_id = s.session_id LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t WHERE s.is_user_process = 1 ORDER BY s.session_id";
        Ok(self
            .rows(sql)
            .await?
            .iter()
            .map(|r| SessionInfo {
                pid: int(r, 0) as i32,
                user: text(r, 1),
                database: text(r, 2),
                application: text(r, 3),
                client_addr: text_opt(r, 4),
                state: text_opt(r, 5),
                query: text(r, 6),
                query_start: text_opt(r, 7),
                transaction_start: None,
                wait_event: text_opt(r, 8),
                is_self: int(r, 9) == 1,
                blocked_by: Vec::new(),
                ..Default::default()
            })
            .collect())
    }

    async fn cancel_session(&self, _pid: i32) -> Result<bool, String> {
        Err(unsupported("Abbrechen einzelner Abfragen (nutze Beenden)"))
    }

    async fn terminate_session(&self, pid: i32) -> Result<bool, String> {
        self.exec(&format!("KILL {pid}")).await.map(|_| true)
    }

    async fn create_schema(&self, name: &str) -> Result<(), String> {
        self.exec(&format!("CREATE SCHEMA {}", quote(name)))
            .await
            .map(|_| ())
    }

    async fn drop_schema(&self, name: &str, _cascade: bool) -> Result<(), String> {
        self.exec(&format!("DROP SCHEMA {}", quote(name)))
            .await
            .map(|_| ())
    }

    async fn get_database_overview(&self) -> Result<DatabaseOverview, String> {
        let (meta_rows, rows) = tokio::try_join!(
            self.rows("SELECT DB_NAME(), ISNULL(CAST(SUM(CAST(size AS BIGINT)) * 8 * 1024 AS BIGINT), 0) FROM sys.database_files"),
            self.rows("SELECT s.name, COUNT(DISTINCT t.object_id), ISNULL(SUM(CAST(p.used_page_count AS BIGINT)) * 8 * 1024, 0) FROM sys.schemas s LEFT JOIN sys.tables t ON t.schema_id = s.schema_id LEFT JOIN sys.dm_db_partition_stats p ON p.object_id = t.object_id WHERE s.schema_id < 16384 AND s.name NOT IN ('sys', 'INFORMATION_SCHEMA', 'guest') GROUP BY s.name ORDER BY s.name"),
        )?;
        let (database, size_bytes) = meta_rows
            .first()
            .map(|r| (text(r, 0), int(r, 1)))
            .unwrap_or_default();
        Ok(DatabaseOverview {
            database,
            size_bytes,
            size_pretty: super::pretty_bytes(size_bytes),
            schemas: rows
                .iter()
                .map(|r| SchemaSize {
                    schema: text(r, 0),
                    table_count: int(r, 1),
                    size_bytes: int(r, 2),
                })
                .collect(),
        })
    }

    async fn snapshot_rows(
        &self,
        request: &super::snapshot::SnapshotRequest,
    ) -> Result<TableData, String> {
        use futures_util::TryStreamExt;
        let object = Self::object(&request.schema, &request.table);
        let sql = super::snapshot::select_sql(request, &object, quote)?;
        let mut client = self.connect().await?;
        let result = guarded(async {
            let mut stream = client.simple_query(sql).await.map_err(map_err)?;
            let columns: Vec<String> = stream
                .columns()
                .await
                .map_err(map_err)?
                .map(|c| c.iter().map(|c| c.name().to_string()).collect())
                .unwrap_or_default();
            let mut rows = stream.into_row_stream();
            let mut collector = super::snapshot::Collector::new(request.max_rows);
            while let Some(row) = rows.try_next().await.map_err(map_err)? {
                collector.push(
                    columns
                        .iter()
                        .cloned()
                        .zip(row.cells().map(|(_, data)| value_to_json(data)))
                        .collect(),
                )?;
            }
            collector.finish(columns)
        })
        .await;
        if result.is_err() {
            client.discard();
        }
        result
    }

    async fn schema_catalog(
        &self,
        schema: &str,
        types: &[String],
    ) -> Result<Vec<super::schema_catalog::CatalogObject>, String> {
        self.schema_catalog_impl(schema, types).await
    }
}

#[path = "mssql_catalog.rs"]
mod catalog;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rowversion_metadata_preserves_binary_semantics() {
        let cases: Vec<serde_json::Value> = serde_json::from_str(include_str!(
            "../../../tests/fixtures/mssql-rowversion-types.json"
        ))
        .unwrap();
        for case in cases {
            let raw = case["catalog_type"].as_str().unwrap();
            assert_eq!(
                metadata_type(raw.to_string()),
                case["basic_type"].as_str().unwrap()
            );
            assert_eq!(
                sized_type(raw, 19, 4, 7),
                case["detailed_type"].as_str().unwrap()
            );
        }
        assert_eq!(type_sql("timestamp", 8, 0, 0), "timestamp");
        assert_eq!(type_sql("rowversion", 8, 0, 0), "rowversion");
        assert_eq!(select_expression("version", "timestamp"), "[version]");
        assert_eq!(select_expression("version", "rowversion"), "[version]");
        let bytes = vec![0, 0, 0, 0, 0, 0, 7, 211];
        assert_eq!(
            value_to_json(&ColumnData::Binary(Some(std::borrow::Cow::Owned(bytes)))),
            serde_json::json!("0x00000000000007D3")
        );
    }

    #[test]
    fn rowversion_metadata_remains_bounded_on_large_catalogs() {
        let input: Vec<String> = ["timestamp", "datetime2", "rowversion", "nvarchar"]
            .into_iter()
            .cycle()
            .take(10_000)
            .map(str::to_string)
            .collect();
        let run = || {
            let output: Vec<_> = input.iter().cloned().map(metadata_type).collect();
            assert_eq!(output.len(), 10_000);
            assert_eq!(
                output.iter().filter(|kind| *kind == "rowversion").count(),
                5_000
            );
            assert_eq!(output.iter().map(String::len).sum::<usize>(), 92_500);
        };
        run();
        run();
        let mut durations = Vec::new();
        for _ in 0..7 {
            let start = Instant::now();
            run();
            durations.push(start.elapsed().as_secs_f64() * 1000.0);
        }
        durations.sort_by(f64::total_cmp);
        eprintln!("rowversion metadata: 10000 columns, median={:.3}ms p95={:.3}ms output=92500 type bytes, db_requests=0", durations[3], durations[6]);
        assert!(durations[3] < 50.0);
        assert!(durations[6] < 100.0);
    }

    #[test]
    fn column_changes_run_in_one_transaction() {
        assert_eq!(super::atomic_batch(&[]), None);
        assert_eq!(
            super::atomic_batch(&["A".to_string(), "B".to_string()]).unwrap(),
            "SET XACT_ABORT ON; BEGIN TRANSACTION; A; B; COMMIT TRANSACTION"
        );
    }

    #[test]
    fn unreadable_types_are_converted_for_browsing() {
        assert_eq!(select_expression("id", "int"), "[id]");
        assert_eq!(select_expression("d", "decimal(38,10)"), "[d]");
        assert_eq!(
            select_expression("Shape", "geography"),
            "[Shape].STAsText() AS [Shape]"
        );
        assert_eq!(
            select_expression("node", "HierarchyId"),
            "[node].ToString() AS [node]"
        );
        assert_eq!(
            select_expression("v", "sql_variant"),
            "CASE WHEN SQL_VARIANT_PROPERTY([v], 'BaseType') IN ('binary', 'varbinary') THEN CONVERT(NVARCHAR(4000), CAST([v] AS VARBINARY(8000)), 1) ELSE CAST([v] AS NVARCHAR(4000)) END AS [v]"
        );
        assert_eq!(select_expression("p", "Point"), "[p].ToString() AS [p]");
        let parsed =
            parse_mssql_url("mssql://sa:pw@h/db?trustServerCertificate=true&Encrypt=false")
                .unwrap();
        assert!(parsed.trust);
        assert_eq!(parsed.ssl, SslMode::Disable);
        assert_eq!(
            select_expression("m", "money"),
            "CAST([m] AS DECIMAL(19,4)) AS [m]"
        );
        assert_eq!(
            value_to_json(&ColumnData::F32(Some(1.1))),
            serde_json::json!(1.1)
        );
        assert_eq!(select_expression("a]b", "nvarchar"), "[a]]b]");
    }

    fn info(number: u32, class: u8, procedure: &str, message: &str) -> tiberius::TokenInfo {
        tiberius::TokenInfo {
            number,
            state: 1,
            class,
            message: message.to_string(),
            server: "srv".to_string(),
            procedure: procedure.to_string(),
            line: 3,
        }
    }

    #[test]
    fn info_tokens_map_print_to_output_and_raiserror_to_info() {
        let print = info_message(info(0, 0, "", "hallo"));
        assert_eq!(
            (print.level.as_str(), print.message.as_str()),
            ("OUTPUT", "hallo")
        );
        assert_eq!(print.detail, None);
        let raised = info_message(info(50000, 10, "", "achtung"));
        assert_eq!(raised.level, "INFO");
        assert_eq!(
            raised.detail.as_deref(),
            Some("Meldung 50000, Ebene 10, Status 1, Zeile 3")
        );
        let in_proc = info_message(info(50001, 5, "dbo.p", "x"));
        assert_eq!(
            in_proc.detail.as_deref(),
            Some("Meldung 50001, Ebene 5, Status 1, Prozedur dbo.p, Zeile 3")
        );
    }

    #[tokio::test]
    #[ignore]
    async fn live_info_messages_are_captured_per_statement() {
        use crate::db::server_output::{capture, Messages};
        let url = std::env::var("L8DB_SMOKE_MSSQL_URL")
            .expect("Lab fehlt: L8DB_SMOKE_MSSQL_URL ist nicht gesetzt");
        let pool = crate::db::pool::create_pool_state();
        let adapter = MssqlAdapter::new(&url, None, pool.clone(), "output".into()).unwrap();
        let sink = Messages::default();
        let result = capture(
            sink.clone(),
            adapter.execute_query("PRINT 'hallo'; RAISERROR('achtung', 10, 1); SELECT 1 AS x"),
        )
        .await
        .unwrap();
        assert_eq!(result.rows.len(), 1);
        let messages = sink.take();
        assert_eq!(messages.len(), 2, "{messages:?}");
        assert_eq!(
            (messages[0].level.as_str(), messages[0].message.as_str()),
            ("OUTPUT", "hallo")
        );
        assert_eq!(messages[1].level, "INFO");
        assert_eq!(messages[1].message, "achtung");
        assert_eq!(
            messages[1].detail.as_deref(),
            Some("Meldung 50000, Ebene 0, Status 1, Zeile 1")
        );

        let error = capture(
            sink.clone(),
            adapter.execute_query("PRINT 'vorher'; RAISERROR('kaputt', 16, 1)"),
        )
        .await
        .unwrap_err();
        assert!(error.contains("kaputt"), "{error}");
        let messages = sink.take();
        assert_eq!(messages.len(), 1, "{messages:?}");
        assert_eq!(messages[0].message, "vorher");

        assert!(adapter.execute_query("PRINT 'ohne Ziel'").await.is_ok());
        let quiet = capture(sink.clone(), adapter.execute_query("SELECT 1 AS x"))
            .await
            .unwrap();
        assert_eq!(quiet.rows.len(), 1);
        assert!(sink.take().is_empty());

        let mut runs = Vec::new();
        for _ in 0..5 {
            let started = std::time::Instant::now();
            capture(
                sink.clone(),
                adapter.execute_query(
                    "DECLARE @i int = 1; WHILE @i <= 5000 BEGIN PRINT CONCAT('n ', @i); SET @i += 1; END",
                ),
            )
            .await
            .unwrap();
            let elapsed = started.elapsed().as_secs_f64() * 1000.0;
            let started = std::time::Instant::now();
            let messages = sink.take();
            let take_ms = started.elapsed().as_secs_f64() * 1000.0;
            assert_eq!(messages.len(), 2000);
            assert_eq!(messages[1999].message, "n 5000");
            assert!(take_ms < 5.0, "{take_ms}");
            runs.push((elapsed, take_ms));
        }
        runs.sort_by(|a, b| a.0.total_cmp(&b.0));
        eprintln!(
            "performance mssql-print-capture: prints=5000 retained=2000 statement_median_ms={:.1} statement_max_ms={:.1} take_max_ms={:.3} runs=5",
            runs[2].0,
            runs[4].0,
            runs.iter().map(|r| r.1).fold(0.0, f64::max)
        );

        let tx = crate::db::transaction::create_transaction_state();
        let id = tx
            .begin(crate::db::DatabaseKind::Mssql, &url, None, &pool)
            .await
            .unwrap();
        tx.execute(&id, "PRINT 'in tx'").await.unwrap();
        let output = tx.server_output(&id).await.unwrap();
        assert_eq!(output.len(), 1, "{output:?}");
        assert_eq!(
            (output[0].level.as_str(), output[0].message.as_str()),
            ("OUTPUT", "in tx")
        );
        assert!(tx.server_output(&id).await.unwrap().is_empty());
        tx.rollback(&id).await.unwrap();
        assert!(tx.server_output(&id).await.is_err());
    }

    #[tokio::test]
    #[ignore]
    async fn live_unreadable_types_do_not_crash() {
        let url = std::env::var("L8DB_SMOKE_MSSQL_URL")
            .expect("Lab fehlt: L8DB_SMOKE_MSSQL_URL ist nicht gesetzt");
        let pool = crate::db::pool::create_pool_state();
        let adapter =
            MssqlAdapter::new(&url, Some("master"), pool.clone(), "variant".into()).unwrap();
        for sql in [
            "IF OBJECT_ID('dbo.l8db_variant') IS NOT NULL DROP TABLE dbo.l8db_variant",
            "CREATE TABLE dbo.l8db_variant (id int PRIMARY KEY, v sql_variant)",
            "INSERT INTO dbo.l8db_variant VALUES (1, CAST(42 AS sql_variant))",
            "INSERT INTO dbo.l8db_variant VALUES (2, CAST(N'text' AS sql_variant))",
        ] {
            adapter.rows(sql).await.expect(sql);
        }
        let read = adapter
            .execute_query("SELECT v FROM dbo.l8db_variant ORDER BY id")
            .await
            .unwrap();
        assert_eq!(
            (read.rows[0]["v"].clone(), read.rows[1]["v"].clone()),
            (serde_json::json!(42), serde_json::json!("text"))
        );
        let data = adapter
            .fetch_rows(
                "dbo",
                "l8db_variant",
                None,
                10,
                0,
                Some("id"),
                false,
                false,
                false,
            )
            .await
            .unwrap();
        assert_eq!(data.rows.len(), 2);
        assert_eq!(data.rows[1]["v"], serde_json::json!("text"));
        adapter.test_connection().await.expect("pool still healthy");
        adapter
            .rows("DROP TABLE dbo.l8db_variant")
            .await
            .expect("cleanup");
    }

    #[test]
    fn column_types_keep_length_precision_and_scale() {
        assert_eq!(type_sql("decimal", 9, 10, 2), "decimal(10, 2)");
        assert_eq!(type_sql("numeric", 17, 38, 0), "numeric(38, 0)");
        assert_eq!(type_sql("nvarchar", 200, 0, 0), "nvarchar(100)");
        assert_eq!(type_sql("nvarchar", -1, 0, 0), "nvarchar(MAX)");
        assert_eq!(type_sql("nchar", 10, 0, 0), "nchar(5)");
        assert_eq!(type_sql("varchar", -1, 0, 0), "varchar(MAX)");
        assert_eq!(type_sql("char", 5, 0, 0), "char(5)");
        assert_eq!(type_sql("varbinary", 16, 0, 0), "varbinary(16)");
        assert_eq!(type_sql("binary", 8, 0, 0), "binary(8)");
        assert_eq!(type_sql("datetime2", 7, 23, 3), "datetime2(3)");
        assert_eq!(type_sql("time", 3, 8, 0), "time(0)");
        assert_eq!(type_sql("datetimeoffset", 10, 34, 7), "datetimeoffset(7)");
        assert_eq!(type_sql("int", 4, 10, 0), "int");
        assert_eq!(type_sql("float", 8, 53, 0), "float");
        assert_eq!(type_sql("sysname", 256, 0, 0), "sysname");
    }

    #[test]
    fn altered_columns_keep_their_collation() {
        let ci = Some("Latin1_General_CS_AS");
        assert_eq!(
            alter_column_type(None, "nvarchar(100)", ci),
            "nvarchar(100) COLLATE Latin1_General_CS_AS"
        );
        assert_eq!(
            alter_column_type(None, "decimal(10, 2)", None),
            "decimal(10, 2)"
        );
        assert_eq!(alter_column_type(Some("  "), "int", None), "int");
        assert_eq!(
            alter_column_type(Some("nvarchar(200)"), "nvarchar(100)", ci),
            "nvarchar(200) COLLATE Latin1_General_CS_AS"
        );
        assert_eq!(
            alter_column_type(Some("VARCHAR (MAX)"), "nvarchar(100)", ci),
            "VARCHAR (MAX) COLLATE Latin1_General_CS_AS"
        );
        assert_eq!(
            alter_column_type(Some("ntext"), "nvarchar(100)", ci),
            "ntext COLLATE Latin1_General_CS_AS"
        );
        assert_eq!(
            alter_column_type(
                Some("nvarchar(50) collate Latin1_General_BIN2"),
                "nvarchar(100)",
                ci
            ),
            "nvarchar(50) collate Latin1_General_BIN2"
        );
        assert_eq!(alter_column_type(Some("int"), "nvarchar(100)", ci), "int");
        assert_eq!(
            alter_column_type(Some("varbinary(10)"), "varchar(10)", ci),
            "varbinary(10)"
        );
        assert_eq!(
            alter_column_type(Some("nvarchar(10)"), "int", None),
            "nvarchar(10)"
        );
    }

    #[test]
    fn session_changing_sql_is_detected() {
        for sql in [
            "USE master",
            "SELECT 1; USE master",
            "select 1\nuse [master]",
            "SET IMPLICIT_TRANSACTIONS ON",
            "SET ROWCOUNT 10",
            "set rowcount @n",
            "SET NOCOUNT ON",
            "SET TRANSACTION ISOLATION LEVEL SERIALIZABLE",
            "SET ANSI_NULLS, QUOTED_IDENTIFIER OFF",
            "SET IDENTITY_INSERT dbo.t ON",
            "SET CONTEXT_INFO 0x01",
            "SELECT 1 /* x */ ; SET LANGUAGE German",
            "REVERT",
            "SELECT 1; REVERT",
            "EXECUTE AS USER = 'x'",
            "EXEC sp_set_session_context 'k', 'v'",
            "exec('use master')",
            "sp_setapprole 'role', 'pw'",
            "dbo.do_things",
            "[dbo].[do_things] 1",
            "BEGIN TRANSACTION",
            "DECLARE @x int; BEGIN TRAN",
            "INSERT INTO t VALUES (1); COMMIT",
            "SELECT 1 INTO #tmp",
            "SELECT 1 INTO [#tmp]",
            "CREATE TABLE ##global (id int)",
            "DECLARE c CURSOR GLOBAL FOR SELECT 1",
            "OPEN SYMMETRIC KEY k DECRYPTION BY PASSWORD = 'x'",
            "DBCC TRACEON (3604)",
            "SETUSER 'bob'",
            "SAVE TRANSACTION sp1",
            "ROLLBACK",
            "SELECT 1; SET XACT_ABORT ON",
        ] {
            assert!(may_change_session(sql), "{sql}");
        }
        for sql in [
            "",
            "SELECT * FROM [dbo].[t] WHERE [use] = 'USE master; SET ROWCOUNT 1'",
            "SELECT '#not_temp', N'EXEC x' AS [exec] -- USE master",
            "SELECT 1 /* SET ROWCOUNT 1 /* nested */ REVERT */",
            "SELECT \"set\", [begin] FROM t",
            "WITH x AS (SELECT 1 AS a) SELECT a FROM x",
            "UPDATE t SET v = v + 1",
            "UPDATE t SET [v] = 1, w = 2 WHERE id = 1",
            "UPDATE t SET t.v = 1",
            "UPDATE t SET v += 1",
            "UPDATE t SET doc.WRITE(N'x', 0, 1)",
            "UPDATE t SET @x = v = v + 1",
            "DECLARE @x int; SET @x = 1; SELECT @x",
            "INSERT INTO dbo.t (a) VALUES ('BEGIN TRAN')",
            "DELETE FROM t WHERE id = 1",
            "MERGE t USING s ON t.id = s.id WHEN MATCHED THEN UPDATE SET v = s.v;",
            "CREATE TABLE t (id int, p int REFERENCES p(id) ON DELETE SET NULL ON UPDATE SET DEFAULT)",
            "SELECT TOP 10 * FROM t ORDER BY id OFFSET 0 ROWS FETCH NEXT 10 ROWS ONLY",
            "; SELECT 1",
            "(SELECT 1) UNION (SELECT 2)",
            "DROP TABLE dbo.t",
            "ALTER TABLE dbo.t ADD c int",
            "TRUNCATE TABLE dbo.t",
            "SELECT * FROM OPENJSON(@j)",
        ] {
            assert!(!may_change_session(sql), "{sql}");
        }
    }

    #[tokio::test]
    async fn driver_panics_become_errors() {
        let result: Result<(), String> = guarded(async { panic!("not yet implemented") }).await;
        assert_eq!(result.unwrap_err(), UNREADABLE_TYPE);
    }

    #[test]
    fn numeric_text_keeps_sign_and_scale() {
        assert_eq!(numeric_text(-1, 6), "-0.000001");
        assert_eq!(
            numeric_text(12345678901234123456, 6),
            "12345678901234.123456"
        );
        assert_eq!(numeric_text(150, 2), "1.50");
        assert_eq!(numeric_text(-7, 0), "-7");
    }

    #[test]
    fn module_ddl_runs_as_own_batch() {
        assert!(starts_batch("CREATE SCHEMA app"));
        assert!(starts_batch(
            "create or alter procedure [s].[p] AS SELECT 1"
        ));
        assert!(starts_batch("ALTER VIEW v AS SELECT 1"));
        assert!(!starts_batch("CREATE TABLE t (id int)"));
        assert!(!starts_batch("SELECT 1"));
    }

    #[test]
    fn create_becomes_create_or_alter() {
        assert_eq!(
            create_or_alter("\n  create   FUNCTION dbo.f() RETURNS INT AS BEGIN RETURN 1 END"),
            "CREATE OR ALTER   FUNCTION dbo.f() RETURNS INT AS BEGIN RETURN 1 END"
        );
        assert_eq!(
            create_or_alter("CREATE OR ALTER PROCEDURE p AS SELECT 1"),
            "CREATE OR ALTER PROCEDURE p AS SELECT 1"
        );
        assert_eq!(
            create_or_alter("ALTER TRIGGER t ON x AFTER INSERT AS SELECT 1"),
            "ALTER TRIGGER t ON x AFTER INSERT AS SELECT 1"
        );
    }

    #[test]
    fn tls_errors_name_the_fix() {
        let validity = map_err(tiberius::error::Error::Tls(
            "The validity period in the certificate exceeds the maximum allowed.".into(),
        ));
        assert!(
            validity.contains("trust_server_certificate=true"),
            "{validity}"
        );
        let closed = map_err(tiberius::error::Error::Tls(
            "connection closed via error".into(),
        ));
        assert!(
            closed.contains("encrypt=false") && !closed.contains("vertrauen"),
            "{closed}"
        );
    }

    #[test]
    fn parses_url_options() {
        let pool = crate::db::pool::create_pool_state();
        let adapter = MssqlAdapter::new("mssql://sa:P%40ss@db.example.com:1434/master?encrypt=true&trust_server_certificate=true", Some("other"), pool.clone(), "k".into()).unwrap();
        assert_eq!(adapter.config.get_addr(), "db.example.com:1434");
        let entra = "mssql://sa:x@srv/master?authentication=ActiveDirectoryPassword";
        assert!(MssqlAdapter::new(entra, None, pool.clone(), "k".into())
            .err()
            .is_some_and(|e| e.contains("nicht unterstützt")));
        assert!(parse_mssql_url("mssql://sa:x@srv/master?authentication=SqlPassword").is_ok());
        let named = |url: &str| MssqlAdapter::new(url, None, pool.clone(), "k".into()).unwrap();
        let browsed = named("mssql://sa:x@srv/master?instance=SQLEXPRESS");
        assert!(browsed.browse);
        assert_eq!(browsed.config.get_addr(), "srv:1434");
        let fixed = named("mssql://sa:x@srv:14333/master?instanceName=SQLEXPRESS");
        assert!(!fixed.browse);
        assert_eq!(fixed.config.get_addr(), "srv:14333");
        assert_eq!(fixed.pinned_instance.as_deref(), Some("SQLEXPRESS"));
        assert!(browsed.pinned_instance.is_none());
        assert!(MssqlAdapter::new("mysql://x@y/z", None, pool.clone(), "k".into()).is_err());
        let trusted = MssqlAdapter::new(
            "mssql://srv/master?trusted_connection=true",
            None,
            pool,
            "k".into(),
        );
        assert_eq!(trusted.is_ok(), cfg!(windows));
        assert!(opens_transaction("INSERT INTO t VALUES (1); begin tran"));
        assert!(opens_transaction("SET IMPLICIT_TRANSACTIONS ON"));
        assert!(starts_batch("/* v2 */ CREATE OR ALTER VIEW v AS SELECT 1"));
        assert!(!opens_transaction("COMMIT"));
        assert!(!opens_transaction("BEGIN SELECT 'BEGIN TRAN' END"));
    }

    #[test]
    fn analyze_refuses_sql_that_ends_its_rollback_transaction() {
        assert!(controls_transaction("UPDATE t SET x=0; COMMIT"));
        assert!(controls_transaction("update t set x = 0\nrollback tran"));
        assert!(controls_transaction("BEGIN TRAN; UPDATE t SET x = 0"));
        assert!(!controls_transaction(
            "UPDATE t SET note = 'COMMIT' -- ROLLBACK"
        ));
        assert!(!controls_transaction("SELECT * FROM t"));
    }

    #[tokio::test]
    async fn scripts_with_a_dangling_begin_tran_report_the_rollback() {
        let pool = crate::db::pool::create_pool_state();
        let adapter =
            MssqlAdapter::new("mssql://sa:x@127.0.0.1:1/master", None, pool, "k".into()).unwrap();
        let error = adapter
            .explain_query("UPDATE t SET x=0; COMMIT", true)
            .await
            .unwrap_err();
        assert!(error.contains("COMMIT"), "{error}");
        let ok = |statement: &str| super::super::ScriptStatementResult {
            statement: statement.into(),
            success: true,
            rows_affected: Some(1),
            error: None,
        };
        let mut results = vec![ok("BEGIN TRAN"), ok("UPDATE t SET x=1")];
        report_open_transaction(&mut results);
        assert!(results[0].success);
        assert!(!results[1].success);
        assert_eq!(results[1].error.as_deref(), Some(OPEN_TRANSACTION));
        let mut failed = vec![
            ok("BEGIN TRAN"),
            super::super::ScriptStatementResult {
                success: false,
                error: Some("x".into()),
                ..ok("bad")
            },
        ];
        report_open_transaction(&mut failed);
        assert_eq!(failed[1].error.as_deref(), Some("x"));
    }

    #[test]
    fn temporal_values_keep_the_column_precision() {
        use tiberius::time::{Date, DateTime, DateTime2, DateTimeOffset, SmallDateTime, Time};
        let text = |data: ColumnData<'static>| value_to_json(&data).as_str().unwrap().to_string();
        let days_1900 = 45_290;
        assert_eq!(
            text(ColumnData::DateTime(Some(DateTime::new(days_1900, 1)))),
            "2024-01-01 00:00:00.003"
        );
        assert_eq!(
            text(ColumnData::DateTime(Some(DateTime::new(days_1900, 2)))),
            "2024-01-01 00:00:00.007"
        );
        assert_eq!(
            text(ColumnData::DateTime(Some(DateTime::new(days_1900, 299)))),
            "2024-01-01 00:00:00.997"
        );
        assert_eq!(
            text(ColumnData::DateTime(Some(DateTime::new(
                days_1900,
                300 * 3600
            )))),
            "2024-01-01 01:00:00.000"
        );
        assert_eq!(
            text(ColumnData::SmallDateTime(Some(SmallDateTime::new(
                45_290, 61
            )))),
            "2024-01-01 01:01:00"
        );
        let date = Date::new(738_885);
        assert_eq!(
            text(ColumnData::DateTime2(Some(DateTime2::new(
                date,
                Time::new(1_234_567, 7)
            )))),
            "2024-01-01 00:00:00.1234567"
        );
        assert_eq!(
            text(ColumnData::DateTime2(Some(DateTime2::new(
                date,
                Time::new(5, 2)
            )))),
            "2024-01-01 00:00:00.05"
        );
        assert_eq!(
            text(ColumnData::DateTime2(Some(DateTime2::new(
                date,
                Time::new(7, 0)
            )))),
            "2024-01-01 00:00:07"
        );
        assert_eq!(
            text(ColumnData::Time(Some(Time::new(36_000_000_001, 7)))),
            "01:00:00.0000001"
        );
        assert_eq!(
            text(ColumnData::DateTimeOffset(Some(DateTimeOffset::new(
                DateTime2::new(date, Time::new(1_000, 4)),
                120
            )))),
            "2024-01-01T02:00:00.1000+02:00"
        );
    }

    #[tokio::test]
    #[ignore]
    async fn live_tls_modes() {
        let base = std::env::var("L8DB_E2E_MSSQL_TLS_URL")
            .expect("Lab fehlt: L8DB_E2E_MSSQL_TLS_URL ist nicht gesetzt");
        let connect = |query: &str| {
            let url = format!("{base}{query}");
            async move {
                MssqlAdapter::new(
                    &url,
                    None,
                    crate::db::pool::create_pool_state(),
                    url.clone(),
                )?
                .test_connection()
                .await
            }
        };
        assert_eq!(connect("").await, Ok(()));
        assert_eq!(connect("?sslmode=require").await, Ok(()));
        assert_eq!(connect("?sslmode=disable").await, Ok(()));
        assert!(connect("?sslmode=verify-full").await.is_err());
        assert!(connect("?encrypt=true").await.is_err());
        assert_eq!(
            connect("?encrypt=true&trustservercertificate=true").await,
            Ok(())
        );
        assert!(
            connect("?sslmode=verify-ca&sslrootcert=/does/not/exist.pem")
                .await
                .is_err()
        );
    }

    #[tokio::test]
    #[ignore]
    async fn live_proxy_user_sees_rows_through_security_policy() {
        let url = std::env::var("L8DB_SMOKE_MSSQL_URL")
            .expect("Lab fehlt: L8DB_SMOKE_MSSQL_URL ist nicht gesetzt");
        let pool = crate::db::pool::create_pool_state();
        let server =
            MssqlAdapter::new(&url, Some("master"), pool.clone(), "px-master".into()).unwrap();
        for sql in [
            "IF DB_ID('l8db_px') IS NOT NULL BEGIN ALTER DATABASE l8db_px SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE l8db_px END",
            "IF SUSER_ID('l8db_px_viewer') IS NOT NULL DROP LOGIN l8db_px_viewer",
            "CREATE DATABASE l8db_px",
            "CREATE LOGIN l8db_px_viewer WITH PASSWORD = 'L8db-Viewer-pw1', CHECK_POLICY = OFF",
        ] {
            server.execute_query(sql).await.expect(sql);
        }
        let admin =
            MssqlAdapter::new(&url, Some("l8db_px"), pool.clone(), "px-admin".into()).unwrap();
        for sql in [
            "CREATE USER l8db_px_viewer FOR LOGIN l8db_px_viewer",
            "CREATE TABLE dbo.probe (owner sysname, v int)",
            "INSERT INTO dbo.probe VALUES ('l8db_px_viewer', 1), ('other', 2), ('other', 3)",
            "CREATE FUNCTION dbo.probe_pred(@owner sysname) RETURNS TABLE WITH SCHEMABINDING AS RETURN SELECT 1 AS ok WHERE @owner = USER_NAME() OR IS_MEMBER('db_owner') = 1",
            "CREATE SECURITY POLICY dbo.probe_policy ADD FILTER PREDICATE dbo.probe_pred(owner) ON dbo.probe WITH (STATE = ON)",
            "GRANT SELECT ON dbo.probe TO l8db_px_viewer",
        ] {
            admin.rows(sql).await.expect(sql);
        }
        let separator = if url.contains('?') { "&" } else { "?" };
        let proxied = MssqlAdapter::new(
            &format!("{url}{separator}proxy_user=l8db_px_viewer"),
            Some("l8db_px"),
            pool.clone(),
            "px-proxied".into(),
        )
        .unwrap();
        proxied.test_connection().await.expect("proxy connection");
        assert_eq!(
            admin.count_rows("dbo", "probe", None, false).await.unwrap(),
            3
        );
        assert_eq!(
            proxied
                .count_rows("dbo", "probe", None, false)
                .await
                .unwrap(),
            1
        );
        let who = proxied
            .execute_query("SELECT SUSER_SNAME() AS who")
            .await
            .unwrap();
        assert_eq!(who.rows[0]["who"], "l8db_px_viewer");
        proxied
            .execute_query("SELECT 1 AS x; REVERT")
            .await
            .unwrap();
        assert_eq!(
            proxied
                .count_rows("dbo", "probe", None, false)
                .await
                .unwrap(),
            1
        );
        assert!(proxied
            .execute_query("INSERT INTO dbo.probe VALUES ('l8db_px_viewer', 4)")
            .await
            .is_err());
        let denied = MssqlAdapter::new(
            &format!("{url}{separator}proxy_user=l8db_px_missing"),
            Some("l8db_px"),
            pool,
            "px-denied".into(),
        )
        .unwrap();
        assert!(denied.test_connection().await.is_err());
        drop(proxied);
        drop(admin);
        server
            .execute_query("ALTER DATABASE l8db_px SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE l8db_px; DROP LOGIN l8db_px_viewer")
            .await
            .expect("cleanup");
    }

    fn live_url() -> String {
        std::env::var("L8DB_SMOKE_MSSQL_URL")
            .expect("Lab fehlt: L8DB_SMOKE_MSSQL_URL ist nicht gesetzt")
    }

    async fn column_types(adapter: &MssqlAdapter, table: &str) -> Vec<(String, String, String)> {
        adapter
            .rows(&format!(
                "SELECT c.name, TYPE_NAME(c.user_type_id) + '/' + CAST(c.max_length AS varchar(10)) + '/' + CAST(c.precision AS varchar(10)) + '/' + CAST(c.scale AS varchar(10)) + '/' + CAST(c.is_nullable AS varchar(1)), ISNULL(c.collation_name, '') FROM sys.columns c WHERE c.object_id = OBJECT_ID({}) ORDER BY c.column_id",
                lit(table)
            ))
            .await
            .unwrap()
            .iter()
            .map(|r| (text(r, 0), text(r, 1), text(r, 2)))
            .collect()
    }

    #[tokio::test]
    #[ignore]
    async fn live_batches_plans_locks_and_synonyms() {
        let url = live_url();
        let pool = crate::db::pool::create_pool_state();
        let adapter = MssqlAdapter::new(&url, None, pool, "live-batch".into()).unwrap();
        let _ = adapter
            .execute_query("DROP SYNONYM IF EXISTS dbo.l8ms_syn; DROP TABLE IF EXISTS dbo.l8ms_t")
            .await;
        adapter
            .execute_query("CREATE TABLE dbo.l8ms_t (id INT PRIMARY KEY, v SQL_VARIANT)")
            .await
            .unwrap();
        let inserted = adapter
            .execute_query(
                "INSERT INTO dbo.l8ms_t VALUES (1, CAST(0x4142 AS VARBINARY(2))); INSERT INTO dbo.l8ms_t VALUES (2, 42)",
            )
            .await
            .unwrap();
        assert_eq!(inserted.rows_affected, Some(2));
        let variant = adapter
            .execute_query("SELECT v FROM dbo.l8ms_t ORDER BY id")
            .await
            .unwrap();
        assert_eq!(variant.rows[0]["v"], "0x4142");
        assert_eq!(variant.rows[1]["v"], 42);
        let script = adapter
            .execute_script("DECLARE @x INT = 5; SELECT @x AS v\nGO\nCREATE TABLE #l8 (x INT); INSERT INTO #l8 VALUES (1)")
            .await
            .unwrap();
        assert!(script.iter().all(|r| r.success), "{script:?}");
        let open = adapter
            .execute_query("BEGIN TRAN; INSERT INTO dbo.l8ms_t VALUES (3, 1)")
            .await;
        assert!(open.unwrap_err().contains("ohne COMMIT"));
        let plan = adapter
            .explain_query("DELETE FROM dbo.l8ms_t WHERE id = 2", true)
            .await
            .unwrap();
        let rows = plan.as_array().unwrap();
        assert!(
            rows.iter().any(|row| row["Executes"].as_i64() >= Some(1)),
            "{plan}"
        );
        let count = adapter
            .execute_query("SELECT COUNT(*) AS n FROM dbo.l8ms_t")
            .await
            .unwrap();
        assert_eq!(count.rows[0]["n"], 2);
        adapter
            .execute_query("CREATE SYNONYM dbo.l8ms_syn FOR dbo.l8ms_t")
            .await
            .unwrap();
        let synonyms = adapter.list_synonyms(Some("dbo")).await.unwrap();
        let syn = synonyms.iter().find(|s| s.name == "l8ms_syn").unwrap();
        assert_eq!(
            (
                syn.target_owner.as_str(),
                syn.target_name.as_str(),
                syn.target_type.as_str()
            ),
            ("dbo", "l8ms_t", "table")
        );
        let mut tx = adapter.begin_transaction().await.unwrap();
        tx.execute("UPDATE dbo.l8ms_t SET v = 7 WHERE id = 1")
            .await
            .unwrap();
        let locks = adapter.list_locks().await.unwrap();
        assert!(locks.len() <= 5000);
        assert!(
            locks
                .iter()
                .any(|l| l.relation.as_deref() == Some("dbo.l8ms_t") && l.granted),
            "{locks:?}"
        );
        tx.rollback().await.unwrap();
        adapter
            .execute_query("DROP SYNONYM dbo.l8ms_syn; DROP TABLE dbo.l8ms_t")
            .await
            .unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn live_alter_column_keeps_xml_schema_sparse_and_mask() {
        let url = live_url();
        let pool = crate::db::pool::create_pool_state();
        let adapter = MssqlAdapter::new(&url, Some("master"), pool, "alter-attrs".into()).unwrap();
        for sql in [
            "IF OBJECT_ID('dbo.l8db_alter_attrs') IS NOT NULL DROP TABLE dbo.l8db_alter_attrs",
            "IF EXISTS (SELECT 1 FROM sys.xml_schema_collections WHERE name = 'l8db_rpx') DROP XML SCHEMA COLLECTION dbo.l8db_rpx",
            "CREATE XML SCHEMA COLLECTION dbo.l8db_rpx AS N'<xs:schema xmlns:xs=\"http://www.w3.org/2001/XMLSchema\"><xs:element name=\"a\" type=\"xs:int\"/></xs:schema>'",
            "CREATE TABLE dbo.l8db_alter_attrs (x xml(CONTENT dbo.l8db_rpx) NULL, xd xml(DOCUMENT dbo.l8db_rpx) NULL, sp int SPARSE NULL, m varchar(20) MASKED WITH (FUNCTION = 'partial(1, \"xx\", 0)') NULL)",
        ] {
            adapter.rows(sql).await.expect(sql);
        }
        let state = || async {
            adapter
                .rows("SELECT c.name, CAST(c.xml_collection_id AS int), CAST(c.is_xml_document AS int), CAST(c.is_sparse AS int), CAST(c.is_masked AS int), ISNULL(mc.masking_function, '') FROM sys.columns c LEFT JOIN sys.masked_columns mc ON mc.object_id = c.object_id AND mc.column_id = c.column_id WHERE c.object_id = OBJECT_ID('dbo.l8db_alter_attrs') ORDER BY c.column_id")
                .await
                .unwrap()
                .iter()
                .map(|r| format!("{}/{}/{}/{}/{}/{}", text(r, 0), int(r, 1) != 0, int(r, 2), int(r, 3), int(r, 4), text(r, 5)))
                .collect::<Vec<_>>()
        };
        let before = state().await;
        for name in ["x", "xd", "sp", "m"] {
            adapter
                .alter_column(
                    "dbo",
                    "l8db_alter_attrs",
                    &AlterColumnRequest {
                        old_name: name.into(),
                        new_name: None,
                        data_type: None,
                        set_not_null: Some(false),
                        new_default: None,
                        drop_default: false,
                        using: None,
                    },
                )
                .await
                .unwrap_or_else(|e| panic!("{name}: {e}"));
        }
        assert_eq!(state().await, before);
        adapter
            .alter_column(
                "dbo",
                "l8db_alter_attrs",
                &AlterColumnRequest {
                    old_name: "m".into(),
                    new_name: None,
                    data_type: Some("varchar(40)".into()),
                    set_not_null: None,
                    new_default: None,
                    drop_default: false,
                    using: None,
                },
            )
            .await
            .unwrap();
        assert_eq!(state().await, before);
        adapter
            .rows("DROP TABLE dbo.l8db_alter_attrs; DROP XML SCHEMA COLLECTION dbo.l8db_rpx")
            .await
            .expect("cleanup");
    }

    #[tokio::test]
    #[ignore]
    async fn live_alter_column_nullability_keeps_type_and_collation() {
        let url = live_url();
        let pool = crate::db::pool::create_pool_state();
        let adapter = MssqlAdapter::new(&url, Some("master"), pool, "alter-keep".into()).unwrap();
        for sql in [
            "IF OBJECT_ID('dbo.l8db_alter_keep') IS NOT NULL DROP TABLE dbo.l8db_alter_keep",
            "IF TYPE_ID('dbo.l8db_phone') IS NOT NULL DROP TYPE dbo.l8db_phone",
            "CREATE TYPE dbo.l8db_phone FROM varchar(20) NULL",
            "CREATE TABLE dbo.l8db_alter_keep (amount decimal(10,2) NULL, label nvarchar(100) COLLATE Latin1_General_CS_AS NULL, body varchar(max) NULL, stamp datetime2(3) NULL, raw varbinary(16) NULL, code char(5) COLLATE Latin1_General_BIN2 NULL, phone dbo.l8db_phone NULL, owner sysname NULL, ratio float NULL, at time(0) NULL)",
            "INSERT INTO dbo.l8db_alter_keep VALUES (12345.67, N'Hallo Welt', REPLICATE(CAST('x' AS varchar(max)), 9000), '2024-01-02 03:04:05.678', 0x0102, 'ab', '0301 1234', N'sa', 1.5, '10:11:12')",
        ] {
            adapter.rows(sql).await.expect(sql);
        }
        let before = column_types(&adapter, "dbo.l8db_alter_keep").await;
        for (name, _, _) in &before {
            adapter
                .alter_column(
                    "dbo",
                    "l8db_alter_keep",
                    &AlterColumnRequest {
                        old_name: name.clone(),
                        new_name: None,
                        data_type: None,
                        set_not_null: Some(true),
                        new_default: None,
                        drop_default: false,
                        using: None,
                    },
                )
                .await
                .unwrap_or_else(|e| panic!("{name}: {e}"));
        }
        let after = column_types(&adapter, "dbo.l8db_alter_keep").await;
        let expected: Vec<_> = before
            .iter()
            .map(|(n, t, c)| (n.clone(), format!("{}0", &t[..t.len() - 1]), c.clone()))
            .collect();
        assert_eq!(after, expected);
        adapter
            .alter_column(
                "dbo",
                "l8db_alter_keep",
                &AlterColumnRequest {
                    old_name: "label".into(),
                    new_name: None,
                    data_type: Some("nvarchar(200)".into()),
                    set_not_null: None,
                    new_default: None,
                    drop_default: false,
                    using: None,
                },
            )
            .await
            .unwrap();
        let widened = column_types(&adapter, "dbo.l8db_alter_keep").await;
        assert_eq!(
            widened[1],
            (
                "label".to_string(),
                "nvarchar/400/0/0/0".to_string(),
                "Latin1_General_CS_AS".to_string()
            )
        );
        let row = adapter
            .execute_query("SELECT CAST(amount AS varchar(20)) AS amount, label, LEN(body) AS body FROM dbo.l8db_alter_keep")
            .await
            .unwrap();
        assert_eq!(row.rows[0]["amount"], "12345.67");
        assert_eq!(row.rows[0]["label"], "Hallo Welt");
        assert_eq!(row.rows[0]["body"], 9000);
        adapter
            .rows("DROP TABLE dbo.l8db_alter_keep; DROP TYPE dbo.l8db_phone")
            .await
            .expect("cleanup");
    }

    async fn in_script(
        adapter: &MssqlAdapter,
        session: &str,
        sql: &str,
    ) -> Result<QueryResult, String> {
        crate::db::execution::with_session(Some(session.to_string()), adapter.execute_query(sql))
            .await
    }

    #[tokio::test]
    #[ignore]
    async fn live_temporal_keys_and_commented_queries_round_trip() {
        let url = live_url();
        let pool = crate::db::pool::create_pool_state();
        let adapter =
            MssqlAdapter::new(&url, Some("master"), pool, "temporal-keys".into()).unwrap();
        adapter
            .execute_query("IF OBJECT_ID('dbo.l8db_temporal_keys') IS NOT NULL DROP TABLE dbo.l8db_temporal_keys")
            .await
            .unwrap();
        adapter
            .execute_query("CREATE TABLE dbo.l8db_temporal_keys (dt datetime NOT NULL, d2 datetime2(3) NOT NULL, t time(2) NOT NULL, o datetimeoffset(4) NOT NULL, sd smalldatetime NOT NULL)")
            .await
            .unwrap();
        adapter
            .execute_query("INSERT INTO dbo.l8db_temporal_keys VALUES ('2024-01-01T10:00:00.003', '2024-01-01T10:00:00.123', '10:00:00.45', '2024-01-01T10:00:00.1000+02:00', '2024-01-01T10:01:00'), ('2024-01-01T10:00:00.007', '2024-01-01T10:00:00.997', '10:00:00.99', '2024-01-01T10:00:00.9990-05:30', '2024-01-01T10:02:00')")
            .await
            .unwrap();
        let selected = adapter
            .execute_query("-- keys\n/* all */ SELECT dt, d2, t, o, sd FROM dbo.l8db_temporal_keys ORDER BY dt")
            .await
            .unwrap();
        assert_eq!(selected.rows.len(), 2);
        assert_eq!(selected.rows[0]["dt"], "2024-01-01 10:00:00.003");
        assert_eq!(selected.rows[1]["dt"], "2024-01-01 10:00:00.007");
        assert_eq!(selected.rows[0]["t"], "10:00:00.45");
        for row in &selected.rows {
            let condition = ["dt", "d2", "t", "o", "sd"]
                .iter()
                .map(|c| format!("[{c}] = N'{}'", row[*c].as_str().unwrap()))
                .collect::<Vec<_>>()
                .join(" AND ");
            let updated = adapter
                .execute_query(&format!(
                    "UPDATE dbo.l8db_temporal_keys SET sd = sd\nOUTPUT inserted.dt WHERE {condition}"
                ))
                .await
                .unwrap();
            assert_eq!(updated.rows.len(), 1, "{condition}");
            let deleted = adapter
                .execute_query(&format!(
                    "DELETE FROM dbo.l8db_temporal_keys WHERE {condition}"
                ))
                .await
                .unwrap();
            assert_eq!(deleted.rows_affected, Some(1), "{condition}");
        }
        let procedure = adapter.execute_query("sp_helpdb 'master'").await.unwrap();
        assert!(!procedure.rows.is_empty());
        adapter
            .execute_query("DROP TABLE dbo.l8db_temporal_keys")
            .await
            .unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn live_script_sessions_keep_state_between_statements() {
        let url = live_url();
        let pool = crate::db::pool::create_pool_state();
        let adapter =
            MssqlAdapter::new(&url, Some("master"), pool, "script-session".into()).unwrap();
        adapter
            .execute_query("IF OBJECT_ID('dbo.l8db_rp') IS NOT NULL DROP TABLE dbo.l8db_rp; CREATE TABLE dbo.l8db_rp (id int IDENTITY PRIMARY KEY, d date)")
            .await
            .unwrap();
        for sql in [
            "SET IDENTITY_INSERT dbo.l8db_rp ON",
            "INSERT INTO dbo.l8db_rp (id, d) VALUES (100, '2024-01-01')",
            "SET IDENTITY_INSERT dbo.l8db_rp OFF",
            "SELECT 1 AS x INTO #t",
            "SELECT * FROM #t",
            "SET DATEFORMAT dmy",
            "INSERT INTO dbo.l8db_rp (d) VALUES ('01/02/2024')",
        ] {
            in_script(&adapter, "script-a", sql).await.expect(sql);
        }
        assert!(in_script(
            &adapter,
            "script-a",
            "INSERT INTO dbo.l8db_rp (d) VALUES ('31/31/2024')"
        )
        .await
        .is_err());
        in_script(&adapter, "script-a", "SELECT * FROM #t")
            .await
            .expect("session survives a failed statement");
        let stored = adapter
            .execute_query("SELECT CONVERT(varchar(10), d, 23) AS d FROM dbo.l8db_rp ORDER BY id")
            .await
            .unwrap();
        assert_eq!(stored.rows[0]["d"], "2024-01-01");
        assert_eq!(stored.rows[1]["d"], "2024-02-01");
        assert!(in_script(&adapter, "script-b", "SELECT * FROM #t")
            .await
            .is_err());
        let probe = adapter
            .execute_query(
                "SELECT CASE WHEN OBJECT_ID('tempdb..#t') IS NULL THEN 0 ELSE 1 END AS tmp",
            )
            .await
            .unwrap();
        assert_eq!(probe.rows[0]["tmp"], 0);
        adapter
            .execute_query("DROP TABLE dbo.l8db_rp")
            .await
            .expect("cleanup");
    }

    #[tokio::test]
    #[ignore]
    async fn live_pooled_clients_do_not_leak_session_state() {
        let url = live_url();
        let pool = crate::db::pool::create_pool_state();
        let server =
            MssqlAdapter::new(&url, Some("master"), pool.clone(), "leak-master".into()).unwrap();
        server
            .execute_query("IF DB_ID('l8db_leak') IS NULL CREATE DATABASE l8db_leak")
            .await
            .unwrap();
        let adapter = MssqlAdapter::new(&url, Some("l8db_leak"), pool, "leak".into()).unwrap();
        let probe = "SELECT DB_NAME() AS db, @@OPTIONS & 2 AS implicit, @@TRANCOUNT AS tc, CASE WHEN OBJECT_ID('tempdb..#leak') IS NULL THEN 0 ELSE 1 END AS tmp, @@LOCK_TIMEOUT AS lt";
        let state = || async {
            let row = adapter.execute_query(probe).await.unwrap().rows[0].clone();
            let rows = adapter
                .execute_query("SELECT TOP 3 name FROM sys.all_objects")
                .await
                .unwrap()
                .rows
                .len();
            (row, rows)
        };
        let baseline = state().await;
        assert_eq!(baseline.0["db"], "l8db_leak");
        assert_eq!(baseline.1, 3);
        for sql in [
            "SELECT 1 AS x; USE master",
            "SET IMPLICIT_TRANSACTIONS ON",
            "SET ROWCOUNT 1",
            "SELECT 1 AS x INTO #leak",
            "SET LOCK_TIMEOUT 5",
            "DECLARE @x int; BEGIN TRANSACTION",
        ] {
            let result = adapter.execute_query(sql).await;
            if sql.contains("BEGIN") {
                assert_eq!(result.unwrap_err(), OPEN_TRANSACTION);
            } else {
                result.expect(sql);
            }
            assert_eq!(state().await, baseline, "{sql}");
        }
        adapter
            .execute_query("CREATE TABLE dbo.counter (v int); INSERT INTO dbo.counter VALUES (1)")
            .await
            .unwrap();
        let spid = || async {
            adapter
                .execute_query("SELECT @@SPID AS spid")
                .await
                .unwrap()
                .rows[0]["spid"]
                .clone()
        };
        let first = spid().await;
        adapter
            .execute_query("UPDATE dbo.counter SET v = v + 1")
            .await
            .unwrap();
        assert_eq!(spid().await, first);
        drop(adapter);
        server
            .execute_query("ALTER DATABASE l8db_leak SET SINGLE_USER WITH ROLLBACK IMMEDIATE")
            .await
            .unwrap();
        server
            .execute_query("DROP DATABASE l8db_leak")
            .await
            .unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn live_aborted_transaction_refuses_further_statements() {
        let adapter = MssqlAdapter::new(
            &live_url(),
            None,
            crate::db::pool::create_pool_state(),
            "tx-abort".into(),
        )
        .unwrap();
        for sql in [
            "IF OBJECT_ID('dbo.l8db_abort') IS NOT NULL DROP TABLE dbo.l8db_abort",
            "CREATE TABLE dbo.l8db_abort (id INT PRIMARY KEY)",
        ] {
            adapter.execute_query(sql).await.unwrap();
        }
        let mut tx = adapter.begin_transaction().await.unwrap();
        tx.execute("INSERT INTO dbo.l8db_abort VALUES (1)")
            .await
            .unwrap();
        let kept = tx
            .execute("INSERT INTO dbo.l8db_abort VALUES (1)")
            .await
            .unwrap_err();
        assert!(!kept.contains(crate::db::TX_ABORTED), "{kept}");
        tx.execute("SET XACT_ABORT ON").await.unwrap();
        let lost = tx
            .execute("INSERT INTO dbo.l8db_abort VALUES (1)")
            .await
            .unwrap_err();
        assert!(lost.ends_with(crate::db::TX_ABORTED), "{lost}");
        let later = tx
            .execute("INSERT INTO dbo.l8db_abort VALUES (2)")
            .await
            .unwrap_err();
        assert_eq!(later, crate::db::TX_ABORTED);
        assert_eq!(tx.commit().await.unwrap_err(), crate::db::TX_ABORTED);
        tx.rollback().await.unwrap();
        let rows = adapter
            .execute_query("SELECT COUNT(*) AS n FROM dbo.l8db_abort")
            .await
            .unwrap()
            .rows;
        assert_eq!(rows[0]["n"], 0);
        adapter
            .execute_query("DROP TABLE dbo.l8db_abort")
            .await
            .unwrap();
    }
}
