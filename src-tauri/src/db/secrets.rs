#[cfg(not(debug_assertions))]
mod backend {
    const SERVICE: &str = "l8db";

    fn entry(account: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(SERVICE, account)
            .map_err(|e| format!("Keychain-Zugriff fehlgeschlagen: {e}"))
    }

    pub fn set(account: &str, secret: &str) -> Result<(), String> {
        entry(account)?
            .set_password(secret)
            .map_err(|e| format!("Secret konnte nicht gespeichert werden: {e}"))
    }

    pub fn get(account: &str) -> Result<Option<String>, String> {
        match entry(account)?.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("Secret konnte nicht geladen werden: {e}")),
        }
    }

    pub fn delete(account: &str) -> Result<(), String> {
        match entry(account)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("Secret konnte nicht gelöscht werden: {e}")),
        }
    }
}

#[cfg(debug_assertions)]
mod backend {
    use std::collections::BTreeMap;
    use std::path::PathBuf;
    use std::sync::Mutex;

    static LOCK: Mutex<()> = Mutex::new(());

    fn path() -> Result<PathBuf, String> {
        let path = match std::env::var_os("L8DB_DEV_SECRETS") {
            Some(path) => PathBuf::from(path),
            None => PathBuf::from(std::env::var_os("HOME").ok_or("HOME ist nicht gesetzt")?)
                .join(".l8db-dev-secrets.json"),
        };
        if path.is_absolute() {
            Ok(path)
        } else {
            Err(format!(
                "Secrets-Pfad ist nicht absolut: {}",
                path.display()
            ))
        }
    }

    fn read() -> Result<BTreeMap<String, String>, String> {
        match std::fs::read(path()?) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| e.to_string()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(e) => Err(e.to_string()),
        }
    }

    fn write(map: &BTreeMap<String, String>) -> Result<(), String> {
        use std::io::Write;
        let path = path()?;
        let tmp = path.with_extension("json.tmp");
        let bytes = serde_json::to_vec_pretty(map).map_err(|e| e.to_string())?;
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(&tmp).map_err(|e| e.to_string())?;
        file.write_all(&bytes).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
    }

    pub fn set(account: &str, secret: &str) -> Result<(), String> {
        let _guard = LOCK.lock().map_err(|e| e.to_string())?;
        let mut map = read()?;
        map.insert(account.to_string(), secret.to_string());
        write(&map)
    }

    pub fn get(account: &str) -> Result<Option<String>, String> {
        let _guard = LOCK.lock().map_err(|e| e.to_string())?;
        let mut map = read()?;
        if let Some(secret) = map.remove(account) {
            return Ok(Some(secret));
        }
        let secret = match keyring::Entry::new("l8db", account).and_then(|e| e.get_password()) {
            Ok(secret) => secret,
            Err(_) => return Ok(None),
        };
        map.insert(account.to_string(), secret.clone());
        write(&map)?;
        Ok(Some(secret))
    }

    pub fn delete(account: &str) -> Result<(), String> {
        let _guard = LOCK.lock().map_err(|e| e.to_string())?;
        let mut map = read()?;
        if map.remove(account).is_some() {
            write(&map)?;
        }
        Ok(())
    }
}

pub use backend::get as read_secret;

pub fn write_secret(account: &str, secret: &str) -> Result<(), String> {
    let result = backend::set(account, secret);
    crate::mcp::secret_cache::invalidate(account);
    result
}

pub fn remove_secret(account: &str) -> Result<(), String> {
    let result = backend::delete(account);
    crate::mcp::secret_cache::invalidate(account);
    result
}

async fn blocking<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| format!("Keychain-Task fehlgeschlagen: {e}"))?
}

static KEYCHAIN_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

pub fn keychain_lock() -> std::sync::MutexGuard<'static, ()> {
    KEYCHAIN_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn locked<T>(work: impl FnOnce() -> T) -> T {
    let _guard = keychain_lock();
    work()
}

fn frontend_account(account: &str) -> Result<(), String> {
    if account.starts_with("backend:") {
        Err("Dieser Zugang ist ausschließlich im Backend verfügbar.".into())
    } else {
        Ok(())
    }
}

fn backend_account(account: &str) -> Result<(), String> {
    if account.starts_with("backend:") && account.len() <= 512 {
        Ok(())
    } else {
        Err("Ungültiger Backend-Zugang.".into())
    }
}

pub(crate) async fn backend_secret(account: String) -> Result<Option<String>, String> {
    backend_account(&account)?;
    blocking(move || backend::get(&account)).await
}

pub(crate) async fn set_backend_secret(account: String, secret: String) -> Result<(), String> {
    backend_account(&account)?;
    blocking(move || locked(|| backend::set(&account, &secret))).await
}

pub(crate) async fn remove_backend_secret(account: String) -> Result<(), String> {
    backend_account(&account)?;
    blocking(move || locked(|| backend::delete(&account))).await
}

#[tauri::command]
pub async fn store_secret(account: String, secret: String) -> Result<(), String> {
    frontend_account(&account)?;
    let key = account.clone();
    let result = blocking(move || locked(|| backend::set(&account, &secret))).await;
    crate::mcp::secret_cache::invalidate(&key);
    result
}

#[tauri::command]
pub async fn load_secret(account: String) -> Result<Option<String>, String> {
    frontend_account(&account)?;
    blocking(move || backend::get(&account)).await
}

#[tauri::command]
pub async fn delete_secret(account: String) -> Result<(), String> {
    frontend_account(&account)?;
    let key = account.clone();
    let result = blocking(move || locked(|| backend::delete(&account))).await;
    crate::mcp::secret_cache::invalidate(&key);
    result
}

#[cfg(test)]
mod tests {
    use super::{delete_secret, keychain_lock, load_secret, locked, store_secret};

    #[tokio::test]
    async fn backend_accounts_are_unavailable_over_the_frontend_bridge() {
        assert!(load_secret("backend:cloud:neon:test".into()).await.is_err());
        assert!(
            store_secret("backend:payments:test".into(), "secret".into())
                .await
                .is_err()
        );
        assert!(delete_secret("backend:workspace:test".into())
            .await
            .is_err());
        assert!(super::backend_account("regular-connection").is_err());
        assert!(super::frontend_account("regular-connection").is_ok());
    }

    #[test]
    fn keychain_writes_wait_for_a_running_sync_merge() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;
        let guard = keychain_lock();
        let done = Arc::new(AtomicBool::new(false));
        let flag = done.clone();
        let writer = std::thread::spawn(move || locked(|| flag.store(true, Ordering::SeqCst)));
        std::thread::sleep(std::time::Duration::from_millis(50));
        assert!(!done.load(Ordering::SeqCst));
        drop(guard);
        writer.join().unwrap();
        assert!(done.load(Ordering::SeqCst));
    }

    #[tokio::test]
    async fn secret_roundtrip() {
        let account = format!("l8db-test-{}", std::process::id());
        if store_secret(account.clone(), "s3cret-pw".to_string())
            .await
            .is_err()
        {
            return;
        }
        let loaded = load_secret(account.clone()).await.unwrap();
        assert_eq!(loaded.as_deref(), Some("s3cret-pw"));
        delete_secret(account.clone()).await.unwrap();
        let gone = load_secret(account).await.unwrap();
        assert_eq!(gone, None);
    }
}
