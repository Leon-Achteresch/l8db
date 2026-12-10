mod coordinator;
mod crypto;
mod remote;
mod secrets;

use remote::{Gist, Precondition, RemoteFile, StoreResult, WebDav, GITHUB_API};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};
use tokio::sync::Notify;
use zeroize::Zeroizing;

pub use coordinator::forget_window;

const WEBDAV_ACCOUNT: &str = "l8db-sync:webdav";
const GITHUB_ACCOUNT: &str = "l8db-sync:github";
const PASSPHRASE_ACCOUNT: &str = "l8db-sync:passphrase";
const BACKUP_LIMIT: usize = 10;

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "provider", rename_all = "camelCase")]
pub enum SyncTarget {
    #[serde(rename = "webdav", rename_all = "camelCase")]
    Webdav {
        url: String,
        username: String,
        path: String,
        #[serde(default)]
        allow_insecure: bool,
    },
    #[serde(rename = "gist", rename_all = "camelCase")]
    Gist { gist_id: Option<String> },
}

static OPERATIONS: Mutex<Option<HashMap<String, Arc<Notify>>>> = Mutex::new(None);

struct Operation(String);

impl Operation {
    fn start(id: &str) -> (Self, Arc<Notify>) {
        let notify = Arc::new(Notify::new());
        if let Ok(mut map) = OPERATIONS.lock() {
            map.get_or_insert_with(HashMap::new)
                .insert(id.to_string(), notify.clone());
        }
        (Self(id.to_string()), notify)
    }
}

impl Drop for Operation {
    fn drop(&mut self) {
        if let Ok(mut map) = OPERATIONS.lock() {
            if let Some(map) = map.as_mut() {
                map.remove(&self.0);
            }
        }
    }
}

async fn cancellable<T>(
    op_id: &str,
    work: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    let (_operation, notify) = Operation::start(op_id);
    tokio::select! {
        result = work => result,
        _ = notify.notified() => Err("Synchronisierung abgebrochen.".into()),
    }
}

async fn secret(account: &'static str) -> Result<String, String> {
    let value = tokio::task::spawn_blocking(move || crate::db::secrets::read_secret(account))
        .await
        .map_err(|e| format!("Keychain-Task fehlgeschlagen: {e}"))??;
    Ok(value.unwrap_or_default())
}

enum Provider {
    Webdav {
        url: String,
        username: String,
        path: String,
        allow_insecure: bool,
        password: Zeroizing<String>,
    },
    Gist {
        token: Zeroizing<String>,
        gist_id: Option<String>,
    },
}

impl Provider {
    async fn resolve(target: &SyncTarget) -> Result<Self, String> {
        Ok(match target {
            SyncTarget::Webdav {
                url,
                username,
                path,
                allow_insecure,
            } => Self::Webdav {
                url: url.clone(),
                username: username.clone(),
                path: path.clone(),
                allow_insecure: *allow_insecure,
                password: Zeroizing::new(secret(WEBDAV_ACCOUNT).await?),
            },
            SyncTarget::Gist { gist_id } => Self::Gist {
                token: Zeroizing::new(secret(GITHUB_ACCOUNT).await?),
                gist_id: gist_id.clone().filter(|id| !id.is_empty()),
            },
        })
    }

    fn webdav(&self) -> Option<WebDav<'_>> {
        match self {
            Self::Webdav {
                url,
                username,
                path,
                allow_insecure,
                password,
            } => Some(WebDav {
                url,
                username,
                password,
                path,
                allow_insecure: *allow_insecure,
            }),
            Self::Gist { .. } => None,
        }
    }

    fn gist(&self) -> Option<Gist<'_>> {
        match self {
            Self::Gist { token, gist_id } => Some(Gist {
                api: GITHUB_API,
                token,
                gist_id: gist_id.as_deref(),
            }),
            Self::Webdav { .. } => None,
        }
    }

    async fn test(&self) -> Result<String, String> {
        let client = remote::client()?;
        match (self.webdav(), self.gist()) {
            (Some(dav), _) => dav.test(client).await,
            (_, Some(gist)) => gist.test(client).await,
            _ => Err("Synchronisationsziel ist unvollständig.".into()),
        }
    }

    async fn fetch(&self) -> Result<RemoteFile, String> {
        let client = remote::client()?;
        match (self.webdav(), self.gist()) {
            (Some(dav), _) => dav.fetch(client).await,
            (_, Some(gist)) => gist.fetch(client).await,
            _ => Err("Synchronisationsziel ist unvollständig.".into()),
        }
    }

    async fn store(
        &self,
        content: &str,
        precondition: Precondition,
    ) -> Result<StoreResult, String> {
        let client = remote::client()?;
        match (self.webdav(), self.gist()) {
            (Some(dav), _) => dav.store(client, content, precondition).await,
            (_, Some(gist)) => gist.store(client, content, precondition).await,
            _ => Err("Synchronisationsziel ist unvollständig.".into()),
        }
    }
}

#[tauri::command]
pub async fn sync_test(target: SyncTarget, op_id: String) -> Result<String, String> {
    cancellable(&op_id, async {
        Provider::resolve(&target).await?.test().await
    })
    .await
}

#[tauri::command]
pub async fn sync_fetch(target: SyncTarget, op_id: String) -> Result<RemoteFile, String> {
    cancellable(&op_id, async {
        Provider::resolve(&target).await?.fetch().await
    })
    .await
}

#[tauri::command]
pub async fn sync_store(
    target: SyncTarget,
    content: String,
    if_match: Option<String>,
    expect_absent: bool,
    op_id: String,
) -> Result<StoreResult, String> {
    let precondition = match (if_match, expect_absent) {
        (Some(etag), _) if !etag.is_empty() => Precondition::Match(etag),
        (_, true) => Precondition::Absent,
        _ => Precondition::None,
    };
    cancellable(&op_id, async {
        Provider::resolve(&target)
            .await?
            .store(&content, precondition)
            .await
    })
    .await
}

#[tauri::command]
pub fn sync_cancel(op_id: String) -> bool {
    let notify = OPERATIONS
        .lock()
        .ok()
        .and_then(|map| map.as_ref().and_then(|map| map.get(&op_id).cloned()));
    match notify {
        Some(notify) => {
            notify.notify_one();
            true
        }
        None => false,
    }
}

#[tauri::command]
pub async fn sync_encrypt(
    plaintext: String,
    salt: Option<String>,
) -> Result<crypto::Sealed, String> {
    let passphrase = secret(PASSPHRASE_ACCOUNT).await?;
    tokio::task::spawn_blocking(move || {
        crypto::seal(
            &passphrase,
            &plaintext,
            crypto::kdf_for_salt(salt.as_deref()),
        )
    })
    .await
    .map_err(|e| format!("Verschlüsselung fehlgeschlagen: {e}"))?
}

#[tauri::command]
pub async fn sync_decrypt(envelope: String) -> Result<String, crypto::OpenError> {
    let passphrase = secret(PASSPHRASE_ACCOUNT)
        .await
        .map_err(|message| crypto::OpenError {
            kind: "other",
            message,
        })?;
    tokio::task::spawn_blocking(move || crypto::open_checked(&passphrase, &envelope))
        .await
        .map_err(|e| crypto::OpenError {
            kind: "other",
            message: format!("Entschlüsselung fehlgeschlagen: {e}"),
        })?
}

#[tauri::command]
#[allow(
    clippy::too_many_arguments,
    reason = "Tauri commands receive each frontend argument as its own parameter"
)]
pub async fn sync_merge_secrets<R: Runtime>(
    app: AppHandle<R>,
    envelope: Option<String>,
    accounts: Vec<String>,
    base: std::collections::BTreeMap<String, secrets::BaseEntry>,
    mode: secrets::Mode,
    now: u64,
    salt: Option<String>,
    resolutions: Option<std::collections::BTreeMap<String, secrets::Resolution>>,
    backup_id: Option<String>,
    edited_at: Option<std::collections::BTreeMap<String, u64>>,
    key_fingerprint: Option<String>,
) -> Result<secrets::SecretMerge, String> {
    let passphrase = Zeroizing::new(secret(PASSPHRASE_ACCOUNT).await?);
    if passphrase.is_empty() {
        return Err("Keine Sync-Passphrase hinterlegt.".into());
    }
    let dir = backup_dir(&app)?;
    tokio::task::spawn_blocking(move || {
        let result = secrets::run(
            &passphrase,
            secrets::Request {
                envelope: envelope.as_deref(),
                accounts,
                base,
                mode,
                now,
                salt: salt.as_deref(),
                resolutions: resolutions.unwrap_or_default(),
                edited_at: edited_at.unwrap_or_default(),
                key_fingerprint,
                backup_dir: Some(&dir),
                backup_id,
            },
        )?;
        if result.backup.is_some() {
            prune_backups(&dir)?;
        }
        Ok(result)
    })
    .await
    .map_err(|e| format!("Secrets konnten nicht synchronisiert werden: {e}"))?
}

#[tauri::command]
pub async fn sync_backup_restore_secrets<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<secrets::RestoreResult, String> {
    let passphrase = Zeroizing::new(secret(PASSPHRASE_ACCOUNT).await?);
    if passphrase.is_empty() {
        return Err(
            "Zum Wiederherstellen der Passwörter wird die Sync-Passphrase benötigt.".into(),
        );
    }
    let dir = backup_dir(&app)?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    tokio::task::spawn_blocking(move || {
        let result = secrets::restore_backup(&passphrase, &dir, &id, now)?;
        if result.backup.is_some() {
            prune_backups(&dir)?;
        }
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn sync_claim_leader<R: Runtime>(app: AppHandle<R>, window: WebviewWindow<R>) -> bool {
    coordinator::claim_leader(window.label(), |label| {
        app.get_webview_window(label).is_some()
    })
}

#[tauri::command]
pub fn sync_release_leader<R: Runtime>(window: WebviewWindow<R>) {
    coordinator::release_leader(window.label());
}

#[tauri::command]
pub fn sync_begin<R: Runtime>(app: AppHandle<R>, window: WebviewWindow<R>) -> Option<String> {
    coordinator::begin(window.label(), |label| {
        app.get_webview_window(label).is_some()
    })
}

#[tauri::command]
pub fn sync_end(token: String) -> bool {
    coordinator::end(&token)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BackupInfo {
    pub id: String,
    pub created_at: u64,
    pub reason: String,
    pub size: u64,
    pub has_data: bool,
    pub has_secrets: bool,
}

fn backup_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| format!("App-Datenordner nicht gefunden: {e}"))?
        .join("sync-backups"))
}

fn valid_backup_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn list_backups_in(dir: &std::path::Path) -> Result<Vec<BackupInfo>, String> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };
    let mut found: std::collections::BTreeMap<String, BackupInfo> = Default::default();
    for entry in entries.filter_map(Result::ok) {
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let (id, data) = match (name.strip_suffix(".json"), name.strip_suffix(".secrets")) {
            (Some(id), _) => (id.to_string(), true),
            (_, Some(id)) => (id.to_string(), false),
            _ => continue,
        };
        if !valid_backup_id(&id) {
            continue;
        }
        let Some((created, reason)) = id.split_once('-') else {
            continue;
        };
        let Ok(created_at) = created.parse() else {
            continue;
        };
        let size = entry.metadata().map(|meta| meta.len()).unwrap_or(0);
        let info = found.entry(id.clone()).or_insert_with(|| BackupInfo {
            id: id.clone(),
            created_at,
            reason: reason.to_string(),
            size: 0,
            has_data: false,
            has_secrets: false,
        });
        info.size += size;
        if data {
            info.has_data = true;
        } else {
            info.has_secrets = true;
        }
    }
    let mut backups: Vec<BackupInfo> = found.into_values().collect();
    backups.sort_by(|a, b| b.created_at.cmp(&a.created_at).then(b.id.cmp(&a.id)));
    Ok(backups)
}

fn prune_backups(dir: &std::path::Path) -> Result<(), String> {
    for old in list_backups_in(dir)?.into_iter().skip(BACKUP_LIMIT) {
        for extension in ["json", "secrets"] {
            let path = dir.join(format!("{}.{extension}", old.id));
            match std::fs::remove_file(&path) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                    log::warn!("Alte Sicherung {} nicht gelöscht: {e}", path.display());
                }
                _ => {}
            }
        }
    }
    Ok(())
}

fn save_backup_in(
    dir: &std::path::Path,
    content: &str,
    reason: &str,
) -> Result<BackupInfo, String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("Sicherung fehlgeschlagen: {e}"))?;
    let reason: String = reason
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(24)
        .collect();
    let reason = if reason.is_empty() {
        "sync".to_string()
    } else {
        reason
    };
    let mut created = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    while dir.join(format!("{created}-{reason}.json")).exists() {
        created += 1;
    }
    let id = format!("{created}-{reason}");
    let path = dir.join(format!("{id}.json"));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    use std::io::Write;
    options
        .open(&path)
        .and_then(|mut file| file.write_all(content.as_bytes()))
        .map_err(|e| format!("Sicherung fehlgeschlagen: {e}"))?;
    prune_backups(dir)?;
    Ok(BackupInfo {
        id,
        created_at: created,
        reason,
        size: content.len() as u64,
        has_data: true,
        has_secrets: false,
    })
}

#[tauri::command]
pub async fn sync_backup_save<R: Runtime>(
    app: AppHandle<R>,
    content: String,
    reason: String,
) -> Result<BackupInfo, String> {
    let dir = backup_dir(&app)?;
    tokio::task::spawn_blocking(move || save_backup_in(&dir, &content, &reason))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn sync_backup_list<R: Runtime>(app: AppHandle<R>) -> Result<Vec<BackupInfo>, String> {
    let dir = backup_dir(&app)?;
    tokio::task::spawn_blocking(move || list_backups_in(&dir))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn sync_backup_load<R: Runtime>(app: AppHandle<R>, id: String) -> Result<String, String> {
    if !valid_backup_id(&id) {
        return Err("Ungültige Sicherung.".into());
    }
    let path = backup_dir(&app)?.join(format!("{id}.json"));
    tokio::fs::read_to_string(path)
        .await
        .map_err(|e| format!("Sicherung konnte nicht gelesen werden: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_deserializes_from_frontend_shape() {
        let webdav: SyncTarget = serde_json::from_value(serde_json::json!({
            "provider": "webdav",
            "url": "https://cloud.example/remote.php/dav/files/leon",
            "username": "leon",
            "path": "/l8db/l8db-sync.json",
            "allowInsecure": false
        }))
        .unwrap();
        assert!(matches!(
            webdav,
            SyncTarget::Webdav {
                allow_insecure: false,
                ..
            }
        ));
        let gist: SyncTarget =
            serde_json::from_value(serde_json::json!({"provider": "gist", "gistId": null}))
                .unwrap();
        assert!(matches!(gist, SyncTarget::Gist { gist_id: None }));
    }

    #[test]
    fn backups_rotate_and_reject_traversal() {
        let dir = tempfile::tempdir().unwrap();
        for index in 0..(BACKUP_LIMIT + 3) {
            save_backup_in(dir.path(), &format!("{{\"n\":{index}}}"), "download").unwrap();
        }
        let backups = list_backups_in(dir.path()).unwrap();
        assert_eq!(backups.len(), BACKUP_LIMIT);
        assert!(backups
            .windows(2)
            .all(|pair| pair[0].created_at >= pair[1].created_at));
        assert!(!valid_backup_id("../secret"));
        std::fs::write(dir.path().join("99999999999999-passwoerter.secrets"), "x").unwrap();
        let mixed = list_backups_in(dir.path()).unwrap();
        assert!(mixed[0].has_secrets && !mixed[0].has_data);
        prune_backups(dir.path()).unwrap();
        assert_eq!(list_backups_in(dir.path()).unwrap().len(), BACKUP_LIMIT);
        assert!(valid_backup_id(&backups[0].id));
    }

    #[test]
    fn cancel_aborts_pending_operation() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let result = runtime.block_on(async {
            let pending = cancellable("op-test", async {
                tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                Ok::<_, String>(())
            });
            let cancel = async {
                tokio::task::yield_now().await;
                assert!(sync_cancel("op-test".into()));
            };
            let (result, _) = tokio::join!(pending, cancel);
            result
        });
        assert_eq!(result.unwrap_err(), "Synchronisierung abgebrochen.");
        assert!(!sync_cancel("op-test".into()));
    }
}
