use std::collections::HashMap;
use std::str::FromStr;
use std::sync::{Mutex, OnceLock};
use std::time::SystemTime;

use postgres_native_tls::MakeTlsConnector;
use sha2::{Digest, Sha256};
use tokio_postgres::Config;

use super::SslMode;

pub fn options_are_read_only(options: Option<&str>) -> bool {
    options
        .map(|value| {
            value
                .replace(' ', "")
                .contains("default_transaction_read_only=on")
        })
        .unwrap_or(false)
}

pub fn connection_string_is_read_only(value: &str) -> bool {
    super::sqlite::opens_read_only(value)
        || url::Url::parse(value)
            .ok()
            .map(|url| {
                url.query_pairs().any(|(key, val)| {
                    (key == "options" && options_are_read_only(Some(val.as_ref())))
                        || (key == "read_only" && val == "true")
                })
            })
            .unwrap_or(false)
}

pub const PROXY_USER_PARAM: &str = "proxy_user";

pub fn proxy_user(url: &url::Url) -> Option<String> {
    url.query_pairs()
        .find(|(key, _)| key == PROXY_USER_PARAM)
        .map(|(_, value)| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

const PG_OPTIONS: [&str; 18] = [
    "user",
    "password",
    "dbname",
    "options",
    "application_name",
    "sslnegotiation",
    "host",
    "hostaddr",
    "port",
    "connect_timeout",
    "tcp_user_timeout",
    "keepalives",
    "keepalives_idle",
    "keepalives_interval",
    "keepalives_retries",
    "target_session_attrs",
    "channel_binding",
    "load_balance_hosts",
];

#[derive(Debug, Clone, Default, PartialEq, Eq, Hash)]
pub struct PgTls {
    pub mode: SslMode,
    pub root_cert: Option<String>,
    pub cert: Option<String>,
    pub key: Option<String>,
    pub password: Option<String>,
}

fn escape_option(value: &str) -> String {
    value
        .chars()
        .flat_map(|c| {
            let escape = (c == '\\' || c.is_whitespace()).then_some('\\');
            escape.into_iter().chain(std::iter::once(c))
        })
        .collect()
}

fn append_option(config: &mut Config, option: String) {
    let options = match config.get_options() {
        Some(existing) if !existing.trim().is_empty() => format!("{existing} {option}"),
        _ => option,
    };
    config.options(options);
}

pub struct PgUrl {
    pub config: Config,
    pub tls: PgTls,
    pub schema: Option<String>,
    pub role: Option<String>,
    pub hostaddr: Option<String>,
    pub options: Option<String>,
}

pub fn parse_pg_url(value: &str) -> Result<PgUrl, String> {
    let mut url = url::Url::parse(value).map_err(|_| "Ungültige PostgreSQL-URL".to_string())?;
    if !matches!(url.scheme(), "postgres" | "postgresql") {
        return Err("Eine postgresql:// oder postgres:// URL ist erforderlich".to_string());
    }
    super::neon_websocket::target(&url)?;
    let role = proxy_user(&url);
    let mut tls = PgTls::default();
    let mut schema = None;
    let mut hostaddr = None;
    let mut options = None;
    let mut params = Vec::new();
    for part in url.query().unwrap_or_default().split('&') {
        let Some((key, value)) = url::form_urlencoded::parse(part.as_bytes()).next() else {
            continue;
        };
        let text = || Some(value.to_string()).filter(|v| !v.is_empty());
        match key.as_ref() {
            "sslmode" => {
                tls.mode = match value.as_ref() {
                    "disable" | "allow" => SslMode::Disable,
                    "prefer" => SslMode::Prefer,
                    "require" => SslMode::Require,
                    "verify-ca" => SslMode::VerifyCa,
                    "verify-full" => SslMode::VerifyFull,
                    other => return Err(format!(
                        "Ungültiger SSL-Modus „{other}“. Erlaubt: disable, allow, prefer, require, verify-ca, verify-full"
                    )),
                }
            }
            "sslrootcert" => tls.root_cert = text(),
            "sslcert" => tls.cert = text(),
            "sslkey" => tls.key = text(),
            "sslpassword" => tls.password = text(),
            "schema" | "currentSchema" | "search_path" => schema = text(),
            known if PG_OPTIONS.contains(&known) => {
                if known == "hostaddr" {
                    hostaddr = text();
                }
                if known == "options" {
                    options = text();
                }
                params.push(part.to_string())
            }
            _ => {}
        }
    }
    if super::cloud_auth::has_marker(&url) {
        tls.mode = tls.mode.max(SslMode::Require);
    }
    let query = params.join("&");
    url.set_query(if query.is_empty() { None } else { Some(&query) });
    let config =
        Config::from_str(url.as_str()).map_err(|e| format!("Ungültiger Connection String: {e}"))?;
    Ok(PgUrl {
        config,
        tls,
        schema,
        role,
        hostaddr,
        options,
    })
}

pub fn parse_connection(value: &str, database: Option<&str>) -> Result<(Config, PgTls), String> {
    let resolved = super::cloud_auth::resolve(value)?;
    let original = parse_pg_url(&resolved)?;
    let parsed = match super::neon_websocket::rewrite_connection_url(&resolved)? {
        Some(forwarded) => parse_pg_url(&forwarded)?,
        None => original,
    };
    let PgUrl {
        mut config,
        tls,
        schema,
        role,
        ..
    } = parsed;
    config
        .ssl_mode(tls.mode.to_pg())
        .connect_timeout(super::execution::connection_duration());
    if let Some(database) = database.filter(|db| !db.is_empty()) {
        config.dbname(database);
    }
    if let Some(schema) = schema {
        append_option(
            &mut config,
            format!("-c search_path={}", escape_option(&schema)),
        );
    }
    if let Some(role) = role {
        append_option(&mut config, format!("-c role={}", escape_option(&role)));
    }
    if config.get_application_name().is_none() {
        config.application_name("l8db");
    }
    Ok((config, tls))
}

pub fn endpoint(value: &str) -> Result<super::endpoint::EndpointIdentity, String> {
    let parsed = parse_pg_url(value.trim())?;
    let websocket = super::neon_websocket::target(
        &url::Url::parse(value.trim()).map_err(|_| "Ungültige PostgreSQL-URL".to_string())?,
    )?
    .is_some();
    let host = match parsed.config.get_hosts().first() {
        Some(tokio_postgres::config::Host::Tcp(host)) => host.to_ascii_lowercase(),
        #[cfg(unix)]
        Some(tokio_postgres::config::Host::Unix(path)) => path.display().to_string(),
        None => String::new(),
    };
    Ok(super::endpoint::EndpointIdentity {
        host: host.trim_matches(['[', ']']).to_string(),
        port: Some(parsed.config.get_ports().first().copied().unwrap_or(5432)),
        transport: if websocket {
            "neon-ws".into()
        } else {
            String::new()
        },
        tls: websocket || parsed.tls.mode >= SslMode::Require,
        verify: websocket || parsed.tls.mode >= SslMode::VerifyCa,
        database: parsed.config.get_dbname().unwrap_or_default().to_string(),
        schema: parsed.schema.unwrap_or_default(),
        user: parsed.config.get_user().unwrap_or_default().to_string(),
        params: super::endpoint::identity_params(&[
            ("hostaddr", parsed.hostaddr),
            ("options", parsed.options),
            ("role", parsed.role),
        ]),
    })
}

const KEY_BASE_LEN: usize = 64;

fn digest(value: &str) -> String {
    super::hex_blob(Sha256::digest(value.as_bytes()).as_slice())
}

pub fn connection_key(value: &str, database: Option<&str>) -> String {
    let mut key = digest(value);
    if let Some(database) = database.filter(|database| !database.is_empty()) {
        key.push_str(&digest(database));
    }
    key
}

pub fn connection_base(key: &str) -> &str {
    key.get(..KEY_BASE_LEN).unwrap_or(key)
}

fn expand_tls_path(path: &str) -> String {
    match path.strip_prefix("~/") {
        Some(rest) => std::env::var("HOME")
            .map(|home| format!("{home}/{rest}"))
            .unwrap_or_else(|_| path.to_string()),
        None => path.to_string(),
    }
}

fn read_tls_file(path: &str, label: &str) -> Result<Vec<u8>, String> {
    let expanded = expand_tls_path(path);
    std::fs::read(&expanded)
        .map_err(|e| format!("{label} konnte nicht gelesen werden ({expanded}): {e}"))
}

type FileStamp = Option<(SystemTime, u64)>;

fn tls_file_stamp(path: Option<&str>) -> FileStamp {
    let path = path?;
    let expanded = expand_tls_path(path);
    let meta = std::fs::metadata(&expanded).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

#[derive(PartialEq, Eq, Hash)]
struct TlsCacheKey {
    tls: PgTls,
    stamps: [FileStamp; 3],
}

fn tls_cache() -> &'static Mutex<HashMap<TlsCacheKey, MakeTlsConnector>> {
    static CACHE: OnceLock<Mutex<HashMap<TlsCacheKey, MakeTlsConnector>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn tls_connector(tls: &PgTls) -> Result<MakeTlsConnector, String> {
    let root = tls.root_cert.as_deref().filter(|path| *path != "system");
    let cache_key = TlsCacheKey {
        tls: tls.clone(),
        stamps: [
            tls_file_stamp(root),
            tls_file_stamp(tls.cert.as_deref()),
            tls_file_stamp(tls.key.as_deref()),
        ],
    };
    if let Ok(cache) = tls_cache().lock() {
        if let Some(cached) = cache.get(&cache_key) {
            return Ok(cached.clone());
        }
    }
    let mut builder = native_tls::TlsConnector::builder();
    let verify_chain = match tls.mode {
        SslMode::VerifyCa | SslMode::VerifyFull => true,
        SslMode::Require => root.is_some(),
        SslMode::Prefer | SslMode::Disable => false,
    };
    builder
        .danger_accept_invalid_certs(!verify_chain)
        .danger_accept_invalid_hostnames(!matches!(tls.mode, SslMode::VerifyFull));
    if let Some(path) = root {
        let roots = native_tls::Certificate::stack_from_pem(&read_tls_file(path, "sslrootcert")?)
            .map_err(|e| format!("sslrootcert ist kein gültiges PEM-Zertifikat: {e}"))?;
        builder.disable_built_in_roots(true);
        for root in roots {
            builder.add_root_certificate(root);
        }
    }
    if let Some(cert_path) = tls.cert.as_deref() {
        let cert = read_tls_file(cert_path, "sslcert")?;
        let lower = cert_path.to_ascii_lowercase();
        let identity = if lower.ends_with(".p12") || lower.ends_with(".pfx") {
            native_tls::Identity::from_pkcs12(&cert, tls.password.as_deref().unwrap_or(""))
        } else {
            let key_path = tls
                .key
                .as_deref()
                .ok_or("sslcert benötigt sslkey (PKCS#8-PEM) oder eine .p12/.pfx-Datei")?;
            native_tls::Identity::from_pkcs8(&cert, &read_tls_file(key_path, "sslkey")?)
        }
        .map_err(|e| {
            format!("Client-Zertifikat konnte nicht geladen werden: {e}. Unverschlüsselte Schlüssel müssen im PKCS#8-Format vorliegen (openssl pkcs8 -topk8 -nocrypt), verschlüsselte als .p12 mit sslpassword.")
        })?;
        builder.identity(identity);
    }
    let connector = builder
        .build()
        .map(MakeTlsConnector::new)
        .map_err(|e| format!("TLS-Connector konnte nicht erstellt werden: {e}"))?;
    if let Ok(mut cache) = tls_cache().lock() {
        if cache.len() >= 32 {
            cache.clear();
        }
        cache.insert(cache_key, connector.clone());
    }
    Ok(connector)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_all_ssl_modes_and_preserves_cloud_options() {
        for mode in ["disable", "prefer", "require", "verify-ca", "verify-full"] {
            let value = format!("postgresql://user:p%40ss@db.example.com:5432/app?sslmode={mode}&channel_binding=require&application_name=l8db");
            let (config, tls) = parse_connection(&value, Some("other")).unwrap();
            assert_eq!(tls.mode.as_url_param(), mode);
            assert_eq!(config.get_dbname(), Some("other"));
            assert_eq!(config.get_password(), Some(b"p@ss".as_slice()));
            assert_eq!(config.get_application_name(), Some("l8db"));
            assert_eq!(
                config.get_channel_binding(),
                tokio_postgres::config::ChannelBinding::Require
            );
        }
    }

    #[test]
    fn preserves_encoded_options() {
        let (config, _) = parse_connection("postgres://user:p+ass@localhost/app?sslmode=require&options=-c%20search_path%3Dpublic&application_name=a+b", None).unwrap();
        assert_eq!(config.get_options(), Some("-c search_path=public"));
        assert_eq!(config.get_application_name(), Some("a+b"));
        assert_eq!(config.get_password(), Some(b"p+ass".as_slice()));
    }

    #[test]
    fn detects_read_only_connections() {
        let url = "postgres://user@localhost/app?options=-c%20default_transaction_read_only%3Don";
        assert!(connection_string_is_read_only(url));
        assert!(!connection_string_is_read_only(
            "postgres://user@localhost/app?options=-c%20search_path%3Dpublic"
        ));
        assert!(!connection_string_is_read_only(
            "postgres://user@localhost/app"
        ));
        assert!(connection_string_is_read_only(
            "mysql://u@db:3306/shop?read_only=true"
        ));
        assert!(!connection_string_is_read_only(
            "mysql://u@db:3306/shop?read_only=false"
        ));
        assert!(connection_string_is_read_only(
            "sqlite:///data/shop.db?mode=ro"
        ));
        assert!(connection_string_is_read_only("/data/shop.db?mode=ro"));
        assert!(!connection_string_is_read_only("/data/shop.db?mode=rwc"));
        let (config, _) = parse_connection(url, None).unwrap();
        assert!(options_are_read_only(config.get_options()));
    }

    #[test]
    fn proxy_user_becomes_role_option() {
        let (config, _) = parse_connection(
            "postgres://user@localhost/app?options=-c%20default_transaction_read_only%3Don&proxy_user=app%20user",
            None,
        )
        .unwrap();
        assert_eq!(
            config.get_options(),
            Some("-c default_transaction_read_only=on -c role=app\\ user")
        );
        assert!(options_are_read_only(config.get_options()));
        let (config, _) =
            parse_connection("postgres://user@localhost/app?proxy_user=", None).unwrap();
        assert_eq!(config.get_options(), None);
    }

    #[test]
    fn pool_keys_isolate_credentials_and_databases() {
        let first = "postgresql://user:first@localhost/app";
        let second = "postgresql://user:second@localhost/app";
        assert_ne!(connection_key(first, None), connection_key(second, None));
        assert_ne!(
            connection_key(first, None),
            connection_key(first, Some("other"))
        );
        assert!(!connection_key(first, None).contains("first"));
    }

    #[test]
    fn tunnel_retains_tls_hostname() {
        let (config, _) = parse_connection(
            "postgresql://user@db.example.com:12345/app?hostaddr=127.0.0.1&sslmode=verify-full",
            None,
        )
        .unwrap();
        assert_eq!(
            config.get_hosts(),
            &[tokio_postgres::config::Host::Tcp("db.example.com".into())]
        );
        assert_eq!(config.get_hostaddrs()[0].to_string(), "127.0.0.1");
        assert_eq!(config.get_ports(), &[12345]);
    }

    #[test]
    fn extracts_tls_files_schema_and_drops_client_only_params() {
        let (config, tls) = parse_connection(
            "postgresql://u@h/app?sslmode=verify-ca&sslrootcert=~/ca.pem&sslcert=/c.pem&sslkey=/k.pem&sslpassword=pw&schema=my%20app&pgbouncer=true&connection_limit=1&options=-c%20statement_timeout%3D5s",
            None,
        )
        .unwrap();
        assert_eq!(
            tls,
            PgTls {
                mode: SslMode::VerifyCa,
                root_cert: Some("~/ca.pem".into()),
                cert: Some("/c.pem".into()),
                key: Some("/k.pem".into()),
                password: Some("pw".into()),
            }
        );
        assert_eq!(
            config.get_options(),
            Some("-c statement_timeout=5s -c search_path=my\\ app")
        );
        assert_eq!(
            parse_connection("postgres://u@h/app?sslmode=allow", None)
                .unwrap()
                .1
                .mode
                .as_url_param(),
            "disable"
        );
    }

    #[test]
    fn tls_modes_follow_libpq_semantics() {
        for mode in [
            SslMode::Prefer,
            SslMode::Require,
            SslMode::VerifyCa,
            SslMode::VerifyFull,
        ] {
            assert!(tls_connector(&PgTls {
                mode,
                ..PgTls::default()
            })
            .is_ok());
        }
        let missing = PgTls {
            mode: SslMode::VerifyFull,
            root_cert: Some("/does/not/exist.pem".into()),
            ..PgTls::default()
        };
        assert!(tls_connector(&missing)
            .err()
            .is_some_and(|e| e.contains("sslrootcert")));
        let without_key = PgTls {
            cert: Some("/does/not/exist.pem".into()),
            ..PgTls::default()
        };
        assert!(tls_connector(&without_key).is_err());
    }

    #[tokio::test]
    #[ignore]
    async fn live_tls_modes_and_client_certificates() {
        let dir = std::env::var("L8DB_E2E_PG_TLS_DIR").unwrap_or_else(|_| "/tmp/l8db-pgtls".into());
        let port = std::env::var("L8DB_E2E_PG_TLS_PORT").unwrap_or_else(|_| "55460".into());
        let connect = |user: &str, host: &str, query: String| {
            let url =
                format!("postgresql://{user}@{host}:{port}/postgres?hostaddr=127.0.0.1&{query}");
            async move {
                let (config, tls) = parse_connection(&url, None)?;
                let client = super::super::execution::connect_postgres(&config, &tls).await?;
                client
                    .query_one(
                        "SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()",
                        &[],
                    )
                    .await
                    .map(|row| row.get::<_, bool>(0))
                    .map_err(|e| e.to_string())
            }
        };
        let ca = format!("sslrootcert={dir}/ca.pem");
        assert_eq!(
            connect("postgres:testpw", "localhost", "sslmode=require".into()).await,
            Ok(true)
        );
        assert_eq!(
            connect("postgres:testpw", "localhost", "sslmode=prefer".into()).await,
            Ok(true)
        );
        assert_eq!(
            connect("postgres:testpw", "localhost", "sslmode=disable".into()).await,
            Ok(false)
        );
        assert!(connect(
            "postgres:testpw",
            "pg.l8db.test",
            "sslmode=verify-full".into()
        )
        .await
        .is_err());
        assert_eq!(
            connect(
                "postgres:testpw",
                "pg.l8db.test",
                format!("sslmode=verify-full&{ca}")
            )
            .await,
            Ok(true)
        );
        assert!(connect(
            "postgres:testpw",
            "localhost",
            format!("sslmode=verify-full&{ca}")
        )
        .await
        .is_err());
        assert_eq!(
            connect(
                "postgres:testpw",
                "localhost",
                format!("sslmode=verify-ca&{ca}")
            )
            .await,
            Ok(true)
        );
        assert_eq!(
            connect(
                "postgres:testpw",
                "localhost",
                format!("sslmode=require&{ca}")
            )
            .await,
            Ok(true)
        );
        assert_eq!(
            connect(
                "certuser",
                "pg.l8db.test",
                format!(
                    "sslmode=verify-full&{ca}&sslcert={dir}/client.pem&sslkey={dir}/client.pk8.pem"
                )
            )
            .await,
            Ok(true)
        );
        assert_eq!(
            connect(
                "certuser",
                "localhost",
                format!("sslmode=require&sslcert={dir}/client.p12&sslpassword=secret")
            )
            .await,
            Ok(true)
        );
        assert!(connect("certuser", "localhost", "sslmode=require".into())
            .await
            .is_err());
        let rsa = connect(
            "certuser",
            "localhost",
            format!("sslmode=require&sslcert={dir}/client.pem&sslkey={dir}/client.key"),
        )
        .await;
        assert!(rsa.is_ok() || rsa.unwrap_err().contains("PKCS#8"));
    }

    #[test]
    fn rejects_invalid_protocol_and_ssl() {
        assert!(parse_connection("https://example.com", None).is_err());
        assert!(parse_connection("postgres://user@host/app?sslmode=invalid", None).is_err());
        assert!(serde_json::from_str::<SslMode>("\"require\"").is_ok());
    }

    #[tokio::test]
    #[ignore = "needs the Postgres lab (L8DB_E2E_PG_URL)"]
    async fn read_only_session_blocks_writing_functions_until_lifted() {
        use crate::db::{create_adapter_from_string, pool::create_pool_state, DatabaseKind};
        let url = std::env::var("L8DB_E2E_PG_URL")
            .unwrap_or_else(|_| "postgresql://postgres:testpw@127.0.0.1:5433/testdb".to_string());
        let separator = if url.contains('?') { '&' } else { '?' };
        let locked = format!("{url}{separator}options=-c%20default_transaction_read_only%3Don");
        assert!(connection_string_is_read_only(&locked));
        let pool = create_pool_state();
        let adapter = |value: &str| {
            create_adapter_from_string(DatabaseKind::Postgres, value, None, pool.clone()).unwrap()
        };
        for sql in [
            "DROP TABLE IF EXISTS l8db_ro_probe CASCADE",
            "CREATE TABLE l8db_ro_probe (id int)",
            "CREATE OR REPLACE FUNCTION l8db_ro_write() RETURNS int LANGUAGE sql AS 'INSERT INTO l8db_ro_probe VALUES (1) RETURNING id'",
        ] {
            adapter(&url).execute_query(sql).await.unwrap();
        }
        let error = adapter(&locked)
            .execute_query("SELECT l8db_ro_write()")
            .await
            .unwrap_err();
        assert!(
            error.starts_with("Verbindung ist schreibgeschützt"),
            "{error}"
        );
        assert!(error.contains("SQLSTATE 25006"), "{error}");
        adapter(&url)
            .execute_query("SELECT l8db_ro_write()")
            .await
            .unwrap();
        assert!(adapter(&locked)
            .execute_query("SELECT l8db_ro_write()")
            .await
            .is_err());
        let count = adapter(&url)
            .execute_query("SELECT count(*)::int AS n FROM l8db_ro_probe")
            .await
            .unwrap();
        assert_eq!(count.rows[0]["n"].to_string().trim_matches('"'), "1");
        for sql in ["DROP FUNCTION l8db_ro_write()", "DROP TABLE l8db_ro_probe"] {
            adapter(&url).execute_query(sql).await.unwrap();
        }
    }
}
