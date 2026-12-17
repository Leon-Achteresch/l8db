use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use zeroize::Zeroizing;

pub(crate) type Secret = Option<Zeroizing<String>>;
type Loader = fn(&str) -> Result<Option<String>, String>;

const TTL: Duration = Duration::from_secs(60);
const CAPACITY: usize = 128;

static SHARED: LazyLock<SecretCache> =
    LazyLock::new(|| SecretCache::new(TTL, crate::db::secrets::read_secret));

#[derive(Default)]
struct Entries {
    generation: u64,
    secrets: HashMap<String, (Instant, Secret)>,
}

pub(crate) struct SecretCache {
    ttl: Duration,
    load: Loader,
    entries: Mutex<Entries>,
}

impl SecretCache {
    fn new(ttl: Duration, load: Loader) -> Self {
        Self {
            ttl,
            load,
            entries: Mutex::new(Entries::default()),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Entries> {
        self.entries.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn cached(&self, account: &str) -> Result<Secret, u64> {
        let entries = self.lock();
        match entries.secrets.get(account) {
            Some((at, secret)) if at.elapsed() < self.ttl => Ok(secret.clone()),
            _ => Err(entries.generation),
        }
    }

    fn store(&self, account: &str, generation: u64, secret: Option<String>) -> Secret {
        let secret = secret.map(Zeroizing::new);
        let mut entries = self.lock();
        if entries.generation != generation {
            return secret;
        }
        let ttl = self.ttl;
        entries.secrets.retain(|_, (at, _)| at.elapsed() < ttl);
        if entries.secrets.len() >= CAPACITY && !entries.secrets.contains_key(account) {
            let oldest = entries
                .secrets
                .iter()
                .min_by_key(|(_, (at, _))| *at)
                .map(|(key, _)| key.clone());
            if let Some(oldest) = oldest {
                entries.secrets.remove(&oldest);
            }
        }
        entries
            .secrets
            .insert(account.to_string(), (Instant::now(), secret.clone()));
        secret
    }

    fn read_blocking(&self, account: &str) -> Result<Secret, String> {
        match self.cached(account) {
            Ok(secret) => Ok(secret),
            Err(generation) => Ok(self.store(account, generation, (self.load)(account)?)),
        }
    }

    async fn read(&self, account: &str) -> Result<Secret, String> {
        let generation = match self.cached(account) {
            Ok(secret) => return Ok(secret),
            Err(generation) => generation,
        };
        let load = self.load;
        let owned = account.to_string();
        let secret = tokio::task::spawn_blocking(move || load(&owned))
            .await
            .map_err(|error| format!("Schlüsselbund-Zugriff fehlgeschlagen: {error}"))??;
        Ok(self.store(account, generation, secret))
    }

    fn invalidate(&self, account: &str) {
        let mut entries = self.lock();
        entries.generation = entries.generation.wrapping_add(1);
        entries.secrets.remove(account);
    }

    fn clear(&self) {
        let mut entries = self.lock();
        entries.generation = entries.generation.wrapping_add(1);
        entries.secrets.clear();
    }
}

pub(crate) fn read_blocking(account: &str) -> Result<Secret, String> {
    SHARED.read_blocking(account)
}

pub(crate) async fn read(account: &str) -> Result<Secret, String> {
    SHARED.read(account).await
}

pub(crate) fn invalidate(account: &str) {
    SHARED.invalidate(account);
}

pub(crate) fn forget_all() {
    SHARED.clear();
}

#[cfg(test)]
mod tests {
    use super::{SecretCache, CAPACITY};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{Duration, Instant};

    fn secret(account: &str) -> Result<Option<String>, String> {
        Ok(Some(format!("pw-{account}")))
    }

    #[tokio::test]
    async fn repeated_reads_hit_the_keychain_once_until_ttl_or_forget() {
        static LOADS: AtomicUsize = AtomicUsize::new(0);
        fn load(account: &str) -> Result<Option<String>, String> {
            LOADS.fetch_add(1, Ordering::SeqCst);
            secret(account)
        }
        let cache = SecretCache::new(Duration::from_millis(80), load);
        for _ in 0..10 {
            let value = cache.read("orders-db").await.unwrap();
            assert_eq!(value.as_deref().map(String::as_str), Some("pw-orders-db"));
        }
        assert_eq!(LOADS.load(Ordering::SeqCst), 1);
        assert!(cache.read_blocking("orders-db").unwrap().is_some());
        assert_eq!(LOADS.load(Ordering::SeqCst), 1);

        cache.clear();
        cache.read("orders-db").await.unwrap();
        assert_eq!(LOADS.load(Ordering::SeqCst), 2);

        tokio::time::sleep(Duration::from_millis(100)).await;
        cache.read("orders-db").await.unwrap();
        cache.read("orders-db").await.unwrap();
        assert_eq!(LOADS.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn errors_are_not_cached_and_missing_secrets_are() {
        static LOADS: AtomicUsize = AtomicUsize::new(0);
        fn load(account: &str) -> Result<Option<String>, String> {
            match LOADS.fetch_add(1, Ordering::SeqCst) {
                0 => Err("locked".into()),
                _ if account == "none" => Ok(None),
                _ => secret(account),
            }
        }
        let cache = SecretCache::new(Duration::from_secs(60), load);
        assert!(cache.read_blocking("none").is_err());
        assert!(cache.read_blocking("none").unwrap().is_none());
        assert!(cache.read_blocking("none").unwrap().is_none());
        assert_eq!(LOADS.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn a_forget_during_a_load_drops_the_stale_result() {
        let cache = SecretCache::new(Duration::from_secs(60), secret);
        let generation = cache.cached("orders-db").unwrap_err();
        cache.clear();
        cache.store("orders-db", generation, Some("old".into()));
        assert!(cache.lock().secrets.is_empty());
    }

    #[test]
    fn cache_stays_bounded() {
        let cache = SecretCache::new(Duration::from_secs(60), secret);
        for index in 0..CAPACITY * 3 {
            cache.read_blocking(&format!("conn-{index}")).unwrap();
        }
        assert_eq!(cache.lock().secrets.len(), CAPACITY);
        assert!(cache
            .lock()
            .secrets
            .contains_key(&format!("conn-{}", CAPACITY * 3 - 1)));
    }

    #[tokio::test]
    async fn perf_cached_secret_reads_skip_the_keychain() {
        static LOADS: AtomicUsize = AtomicUsize::new(0);
        fn slow(account: &str) -> Result<Option<String>, String> {
            LOADS.fetch_add(1, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(1));
            secret(account)
        }
        let uncached = SecretCache::new(Duration::ZERO, slow);
        let mut before = Vec::new();
        for _ in 0..100 {
            let started = Instant::now();
            uncached.read("orders-db").await.unwrap();
            before.push(started.elapsed());
        }
        let cached = SecretCache::new(Duration::from_secs(60), slow);
        let mut after = Vec::new();
        for _ in 0..1_000 {
            let started = Instant::now();
            cached.read("orders-db").await.unwrap();
            after.push(started.elapsed());
        }
        before.sort();
        after.sort();
        assert_eq!(LOADS.load(Ordering::SeqCst), 101);
        let (median, p95) = (after[500], after[950]);
        eprintln!(
            "mcp secret cache: 1000 reads, 1 keychain load (simulated 1 ms), cached median {median:?} p95 {p95:?}; uncached 100 reads median {:?} p95 {:?}",
            before[50], before[95]
        );
        assert!(
            std::env::var_os("CI").is_some() || p95 < Duration::from_millis(1),
            "{p95:?}"
        );
        assert!(
            std::env::var_os("CI").is_some() || median * 10 < before[50],
            "{median:?} vs {:?}",
            before[50]
        );
    }
}
