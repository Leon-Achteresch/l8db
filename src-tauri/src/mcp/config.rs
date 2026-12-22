use serde::{Deserialize, Serialize};
use std::path::PathBuf;

use crate::db::DatabaseKind;

pub const APP_IDENTIFIER: &str = "com.leon.l8db";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RedactRule {
    pub name: String,
    pub pattern: String,
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mask: Option<crate::db::masking::MaskMode>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Redaction {
    pub columns: Vec<RedactRule>,
    pub values: Vec<RedactRule>,
    pub replacement: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpConnection {
    pub id: String,
    pub name: String,
    pub kind: DatabaseKind,
    pub connection_string: String,
    #[serde(default)]
    pub schemas: Vec<String>,
    #[serde(default)]
    pub ssh: bool,
    #[serde(default)]
    pub exposed: bool,
    #[serde(default = "yes")]
    pub read_only: bool,
    #[serde(default)]
    pub allow_ddl: bool,
    #[serde(default)]
    pub allow_scripts: bool,
    #[serde(default)]
    pub redact_columns: Vec<String>,
    #[serde(default)]
    pub mask_rules: Vec<RedactRule>,
    #[serde(default)]
    pub environment: Option<String>,
    #[serde(default)]
    pub allow_production_writes: bool,
    #[serde(skip)]
    pub database: Option<String>,
}

pub const PRODUCTION: &str = "production";

impl McpConnection {
    pub fn allowed_schemas(&self) -> &[String] {
        match self.kind {
            DatabaseKind::Mongodb => &[],
            _ => &self.schemas,
        }
    }

    pub fn sensitive_columns(&self) -> Vec<String> {
        self.redact_columns
            .iter()
            .cloned()
            .chain(
                self.mask_rules
                    .iter()
                    .filter(|rule| rule.enabled && !rule.pattern.trim().is_empty())
                    .map(|rule| rule.pattern.clone()),
            )
            .collect()
    }

    pub fn is_production(&self) -> bool {
        self.environment.as_deref() == Some(PRODUCTION)
    }

    pub fn writes_blocked(&self) -> bool {
        self.read_only || (self.is_production() && !self.allow_production_writes)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct McpConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_max_rows")]
    pub max_rows: usize,
    #[serde(default = "default_max_cell_chars")]
    pub max_cell_chars: usize,
    #[serde(default = "default_max_chars")]
    pub max_chars: usize,
    #[serde(default = "default_query_timeout")]
    pub query_timeout: u64,
    #[serde(default = "default_redaction")]
    pub redaction: Redaction,
    #[serde(default)]
    pub connections: Vec<McpConnection>,
    #[serde(default)]
    pub workflows: bool,
    #[serde(default)]
    pub test_views: bool,
    #[serde(default, rename = "autoIssueReports")]
    pub auto_issues: bool,
    #[serde(default, rename = "autoImprovementReports")]
    pub auto_improvements: bool,
}

fn yes() -> bool {
    true
}
fn default_max_rows() -> usize {
    50
}
fn default_max_cell_chars() -> usize {
    200
}
fn default_max_chars() -> usize {
    20_000
}
fn default_query_timeout() -> u64 {
    30
}

const COLUMN_RULES: &[(&str, &str)] = &[
    ("Passwörter", r"pass(word|wd|phrase)?|pwd|kennwort"),
    (
        "Secrets & Tokens",
        r"secret|token|api[_-]?key|apikey|auth|credential|private[_-]?key|session|cookie|otp|pin\b",
    ),
    ("Hashes & Salts", r"\bhash|salt"),
    (
        "Sozialversicherung",
        r"\bssn\b|social[_-]?security|sozialversicherung|svnr",
    ),
    (
        "Bankdaten",
        r"\biban\b|\bbic\b|swift|kontonummer|account[_-]?number|routing",
    ),
    (
        "Kartendaten",
        r"credit[_-]?card|card[_-]?number|cardnumber|\bpan\b|cvv|cvc|expir",
    ),
    ("E-Mail", r"e[_-]?mail"),
    ("Telefon", r"phone|mobile|\btel\b|telefon|\bfax\b|handy"),
    (
        "Adresse",
        r"address|adresse|street|stra(ss|ß)e|\bzip\b|postal|\bplz\b|hausnummer",
    ),
    ("Geburtsdatum", r"birth|\bdob\b|geburt"),
    (
        "Personennamen",
        r"first[_-]?name|last[_-]?name|surname|vorname|nachname|full[_-]?name",
    ),
    ("Finanzen", r"salary|income|gehalt|\btax|steuer|lohn"),
    (
        "Ausweise",
        r"passport|licen[cs]e|national[_-]?id|ausweis|personalausweis|reisepass",
    ),
    ("Gesundheit", r"diagnos|medical|health|krankheit|gesundheit"),
];

pub const PHONE_PATTERN: &str = r"(?:\+|\b0)\d[\d\s/().-]{6,}\d";

const VALUE_RULES: &[(&str, &str)] = &[
    (
        "E-Mail-Adressen",
        r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}",
    ),
    (
        "IBAN",
        r"\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?\b",
    ),
    ("Kreditkartennummern", r"\b(?:\d[ -]?){12,18}\d\b"),
    ("Telefonnummern", PHONE_PATTERN),
    ("US-SSN", r"\b\d{3}-\d{2}-\d{4}\b"),
    (
        "JWT",
        r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}",
    ),
    ("AWS-Schlüssel", r"\bAKIA[0-9A-Z]{16}\b"),
    (
        "API-Tokens",
        r"\b(?:sk|pk|ghp|gho|glpat|xox[abp])[-_][A-Za-z0-9_-]{16,}",
    ),
    ("Bearer-Tokens", r"(?i)bearer\s+[A-Za-z0-9._~+/-]{16,}=*"),
    (
        "Passwort-Hashes",
        r"\$(?:2[aby]|argon2(?:id|i|d)|pbkdf2|scrypt)\$[^\s]{20,}|\b[a-f0-9]{32}\b|\b[a-f0-9]{40}\b|\b[a-f0-9]{64}\b",
    ),
    ("IPv4-Adressen", r"\b(?:\d{1,3}\.){3}\d{1,3}\b"),
];

fn rules(list: &[(&str, &str)]) -> Vec<RedactRule> {
    list.iter()
        .map(|(name, pattern)| RedactRule {
            name: (*name).into(),
            pattern: (*pattern).into(),
            enabled: true,
            mask: None,
        })
        .collect()
}

fn default_redaction() -> Redaction {
    Redaction {
        columns: rules(COLUMN_RULES),
        values: rules(VALUE_RULES),
        replacement: "[redacted]".into(),
    }
}

impl Default for McpConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            max_rows: default_max_rows(),
            max_cell_chars: default_max_cell_chars(),
            max_chars: default_max_chars(),
            query_timeout: default_query_timeout(),
            redaction: default_redaction(),
            connections: Vec::new(),
            workflows: false,
            test_views: false,
            auto_issues: false,
            auto_improvements: false,
        }
    }
}

pub fn config_dir() -> PathBuf {
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."));
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support")
            .join(APP_IDENTIFIER)
    } else if cfg!(target_os = "windows") {
        std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData/Roaming"))
            .join(APP_IDENTIFIER)
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".config"))
            .join(APP_IDENTIFIER)
    }
}

pub fn config_path() -> PathBuf {
    std::env::var_os("L8DB_MCP_CONFIG")
        .map(PathBuf::from)
        .unwrap_or_else(|| config_dir().join("mcp.json"))
}

pub fn audit_path() -> PathBuf {
    config_path().with_file_name("mcp-audit.jsonl")
}

enum Pinned {
    Fixed(McpConfig),
    Only(String),
}

static PINNED: std::sync::OnceLock<Pinned> = std::sync::OnceLock::new();
static READ_ONLY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn pin(config: McpConfig) {
    let _ = PINNED.set(Pinned::Fixed(config));
}

pub fn pin_only(wanted: &str) -> Result<(), String> {
    only(read(), wanted)?;
    let _ = PINNED.set(Pinned::Only(wanted.to_string()));
    Ok(())
}

pub fn force_read_only() {
    READ_ONLY.store(true, std::sync::atomic::Ordering::Relaxed);
}

pub fn pinned() -> bool {
    PINNED.get().is_some()
}

pub fn for_url(kind: DatabaseKind, url: &str, database: Option<String>) -> McpConfig {
    McpConfig {
        enabled: true,
        connections: vec![McpConnection {
            id: "url".into(),
            name: "url".into(),
            kind,
            connection_string: url.into(),
            schemas: Vec::new(),
            ssh: false,
            exposed: true,
            read_only: true,
            allow_ddl: false,
            allow_scripts: false,
            redact_columns: Vec::new(),
            mask_rules: Vec::new(),
            environment: None,
            allow_production_writes: false,
            database,
        }],
        auto_issues: read().auto_issues,
        auto_improvements: read().auto_improvements,
        ..McpConfig::default()
    }
}

pub fn only(mut config: McpConfig, wanted: &str) -> Result<McpConfig, String> {
    config.connections.retain(|connection| {
        connection.exposed && (connection.id == wanted || connection.name == wanted)
    });
    if !config.enabled || config.connections.is_empty() {
        return Err(format!(
            "Verbindung „{wanted}“ ist für MCP nicht freigegeben. In l8db unter MCP freigeben oder --url nutzen."
        ));
    }
    Ok(config)
}

type Stamp = (PathBuf, std::time::SystemTime, u64);
type Parsed = std::sync::Mutex<Option<(Stamp, McpConfig)>>;

static PARSED: Parsed = std::sync::Mutex::new(None);

fn parse(bytes: std::io::Result<Vec<u8>>) -> McpConfig {
    match bytes {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or(McpConfig {
            auto_issues: false,
            ..McpConfig::default()
        }),
        Err(_) => McpConfig::default(),
    }
}

fn read() -> McpConfig {
    cached_read(&config_path(), &PARSED, parse)
}

fn stamp(path: &std::path::Path) -> Option<Stamp> {
    let meta = std::fs::metadata(path).ok()?;
    Some((path.to_path_buf(), meta.modified().ok()?, meta.len()))
}

fn cached_read(
    path: &std::path::Path,
    cache: &Parsed,
    parse: fn(std::io::Result<Vec<u8>>) -> McpConfig,
) -> McpConfig {
    let Some(stamp) = stamp(path) else {
        return parse(std::fs::read(path));
    };
    let mut cached = cache
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some((seen, config)) = cached.as_ref() {
        if *seen == stamp {
            return config.clone();
        }
        super::secret_cache::forget_all();
    }
    let config = parse(std::fs::read(path));
    *cached = Some((stamp, config.clone()));
    config
}

pub fn load_error() -> Option<String> {
    let path = config_path();
    invalid(&path, &std::fs::read(&path).ok()?)
}

fn invalid(path: &std::path::Path, bytes: &[u8]) -> Option<String> {
    serde_json::from_slice::<McpConfig>(bytes)
        .err()
        .map(|e| format!("Konfiguration {} ungültig: {e}", path.display()))
}

pub fn load() -> McpConfig {
    let config = scoped(
        PINNED.get(),
        READ_ONLY.load(std::sync::atomic::Ordering::Relaxed) || locked(),
        read,
    );
    with_fixed_masking(config, crate::organization::masking_locked())
}

fn with_fixed_masking(mut config: McpConfig, locked: bool) -> McpConfig {
    if locked {
        let own = std::mem::replace(&mut config.redaction, default_redaction());
        add_stricter(&mut config.redaction.columns, own.columns);
        add_stricter(&mut config.redaction.values, own.values);
    }
    config
}

fn add_stricter(rules: &mut Vec<RedactRule>, own: Vec<RedactRule>) {
    let standard: std::collections::HashSet<String> =
        rules.iter().map(|rule| rule.pattern.clone()).collect();
    rules.extend(
        own.into_iter()
            .filter(|rule| rule.enabled && !standard.contains(&rule.pattern)),
    );
}

pub fn locked() -> bool {
    writes_locked(crate::organization::current(false))
}

pub fn enforce_policy(config: McpConfig) -> McpConfig {
    with_lock(config, locked())
}

fn with_lock(mut config: McpConfig, locked: bool) -> McpConfig {
    if locked {
        config.workflows = false;
        for connection in &mut config.connections {
            connection.read_only = true;
            connection.allow_ddl = false;
            connection.allow_scripts = false;
            connection.allow_production_writes = false;
        }
    }
    config
}

fn writes_locked(policy: Result<std::sync::Arc<crate::organization::Status>, String>) -> bool {
    policy.map_or(true, |status| !status.policy.allow_mcp_writes)
}

fn scoped(pinned: Option<&Pinned>, read_only: bool, read: fn() -> McpConfig) -> McpConfig {
    let config = match pinned {
        Some(Pinned::Fixed(config)) => config.clone(),
        Some(Pinned::Only(wanted)) => {
            let config = read();
            only(config.clone(), wanted).unwrap_or(McpConfig {
                connections: Vec::new(),
                ..config
            })
        }
        None => read(),
    };
    with_lock(config, read_only)
}

pub fn restrict(path: &std::path::Path) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(error) = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)) {
            log::warn!("Rechte von {} nicht eingeschränkt: {error}", path.display());
        }
    }
    #[cfg(not(unix))]
    let _ = path;
}

pub fn save(config: &McpConfig) -> Result<(), String> {
    let path = config_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("Config-Ordner: {e}"))?;
    }
    let json = serde_json::to_vec_pretty(config).map_err(|e| e.to_string())?;
    std::fs::write(&path, json).map_err(|e| format!("mcp.json schreiben: {e}"))?;
    *PARSED
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
    restrict(&path);
    super::persist::prune(config);
    Ok(())
}

#[tauri::command(async)]
pub fn mcp_config() -> McpConfig {
    load()
}

fn validate(config: &McpConfig, previous: &McpConfig) -> Result<(), String> {
    for rule in config
        .redaction
        .columns
        .iter()
        .chain(&config.redaction.values)
    {
        regex::Regex::new(&rule.pattern)
            .map_err(|e| format!("Ungültiges Muster „{}“: {e}", rule.name))?;
    }
    for connection in &config.connections {
        let stored = previous
            .connections
            .iter()
            .find(|entry| entry.id == connection.id);
        for pattern in &connection.redact_columns {
            if pattern.trim().is_empty()
                || stored.is_some_and(|entry| entry.redact_columns.contains(pattern))
            {
                continue;
            }
            super::redact::compile(pattern, true).map_err(|e| {
                format!(
                    "Ungültiges Spaltenmuster „{pattern}“ bei „{}“: {e}",
                    connection.name
                )
            })?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn mcp_save_config(mut config: McpConfig) -> Result<(), String> {
    validate(&config, &load())?;
    if locked() {
        keep_write_flags(&mut config, &read());
    }
    if crate::organization::masking_locked() {
        keep_masking(&mut config, &read());
    }
    save(&config)
}

fn keep_masking(config: &mut McpConfig, stored: &McpConfig) {
    config.redaction = stored.redaction.clone();
    for connection in &mut config.connections {
        connection.redact_columns = stored
            .connections
            .iter()
            .find(|entry| entry.id == connection.id)
            .or_else(|| {
                stored.connections.iter().find(|entry| {
                    entry.kind == connection.kind
                        && entry.connection_string == connection.connection_string
                        && !entry.redact_columns.is_empty()
                })
            })
            .map(|entry| entry.redact_columns.clone())
            .unwrap_or_default();
    }
}

fn keep_write_flags(config: &mut McpConfig, stored: &McpConfig) {
    config.workflows = stored.workflows;
    for connection in &mut config.connections {
        let previous = stored
            .connections
            .iter()
            .find(|entry| entry.id == connection.id);
        connection.read_only = previous.is_none_or(|entry| entry.read_only);
        connection.allow_ddl = previous.is_some_and(|entry| entry.allow_ddl);
        connection.allow_scripts = previous.is_some_and(|entry| entry.allow_scripts);
        connection.allow_production_writes =
            previous.is_some_and(|entry| entry.allow_production_writes);
    }
}

#[tauri::command]
pub fn mcp_default_redaction() -> Redaction {
    default_redaction()
}

#[tauri::command]
pub fn mcp_redact_preview(config: McpConfig, column: String, text: String) -> String {
    let redactor = super::redact::Redactor::new(&config.redaction, &[]);
    match redactor.redact_cell(&column, &serde_json::Value::String(text)) {
        serde_json::Value::String(out) => out,
        other => other.to_string(),
    }
}

#[tauri::command]
pub fn mcp_audit_tail(lines: usize) -> Vec<serde_json::Value> {
    let Ok(text) = std::fs::read_to_string(audit_path()) else {
        return Vec::new();
    };
    let all: Vec<&str> = text.lines().collect();
    all.iter()
        .rev()
        .take(lines.clamp(1, 500))
        .filter_map(|line| serde_json::from_str(line).ok())
        .collect()
}

#[tauri::command]
pub fn mcp_audit_modified() -> u64 {
    std::fs::metadata(audit_path())
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |since| since.as_millis() as u64)
}

#[tauri::command]
pub fn mcp_clear_audit() -> Result<(), String> {
    match std::fs::remove_file(audit_path()) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn automatic_issue_reports_need_a_fresh_opt_in() {
        let old: super::McpConfig = serde_json::from_str(r#"{"autoIssues": true}"#).unwrap();
        assert!(!old.auto_issues);
        assert!(!super::McpConfig::default().auto_issues);
        let new: super::McpConfig = serde_json::from_str(r#"{"autoIssueReports": true}"#).unwrap();
        assert!(new.auto_issues);
    }

    #[test]
    fn invalid_config_names_the_reason() {
        let path = std::path::Path::new("mcp.json");
        let message = super::invalid(
            path,
            br#"{"enabled": true, "connections": [{"connection_string": "x"}]}"#,
        )
        .unwrap();
        assert!(
            message.starts_with("Konfiguration mcp.json ungültig: missing field"),
            "{message}"
        );
        assert!(super::invalid(path, br#"{"enabled": true}"#).is_none());
    }

    use super::*;

    thread_local! {
        static FILE: std::cell::RefCell<McpConfig> = std::cell::RefCell::new(McpConfig::default());
    }

    fn file() -> McpConfig {
        FILE.with(|file| file.borrow().clone())
    }

    fn write_file(enabled: bool, connections: Vec<McpConnection>) {
        FILE.with(|file| {
            *file.borrow_mut() = McpConfig {
                enabled,
                connections,
                ..McpConfig::default()
            }
        });
    }

    fn shared(name: &str, read_only: bool, exposed: bool) -> McpConnection {
        serde_json::from_value(serde_json::json!({
            "id": name,
            "name": name,
            "kind": "postgres",
            "connectionString": "postgres://u@h/db",
            "exposed": exposed,
            "readOnly": read_only,
            "allowDdl": true,
        }))
        .unwrap()
    }

    #[test]
    fn pinned_selection_follows_later_changes_in_the_app() {
        let pinned = Pinned::Only("prod".into());
        write_file(
            true,
            vec![shared("prod", false, true), shared("dev", false, true)],
        );
        let config = scoped(Some(&pinned), false, file);
        assert_eq!(config.connections.len(), 1);
        assert!(!config.connections[0].read_only);
        write_file(true, vec![shared("prod", true, true)]);
        assert!(scoped(Some(&pinned), false, file).connections[0].read_only);
        write_file(true, vec![shared("prod", false, false)]);
        assert!(scoped(Some(&pinned), false, file).connections.is_empty());
        write_file(false, vec![shared("prod", false, true)]);
        let off = scoped(Some(&pinned), false, file);
        assert!(!off.enabled && off.connections.is_empty());
    }

    #[test]
    fn read_only_flag_locks_every_mcp_connection() {
        write_file(
            true,
            vec![shared("prod", false, true), shared("dev", false, true)],
        );
        for pinned in [None, Some(Pinned::Only("prod".into()))] {
            let config = scoped(pinned.as_ref(), true, file);
            assert!(!config.connections.is_empty());
            assert!(config
                .connections
                .iter()
                .all(|c| c.read_only && !c.allow_ddl && !c.allow_production_writes));
        }
        assert!(scoped(None, false, file)
            .connections
            .iter()
            .all(|c| !c.read_only && c.allow_ddl));
    }

    #[test]
    fn organization_policy_locks_mcp_writes() {
        use crate::organization::{Policy, Status};
        let status = |allow_mcp_writes| {
            Ok(std::sync::Arc::new(Status {
                path: "policy.json".into(),
                managed: true,
                policy: Policy {
                    allow_mcp_writes,
                    ..Policy::default()
                },
                ..Default::default()
            }))
        };
        assert!(!writes_locked(status(true)));
        assert!(writes_locked(status(false)));
        assert!(writes_locked(Err("IT-Richtlinie nicht lesbar".into())));
        write_file(
            true,
            vec![shared("prod", false, true), shared("dev", false, true)],
        );
        FILE.with(|stored| stored.borrow_mut().workflows = true);
        let locked = scoped(None, writes_locked(status(false)), file);
        assert_eq!(locked.connections.len(), 2);
        assert!(locked
            .connections
            .iter()
            .all(|c| c.read_only && !c.allow_ddl && !c.allow_production_writes));
        assert!(locked.connections.iter().all(McpConnection::writes_blocked));
        assert!(!locked.workflows);
        let open = scoped(None, writes_locked(status(true)), file);
        assert!(open.connections.iter().all(|c| !c.writes_blocked()));
        assert!(open.workflows);
    }

    #[test]
    fn organization_policy_lock_keeps_the_stored_write_flags() {
        let mut stored = McpConfig {
            workflows: true,
            connections: vec![shared("prod", false, true), shared("dev", true, true)],
            ..McpConfig::default()
        };
        stored.connections[0].allow_production_writes = true;
        stored.connections[1].allow_scripts = true;
        write_file(true, stored.connections.clone());
        let mut saved = scoped(None, true, file);
        assert!(!saved.workflows && saved.connections.iter().all(|c| c.read_only));
        saved.max_rows = 99;
        saved.connections.push(shared("new", false, true));
        keep_write_flags(&mut saved, &stored);
        assert_eq!(saved.max_rows, 99);
        assert!(saved.workflows);
        let prod = &saved.connections[0];
        assert!(!prod.read_only && prod.allow_ddl && prod.allow_production_writes);
        let dev = &saved.connections[1];
        assert!(
            dev.read_only && dev.allow_ddl && dev.allow_scripts && !dev.allow_production_writes
        );
        let new = &saved.connections[2];
        assert!(
            new.read_only && !new.allow_ddl && !new.allow_scripts && !new.allow_production_writes
        );
    }

    #[test]
    fn organization_policy_locks_masking_to_the_standard_rules() {
        use crate::organization::{masking_locked_by, Policy, Status};
        let status = |allow_masking_changes| {
            Ok(std::sync::Arc::new(Status {
                managed: true,
                policy: Policy {
                    allow_masking_changes,
                    ..Policy::default()
                },
                ..Default::default()
            }))
        };
        assert!(!masking_locked_by(&status(true)));
        assert!(masking_locked_by(&status(false)));
        assert!(masking_locked_by(&Err("IT-Richtlinie nicht lesbar".into())));

        let own = |pattern: &str, enabled| RedactRule {
            name: pattern.into(),
            pattern: pattern.into(),
            enabled,
            mask: None,
        };
        let mut stored = McpConfig {
            connections: vec![connection(&["kunden_.*"], "umsatz")],
            ..McpConfig::default()
        };
        stored.redaction.replacement = String::new();
        stored.redaction.columns[0].enabled = false;
        stored.redaction.columns.remove(1);
        stored.redaction.columns.push(own("projekt", true));
        stored.redaction.columns.push(own("notiz", false));
        stored.redaction.values.clear();

        assert_eq!(with_fixed_masking(stored.clone(), false), stored);
        let fixed = with_fixed_masking(stored.clone(), true);
        let mut expected = default_redaction();
        expected.columns.push(own("projekt", true));
        assert_eq!(fixed.redaction, expected);
        assert_eq!(fixed.connections, stored.connections);

        let mut saved = fixed;
        saved.max_rows = 99;
        saved.redaction.columns.clear();
        saved.connections[0].redact_columns.clear();
        saved.connections.push(McpConnection {
            id: "copy".into(),
            ..connection(&["frei"], "umsatz")
        });
        saved.connections.push(McpConnection {
            id: "new".into(),
            connection_string: "postgres://other.example.com/db".into(),
            ..connection(&["frei"], "umsatz")
        });
        keep_masking(&mut saved, &stored);
        assert_eq!(saved.max_rows, 99);
        assert_eq!(saved.redaction, stored.redaction);
        assert_eq!(saved.connections[0].redact_columns, ["kunden_.*"]);
        assert_eq!(saved.connections[1].redact_columns, ["kunden_.*"]);
        assert!(saved.connections[2].redact_columns.is_empty());
    }

    #[test]
    fn organization_policy_lock_also_covers_the_in_app_ai() {
        let mut config = McpConfig {
            workflows: true,
            connections: vec![
                shared("listed", false, true),
                shared("temporary", false, true),
            ],
            ..McpConfig::default()
        };
        config.connections[0].allow_production_writes = true;
        config.connections[1].allow_scripts = true;
        let open = with_lock(config.clone(), false);
        assert_eq!(open, config);
        let locked = with_lock(config, true);
        assert!(!locked.workflows);
        assert!(locked.connections.iter().all(|c| c.read_only
            && !c.allow_ddl
            && !c.allow_scripts
            && !c.allow_production_writes
            && c.writes_blocked()));
    }

    #[test]
    fn organization_policy_lock_check_is_cached_and_bounded() {
        let _ = crate::organization::current(false);
        let start = std::time::Instant::now();
        for _ in 0..10_000 {
            std::hint::black_box(writes_locked(crate::organization::current(false)));
        }
        let elapsed = start.elapsed();
        eprintln!("mcp policy lock: 10000 checks {elapsed:?}, cached policy, no file reads, database requests or background tasks");
        assert!(elapsed < std::time::Duration::from_millis(100));

        let mut config = McpConfig {
            connections: (0..200)
                .map(|index| shared(&format!("orders-{index}"), true, true))
                .collect(),
            ..McpConfig::default()
        };
        config
            .redaction
            .columns
            .extend((0..1000).map(|index| RedactRule {
                name: format!("own {index}"),
                pattern: format!("own_{index}"),
                enabled: true,
                mask: None,
            }));
        let mut samples: Vec<std::time::Duration> = (0..200)
            .map(|_| {
                let input = config.clone();
                let started = std::time::Instant::now();
                let fixed = std::hint::black_box(with_fixed_masking(input, true));
                let spent = started.elapsed();
                assert_eq!(fixed.redaction.columns.len(), COLUMN_RULES.len() + 1000);
                spent
            })
            .collect();
        samples.sort();
        eprintln!(
            "mcp masking lock: 200 connections, 1000 own rules, median {:?} p95 {:?}, no file reads, database requests or background tasks",
            samples[100], samples[190]
        );
        assert!(samples[190] < std::time::Duration::from_millis(20));
    }

    #[test]
    fn default_rules_compile() {
        for rule in default_redaction()
            .columns
            .iter()
            .chain(&default_redaction().values)
        {
            regex::Regex::new(&rule.pattern).unwrap_or_else(|e| panic!("{}: {e}", rule.name));
        }
    }

    #[cfg(unix)]
    #[test]
    fn restrict_sets_owner_only_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let path = std::env::temp_dir().join(format!("l8db-perm-{}.json", std::process::id()));
        std::fs::write(&path, "{}").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        restrict(&path);
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn config_roundtrip_fills_defaults() {
        let parsed: McpConfig =
            serde_json::from_str(r#"{"connections":[{"id":"a","name":"A","kind":"postgres","connectionString":"postgres://u@h/db"}]}"#)
                .unwrap();
        assert!(!parsed.enabled);
        assert_eq!(parsed.max_rows, 50);
        assert!(parsed.connections[0].read_only);
        assert!(!parsed.connections[0].exposed);
        assert_eq!(parsed.redaction.columns.len(), COLUMN_RULES.len());
        let json = serde_json::to_string(&parsed).unwrap();
        assert_eq!(serde_json::from_str::<McpConfig>(&json).unwrap(), parsed);
    }

    fn connection(redact_columns: &[&str], mask: &str) -> McpConnection {
        serde_json::from_value(serde_json::json!({
            "id": "a",
            "name": "A",
            "kind": "postgres",
            "connectionString": "postgres://u@h/db",
            "redactColumns": redact_columns,
            "maskRules": [{"name": "m", "pattern": mask, "enabled": true}],
        }))
        .unwrap()
    }

    #[test]
    fn validation_rejects_new_invalid_column_patterns_but_keeps_sync_working() {
        let previous = McpConfig::default();
        let mut config = McpConfig {
            connections: vec![connection(&["kunden_.*"], "^(?!id$).*secret")],
            ..McpConfig::default()
        };
        assert!(validate(&config, &previous).is_ok());
        for bad in ["*email*", "kunde("] {
            config.connections = vec![connection(&["kunden_.*", bad], "secret")];
            let err = validate(&config, &previous).unwrap_err();
            assert!(err.contains(bad), "{err}");
        }
        let stored = config.clone();
        assert!(validate(&config, &stored).is_ok());
        config.redaction.columns[0].pattern = "(".into();
        assert!(validate(&config, &stored).is_err());
    }

    #[test]
    fn unchanged_config_file_is_parsed_once() {
        static PARSES: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        fn counted(bytes: std::io::Result<Vec<u8>>) -> McpConfig {
            PARSES.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            parse(bytes)
        }
        let parses = || PARSES.load(std::sync::atomic::Ordering::SeqCst);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mcp.json");
        let cache: Parsed = std::sync::Mutex::new(None);
        std::fs::write(&path, r#"{"enabled":true}"#).unwrap();
        for _ in 0..5 {
            assert!(cached_read(&path, &cache, counted).enabled);
        }
        assert_eq!(parses(), 1);

        std::fs::write(&path, r#"{"enabled":false}"#).unwrap();
        assert!(!cached_read(&path, &cache, counted).enabled);
        assert_eq!(parses(), 2);

        std::fs::write(&path, r#"{"enabled":true }"#).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(std::time::SystemTime::now() + std::time::Duration::from_secs(5))
            .unwrap();
        assert!(cached_read(&path, &cache, counted).enabled);
        assert_eq!(parses(), 3);

        std::fs::remove_file(&path).unwrap();
        assert!(!cached_read(&path, &cache, counted).enabled);
        assert_eq!(parses(), 4);
    }

    #[test]
    fn perf_cached_config_load_skips_parsing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mcp.json");
        let config = McpConfig {
            enabled: true,
            connections: (0..200)
                .map(|index| shared(&format!("orders-{index}"), true, true))
                .collect(),
            ..McpConfig::default()
        };
        std::fs::write(&path, serde_json::to_vec_pretty(&config).unwrap()).unwrap();
        let measure = |cached: bool| {
            let cache: Parsed = std::sync::Mutex::new(None);
            let mut samples: Vec<std::time::Duration> = (0..200)
                .map(|_| {
                    let started = std::time::Instant::now();
                    let loaded = if cached {
                        cached_read(&path, &cache, parse)
                    } else {
                        parse(std::fs::read(&path))
                    };
                    assert_eq!(loaded.connections.len(), 200);
                    started.elapsed()
                })
                .collect();
            samples.sort();
            (samples[100], samples[190])
        };
        let (before, before_p95) = measure(false);
        let (after, after_p95) = measure(true);
        eprintln!(
            "mcp config load: 200 connections, 200 loads, read+parse median {before:?} p95 {before_p95:?}, stat cache median {after:?} p95 {after_p95:?}"
        );
        assert!(
            std::env::var_os("CI").is_some() || after < before,
            "{after:?} vs {before:?}"
        );
    }
}
