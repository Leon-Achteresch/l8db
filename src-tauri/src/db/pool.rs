use std::any::Any;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use bb8::Pool;
use bb8_postgres::PostgresConnectionManager;
use postgres_native_tls::MakeTlsConnector;
use tokio::sync::{Mutex, OnceCell, RwLock};

use super::connection::{connection_base, connection_key, tls_connector};

pub type PgPool = Pool<PostgresConnectionManager<MakeTlsConnector>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PoolUse {
    Query,
    Metadata,
}

#[derive(Default)]
struct PoolSlot {
    pool: OnceCell<PgPool>,
    warmup: Mutex<()>,
}

type PoolKey = (String, PoolUse, u64, u16);
type PoolEntry = Arc<PoolSlot>;
type PoolMap = HashMap<PoolKey, PoolEntry>;
type SharedEntry = Arc<OnceCell<Arc<dyn Any + Send + Sync>>>;

pub struct PoolManager {
    pools: Arc<RwLock<PoolMap>>,
    pool_idle: Duration,
    shared: RwLock<HashMap<String, SharedEntry>>,
    ports: std::sync::Mutex<HashMap<u16, HashSet<String>>>,
    sources: std::sync::Mutex<HashMap<String, HashSet<String>>>,
    seal_files: bool,
}

fn port_tokens(connection_string: &str) -> impl Iterator<Item = u16> + '_ {
    connection_string
        .match_indices([':', '='])
        .filter_map(|(at, _)| {
            let rest = &connection_string[at + 1..];
            let end = rest
                .find(|c: char| !c.is_ascii_digit())
                .unwrap_or(rest.len());
            rest[..end].parse::<u16>().ok()
        })
        .filter(|port| *port >= 1024)
}

fn remember(index: &std::sync::Mutex<HashMap<String, HashSet<String>>>, at: String, base: &str) {
    if let Ok(mut index) = index.lock() {
        let bases = index.entry(at).or_default();
        if !bases.contains(base) {
            bases.insert(base.to_string());
        }
    }
}

async fn retire_when_empty(
    pools: Weak<RwLock<PoolMap>>,
    key: PoolKey,
    slot: Weak<PoolSlot>,
    idle: Duration,
) {
    loop {
        tokio::time::sleep(idle).await;
        let (Some(pools), Some(slot)) = (pools.upgrade(), slot.upgrade()) else {
            break;
        };
        let mut pools = pools.write().await;
        let empty = slot
            .pool
            .get()
            .is_some_and(|pool| pool.state().connections == 0);
        let only_cached = Arc::strong_count(&slot) == 2;
        if empty
            && only_cached
            && pools
                .get(&key)
                .is_some_and(|entry| Arc::ptr_eq(entry, &slot))
        {
            pools.remove(&key);
            break;
        }
    }
}

impl Default for PoolManager {
    fn default() -> Self {
        Self::new()
    }
}

impl PoolManager {
    pub fn new() -> Self {
        Self {
            pools: Arc::default(),
            pool_idle: POOL_IDLE,
            shared: RwLock::new(HashMap::new()),
            ports: std::sync::Mutex::new(HashMap::new()),
            sources: std::sync::Mutex::new(HashMap::new()),
            seal_files: false,
        }
    }

    pub fn seals_files(&self) -> bool {
        self.seal_files
    }

    pub async fn get_pool(
        &self,
        connection_key: &str,
        config: tokio_postgres::Config,
        ssl: &super::connection::PgTls,
        pool_use: PoolUse,
    ) -> Result<PgPool, String> {
        let (slot, pool) = self
            .pool_slot(connection_key, config, ssl, pool_use)
            .await?;
        if pool.state().connections == 0 {
            let _warmup = slot.warmup.lock().await;
            if pool.state().connections == 0 {
                let timeout = super::execution::connection_duration();
                let conn = tokio::time::timeout(timeout, pool.dedicated_connection())
                    .await
                    .map_err(|_| {
                        format!(
                            "Verbindung fehlgeschlagen: Zeitüberschreitung nach {} s",
                            timeout.as_secs()
                        )
                    })?
                    .map_err(|e| format!("Verbindung fehlgeschlagen: {}", super::map_pg_err(e)))?;
                let _ = pool.add(conn);
            }
        }
        Ok(pool)
    }

    #[cfg(test)]
    async fn pool(
        &self,
        connection_key: &str,
        config: tokio_postgres::Config,
        ssl: &super::connection::PgTls,
        pool_use: PoolUse,
    ) -> Result<PgPool, String> {
        self.pool_slot(connection_key, config, ssl, pool_use)
            .await
            .map(|(_, pool)| pool)
    }

    async fn pool_slot(
        &self,
        connection_key: &str,
        config: tokio_postgres::Config,
        ssl: &super::connection::PgTls,
        pool_use: PoolUse,
    ) -> Result<(PoolEntry, PgPool), String> {
        let timeout = super::execution::connection_duration();
        let secs = timeout.as_secs();
        let transport_port = super::neon_websocket::managed_port(&config);
        let lookup = (connection_key.to_string(), pool_use, secs, transport_port);
        let entry = {
            let pools = self.pools.read().await;
            pools.get(&lookup).cloned()
        };
        let entry = match entry {
            Some(existing) => existing,
            None => {
                let mut pools = self.pools.write().await;
                pools.retain(|(key, _, entry_secs, entry_port), _| {
                    key != connection_key || (*entry_secs == secs && *entry_port == transport_port)
                });
                pools.entry(lookup.clone()).or_default().clone()
            }
        };
        let pool = entry
            .pool
            .get_or_try_init(|| async {
                let manager = PostgresConnectionManager::new(config, tls_connector(ssl)?);
                Pool::builder()
                    .max_size(if pool_use == PoolUse::Query { 8 } else { 4 })
                    .min_idle(Some(0))
                    .connection_timeout(timeout)
                    .idle_timeout(Some(self.pool_idle))
                    .reaper_rate(self.pool_idle / 2)
                    .build(manager)
                    .await
                    .map_err(|e| format!("Connection Pool konnte nicht erstellt werden: {e}"))
                    .inspect(|_| {
                        tokio::spawn(retire_when_empty(
                            Arc::downgrade(&self.pools),
                            lookup,
                            Arc::downgrade(&entry),
                            self.pool_idle,
                        ));
                    })
            })
            .await?
            .clone();
        Ok((entry, pool))
    }

    pub async fn shared<T, F, Fut>(&self, connection_key: &str, init: F) -> Result<Arc<T>, String>
    where
        T: Send + Sync + 'static,
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<T, String>>,
    {
        let existing = self.shared.read().await.get(connection_key).cloned();
        let cell = match existing {
            Some(cell) => cell,
            None => {
                let mut shared = self.shared.write().await;
                shared
                    .entry(connection_key.to_string())
                    .or_default()
                    .clone()
            }
        };
        cell.get_or_try_init(|| async {
            let created: Arc<dyn Any + Send + Sync> = Arc::new(init().await?);
            Ok::<_, String>(created)
        })
        .await?
        .clone()
        .downcast::<T>()
        .map_err(|_| "Shared State hat einen anderen Typ".to_string())
    }

    #[cfg(feature = "duckdb")]
    pub(super) async fn ready_shared<T: Send + Sync + 'static>(
        &self,
        connection_key: &str,
    ) -> Option<Arc<T>> {
        self.shared
            .read()
            .await
            .get(connection_key)?
            .get()?
            .clone()
            .downcast()
            .ok()
    }

    pub fn track(&self, connection_string: &str, pool_key: &str) {
        let base = connection_base(pool_key);
        remember(&self.sources, connection_key(connection_string, None), base);
        let Ok(mut ports) = self.ports.lock() else {
            return;
        };
        for port in port_tokens(connection_string) {
            let bases = ports.entry(port).or_default();
            if !bases.contains(base) {
                bases.insert(base.to_string());
            }
        }
    }

    pub async fn remove_source(&self, connection_string: &str) {
        let source = connection_key(connection_string, None);
        let bases = self
            .sources
            .lock()
            .ok()
            .and_then(|mut sources| sources.remove(&source))
            .unwrap_or_default();
        for base in bases {
            self.remove_connection(&base).await;
        }
    }

    pub async fn remove_connection(&self, connection_key: &str) {
        let base = connection_base(connection_key);
        self.pools
            .write()
            .await
            .retain(|(key, _, _, _), _| !key.starts_with(base));
        self.shared
            .write()
            .await
            .retain(|key, _| !key.starts_with(base));
        if let Ok(mut ports) = self.ports.lock() {
            ports.retain(|_, bases| {
                bases.remove(base);
                !bases.is_empty()
            });
        }
        if let Ok(mut sources) = self.sources.lock() {
            sources.retain(|_, bases| {
                bases.remove(base);
                !bases.is_empty()
            });
        }
    }

    pub async fn remove_port(&self, port: u16) {
        let bases = self
            .ports
            .lock()
            .ok()
            .and_then(|mut ports| ports.remove(&port))
            .unwrap_or_default();
        for base in bases {
            self.remove_connection(&base).await;
        }
    }

    pub async fn remove_pool(&self, connection_key: &str) {
        self.pools
            .write()
            .await
            .retain(|(key, _, _, _), _| key != connection_key);
        let prefix = format!("{connection_key}#");
        self.shared
            .write()
            .await
            .retain(|key, _| key != connection_key && !key.starts_with(&prefix));
    }
}

const POOL_IDLE: Duration = Duration::from_secs(60);
pub const IDLE_CHECK_AFTER: Duration = Duration::from_secs(30);
const BLOCKING_IDLE: Duration = Duration::from_secs(300);

struct IdleConnections<T> {
    connections: Vec<(T, Instant)>,
    sweeping: bool,
}

pub struct BlockingPool<T> {
    permits: tokio::sync::Semaphore,
    idle: Arc<SharedIdle<T>>,
    keep_idle: Duration,
}

impl<T> IdleConnections<T> {
    fn take_expired(&mut self, keep_idle: Duration) -> (Vec<(T, Instant)>, Option<Duration>) {
        let surplus = self.connections.len().saturating_sub(1);
        let count = self.connections[..surplus]
            .iter()
            .take_while(|(_, last_used)| last_used.elapsed() >= keep_idle)
            .count();
        let expired = self.connections.drain(..count).collect();
        let next = (self.connections.len() > 1)
            .then(|| keep_idle.saturating_sub(self.connections[0].1.elapsed()));
        self.sweeping = next.is_some();
        (expired, next)
    }
}

type SharedIdle<T> = std::sync::Mutex<IdleConnections<T>>;

fn close_expired<T>(idle: &SharedIdle<T>, keep_idle: Duration) -> Option<Duration> {
    let (expired, next) = idle
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .take_expired(keep_idle);
    drop(expired);
    next
}

async fn sweep_idle<T: Send + 'static>(idle: Weak<SharedIdle<T>>, keep_idle: Duration) {
    let mut wait = Some(keep_idle);
    while let Some(left) = wait {
        tokio::time::sleep(left).await;
        let Some(idle) = idle.upgrade() else {
            break;
        };
        let swept = idle.clone();
        let closing = tokio::task::spawn_blocking(move || close_expired(&idle, keep_idle));
        wait = match closing.await {
            Ok(next) => next,
            Err(error) => {
                log::warn!("idle connections not closed: {error}");
                if let Ok(mut idle) = swept.lock() {
                    idle.sweeping = false;
                }
                None
            }
        };
    }
}

impl<T: Send + 'static> BlockingPool<T> {
    pub fn new(capacity: usize) -> Self {
        Self {
            permits: tokio::sync::Semaphore::new(capacity),
            idle: Arc::new(std::sync::Mutex::new(IdleConnections {
                connections: Vec::with_capacity(capacity),
                sweeping: false,
            })),
            keep_idle: BLOCKING_IDLE,
        }
    }

    pub async fn run<R, F, O, Fut, C>(&self, open: O, check: C, f: F) -> Result<R, String>
    where
        R: Send + 'static,
        F: FnOnce(&T) -> Result<R, String> + Send + 'static,
        O: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<T, String>>,
        C: FnOnce(&T) -> bool + Send + 'static,
    {
        let _permit = self
            .permits
            .acquire()
            .await
            .map_err(|_| "Verbindungspool geschlossen".to_string())?;
        let idle = self
            .idle
            .lock()
            .map_err(|_| "Verbindungspool blockiert".to_string())?
            .connections
            .pop();
        let idle = match idle {
            Some((conn, last_used)) if last_used.elapsed() > IDLE_CHECK_AFTER => {
                tokio::task::spawn_blocking(move || check(&conn).then_some(conn))
                    .await
                    .map_err(|e| format!("Datenbank-Task fehlgeschlagen: {e}"))?
            }
            Some((conn, _)) => Some(conn),
            None => None,
        };
        let conn = match idle {
            Some(conn) => conn,
            None => open().await?,
        };
        let (result, conn) = tokio::task::spawn_blocking(move || {
            let result = f(&conn);
            (result, conn)
        })
        .await
        .map_err(|e| format!("Datenbank-Task fehlgeschlagen: {e}"))?;
        if result.is_ok() {
            if let Ok(mut idle) = self.idle.lock() {
                idle.connections.push((conn, Instant::now()));
                if idle.connections.len() > 1 && !idle.sweeping {
                    idle.sweeping = true;
                    tokio::spawn(sweep_idle(Arc::downgrade(&self.idle), self.keep_idle));
                }
            }
        }
        result
    }
}

pub type PoolState = Arc<PoolManager>;

pub fn create_pool_state() -> PoolState {
    Arc::new(PoolManager::new())
}

pub fn create_sealed_pool_state() -> PoolState {
    Arc::new(PoolManager {
        seal_files: true,
        ..PoolManager::new()
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    async fn open(pools: &PoolManager, url: &str, database: Option<&str>) -> Arc<String> {
        let key = super::super::connection::connection_key(url, database);
        pools.track(url, &key);
        let session = pools
            .shared(&format!("{key}#session"), || async {
                Ok::<_, String>(url.to_string())
            })
            .await
            .unwrap();
        pools
            .shared(&key, || async { Ok::<_, String>(url.to_string()) })
            .await
            .unwrap();
        session
    }

    #[tokio::test]
    async fn closing_a_tunnel_port_or_connection_drops_its_sessions() {
        let pools = PoolManager::new();
        let tunneled = "mysql://app:pw51000@db.example.com:50123/shop";
        let hostaddr = "postgres://app@db.example.com:50123/shop?hostaddr=127.0.0.1";
        let direct = "mysql://app:pw@db.example.com:3306/shop";
        let first = open(&pools, tunneled, None).await;
        let second = open(&pools, tunneled, Some("reports")).await;
        let third = open(&pools, hostaddr, None).await;
        let kept = open(&pools, direct, None).await;
        assert_eq!(pools.shared.read().await.len(), 8);
        assert!(!pools.ports.lock().unwrap().contains_key(&51000));
        pools.remove_port(50123).await;
        assert_eq!(pools.shared.read().await.len(), 2);
        assert_eq!(Arc::strong_count(&first), 1);
        assert_eq!(Arc::strong_count(&second), 1);
        assert_eq!(Arc::strong_count(&third), 1);
        assert_eq!(Arc::strong_count(&kept), 2);
        assert_eq!(pools.ports.lock().unwrap().len(), 1);
        pools.remove_port(50123).await;
        let key = super::super::connection::connection_key(direct, Some("other"));
        pools.remove_connection(&key).await;
        assert_eq!(Arc::strong_count(&kept), 1);
        assert!(pools.shared.read().await.is_empty());
        assert!(pools.ports.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn releasing_a_source_drops_pools_of_every_resolved_token() {
        let pools = PoolManager::new();
        let raw = "postgres://app@db.example.com:5432/shop?auth=cloud";
        let mut sessions = Vec::new();
        for token in ["token-1", "token-2"] {
            let key = connection_key(&format!("{raw}&password={token}"), None);
            pools.track(raw, &key);
            sessions.push(
                pools
                    .shared(&key, || async { Ok::<_, String>(token) })
                    .await
                    .unwrap(),
            );
        }
        let other = open(&pools, "postgres://app@db.example.com:5432/other", None).await;
        pools.remove_source(raw).await;
        assert!(sessions.iter().all(|s| Arc::strong_count(s) == 1));
        assert_eq!(Arc::strong_count(&other), 2);
        assert_eq!(pools.sources.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn tracking_and_release_stay_bounded_with_many_connections() {
        const CONNECTIONS: usize = 2_000;
        let pools = PoolManager::new();
        let urls: Vec<String> = (0..CONNECTIONS)
            .map(|index| {
                let name: String = index
                    .to_string()
                    .bytes()
                    .map(|digit| (digit + 49) as char)
                    .collect();
                format!(
                    "mysql://app:pw@{name}.example.com:{}/shop",
                    40_000 + index % 500
                )
            })
            .collect();
        for url in &urls {
            open(&pools, url, None).await;
        }
        let key = super::super::connection::connection_key(&urls[0], None);
        let mut hot = Vec::new();
        for _ in 0..200 {
            let started = Instant::now();
            for _ in 0..100 {
                pools.track(&urls[0], &key);
            }
            hot.push(started.elapsed().as_secs_f64() * 10_000.0);
        }
        assert_eq!(pools.ports.lock().unwrap().len(), 500);
        let mut closes = Vec::new();
        for port in 40_000..40_500u16 {
            let started = Instant::now();
            pools.remove_port(port).await;
            closes.push(started.elapsed().as_secs_f64() * 1000.0);
        }
        hot.sort_by(f64::total_cmp);
        closes.sort_by(f64::total_cmp);
        eprintln!(
            "pool release: {CONNECTIONS} connections on 500 ports; track per adapter median {:.3} µs p95 {:.3} µs; closing one port (4 connections) median {:.3} ms p95 {:.3} ms; nothing retained afterwards",
            hot[100], hot[190], closes[250], closes[475]
        );
        assert!(pools.shared.read().await.is_empty());
        assert!(pools.ports.lock().unwrap().is_empty());
        assert!(hot[190] < 20.0, "track p95 {} µs", hot[190]);
        assert!(closes[475] < 20.0, "close p95 {} ms", closes[475]);
    }

    #[tokio::test]
    async fn blocking_pool_limits_concurrency_and_reuses_connections() {
        let pool = Arc::new(BlockingPool::<usize>::new(2));
        let opened = Arc::new(AtomicUsize::new(0));
        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let mut tasks = Vec::new();
        for _ in 0..8 {
            let (pool, opened, active, peak) =
                (pool.clone(), opened.clone(), active.clone(), peak.clone());
            tasks.push(tokio::spawn(async move {
                pool.run(
                    || async { Ok(opened.fetch_add(1, Ordering::SeqCst)) },
                    |_| true,
                    move |_conn| {
                        let now = active.fetch_add(1, Ordering::SeqCst) + 1;
                        peak.fetch_max(now, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(20));
                        active.fetch_sub(1, Ordering::SeqCst);
                        Ok::<(), String>(())
                    },
                )
                .await
            }));
        }
        for task in tasks {
            task.await.expect("join").expect("run");
        }
        assert!(peak.load(Ordering::SeqCst) <= 2);
        assert!(opened.load(Ordering::SeqCst) <= 2);
        let failed = pool
            .run(
                || async { Ok(99usize) },
                |_| true,
                |_| Err::<(), String>("kaputt".into()),
            )
            .await;
        assert_eq!(failed, Err("kaputt".to_string()));
    }

    #[tokio::test]
    async fn blocking_pool_replaces_stale_connections_that_fail_check() {
        let pool = BlockingPool::<usize>::new(1);
        pool.run(|| async { Ok(1) }, |_| true, |_| Ok::<(), String>(()))
            .await
            .unwrap();
        if let Ok(mut idle) = pool.idle.lock() {
            idle.connections[0].1 = Instant::now() - IDLE_CHECK_AFTER * 2;
        }
        let seen = pool
            .run(|| async { Ok(2) }, |_| false, |c| Ok::<usize, String>(*c))
            .await
            .unwrap();
        assert_eq!(seen, 2);
        let reused = pool
            .run(|| async { Ok(3) }, |_| false, |c| Ok::<usize, String>(*c))
            .await
            .unwrap();
        assert_eq!(reused, 2);
    }

    async fn wait_until(limit: Duration, mut done: impl FnMut() -> bool) {
        let started = Instant::now();
        while !done() {
            assert!(started.elapsed() < limit, "condition not reached");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    #[tokio::test]
    async fn blocking_pool_closes_surplus_idle_connections_and_keeps_one_warm() {
        struct Session(Arc<AtomicUsize>);
        impl Drop for Session {
            fn drop(&mut self) {
                self.0.fetch_add(1, Ordering::SeqCst);
            }
        }
        const SESSIONS: usize = 3;
        let pool = Arc::new(BlockingPool::<Session> {
            keep_idle: Duration::from_millis(300),
            ..BlockingPool::new(SESSIONS)
        });
        let opened = Arc::new(AtomicUsize::new(0));
        let closed = Arc::new(AtomicUsize::new(0));
        let query = |millis: u64| {
            let (pool, opened, closed) = (pool.clone(), opened.clone(), closed.clone());
            async move {
                pool.run(
                    || async {
                        opened.fetch_add(1, Ordering::SeqCst);
                        Ok(Session(closed))
                    },
                    |_| true,
                    move |_| {
                        std::thread::sleep(Duration::from_millis(millis));
                        Ok(())
                    },
                )
                .await
            }
        };
        let idle_tasks = || {
            tokio::runtime::Handle::current()
                .metrics()
                .num_alive_tasks()
        };
        let (a, b, c) = tokio::join!(query(50), query(50), query(50));
        a.and(b).and(c).unwrap();
        assert_eq!(opened.load(Ordering::SeqCst), SESSIONS);
        assert_eq!(closed.load(Ordering::SeqCst), 0);
        assert_eq!(idle_tasks(), 1);
        wait_until(Duration::from_secs(5), || idle_tasks() == 0).await;
        assert_eq!(closed.load(Ordering::SeqCst), SESSIONS - 1);
        assert_eq!(pool.idle.lock().unwrap().connections.len(), 1);
        query(0).await.unwrap();
        assert_eq!(opened.load(Ordering::SeqCst), SESSIONS);
        assert_eq!(idle_tasks(), 0);
        assert_eq!(BlockingPool::<Session>::new(1).keep_idle, BLOCKING_IDLE);
    }

    async fn handshake_server() -> u16 {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut client, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let mut buffer = [0u8; 1024];
                    let mut reply: &[u8] = b"R\0\0\0\x08\0\0\0\0Z\0\0\0\x05I";
                    while matches!(client.read(&mut buffer).await, Ok(1..)) {
                        if buffer[0] == b'X' || client.write_all(reply).await.is_err() {
                            break;
                        }
                        reply = b"I\0\0\0\x04Z\0\0\0\x05I";
                    }
                });
            }
        });
        port
    }

    #[tokio::test]
    async fn unused_pools_leave_no_timers_behind_and_used_ones_stay() {
        const CONNECTIONS: usize = 20;
        let port = handshake_server().await;
        let config: tokio_postgres::Config =
            format!("host=127.0.0.1 port={port} user=x dbname=x sslmode=disable")
                .parse()
                .unwrap();
        let manager = PoolManager {
            pool_idle: Duration::from_secs(2),
            ..PoolManager::new()
        };
        let open = |key: String, pool_use| {
            let (manager, config) = (&manager, config.clone());
            async move {
                manager
                    .get_pool(&key, config, &Default::default(), pool_use)
                    .await
                    .unwrap()
            }
        };
        let idle_tasks = || {
            tokio::runtime::Handle::current()
                .metrics()
                .num_alive_tasks()
        };
        let before = idle_tasks();
        for index in 0..CONNECTIONS {
            for pool_use in [PoolUse::Query, PoolUse::Metadata] {
                open(format!("key-{index}"), pool_use).await;
            }
        }
        let used = open("used".into(), PoolUse::Query).await;
        let client = used.get_owned().await.unwrap();
        assert_eq!(manager.pools.read().await.len(), 2 * CONNECTIONS + 1);
        let busy = idle_tasks();
        assert!(busy >= before + 4 * CONNECTIONS, "{before} -> {busy}");
        let pools = manager.pools.clone();
        wait_until(Duration::from_secs(10), || {
            pools.try_read().is_ok_and(|pools| pools.len() == 1)
        })
        .await;
        client.simple_query("").await.unwrap();
        assert_eq!(
            open("used".into(), PoolUse::Query)
                .await
                .state()
                .connections,
            1
        );
        drop((client, used));
        wait_until(Duration::from_secs(10), || idle_tasks() == before).await;
        assert!(manager.pools.read().await.is_empty());
        assert_eq!(
            open("key-0".into(), PoolUse::Query)
                .await
                .state()
                .connections,
            1
        );
        eprintln!(
            "pool timers: {busy} tasks for {} pools, {before} after idle",
            2 * CONNECTIONS + 1
        );
        assert_eq!(PoolManager::new().pool_idle, POOL_IDLE);
    }

    #[tokio::test]
    async fn get_pool_reports_the_connect_error_instead_of_a_pool_timeout() {
        let manager = PoolManager::new();
        let config: tokio_postgres::Config =
            "host=127.0.0.1 port=1 user=x dbname=x connect_timeout=2"
                .parse()
                .expect("config");
        let started = Instant::now();
        let error = match manager
            .get_pool("key", config, &Default::default(), PoolUse::Query)
            .await
        {
            Ok(pool) => pool.get().await.map(|_| ()).map_err(|e| e.to_string()),
            Err(error) => Err(error),
        }
        .expect_err("connect must fail");
        assert!(!error.contains("Timed out"), "{error}");
        assert!(error.starts_with("Verbindung fehlgeschlagen:"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(3), "{error}");
    }

    #[tokio::test]
    #[ignore]
    async fn lab_get_pool_surfaces_wrong_password() {
        let url = std::env::var("L8DB_E2E_PG_URL")
            .unwrap_or_else(|_| "postgresql://postgres:testpw@127.0.0.1:5433/testdb".to_string());
        let mut config: tokio_postgres::Config = url.parse().expect("config");
        config.password("definitely-wrong");
        let manager = PoolManager::new();
        let error = match manager
            .get_pool("key", config.clone(), &Default::default(), PoolUse::Query)
            .await
        {
            Ok(pool) => pool.get().await.map(|_| ()).map_err(|e| e.to_string()),
            Err(error) => Err(error),
        }
        .expect_err("wrong password must fail");
        assert!(error.contains("password authentication failed"), "{error}");
        let mut config: tokio_postgres::Config = url.parse().expect("config");
        config.dbname("l8db_missing_database");
        let error = match PoolManager::new()
            .get_pool("key", config, &Default::default(), PoolUse::Query)
            .await
        {
            Ok(pool) => pool.get().await.map(|_| ()).map_err(|e| e.to_string()),
            Err(error) => Err(error),
        }
        .expect_err("missing database must fail");
        assert!(error.contains("l8db_missing_database"), "{error}");
        let config: tokio_postgres::Config = url.parse().expect("config");
        let pool = manager
            .get_pool("ok", config.clone(), &Default::default(), PoolUse::Query)
            .await
            .expect("pool");
        assert_eq!(pool.state().connections, 1);
        let conn = pool.get().await.expect("conn");
        conn.simple_query("SELECT 1").await.expect("query");
        drop(conn);
        let again = manager
            .get_pool("ok", config, &Default::default(), PoolUse::Query)
            .await
            .expect("pool");
        assert_eq!(again.state().connections, 1);
    }

    #[tokio::test]
    async fn get_pool_evicts_entries_with_stale_connection_timeout() {
        let manager = PoolManager::new();
        let config: tokio_postgres::Config = "host=127.0.0.1 port=1 user=x dbname=x"
            .parse()
            .expect("config");
        manager
            .pool("key", config.clone(), &Default::default(), PoolUse::Query)
            .await
            .expect("pool");
        {
            let mut pools = manager.pools.write().await;
            let entry = pools
                .keys()
                .next()
                .cloned()
                .map(|(key, use_, secs, port)| (key, use_, secs + 1, port))
                .expect("entry");
            pools.clear();
            pools.insert(entry, PoolEntry::default());
            pools.insert(
                ("other".to_string(), PoolUse::Query, 1, 0),
                PoolEntry::default(),
            );
        }
        manager
            .pool("key", config, &Default::default(), PoolUse::Query)
            .await
            .expect("pool");
        let pools = manager.pools.read().await;
        assert_eq!(
            pools.keys().filter(|(key, _, _, _)| key == "key").count(),
            1
        );
        assert_eq!(pools.len(), 2);
    }
}
