use std::sync::Arc;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

use crate::db::pool::{create_pool_state, PoolState};
use crate::db::transaction::{create_transaction_state, TransactionState};
use crate::db::{create_adapter_from_string, provider, DatabaseKind};

struct Lab {
    pool: PoolState,
    transactions: TransactionState,
}

fn text<'a>(args: &'a Value, key: &str) -> &'a str {
    args[key].as_str().unwrap_or("")
}

fn lab_url(args: &Value) -> Result<(DatabaseKind, String), String> {
    let kind: DatabaseKind =
        serde_json::from_value(args["kind"].clone()).map_err(|e| e.to_string())?;
    let url = text(args, "connectionString").to_string();
    if kind == DatabaseKind::Sqlite {
        let path = crate::db::sqlite::file_path(&url)?;
        let temp = std::env::temp_dir();
        let allowed = std::path::Path::new(&path).starts_with(&temp)
            || path.starts_with("/tmp/")
            || path.starts_with("/private/tmp/");
        if !allowed || path.contains("..") {
            return Err("Nur SQLite-Dateien im temporären Verzeichnis sind erlaubt".into());
        }
        return Ok((kind, url));
    }
    let parsed = url::Url::parse(&url).map_err(|e| e.to_string())?;
    let redirected = parsed
        .query_pairs()
        .any(|(key, _)| key.to_ascii_lowercase().contains("host"));
    if redirected || !matches!(parsed.host_str(), Some("127.0.0.1" | "localhost")) {
        return Err("Nur lokale Lab-Datenbanken sind erlaubt".into());
    }
    Ok((kind, url))
}

fn local_origin(origin: &str) -> bool {
    ["http://localhost:", "http://127.0.0.1:"]
        .iter()
        .any(|prefix| origin.starts_with(prefix))
}

impl Lab {
    async fn dispatch(&self, command: &str, args: &Value) -> Result<Value, String> {
        let tx = text(args, "txId");
        match command {
            "list_providers" => return Ok(json!(provider::list_providers())),
            "load_secret" => return Ok(Value::Null),
            "execute_in_transaction" => {
                return self
                    .transactions
                    .execute(tx, text(args, "sql"))
                    .await
                    .map(|v| json!(v))
            }
            "commit_transaction" => return self.transactions.commit(tx).await.map(|_| Value::Null),
            "rollback_transaction" => {
                return self.transactions.rollback(tx).await.map(|_| Value::Null)
            }
            "list_transactions" => return Ok(json!(self.transactions.list_active_ids().await)),
            "compare_table_data" => {
                let request = &args["request"];
                lab_url(&request["left"])?;
                lab_url(&request["right"])?;
                let request: crate::db::data_compare::CompareRequest =
                    serde_json::from_value(request.clone()).map_err(|e| e.to_string())?;
                return crate::db::data_compare::compare(&request, &self.pool)
                    .await
                    .map(|v| json!(v));
            }
            _ => {}
        }
        let (kind, url) = lab_url(args)?;
        let database = args["database"].as_str();
        if command == "begin_transaction" {
            return self
                .transactions
                .begin(kind, &url, database, &self.pool)
                .await
                .map(|v| json!(v));
        }
        let adapter = create_adapter_from_string(kind, &url, database, self.pool.clone())?;
        let schema = text(args, "schema");
        let strings = |key: &str| -> Vec<String> {
            args[key]
                .as_array()
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default()
        };
        match command {
            "test_connection_string" => adapter.test_connection().await.map(|_| Value::Null),
            "list_databases" => adapter.list_databases().await.map(|v| json!(v)),
            "list_schemas" => adapter.list_schemas().await.map(|v| json!(v)),
            "schema_catalog" => adapter
                .schema_catalog(schema, &strings("types"))
                .await
                .map(|v| json!(v)),
            "schema_partition_ddl" => adapter
                .schema_partition_ddl(schema, &strings("tables"))
                .await
                .map(|v| json!(v)),
            "compile_invalid_objects" => adapter
                .compile_invalid_objects(args["schema"].as_str())
                .await
                .map(|v| json!(v)),
            "execute_script" => adapter
                .execute_script(text(args, "sql"))
                .await
                .map(|v| json!(v)),
            "execute_query" => adapter
                .execute_query(text(args, "sql"))
                .await
                .map(|v| json!(v)),
            _ => Err(format!("Nicht unterstützter Lab-Befehl: {command}")),
        }
    }
}

async fn respond(mut socket: tokio::net::TcpStream, lab: Arc<Lab>) -> Result<(), String> {
    let mut reader = BufReader::new(&mut socket);
    let mut first = String::new();
    reader
        .read_line(&mut first)
        .await
        .map_err(|e| e.to_string())?;
    let mut size = 0usize;
    let mut origin = None;
    loop {
        let mut line = String::new();
        reader
            .read_line(&mut line)
            .await
            .map_err(|e| e.to_string())?;
        if line == "\r\n" || line.is_empty() {
            break;
        }
        if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
            size = value.trim().parse().map_err(|_| "Ungültige Länge")?;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("origin") {
                origin = Some(value.trim().to_string());
            }
        }
    }
    if origin.as_deref().is_some_and(|value| !local_origin(value)) {
        return Err("Fremder Origin".into());
    }
    let value = if first.starts_with("OPTIONS ") {
        Value::Null
    } else {
        let mut body = vec![0; size];
        reader
            .read_exact(&mut body)
            .await
            .map_err(|e| e.to_string())?;
        let request: Value = serde_json::from_slice(&body).map_err(|e| e.to_string())?;
        match lab
            .dispatch(request["command"].as_str().unwrap_or(""), &request["args"])
            .await
        {
            Ok(result) => json!({ "result": result }),
            Err(error) => json!({ "error": error }),
        }
    };
    let body = value.to_string();
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nAccess-Control-Allow-Origin: {}\r\nAccess-Control-Allow-Headers: content-type\r\nAccess-Control-Allow-Methods: POST, OPTIONS\r\nVary: Origin\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        origin.as_deref().unwrap_or("null"),
        body.len(),
        body
    );
    socket
        .write_all(response.as_bytes())
        .await
        .map_err(|e| e.to_string())
}

#[tokio::test]
#[ignore = "Schema-Vergleich-Lab: lokale Datenbank-Container"]
async fn schema_compare_bridge() {
    let port = std::env::var("L8DB_SCHEMA_COMPARE_BRIDGE_PORT").unwrap_or("27041".into());
    let lab = Arc::new(Lab {
        pool: create_pool_state(),
        transactions: create_transaction_state(),
    });
    let listener = tokio::net::TcpListener::bind(format!("127.0.0.1:{port}"))
        .await
        .unwrap();
    println!("Schema-Vergleich-Bridge bereit auf 127.0.0.1:{port}");
    loop {
        let (socket, _) = listener.accept().await.unwrap();
        let lab = lab.clone();
        tokio::spawn(async move {
            let _ = respond(socket, lab).await;
        });
    }
}

fn peak_rss_mb() -> f64 {
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::zeroed();
    // SAFETY: getrusage writes only into the rusage buffer, which lives until the read below
    unsafe { libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()) };
    // SAFETY: rusage holds only integers, so the zeroed buffer is valid even if getrusage failed
    let peak = unsafe { usage.assume_init() }.ru_maxrss as f64;
    if cfg!(target_os = "macos") {
        peak / 1_048_576.0
    } else {
        peak / 1024.0
    }
}

async fn oracle_stat(adapter: &dyn crate::db::DatabaseAdapter, stat: &str) -> Option<i64> {
    let result = adapter
        .execute_query(&format!("SELECT SUM(s.value) AS V FROM v$sesstat s JOIN v$statname n ON n.statistic# = s.statistic# JOIN v$session x ON x.sid = s.sid WHERE n.name = '{stat}' AND x.username = USER AND x.process = '{}'", std::process::id()))
        .await
        .ok()?;
    let value = result.rows.first()?.as_object()?.values().next()?.clone();
    value.as_i64().or_else(|| value.as_str()?.parse().ok())
}

#[tokio::test]
#[ignore = "Katalog-Lab: L8DB_PERF_KIND/_URL/_SCHEMA"]
async fn perf_schema_catalog() {
    let kind: DatabaseKind =
        serde_json::from_value(json!(std::env::var("L8DB_PERF_KIND").unwrap())).unwrap();
    let url = std::env::var("L8DB_PERF_URL").unwrap();
    let schema = std::env::var("L8DB_PERF_SCHEMA").unwrap();
    let runs: usize = std::env::var("L8DB_PERF_RUNS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(7);
    let types: Vec<String> = [
        "table",
        "column",
        "constraint",
        "index",
        "trigger",
        "view",
        "materialized_view",
        "sequence",
        "type",
        "type_body",
        "function",
        "procedure",
        "package",
        "package_body",
        "synonym",
        "policy",
        "comment",
        "grant",
    ]
    .iter()
    .map(|item| item.to_string())
    .filter(|item| {
        std::env::var("L8DB_PERF_TYPES")
            .map_or(true, |only| only.split(',').any(|kind| kind == item))
    })
    .collect();
    let adapter = create_adapter_from_string(kind, &url, None, create_pool_state()).unwrap();
    let adapter = adapter.as_ref();
    let rss_before = peak_rss_mb();
    let first = adapter.schema_catalog(&schema, &types).await.unwrap();
    let rss_after = peak_rss_mb();
    let mut counts = std::collections::BTreeMap::<String, usize>::new();
    for object in &first {
        *counts.entry(object.object_type.clone()).or_default() += 1;
    }
    if let Ok(path) = std::env::var("L8DB_CATALOG_DUMP") {
        std::fs::write(path, serde_json::to_vec(&first).unwrap()).unwrap();
    }
    drop(first);
    let mut trips = None;
    let mut db_time = None;
    if kind == DatabaseKind::Oracle {
        let trip_stat = "SQL*Net roundtrips to/from client";
        let base = oracle_stat(adapter, trip_stat).await.unwrap_or(0);
        let probe = oracle_stat(adapter, trip_stat).await.unwrap_or(0) - base;
        let before = oracle_stat(adapter, trip_stat).await.unwrap_or(0);
        let time_before = oracle_stat(adapter, "DB time").await.unwrap_or(0);
        adapter.schema_catalog(&schema, &types).await.unwrap();
        db_time = oracle_stat(adapter, "DB time")
            .await
            .map(|after| (after - time_before) * 10);
        trips = oracle_stat(adapter, trip_stat)
            .await
            .map(|after| after - before - probe * 3);
    }
    let mut samples = Vec::with_capacity(runs);
    for _ in 0..runs {
        let start = std::time::Instant::now();
        adapter.schema_catalog(&schema, &types).await.unwrap();
        samples.push(start.elapsed().as_secs_f64() * 1000.0);
    }
    samples.sort_by(f64::total_cmp);
    let p95 = samples[(runs * 95).div_ceil(100) - 1];
    println!(
        "schema_catalog {kind:?} {schema}: median {:.0} ms, p95 {p95:.0} ms ({runs} runs), roundtrips {trips:?}, db time {db_time:?} ms, peak rss +{:.0} MB, objects {counts:?}",
        samples[runs / 2],
        rss_after - rss_before
    );
    if let Ok(limit) = std::env::var("L8DB_PERF_MAX_TRIPS") {
        assert!(trips.unwrap() <= limit.parse::<i64>().unwrap(), "{trips:?}");
    }
    if let Ok(limit) = std::env::var("L8DB_PERF_MAX_RSS_MB") {
        assert!(
            rss_after - rss_before <= limit.parse::<f64>().unwrap(),
            "{}",
            rss_after - rss_before
        );
    }
    if let Ok(limit) = std::env::var("L8DB_PERF_MAX_MS") {
        assert!(p95 <= limit.parse::<f64>().unwrap(), "{p95}");
    }
}

#[test]
#[ignore = "Katalog-Datei: L8DB_CATALOG_FILE, L8DB_PERF_KIND, L8DB_PERF_SCHEMA"]
fn perf_native_structure() {
    use rquickjs::{Context, Function, Runtime};
    let objects: Value = serde_json::from_slice(
        &std::fs::read(std::env::var("L8DB_CATALOG_FILE").unwrap()).unwrap(),
    )
    .unwrap();
    let schema = std::env::var("L8DB_PERF_SCHEMA").unwrap();
    let input = json!({
        "kind": std::env::var("L8DB_PERF_KIND").unwrap(),
        "sourceSchema": schema,
        "targetSchema": format!("{schema}_CMP"),
        "objects": objects,
        "tables": null,
        "picked": [],
    })
    .to_string();
    let runs: usize = std::env::var("L8DB_PERF_RUNS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(3);
    let rss_before = peak_rss_mb();
    let mut samples = Vec::new();
    let mut output = String::new();
    for _ in 0..runs {
        let input = input.clone();
        let start = std::time::Instant::now();
        output = std::thread::Builder::new()
            .stack_size(16 * 1024 * 1024)
            .spawn(move || {
                let runtime = Runtime::new().unwrap();
                runtime.set_memory_limit(512 * 1024 * 1024);
                runtime.set_max_stack_size(4 * 1024 * 1024);
                let context = Context::full(&runtime).unwrap();
                context.with(|ctx| {
                    ctx.eval::<(), _>(include_str!("transfer_native.js"))
                        .unwrap();
                    ctx.globals()
                        .get::<_, Function>("nativeStructure")
                        .unwrap()
                        .call::<_, String>((input,))
                        .unwrap()
                })
            })
            .unwrap()
            .join()
            .unwrap();
        samples.push(start.elapsed().as_secs_f64() * 1000.0);
    }
    samples.sort_by(f64::total_cmp);
    let script: Value = serde_json::from_str(&output).unwrap();
    println!(
        "native structure: median {:.0} ms, max {:.0} ms ({runs} runs), pre {} post {} statements, peak rss +{:.0} MB",
        samples[runs / 2],
        samples[runs - 1],
        script["preData"].as_array().map_or(0, Vec::len),
        script["postData"].as_array().map_or(0, Vec::len),
        peak_rss_mb() - rss_before
    );
    if let Ok(path) = std::env::var("L8DB_NATIVE_DUMP") {
        std::fs::write(path, output).unwrap();
    }
    if let Ok(limit) = std::env::var("L8DB_PERF_MAX_MS") {
        assert!(samples[runs / 2] <= limit.parse::<f64>().unwrap());
    }
}
