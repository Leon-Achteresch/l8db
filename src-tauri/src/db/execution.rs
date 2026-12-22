use std::collections::HashMap;
use std::future::Future;
use std::panic::AssertUnwindSafe;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use futures_util::FutureExt;
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

static DEFAULT_QUERY_SECONDS: AtomicU64 = AtomicU64::new(30);
static DEFAULT_CONNECTION_SECONDS: AtomicU64 = AtomicU64::new(15);

pub fn configure_defaults(query_timeout: u64, connection_timeout: u64) {
    DEFAULT_QUERY_SECONDS.store(query_timeout.clamp(5, 300), Ordering::Relaxed);
    DEFAULT_CONNECTION_SECONDS.store(connection_timeout.clamp(3, 60), Ordering::Relaxed);
}

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionOptions {
    pub job_id: Option<String>,
    pub query_timeout: Option<u64>,
    pub connection_timeout: Option<u64>,
    pub max_rows: Option<usize>,
    #[serde(default)]
    pub no_time_limit: bool,
    #[serde(default)]
    pub german_format: bool,
}

#[derive(Clone)]
struct Context {
    options: ExecutionOptions,
    cancel: CancellationToken,
    interrupted: Arc<AtomicBool>,
    stuck: Arc<OnceLock<Stuck>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Stuck {
    Privileges,
    Transaction,
    Unresponsive,
}

struct Running {
    cancel: CancellationToken,
    supported: bool,
    stuck: Arc<OnceLock<Stuck>>,
}

tokio::task_local! {
    static CONTEXT: Context;
    static PROGRESS: Arc<dyn Fn(u64) + Send + Sync>;
    static SESSION: Option<String>;
    static DEADLINE: Duration;
    static UNCLAMPED: ();
    static ROW_LIMIT: usize;
    static PARALLEL_READS: ();
}

static PARALLEL_READS_ENABLED: AtomicBool = AtomicBool::new(false);

pub fn enable_parallel_reads() {
    PARALLEL_READS_ENABLED.store(true, Ordering::Relaxed);
}

pub fn parallel_reads() -> bool {
    PARALLEL_READS_ENABLED.load(Ordering::Relaxed) && PARALLEL_READS.try_with(|_| ()).is_ok()
}

pub async fn with_parallel_reads<T>(future: impl Future<Output = T>) -> T {
    PARALLEL_READS.scope((), future).await
}

type Registry = HashMap<String, Running>;

fn registry() -> &'static Mutex<Registry> {
    static REGISTRY: OnceLock<Mutex<Registry>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

struct Registration(Option<String>);

impl Drop for Registration {
    fn drop(&mut self) {
        if let Some(id) = &self.0 {
            if let Ok(mut entries) = registry().lock() {
                entries.remove(id);
            }
        }
    }
}

pub fn progress(rows: u64) {
    let _ = PROGRESS.try_with(|callback| callback(rows));
}

pub async fn with_progress<T, F>(callback: impl Fn(u64) + Send + Sync + 'static, future: F) -> T
where
    F: Future<Output = T>,
{
    PROGRESS.scope(Arc::new(callback), future).await
}

pub fn active_cancellation() -> Option<CancellationToken> {
    CONTEXT.try_with(|ctx| ctx.cancel.clone()).ok()
}

pub fn stuck_report() -> Option<Arc<OnceLock<Stuck>>> {
    CONTEXT.try_with(|ctx| ctx.stuck.clone()).ok()
}

pub fn cancel_state(id: &str) -> Result<Option<Stuck>, String> {
    let entries = registry()
        .lock()
        .map_err(|_| "Aufgabenverwaltung blockiert")?;
    Ok(entries
        .get(id)
        .and_then(|running| running.stuck.get().copied()))
}

pub fn cancellation_token() -> CancellationToken {
    CONTEXT
        .try_with(|ctx| ctx.cancel.clone())
        .unwrap_or_default()
}

pub fn interrupted() -> bool {
    CONTEXT
        .try_with(|ctx| ctx.interrupted.load(Ordering::Acquire))
        .unwrap_or(false)
}

pub fn session_id() -> Option<String> {
    SESSION.try_with(Clone::clone).ok().flatten()
}

pub async fn with_session<T, F>(session: Option<String>, future: F) -> T
where
    F: Future<Output = T>,
{
    let session = session.filter(|id| !id.is_empty() && id.len() <= 128);
    SESSION.scope(session, future).await
}

pub fn row_limit() -> usize {
    ROW_LIMIT.try_with(|limit| *limit).unwrap_or(usize::MAX)
}

pub async fn with_row_limit<T, F>(limit: usize, future: F) -> T
where
    F: Future<Output = T>,
{
    ROW_LIMIT.scope(limit, future).await
}

pub fn result_row_cap(maximum: usize) -> usize {
    CONTEXT
        .try_with(|ctx| ctx.options.max_rows)
        .ok()
        .flatten()
        .map_or(maximum, |rows| rows.clamp(1, maximum))
}

pub fn german_format() -> bool {
    CONTEXT
        .try_with(|ctx| ctx.options.german_format)
        .unwrap_or(false)
}

pub fn query_duration() -> Duration {
    if CONTEXT
        .try_with(|ctx| ctx.options.no_time_limit)
        .unwrap_or(false)
    {
        return Duration::from_secs(UNCLAMPED_MAX_SECONDS);
    }
    let max = if UNCLAMPED.try_with(|_| ()).is_ok() {
        UNCLAMPED_MAX_SECONDS
    } else {
        300
    };
    Duration::from_secs(
        CONTEXT
            .try_with(|ctx| {
                ctx.options
                    .query_timeout
                    .unwrap_or_else(|| DEFAULT_QUERY_SECONDS.load(Ordering::Relaxed))
            })
            .unwrap_or_else(|_| DEFAULT_QUERY_SECONDS.load(Ordering::Relaxed))
            .clamp(5, max),
    )
}

pub const UNCLAMPED_MAX_SECONDS: u64 = 30 * 24 * 60 * 60;

pub async fn shielded<T, F>(future: F) -> T
where
    F: Future<Output = T>,
{
    match CONTEXT.try_with(Context::clone) {
        Ok(context) => {
            CONTEXT
                .scope(
                    Context {
                        cancel: CancellationToken::new(),
                        interrupted: Arc::new(AtomicBool::new(false)),
                        ..context
                    },
                    future,
                )
                .await
        }
        Err(_) => future.await,
    }
}

pub async fn without_query_limit<T, F>(future: F) -> T
where
    F: Future<Output = T>,
{
    UNCLAMPED.scope((), future).await
}

pub fn connection_duration() -> Duration {
    Duration::from_secs(
        CONTEXT
            .try_with(|ctx| {
                ctx.options
                    .connection_timeout
                    .unwrap_or_else(|| DEFAULT_CONNECTION_SECONDS.load(Ordering::Relaxed))
            })
            .unwrap_or_else(|_| DEFAULT_CONNECTION_SECONDS.load(Ordering::Relaxed))
            .clamp(3, 60),
    )
}

const ADAPTER_GRACE: Duration = Duration::from_millis(500);

pub fn timeout_message() -> String {
    format!(
        "Query-Timeout nach {} Sekunden. Der Serverabschluss ist nicht bestätigt.",
        query_duration().as_secs()
    )
}

const PANIC_MESSAGE: &str =
    "Interner Fehler bei der Ausführung. Details stehen im App-Log; vor erneutem Schreiben den Serverzustand prüfen.";

pub fn cancel(id: &str) -> Result<bool, String> {
    let entries = registry()
        .lock()
        .map_err(|_| "Aufgabenverwaltung blockiert")?;
    let Some(running) = entries.get(id) else {
        return Ok(false);
    };
    if !running.supported {
        return Err("Dieser Treiber unterstützt keinen bestätigten Abfrageabbruch.".into());
    }
    running.cancel.cancel();
    Ok(true)
}

pub async fn run<T, F>(
    options: Option<ExecutionOptions>,
    native_cancel: bool,
    future: F,
) -> Result<T, String>
where
    F: Future<Output = Result<T, String>>,
{
    let options = options.unwrap_or_default();
    let cancel = CancellationToken::new();
    let stuck = Arc::new(OnceLock::new());
    if let Some(id) = &options.job_id {
        if id.is_empty() || id.len() > 128 {
            return Err("Ungültige Aufgaben-ID".into());
        }
        let mut entries = registry()
            .lock()
            .map_err(|_| "Aufgabenverwaltung blockiert")?;
        if entries.contains_key(id) {
            return Err("Aufgabe wird bereits ausgeführt".into());
        }
        entries.insert(
            id.clone(),
            Running {
                cancel: cancel.clone(),
                supported: native_cancel,
                stuck: stuck.clone(),
            },
        );
    }
    let _registration = Registration(options.job_id.clone());
    CONTEXT
        .scope(
            Context {
                options,
                cancel,
                interrupted: Arc::new(AtomicBool::new(false)),
                stuck,
            },
            AssertUnwindSafe(future).catch_unwind(),
        )
        .await
        .unwrap_or_else(|_| Err(PANIC_MESSAGE.into()))
}

pub async fn run_query<T, F>(
    options: Option<ExecutionOptions>,
    native_cancel: bool,
    future: F,
) -> Result<T, String>
where
    F: Future<Output = Result<T, String>>,
{
    let options = options.map(|options| ExecutionOptions {
        no_time_limit: options.no_time_limit && native_cancel,
        ..options
    });
    run(options, native_cancel, async {
        if native_cancel {
            DEADLINE.scope(query_duration(), future).await
        } else {
            let deadline = query_duration();
            tokio::time::timeout(deadline + ADAPTER_GRACE, DEADLINE.scope(deadline, future))
                .await
                .map_err(|_| timeout_message())?
        }
    })
    .await
}

pub fn query_deadline() -> Option<Duration> {
    DEADLINE.try_with(|deadline| *deadline).ok()
}

pub async fn connect<T, F>(future: F) -> Result<T, String>
where
    F: Future<Output = Result<T, String>>,
{
    tokio::time::timeout(connection_duration(), future)
        .await
        .map_err(|_| {
            format!(
                "Verbindungs-Timeout nach {} Sekunden",
                connection_duration().as_secs()
            )
        })?
}

pub struct PgSession {
    client: Arc<tokio::sync::Mutex<tokio_postgres::Client>>,
    interrupted: AtomicBool,
}

impl PgSession {
    pub fn new(client: tokio_postgres::Client) -> Self {
        Self {
            client: Arc::new(tokio::sync::Mutex::new(client)),
            interrupted: AtomicBool::new(false),
        }
    }

    pub async fn metadata_lock(
        &self,
    ) -> Result<tokio::sync::OwnedMutexGuard<tokio_postgres::Client>, String> {
        let guard = self.client.clone().lock_owned().await;
        if self.interrupted.load(Ordering::Acquire) {
            return Err("Sitzung wurde unterbrochen".into());
        }
        Ok(guard)
    }

    pub fn try_lock_healthy(&self) -> Option<tokio::sync::MutexGuard<'_, tokio_postgres::Client>> {
        if self.interrupted.load(Ordering::Acquire) {
            return None;
        }
        let client = self.client.try_lock().ok()?;
        (!client.is_closed() && !self.interrupted.load(Ordering::Acquire)).then_some(client)
    }

    pub async fn available(&self) -> bool {
        let client = self.client.lock().await;
        !self.interrupted.load(Ordering::Acquire) && !client.is_closed()
    }

    pub async fn lock(
        &self,
    ) -> Result<tokio::sync::MutexGuard<'_, tokio_postgres::Client>, String> {
        let client = self.client.lock().await;
        if self.interrupted.load(Ordering::Acquire) {
            return Err("Diese Sitzung wurde abgebrochen. Offene Transaktion zurückrollen; weitere Abfragen erst danach starten.".into());
        }
        Ok(client)
    }

    pub async fn lock_for_cleanup(&self) -> tokio::sync::MutexGuard<'_, tokio_postgres::Client> {
        self.client.lock().await
    }

    pub fn finish<T>(&self, result: Result<T, String>) -> Result<T, String> {
        if self.interrupted.load(Ordering::Acquire) || interrupted() {
            self.interrupted.store(true, Ordering::Release);
            if result.is_ok() {
                return Err("Abfrage abgeschlossen, während ihr Abbruch angefordert wurde. Die Sitzung wird nicht weiterverwendet; offene Transaktion zurückrollen.".into());
            }
        }
        result
    }
}

pub async fn connect_postgres(
    config: &tokio_postgres::Config,
    ssl: &super::connection::PgTls,
) -> Result<tokio_postgres::Client, String> {
    let sink = super::server_output::sink();
    let (client, connection) = connect(async {
        config
            .connect(super::connection::tls_connector(ssl)?)
            .await
            .map_err(super::map_pg_err)
    })
    .await?;
    tokio::spawn(super::server_output::forward_notices(connection, sink));
    Ok(client)
}

pub async fn postgres<T, F>(
    client: &tokio_postgres::Client,
    ssl: &super::connection::PgTls,
    session: Option<&PgSession>,
    future: F,
) -> Result<T, String>
where
    F: Future<Output = Result<T, String>>,
{
    guarded(client.cancel_token(), ssl, session, future).await
}

pub async fn guarded<T, F>(
    token: tokio_postgres::CancelToken,
    ssl: &super::connection::PgTls,
    session: Option<&PgSession>,
    future: F,
) -> Result<T, String>
where
    F: Future<Output = Result<T, String>>,
{
    let cancel = CONTEXT
        .try_with(|ctx| ctx.cancel.clone())
        .unwrap_or_default();
    if cancel.is_cancelled() {
        return Err("Abfrage abgebrochen, bevor sie gestartet wurde.".into());
    }
    tokio::pin!(future);
    let timed_out = tokio::select! {
        biased;
        result = &mut future => return result,
        _ = cancel.cancelled() => false,
        _ = tokio::time::sleep(query_duration()) => true,
    };
    if let Some(session) = session {
        session.interrupted.store(true, Ordering::Release);
    }
    let _ = CONTEXT.try_with(|ctx| ctx.interrupted.store(true, Ordering::Release));
    let cancellation = token.cancel_query(super::connection::tls_connector(ssl)?);
    match tokio::time::timeout(connection_duration(), cancellation).await {
        Ok(Ok(())) => {}
        Ok(Err(error)) => {
            return Err(format!(
                "Abbruch nicht bestätigt: {error}. Server- und Transaktionszustand prüfen."
            ))
        }
        Err(error) => {
            return Err(format!(
                "Abbruch nicht bestätigt: {error}. Server- und Transaktionszustand prüfen."
            ))
        }
    }
    match tokio::time::timeout(connection_duration(), &mut future).await {
        Ok(Ok(result)) => Ok(result),
        Ok(Err(error)) if error.contains("57014") || error.contains("canceling statement") || error.contains("user request") || error.contains("statement timeout") => {
            if timed_out {
                Err(format!("Query-Timeout nach {} Sekunden: Abfrage vom Server abgebrochen. Offene Transaktion gegebenenfalls zurückrollen.", query_duration().as_secs()))
            } else {
                Err("Abfrage vom Server abgebrochen. Offene Transaktion gegebenenfalls zurückrollen.".into())
            }
        }
        Ok(Err(error)) => Err(error),
        Err(_) => Err("Abbruch angefordert, Serverabschluss nicht bestätigt. Server- und Transaktionszustand prüfen.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn options_are_isolated_and_clamped() {
        let a = run(
            Some(ExecutionOptions {
                query_timeout: Some(5),
                connection_timeout: Some(60),
                ..Default::default()
            }),
            false,
            async {
                tokio::task::yield_now().await;
                Ok((query_duration().as_secs(), connection_duration().as_secs()))
            },
        );
        let b = run(
            Some(ExecutionOptions {
                query_timeout: Some(900),
                connection_timeout: Some(1),
                ..Default::default()
            }),
            false,
            async { Ok((query_duration().as_secs(), connection_duration().as_secs())) },
        );
        let (a, b) = tokio::join!(a, b);
        assert_eq!(a.unwrap(), (5, 60));
        assert_eq!(b.unwrap(), (300, 3));
        let unclamped = without_query_limit(run(
            Some(ExecutionOptions {
                query_timeout: Some(900),
                ..Default::default()
            }),
            false,
            async { Ok(query_duration().as_secs()) },
        ))
        .await;
        assert_eq!(unclamped.unwrap(), 900);
        assert_eq!(query_duration().as_secs(), 30);
        let unlimited = run(
            Some(ExecutionOptions {
                query_timeout: Some(30),
                no_time_limit: true,
                ..Default::default()
            }),
            false,
            async { Ok(query_duration().as_secs()) },
        )
        .await;
        assert_eq!(unlimited.unwrap(), UNCLAMPED_MAX_SECONDS);
        let zero = run(
            Some(ExecutionOptions {
                query_timeout: Some(0),
                ..Default::default()
            }),
            false,
            async { Ok(query_duration().as_secs()) },
        )
        .await;
        assert_eq!(zero.unwrap(), 5);
    }

    #[tokio::test]
    async fn adapter_timeouts_reach_the_caller() {
        let options = || {
            Some(ExecutionOptions {
                query_timeout: Some(5),
                ..Default::default()
            })
        };
        let inner: Result<(), String> = run_query(options(), false, async {
            tokio::time::sleep(query_duration()).await;
            Err("Redis-Hinweis".into())
        })
        .await;
        assert_eq!(inner.unwrap_err(), "Redis-Hinweis");
        let started = std::time::Instant::now();
        let outer: Result<(), String> = run_query(options(), false, async {
            tokio::time::sleep(Duration::from_secs(8)).await;
            Ok(())
        })
        .await;
        assert_eq!(
            outer.unwrap_err(),
            "Query-Timeout nach 5 Sekunden. Der Serverabschluss ist nicht bestätigt."
        );
        assert!(started.elapsed() < Duration::from_secs(7));
    }

    #[tokio::test]
    async fn result_row_cap_is_scoped_and_bounded() {
        let capped = |max_rows| {
            run(
                Some(ExecutionOptions {
                    max_rows,
                    ..Default::default()
                }),
                false,
                async { Ok(result_row_cap(1000)) },
            )
        };
        let (small, zero, large, unset) = tokio::join!(
            capped(Some(25)),
            capped(Some(0)),
            capped(Some(5000)),
            capped(None)
        );
        assert_eq!(small.unwrap(), 25);
        assert_eq!(zero.unwrap(), 1);
        assert_eq!(large.unwrap(), 1000);
        assert_eq!(unset.unwrap(), 1000);
        assert_eq!(result_row_cap(1000), 1000);
    }

    #[tokio::test]
    async fn cancellation_is_scoped_to_live_jobs() {
        run(
            Some(ExecutionOptions {
                job_id: Some("execution-test".into()),
                ..Default::default()
            }),
            true,
            async {
                assert!(cancel("execution-test")?);
                assert!(CONTEXT.with(|ctx| ctx.cancel.is_cancelled()));
                Ok(())
            },
        )
        .await
        .unwrap();
        assert!(!cancel("execution-test").unwrap());
    }

    #[tokio::test]
    async fn panicking_job_returns_error_and_unregisters() {
        let result: Result<(), String> = run(
            Some(ExecutionOptions {
                job_id: Some("execution-panic".into()),
                ..Default::default()
            }),
            true,
            async { panic!("adapter bug") },
        )
        .await;
        assert_eq!(result.unwrap_err(), PANIC_MESSAGE);
        assert!(!cancel("execution-panic").unwrap());
    }

    #[tokio::test]
    async fn shielded_cleanup_ignores_the_users_cancellation() {
        run(
            Some(ExecutionOptions {
                job_id: Some("execution-shielded".into()),
                ..Default::default()
            }),
            true,
            async {
                assert!(cancel("execution-shielded")?);
                assert!(cancellation_token().is_cancelled());
                assert!(!shielded(async { cancellation_token().is_cancelled() }).await);
                assert!(cancellation_token().is_cancelled());
                Ok(())
            },
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn cancel_state_reports_a_stuck_session_only_while_it_runs() {
        let options = ExecutionOptions {
            job_id: Some("execution-stuck".into()),
            ..Default::default()
        };
        run(Some(options), true, async {
            assert_eq!(cancel_state("execution-stuck")?, None);
            let report = stuck_report().ok_or("Kontext fehlt")?;
            let _ = report.set(Stuck::Privileges);
            assert_eq!(cancel_state("execution-stuck")?, Some(Stuck::Privileges));
            Ok(())
        })
        .await
        .unwrap();
        assert_eq!(cancel_state("execution-stuck").unwrap(), None);
    }

    #[tokio::test]
    async fn only_cancellable_queries_run_without_a_time_limit() {
        for (native_cancel, unlimited) in [(true, true), (false, false)] {
            let options = ExecutionOptions {
                no_time_limit: true,
                ..Default::default()
            };
            let limit = run_query(Some(options), native_cancel, async { Ok(query_duration()) })
                .await
                .unwrap();
            assert_eq!(limit.as_secs() > 300, unlimited);
        }
    }
}
