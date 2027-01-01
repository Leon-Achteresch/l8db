use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManagedSettings {
    pub production_read_only: Option<bool>,
    pub production_confirm_commit: Option<bool>,
    pub production_auto_rollback: Option<bool>,
    pub confirm_destructive_queries: Option<bool>,
    pub ssh_trust_new_hosts: Option<bool>,
    pub ssl_default_mode: Option<String>,
    pub crash_reports: Option<bool>,
    pub usage_metrics: Option<bool>,
    pub auto_update_check: Option<bool>,
    pub auto_update_install: Option<bool>,
    pub update_channel: Option<String>,
}

fn yes() -> bool {
    true
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    pub format: u8,
    #[serde(default)]
    pub organization: String,
    #[serde(default)]
    pub support: String,
    #[serde(default)]
    pub settings: ManagedSettings,
    #[serde(default = "yes")]
    pub allow_ai: bool,
    #[serde(default = "yes")]
    pub allow_extensions: bool,
    #[serde(default = "yes")]
    pub allow_personal_sync: bool,
    #[serde(default = "yes")]
    pub allow_mcp: bool,
    #[serde(default = "yes")]
    pub allow_mcp_writes: bool,
    #[serde(default = "yes")]
    pub allow_masking_changes: bool,
    #[serde(default, skip_serializing)]
    pub connections: Vec<Value>,
    #[serde(default)]
    pub trusted_release_signers: Vec<String>,
    #[serde(default)]
    pub require_signed_releases: bool,
    #[serde(default)]
    pub team_server: String,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            format: 1,
            organization: String::new(),
            support: String::new(),
            settings: ManagedSettings::default(),
            allow_ai: true,
            allow_extensions: true,
            allow_personal_sync: true,
            allow_mcp: true,
            allow_mcp_writes: true,
            allow_masking_changes: true,
            connections: Vec::new(),
            trusted_release_signers: Vec::new(),
            require_signed_releases: false,
            team_server: String::new(),
        }
    }
}

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Explicit {
    allow_ai: Option<bool>,
    allow_extensions: Option<bool>,
    allow_personal_sync: Option<bool>,
    allow_mcp: Option<bool>,
    allow_mcp_writes: Option<bool>,
    allow_masking_changes: Option<bool>,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub path: PathBuf,
    pub managed: bool,
    #[serde(flatten)]
    pub policy: Policy,
    #[serde(skip)]
    pub explicit: Explicit,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub server_keys: Vec<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub server_source: String,
    pub ignore_production: bool,
}

#[cfg(windows)]
fn known_folder(id: &windows_core::GUID) -> Result<PathBuf, String> {
    use ::windows::Win32::UI::Shell::{SHGetKnownFolderPath, KF_FLAG_DEFAULT};
    // SAFETY: id points to a valid known-folder GUID and a null token selects the current user; the returned buffer is freed below.
    let folder = unsafe { SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None) }
        .map_err(|_| "Der geschützte Windows-Programmordner konnte nicht ermittelt werden")?;
    // SAFETY: folder is the NUL-terminated wide string SHGetKnownFolderPath returned on success and is still allocated.
    let decoded = unsafe { folder.to_string() };
    // SAFETY: the buffer was allocated by SHGetKnownFolderPath, is freed exactly once here and not used afterwards.
    unsafe {
        ::windows::Win32::System::Com::CoTaskMemFree(Some(folder.0.cast()));
    }
    decoded
        .map(PathBuf::from)
        .map_err(|_| "Windows-Programmordner enthält ungültiges UTF-16".into())
}

pub fn policy_path() -> Result<PathBuf, String> {
    #[cfg(windows)]
    {
        known_folder(&::windows::Win32::UI::Shell::FOLDERID_ProgramData)
            .map(|base| base.join("l8db/policy.json"))
    }
    #[cfg(target_os = "macos")]
    {
        Ok(PathBuf::from(
            "/Library/Application Support/com.leon.l8db/policy.json",
        ))
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        Ok(PathBuf::from("/etc/l8db/policy.json"))
    }
}

fn trusted(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        for entry in path.ancestors() {
            let metadata =
                std::fs::symlink_metadata(entry).map_err(|_| "IT-Richtlinie nicht lesbar")?;
            if metadata.file_type().is_symlink()
                || metadata.uid() != 0
                || metadata.mode() & 0o022 != 0
            {
                return Err("IT-Richtlinie und übergeordnete Ordner müssen root gehören und dürfen nicht durch andere Benutzer beschreibbar sein.".into());
            }
        }
    }
    #[cfg(windows)]
    {
        let script = "$ErrorActionPreference='Stop'; $p=$env:L8DB_POLICY_ACL; foreach($f in @($p,(Split-Path -Parent $p))) { $a=Get-Acl -LiteralPath $f; $o=([System.Security.Principal.NTAccount]$a.Owner).Translate([System.Security.Principal.SecurityIdentifier]).Value; if($o -notin @('S-1-5-18','S-1-5-32-544')) { exit 1 }; foreach($r in $a.Access) { if($r.AccessControlType -eq 'Allow' -and (($r.FileSystemRights.value__ -band 852310) -ne 0)) { $s=$r.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value; if($s -notin @('S-1-5-18','S-1-5-32-544')) { exit 1 } } } }; exit 0";
        let powershell = known_folder(&::windows::Win32::UI::Shell::FOLDERID_System)?
            .join("WindowsPowerShell/v1.0/powershell.exe");
        let status = crate::process::std_command(powershell)
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .env("L8DB_POLICY_ACL", path)
            .output()
            .map_err(|_| "Windows-Zugriffsrechte der IT-Richtlinie konnten nicht geprüft werden")?;
        if !status.status.success() {
            return Err("IT-Richtlinie und Ordner dürfen nur durch SYSTEM und Administratoren beschreibbar sein.".into());
        }
    }
    Ok(())
}

fn bytes(path: &Path, check_permissions: bool) -> Result<Option<Vec<u8>>, String> {
    let metadata = match std::fs::metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("IT-Richtlinie nicht lesbar. Bitte die IT kontaktieren.".into()),
    };
    if !metadata.is_file() || metadata.len() > 4 * 1024 * 1024 {
        return Err("IT-Richtlinie muss eine Datei mit höchstens 4 MB sein.".into());
    }
    if check_permissions {
        trusted(path)?;
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .and_then(|file| file.take(4 * 1024 * 1024 + 1).read_to_end(&mut bytes))
        .map_err(|_| "IT-Richtlinie nicht lesbar")?;
    if bytes.len() > 4 * 1024 * 1024 {
        return Err("IT-Richtlinie ist zu groß.".into());
    }
    Ok(Some(bytes))
}

pub(crate) fn read(path: &Path, check_permissions: bool) -> Result<Status, String> {
    let Some(bytes) = bytes(path, check_permissions)? else {
        return Ok(Status {
            path: path.into(),
            ..Default::default()
        });
    };
    let policy = serde_json::from_slice(&bytes).map_err(|_| INVALID_FIELDS)?;
    Ok(Status {
        path: path.into(),
        managed: true,
        policy: validate(policy)?,
        explicit: serde_json::from_slice(&bytes).unwrap_or_default(),
        ..Default::default()
    })
}

const INVALID_FIELDS: &str =
    "IT-Richtlinie enthält ungültige oder unbekannte Felder. Bitte die IT kontaktieren.";

fn validate(policy: Policy) -> Result<Policy, String> {
    if policy.format != 1
        || policy.connections.len() > 2000
        || policy.organization.chars().count() > 200
        || policy.support.chars().count() > 1000
        || policy.trusted_release_signers.len() > 32
        || (policy.require_signed_releases && policy.trusted_release_signers.is_empty())
        || policy.trusted_release_signers.iter().any(|signer| {
            signer.is_empty() || signer.len() > 200 || signer.contains(['\0', '\n', '\r'])
        })
        || policy
            .settings
            .ssl_default_mode
            .as_deref()
            .is_some_and(|mode| {
                !["disable", "prefer", "require", "verify-ca", "verify-full"].contains(&mode)
            })
        || policy
            .settings
            .update_channel
            .as_deref()
            .is_some_and(|channel| !["stable", "canary"].contains(&channel))
        || (!policy.team_server.is_empty()
            && crate::team_server::base_url(&policy.team_server).is_err())
    {
        return Err("IT-Richtlinie enthält ungültige Werte.".into());
    }
    Ok(policy)
}

struct Native {
    kind: &'static str,
    source: &'static str,
    document: crate::group_policy::Document,
}

#[cfg_attr(
    not(windows),
    allow(dead_code, reason = "only the Windows registry policy path calls this")
)]
fn group_policy(document: crate::group_policy::Document) -> Native {
    Native {
        kind: "Gruppenrichtlinie",
        source: crate::group_policy::KEY,
        document,
    }
}

#[cfg(target_os = "macos")]
pub const PROFILE: &str = "/Library/Managed Preferences/com.leon.l8db.plist";

#[cfg(target_os = "macos")]
fn plain(value: plist::Value) -> Result<Value, String> {
    Ok(match value {
        plist::Value::Boolean(flag) => Value::Bool(flag),
        plist::Value::String(text) => Value::String(text),
        plist::Value::Integer(number) => match (number.as_signed(), number.as_unsigned()) {
            (Some(signed), _) => signed.into(),
            (_, Some(unsigned)) => unsigned.into(),
            _ => return Err("enthält eine ungültige Zahl".into()),
        },
        plist::Value::Real(real) => serde_json::Number::from_f64(real)
            .map(Value::Number)
            .ok_or("enthält eine ungültige Zahl")?,
        plist::Value::Array(items) => {
            Value::Array(items.into_iter().map(plain).collect::<Result<_, _>>()?)
        }
        plist::Value::Dictionary(entries) => Value::Object(
            entries
                .into_iter()
                .map(|(key, value)| Ok((key, plain(value)?)))
                .collect::<Result<_, String>>()?,
        ),
        _ => return Err("enthält Datums- oder Binärwerte".into()),
    })
}

#[cfg(target_os = "macos")]
fn without_profile_keys(value: plist::Value) -> plist::Value {
    match value {
        plist::Value::Dictionary(mut entries) => {
            entries.retain(|key, _| !key.starts_with("Payload") && !key.starts_with('_'));
            plist::Value::Dictionary(entries)
        }
        other => other,
    }
}

#[cfg(target_os = "macos")]
fn profile_document(value: plist::Value) -> Result<Value, String> {
    let preferences = without_profile_keys(value);
    let forced = preferences
        .as_dictionary()
        .filter(|entries| entries.len() == 1)
        .and_then(|entries| entries.get("Forced"))
        .and_then(plist::Value::as_array)
        .filter(|forced| forced.len() == 1)
        .and_then(|forced| forced[0].as_dictionary())
        .filter(|entry| entry.keys().all(|key| key.starts_with("mcx_")))
        .and_then(|entry| entry.get("mcx_preference_settings"))
        .cloned();
    match plain(match forced {
        Some(settings) => without_profile_keys(settings),
        None => preferences,
    })? {
        Value::Object(entries) => Ok(Value::Object(entries)),
        _ => Err("muss ein Dictionary sein".into()),
    }
}

#[cfg(target_os = "macos")]
fn profile(path: &Path, check_permissions: bool) -> Result<Option<Native>, String> {
    let parsed = bytes(path, check_permissions).and_then(|bytes| {
        bytes
            .map(|bytes| {
                plist::Value::from_reader(std::io::Cursor::new(bytes))
                    .map_err(|_| "ist keine gültige Property List".to_string())
                    .and_then(profile_document)
            })
            .transpose()
    });
    parsed
        .map(|document| {
            document.map(|value| Native {
                kind: "Konfigurationsprofil",
                source: PROFILE,
                document: crate::group_policy::Document::Template(value),
            })
        })
        .map_err(|error| format!("Konfigurationsprofil {PROFILE}: {error}"))
}

fn load(
    path: &Path,
    file: Result<Status, String>,
    native: Result<Option<Native>, String>,
) -> Result<Status, String> {
    let Some(Native {
        kind,
        source,
        document,
    }) = native?
    else {
        return file;
    };
    if file?.managed {
        return Err(format!("IT-Richtlinie ist doppelt verteilt: als {kind} unter {source} und als Datei {}. Bitte die IT kontaktieren, damit nur ein Weg verwendet wird.", path.display()));
    }
    let (explicit, policy) = match document {
        crate::group_policy::Document::Template(value) => (
            Explicit::deserialize(&value).unwrap_or_default(),
            serde_json::from_value(value),
        ),
        crate::group_policy::Document::Json(text) => (
            serde_json::from_str(&text).unwrap_or_default(),
            serde_json::from_str(&text),
        ),
    };
    let policy = policy
        .map_err(|_| INVALID_FIELDS.to_string())
        .and_then(validate)
        .map_err(|error| format!("{kind} {source}: {error}"))?;
    Ok(Status {
        path: source.into(),
        managed: true,
        policy,
        explicit,
        ..Default::default()
    })
}

const SERVER_FLAGS: [&str; 6] = [
    "allowAi",
    "allowExtensions",
    "allowPersonalSync",
    "allowMcp",
    "allowMcpWrites",
    "allowMaskingChanges",
];

fn accepted(key: &str, value: &Value, setting: bool) -> bool {
    let document = if setting {
        serde_json::json!({"format": 1, "settings": {key: value}})
    } else {
        serde_json::json!({"format": 1, key: value})
    };
    !value.is_null()
        && serde_json::from_value::<Policy>(document)
            .ok()
            .and_then(|policy| validate(policy).ok())
            .is_some()
}

pub(crate) fn overlay(mut status: Status, server: &Value, source: &str) -> Status {
    let mut keys = Vec::new();
    let local = &status.policy.settings;
    let production_locked = local.production_read_only.is_some()
        || local.production_confirm_commit.is_some()
        || local.production_auto_rollback.is_some();
    let explicit = [
        status.explicit.allow_ai,
        status.explicit.allow_extensions,
        status.explicit.allow_personal_sync,
        status.explicit.allow_mcp,
        status.explicit.allow_mcp_writes,
        status.explicit.allow_masking_changes,
    ];
    let slots = [
        &mut status.policy.allow_ai,
        &mut status.policy.allow_extensions,
        &mut status.policy.allow_personal_sync,
        &mut status.policy.allow_mcp,
        &mut status.policy.allow_mcp_writes,
        &mut status.policy.allow_masking_changes,
    ];
    for ((key, slot), explicit) in SERVER_FLAGS.into_iter().zip(slots).zip(explicit) {
        if let (None, Some(value)) = (explicit, server[key].as_bool()) {
            *slot = value;
            keys.push(key.to_string());
        }
    }
    if status.policy.support.is_empty() && accepted("support", &server["support"], false) {
        status.policy.support = server["support"].as_str().unwrap_or_default().into();
        keys.push("support".into());
    }
    if let (Some(incoming), Ok(Value::Object(mut settings))) = (
        server["settings"].as_object(),
        serde_json::to_value(&status.policy.settings),
    ) {
        let mut added = Vec::new();
        for (key, value) in incoming {
            if settings.get(key).is_some_and(Value::is_null) && accepted(key, value, true) {
                settings.insert(key.clone(), value.clone());
                added.push(key.clone());
            }
        }
        if let Ok(merged) = serde_json::from_value(Value::Object(settings)) {
            status.policy.settings = merged;
            keys.append(&mut added);
        }
    }
    if server["ignoreProduction"] == true && !production_locked {
        status.ignore_production = true;
        keys.push("ignoreProduction".into());
    }
    if keys.is_empty() {
        return status;
    }
    if !status.managed {
        status.managed = true;
        status.path = source.into();
    }
    status.server_source = if status.policy.organization.is_empty() {
        source.into()
    } else {
        status.policy.organization.clone()
    };
    status.server_keys = keys;
    status
}

type Cached = Option<(Instant, Result<Arc<Status>, String>)>;
type Reader = fn() -> Result<Arc<Status>, String>;

const POLICY_TTL: Duration = Duration::from_secs(60);

struct Policies {
    cache: Mutex<Cached>,
    refreshing: AtomicBool,
}

impl Policies {
    const fn new() -> Self {
        Self {
            cache: Mutex::new(None),
            refreshing: AtomicBool::new(false),
        }
    }
}

static POLICIES: Policies = Policies::new();

struct Refreshing(&'static AtomicBool);

impl Drop for Refreshing {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

fn revalidate(policies: &'static Policies, seen: Instant, read: Reader) {
    if policies
        .refreshing
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    let refreshing = Refreshing(&policies.refreshing);
    let job = move || {
        let _refreshing = refreshing;
        let result = read();
        let mut cache = policies
            .cache
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if cache.as_ref().is_some_and(|(at, _)| *at == seen) {
            *cache = Some((Instant::now(), result));
        }
    };
    match tokio::runtime::Handle::try_current() {
        Ok(runtime) => drop(runtime.spawn_blocking(job)),
        Err(_) => {
            if let Err(error) = std::thread::Builder::new()
                .name("policy-refresh".into())
                .spawn(job)
            {
                log::warn!("IT-Richtlinie nicht im Hintergrund aktualisiert: {error}");
            }
        }
    }
}

fn shared_status(
    policies: &'static Policies,
    refresh: bool,
    read: Reader,
) -> Result<Arc<Status>, String> {
    let mut cache = policies
        .cache
        .lock()
        .map_err(|_| "IT-Richtlinie nicht verfügbar")?;
    if !refresh {
        if let Some((at, status)) = cache.as_ref() {
            if at.elapsed() >= POLICY_TTL {
                revalidate(policies, *at, read);
            }
            return status.clone();
        }
    }
    let result = read();
    *cache = Some((Instant::now(), result.clone()));
    result
}

fn read_current() -> Result<Arc<Status>, String> {
    let path = policy_path()?;
    #[cfg(windows)]
    let native = crate::group_policy::read().map(|document| document.map(group_policy));
    #[cfg(target_os = "macos")]
    let native = profile(Path::new(PROFILE), true);
    #[cfg(not(any(windows, target_os = "macos")))]
    let native = Ok(None);
    load(&path, read(&path, true), native)
        .map(crate::team_server::policy::applied)
        .map(Arc::new)
}

pub fn current(refresh: bool) -> Result<Arc<Status>, String> {
    shared_status(&POLICIES, refresh, read_current)
}

pub fn masking_locked() -> bool {
    masking_locked_by(&current(false))
}

pub(crate) fn masking_locked_by(policy: &Result<Arc<Status>, String>) -> bool {
    policy
        .as_ref()
        .map_or(true, |status| !status.policy.allow_masking_changes)
}

pub fn authorize(command: &str) -> Result<(), String> {
    if matches!(command, "organization_policy" | "set_menu_state")
        || command.starts_with("startup_")
    {
        return Ok(());
    }
    let status = current(false)?;
    let policy = &status.policy;
    let denied = (!policy.allow_ai && command.starts_with("ai_") && !command.ends_with("cancel"))
        || (!policy.allow_extensions
            && (command.starts_with("community_extension")
                || command == "read_community_extension"
                || command.starts_with("extension_")))
        || (!policy.allow_personal_sync && command.starts_with("sync_"))
        || (!policy.allow_mcp && command.starts_with("mcp_") && command != "mcp_clear_audit");
    if denied {
        Err(
            "Diese Funktion ist durch die IT-Richtlinie gesperrt. Bitte die IT kontaktieren."
                .into(),
        )
    } else {
        Ok(())
    }
}

pub fn guard<R: tauri::Runtime, F>(
    handler: F,
) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static
where
    F: Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
{
    move |invoke| {
        if let Err(error) = authorize(invoke.message.command()) {
            invoke.resolver.reject(error);
            return true;
        }
        handler(invoke)
    }
}

#[tauri::command]
pub fn organization_policy() -> Result<Status, String> {
    current(true).map(|status| (*status).clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn organization_policy_rejects_unknown_fields_invalid_values_and_oversized_files() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("policy.json");
        assert!(!read(&path, false).unwrap().managed);
        for text in [
            r#"{"format":2}"#,
            r#"{"format":1,"bypass":true}"#,
            r#"{"format":1,"settings":{"updateChannel":"nightly"}}"#,
            r#"{"format":1,"settings":{"sslDefaultMode":"trust-all"}}"#,
            r#"{"format":1,"teamServer":"http://team.example.com"}"#,
            r#"{"format":1,"teamServer":"https://user:pw@team.example.com"}"#,
        ] {
            std::fs::write(&path, text).unwrap();
            assert!(read(&path, false).is_err());
        }
        std::fs::write(
            &path,
            r#"{"format":1,"allowAi":false,"settings":{"productionReadOnly":true}}"#,
        )
        .unwrap();
        let status = read(&path, false).unwrap();
        assert!(status.managed && !status.policy.allow_ai);
        assert_eq!(status.policy.settings.production_read_only, Some(true));
        std::fs::write(&path, vec![b' '; 4 * 1024 * 1024 + 1]).unwrap();
        assert!(read(&path, false).is_err());
    }

    #[test]
    fn organization_policy_group_policy_is_one_source_and_validated() {
        use crate::group_policy::Document;
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("policy.json");
        let unmanaged = || read(&path, false);
        let file = || {
            std::fs::write(&path, r#"{"format":1}"#).unwrap();
            read(&path, false)
        };
        let registry = serde_json::json!({"format":1,"organization":"Beispiel AG","allowAi":false})
            .to_string();
        assert!(!load(&path, unmanaged(), Ok(None)).unwrap().managed);
        let status = load(
            &path,
            unmanaged(),
            Ok(Some(group_policy(Document::Template(
                serde_json::from_str(&registry).unwrap(),
            )))),
        )
        .unwrap();
        assert!(status.managed && !status.policy.allow_ai);
        assert_eq!(status.path, PathBuf::from(crate::group_policy::KEY));
        assert_eq!(status.policy.organization, "Beispiel AG");
        let error = load(
            &path,
            file(),
            Ok(Some(group_policy(Document::Json(registry)))),
        )
        .err()
        .unwrap();
        assert!(error.contains("doppelt verteilt"), "{error}");
        assert!(load(&path, file(), Ok(None)).unwrap().managed);
        std::fs::remove_file(&path).unwrap();
        let umlauts = serde_json::json!({"format":1,"organization":"ä".repeat(200)}).to_string();
        assert_eq!(
            load(
                &path,
                unmanaged(),
                Ok(Some(group_policy(Document::Json(umlauts))))
            )
            .unwrap()
            .policy
            .organization
            .len(),
            400
        );
        for (document, expected) in [
            (
                r#"{"format":1,"settings":{"updateChannel":"nightly"}}"#,
                "ungültige Werte",
            ),
            (r#"{"format":1,"bypass":true}"#, "unbekannte Felder"),
            (
                r#"{"format":1,"allowAi":false,"allowAi":true}"#,
                "unbekannte Felder",
            ),
            (
                r#"{"format":1,"settings":{"crashReports":false,"crashReports":true}}"#,
                "unbekannte Felder",
            ),
        ] {
            let error = load(
                &path,
                unmanaged(),
                Ok(Some(group_policy(Document::Json(document.into())))),
            )
            .err()
            .unwrap();
            assert!(
                error.starts_with(r"Gruppenrichtlinie HKLM\SOFTWARE\Policies\l8db: ")
                    && error.contains(expected),
                "{error}"
            );
        }
        assert_eq!(
            load(&path, unmanaged(), Err("Registry kaputt".into()))
                .err()
                .unwrap(),
            "Registry kaputt"
        );
    }

    #[test]
    fn organization_policy_large_group_policy_is_bounded() {
        use crate::group_policy::{RegistryKey, RegistryValue, SIGNERS, SUBKEY, VALUES};
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("policy.json");
        let profiles: Vec<_> = (0..2000).map(|index| serde_json::json!({"id":format!("connection-{index}"),"name":format!("Database {index}"),"kind":"postgres","connectionString":"postgres://database.example.invalid/app","readOnly":true})).collect();
        let connections = serde_json::to_string(&profiles).unwrap();
        let mut values: Vec<(String, RegistryValue)> = VALUES
            .iter()
            .map(|(name, kind, _)| {
                let value = match (*name, kind) {
                    ("Connections", _) => RegistryValue::Text(connections.clone()),
                    ("SslDefaultMode", _) => RegistryValue::Text("verify-full".into()),
                    ("UpdateChannel", _) => RegistryValue::Text("stable".into()),
                    ("TeamServer", _) => RegistryValue::Text("https://l8db.example.com".into()),
                    (_, crate::group_policy::Kind::Flag) => RegistryValue::Dword(0),
                    _ => RegistryValue::Text("Beispiel AG".into()),
                };
                (name.to_string(), value)
            })
            .collect();
        values.push(("RequireSignedReleases".into(), RegistryValue::Dword(1)));
        let signers = RegistryKey {
            values: (1..=32)
                .map(|index| {
                    (
                        index.to_string(),
                        RegistryValue::Text(format!("SHA256:{index}")),
                    )
                })
                .collect(),
            subkeys: Vec::new(),
        };
        let policy = RegistryKey {
            values,
            subkeys: vec![SIGNERS.into()],
        };
        let reads = std::cell::Cell::new(0);
        let registry = |key: &str| {
            reads.set(reads.get() + 1);
            Ok(Some(if key == SUBKEY {
                policy.clone()
            } else {
                signers.clone()
            }))
        };
        let mut samples = Vec::new();
        for _ in 0..15 {
            let start = Instant::now();
            let status = load(
                &path,
                read(&path, false),
                crate::group_policy::document(registry).map(|document| document.map(group_policy)),
            )
            .unwrap();
            assert_eq!(status.policy.connections.len(), 2000);
            assert_eq!(status.policy.trusted_release_signers.len(), 32);
            assert_eq!(status.policy.settings.production_read_only, Some(false));
            assert_eq!(status.policy.team_server, "https://l8db.example.com");
            assert!(!status.policy.allow_ai && status.policy.require_signed_releases);
            assert!(serde_json::to_vec(&status).unwrap().len() < 4096);
            samples.push(start.elapsed());
        }
        samples.sort();
        assert_eq!(reads.get(), 30);
        eprintln!("group policy: 2000 profiles, {} bytes Connections, 32 signers, median {:?}, p95 {:?}, 2 registry key reads per load, no database requests or background tasks", connections.len(), samples[7], samples[14]);
        assert!(samples[14] < Duration::from_millis(100));
    }

    #[test]
    fn organization_policy_mcp_writes_lock_from_file_and_group_policy() {
        use crate::group_policy::{RegistryKey, RegistryValue, SUBKEY};
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("policy.json");
        assert!(read(&path, false).unwrap().policy.allow_mcp_writes);
        std::fs::write(&path, r#"{"format":1}"#).unwrap();
        assert!(read(&path, false).unwrap().policy.allow_mcp_writes);
        std::fs::write(&path, r#"{"format":1,"allowMcpWrites":false}"#).unwrap();
        let status = read(&path, false).unwrap();
        assert!(status.managed && !status.policy.allow_mcp_writes && status.policy.allow_mcp);
        for text in [
            r#"{"format":1,"allowMcpWrites":"false"}"#,
            r#"{"format":1,"allowMcpWrites":0}"#,
            r#"{"format":1,"allowMcpWrites":null}"#,
            r#"{"format":1,"allowMcpWrite":false}"#,
            r#"{"format":1,"settings":{"allowMcpWrites":false}}"#,
        ] {
            std::fs::write(&path, text).unwrap();
            assert!(read(&path, false).is_err(), "{text}");
        }
        std::fs::remove_file(&path).unwrap();
        for (name, value, expected) in [
            ("AllowMcpWrites", RegistryValue::Dword(0), Some(false)),
            ("allowmcpwrites", RegistryValue::Dword(0), Some(false)),
            ("AllowMcpWrites", RegistryValue::Dword(1), Some(true)),
            ("AllowMcpWrites", RegistryValue::Dword(2), None),
            ("AllowMcpWrites", RegistryValue::Text("0".into()), None),
        ] {
            let key = RegistryKey {
                values: vec![(name.into(), value)],
                subkeys: Vec::new(),
            };
            let native =
                crate::group_policy::document(|subkey| Ok((subkey == SUBKEY).then(|| key.clone())))
                    .map(|document| document.map(group_policy));
            let status = load(&path, read(&path, false), native);
            match expected {
                Some(allow) => {
                    let status = status.unwrap();
                    assert!(status.managed);
                    assert_eq!(status.policy.allow_mcp_writes, allow, "{name}");
                }
                None => assert!(status.err().unwrap().contains("AllowMcpWrites"), "{name}"),
            }
        }
    }

    #[cfg(target_os = "macos")]
    fn dictionary(entries: Vec<(&str, plist::Value)>) -> plist::Value {
        plist::Value::Dictionary(
            entries
                .into_iter()
                .map(|(key, value)| (key.to_string(), value))
                .collect(),
        )
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn organization_policy_reads_a_macos_configuration_profile() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("policy.json");
        let plist_path = root.path().join("com.leon.l8db.plist");
        let one = || plist::Value::Integer(1.into());
        let settings = dictionary(vec![
            ("format", one()),
            ("organization", "Beispiel AG".into()),
            ("allowMcpWrites", false.into()),
            (
                "settings",
                dictionary(vec![("productionReadOnly", true.into())]),
            ),
        ]);
        let mut direct = settings.as_dictionary().unwrap().clone();
        direct.insert("PayloadUUID".into(), "8F1E-UUID".into());
        direct.insert("_manualProfile".into(), true.into());
        let direct = plist::Value::Dictionary(direct);
        let forced = |entry: plist::Value| {
            dictionary(vec![(
                "Forced",
                plist::Value::Array(vec![dictionary(vec![("mcx_preference_settings", entry)])]),
            )])
        };
        let install = |value: &plist::Value, binary: bool| {
            if binary {
                value.to_file_binary(&plist_path).unwrap();
            } else {
                value.to_file_xml(&plist_path).unwrap();
            }
            load(&file, read(&file, false), profile(&plist_path, false))
        };
        assert!(
            !load(&file, read(&file, false), profile(&plist_path, false))
                .unwrap()
                .managed
        );
        for (value, binary) in [
            (&direct, false),
            (&direct, true),
            (&forced(direct.clone()), false),
            (&forced(settings.clone()), true),
        ] {
            let status = install(value, binary).unwrap();
            assert!(status.managed && !status.policy.allow_mcp_writes);
            assert_eq!(status.path, PathBuf::from(PROFILE));
            assert_eq!(status.policy.organization, "Beispiel AG");
            assert_eq!(status.policy.settings.production_read_only, Some(true));
        }
        let prefix = format!("Konfigurationsprofil {PROFILE}: ");
        let stamped = dictionary(vec![(
            "Forced",
            plist::Value::Array(vec![dictionary(vec![
                ("mcx_preference_settings", settings.clone()),
                (
                    "mcx_data_timestamp",
                    plist::Value::Date(std::time::SystemTime::now().into()),
                ),
            ])]),
        )]);
        let status = install(&stamped, true).unwrap();
        assert!(status.managed && !status.policy.allow_mcp_writes);
        let mut beside_forced = forced(settings.clone()).into_dictionary().unwrap();
        beside_forced.insert("allowMcp".into(), true.into());
        let two_forced = dictionary(vec![(
            "Forced",
            plist::Value::Array(vec![
                dictionary(vec![("mcx_preference_settings", settings.clone())]),
                dictionary(vec![("mcx_preference_settings", settings.clone())]),
            ]),
        )]);
        for (value, expected) in [
            (
                dictionary(vec![("format", one()), ("bypass", true.into())]),
                "unbekannte Felder",
            ),
            (plist::Value::Dictionary(beside_forced), "unbekannte Felder"),
            (two_forced, "unbekannte Felder"),
            (
                dictionary(vec![("organization", "Beispiel AG".into())]),
                "unbekannte Felder",
            ),
            (
                dictionary(vec![("format", one()), ("allowMcpWrites", one())]),
                "unbekannte Felder",
            ),
            (
                dictionary(vec![
                    ("format", one()),
                    (
                        "settings",
                        dictionary(vec![("updateChannel", "nightly".into())]),
                    ),
                ]),
                "ungültige Werte",
            ),
            (
                dictionary(vec![
                    ("format", one()),
                    (
                        "organization",
                        plist::Value::Date(std::time::SystemTime::now().into()),
                    ),
                ]),
                "Datums- oder Binärwerte",
            ),
            (
                dictionary(vec![
                    ("format", one()),
                    ("connections", plist::Value::Data(vec![1, 2, 3])),
                ]),
                "Datums- oder Binärwerte",
            ),
            (plist::Value::Array(vec![one()]), "Dictionary"),
            (forced(plist::Value::Array(vec![one()])), "Dictionary"),
        ] {
            let error = install(&value, true).err().unwrap();
            assert!(
                error.starts_with(&prefix) && error.contains(expected),
                "{expected}: {error}"
            );
        }
        std::fs::write(&plist_path, "kein plist").unwrap();
        let error = load(&file, read(&file, false), profile(&plist_path, false))
            .err()
            .unwrap();
        assert!(error.starts_with(&prefix) && error.contains("keine gültige Property List"));
        std::fs::write(&plist_path, vec![b' '; 4 * 1024 * 1024 + 1]).unwrap();
        assert!(profile(&plist_path, false).is_err());
        direct.to_file_binary(&plist_path).unwrap();
        std::fs::write(&file, r#"{"format":1}"#).unwrap();
        let error = load(&file, read(&file, false), profile(&plist_path, false))
            .err()
            .unwrap();
        assert!(
            error.contains(&format!(
                "doppelt verteilt: als Konfigurationsprofil unter {PROFILE} und als Datei"
            )),
            "{error}"
        );
        let error = profile(&plist_path, true).err().unwrap();
        assert!(
            error.starts_with(&prefix) && error.contains("root gehören"),
            "{error}"
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn organization_policy_example_configuration_profile_is_valid() {
        let profile = plist::Value::from_reader(std::io::Cursor::new(include_bytes!(
            "../policy/macos/l8db.mobileconfig"
        )))
        .unwrap();
        let outer = profile.as_dictionary().unwrap();
        assert_eq!(
            outer.get("PayloadType").and_then(plist::Value::as_string),
            Some("Configuration")
        );
        assert_eq!(
            outer.get("PayloadScope").and_then(plist::Value::as_string),
            Some("System")
        );
        let content = outer
            .get("PayloadContent")
            .and_then(plist::Value::as_array)
            .unwrap();
        assert_eq!(content.len(), 1);
        let domain = content[0]
            .as_dictionary()
            .and_then(|payload| payload.get("PayloadType"))
            .and_then(plist::Value::as_string)
            .unwrap();
        assert_eq!(domain, crate::mcp::config::APP_IDENTIFIER);
        assert_eq!(
            PROFILE,
            format!("/Library/Managed Preferences/{domain}.plist")
        );
        let policy: Policy =
            serde_json::from_value(profile_document(content[0].clone()).unwrap()).unwrap();
        let policy = validate(policy).unwrap();
        assert!(!policy.allow_mcp_writes && policy.allow_mcp);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn organization_policy_large_configuration_profile_is_bounded() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("policy.json");
        let plist_path = root.path().join("com.leon.l8db.plist");
        let connections = (0..2000)
            .map(|index| {
                dictionary(vec![
                    ("id", format!("connection-{index}").into()),
                    ("name", format!("Database {index}").into()),
                    ("kind", "postgres".into()),
                    (
                        "connectionString",
                        "postgres://database.example.invalid/app".into(),
                    ),
                    ("readOnly", true.into()),
                ])
            })
            .collect();
        dictionary(vec![
            ("PayloadUUID", "8F1E-UUID".into()),
            ("format", plist::Value::Integer(1.into())),
            ("organization", "Beispiel AG".into()),
            ("allowMcpWrites", false.into()),
            ("connections", plist::Value::Array(connections)),
        ])
        .to_file_binary(&plist_path)
        .unwrap();
        let size = std::fs::metadata(&plist_path).unwrap().len();
        let mut samples = Vec::new();
        for _ in 0..15 {
            let start = Instant::now();
            let status = load(&file, read(&file, false), profile(&plist_path, false)).unwrap();
            assert_eq!(status.policy.connections.len(), 2000);
            assert!(!status.policy.allow_mcp_writes);
            assert!(serde_json::to_vec(&status).unwrap().len() < 2048);
            samples.push(start.elapsed());
        }
        samples.sort();
        eprintln!("configuration profile: 2000 profiles, {size} bytes binary plist, median {:?}, p95 {:?}, one file read per load, no subprocess, database requests or background tasks", samples[7], samples[14]);
        assert!(samples[14] < Duration::from_millis(100));
    }

    #[cfg(unix)]
    #[test]
    fn organization_policy_rejects_a_user_writable_policy() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("policy.json");
        std::fs::write(&path, r#"{"format":1}"#).unwrap();
        assert!(read(&path, true).is_err());
    }

    #[test]
    fn organization_policy_large_profile_and_cached_access_are_bounded() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("policy.json");
        let profiles: Vec<_> = (0..2000).map(|index| serde_json::json!({"id":format!("connection-{index}"),"name":format!("Database {index}"),"kind":"postgres","connectionString":"postgres://database.example.invalid/app","readOnly":true})).collect();
        let source =
            serde_json::to_vec(&serde_json::json!({"format":1,"connections":profiles})).unwrap();
        std::fs::write(&path, &source).unwrap();
        let mut samples = Vec::new();
        for _ in 0..15 {
            let start = Instant::now();
            let status = read(&path, false).unwrap();
            assert_eq!(status.policy.connections.len(), 2000);
            assert!(serde_json::to_vec(&status).unwrap().len() < 2048);
            samples.push(start.elapsed());
        }
        samples.sort();
        assert!(samples[7] < Duration::from_millis(100));
        let cached = Arc::new(read(&path, false).unwrap());
        let policies: &'static Policies = Box::leak(Box::new(Policies::new()));
        *policies.cache.lock().unwrap() = Some((Instant::now(), Ok(cached.clone())));
        let start = Instant::now();
        for _ in 0..10000 {
            assert!(Arc::ptr_eq(
                &cached,
                &shared_status(policies, false, || panic!(
                    "cached access read the file again"
                ))
                .unwrap()
            ));
        }
        let cached_time = start.elapsed();
        assert!(cached_time < Duration::from_millis(100));
        eprintln!("organization policy: 2000 profiles, {} bytes, median {:?}, p95 {:?}; 10000 cached accesses {:?}, shared Arc, no database requests or background tasks", source.len(), samples[7], samples[14], cached_time);
    }

    #[test]
    fn organization_policy_expired_cache_is_served_while_one_background_refresh_runs() {
        static READS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        fn slow() -> Result<Arc<Status>, String> {
            READS.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(50));
            let mut status = Status::default();
            status.policy.allow_ai = false;
            Ok(Arc::new(status))
        }
        fn wait_idle(policies: &Policies) {
            let deadline = Instant::now() + Duration::from_secs(5);
            while policies.refreshing.load(Ordering::Acquire) && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(5));
            }
            assert!(!policies.refreshing.load(Ordering::Acquire));
        }
        let policies: &'static Policies = Box::leak(Box::new(Policies::new()));
        let stale = Arc::new(Status::default());
        assert!(stale.policy.allow_ai);
        *policies.cache.lock().unwrap() = Some((
            Instant::now() - POLICY_TTL - Duration::from_secs(1),
            Ok(stale.clone()),
        ));
        let samples: Vec<Duration> = std::thread::scope(|scope| {
            let workers: Vec<_> = (0..8)
                .map(|_| {
                    scope.spawn(|| {
                        (0..25)
                            .map(|_| {
                                let started = Instant::now();
                                let status = shared_status(policies, false, slow).unwrap();
                                let elapsed = started.elapsed();
                                if status.policy.allow_ai {
                                    assert!(Arc::ptr_eq(&status, &stale));
                                }
                                elapsed
                            })
                            .collect::<Vec<_>>()
                    })
                })
                .collect();
            workers
                .into_iter()
                .flat_map(|worker| worker.join().unwrap())
                .collect()
        });
        wait_idle(policies);
        assert_eq!(READS.load(Ordering::SeqCst), 1);
        let refreshed = shared_status(policies, false, slow).unwrap();
        assert!(!refreshed.policy.allow_ai);
        assert_eq!(READS.load(Ordering::SeqCst), 1);
        let mut samples = samples;
        samples.sort();
        let (median, p95) = (
            samples[samples.len() / 2],
            samples[samples.len() * 95 / 100],
        );
        eprintln!(
            "organization policy SWR: 8 threads x 25 calls after TTL expiry, reader 50 ms, 1 background read, median {median:?} p95 {p95:?}"
        );
        assert!(
            std::env::var_os("CI").is_some() || p95 < Duration::from_millis(2),
            "{p95:?}"
        );

        assert!(!shared_status(policies, true, slow).unwrap().policy.allow_ai);
        assert_eq!(READS.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn organization_policy_cold_load_and_panicking_refresh_stay_safe() {
        static PANICS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        fn denied() -> Result<Arc<Status>, String> {
            Err("Richtlinie ungültig".into())
        }
        fn broken() -> Result<Arc<Status>, String> {
            PANICS.fetch_add(1, Ordering::SeqCst);
            panic!("reader failed")
        }
        let policies: &'static Policies = Box::leak(Box::new(Policies::new()));
        assert!(shared_status(policies, false, denied).is_err());
        assert!(shared_status(policies, false, broken).is_err());
        assert_eq!(PANICS.load(Ordering::SeqCst), 0);

        policies.cache.lock().unwrap().as_mut().unwrap().0 =
            Instant::now() - POLICY_TTL - Duration::from_secs(1);
        assert!(shared_status(policies, false, broken).is_err());
        let deadline = Instant::now() + Duration::from_secs(5);
        while policies.refreshing.load(Ordering::Acquire) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(!policies.refreshing.load(Ordering::Acquire));
        assert!(shared_status(policies, false, broken).is_err());
        let deadline = Instant::now() + Duration::from_secs(5);
        while PANICS.load(Ordering::SeqCst) < 2 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(PANICS.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn organization_policy_background_refresh_keeps_a_newer_forced_read() {
        fn late() -> Result<Arc<Status>, String> {
            std::thread::sleep(Duration::from_millis(100));
            Ok(Arc::new(Status::default()))
        }
        fn fresh() -> Result<Arc<Status>, String> {
            let mut status = Status::default();
            status.policy.allow_ai = false;
            Ok(Arc::new(status))
        }
        let policies: &'static Policies = Box::leak(Box::new(Policies::new()));
        *policies.cache.lock().unwrap() = Some((
            Instant::now() - POLICY_TTL - Duration::from_secs(1),
            Ok(Arc::new(Status::default())),
        ));
        assert!(
            shared_status(policies, false, late)
                .unwrap()
                .policy
                .allow_ai
        );
        assert!(
            !shared_status(policies, true, fresh)
                .unwrap()
                .policy
                .allow_ai
        );
        let deadline = Instant::now() + Duration::from_secs(5);
        while policies.refreshing.load(Ordering::Acquire) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(!policies.refreshing.load(Ordering::Acquire));
        assert!(
            !shared_status(policies, false, late)
                .unwrap()
                .policy
                .allow_ai
        );
    }
}
