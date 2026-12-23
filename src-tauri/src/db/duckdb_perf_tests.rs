use std::time::{Duration, Instant};

use super::*;
use crate::db::pool::create_pool_state;

#[cfg(unix)]
fn peak_rss_mb() -> f64 {
    // SAFETY: rusage is plain data and getrusage only writes into the given struct
    let usage = unsafe {
        let mut usage: libc::rusage = std::mem::zeroed();
        libc::getrusage(libc::RUSAGE_SELF, &mut usage);
        usage
    };
    let unit = if cfg!(target_os = "macos") {
        1_048_576.0
    } else {
        1_024.0
    };
    usage.ru_maxrss as f64 / unit
}

fn percentiles(mut samples: Vec<Duration>) -> (Duration, Duration) {
    samples.sort();
    (
        samples[samples.len() / 2],
        samples[samples.len() * 95 / 100],
    )
}

fn file_db(dir: &tempfile::TempDir, name: &str) -> DuckdbAdapter {
    let url = format!("duckdb://{}?mode=rwc", dir.path().join(name).display());
    DuckdbAdapter::new(&url, create_pool_state(), name.into()).unwrap()
}

fn json_rows(conn: &Connection, sql: &str, cap: Option<usize>) -> (serde_json::Value, u64, bool) {
    let raw = run_sql_json(conn, sql, cap).unwrap();
    let mut value: serde_json::Value = serde_json::from_str(&raw.json).unwrap();
    (value["rows"].take(), raw.row_count, raw.truncated)
}

#[test]
fn directly_written_cells_match_the_value_tree() {
    let conn = Connection::open_in_memory().unwrap();
    let cells = [
        "DATE '2024-01-02'",
        "DATE '0044-03-15'",
        "DATE '12024-01-02'",
        "DATE '0044-03-15 (BC)'",
        "DATE 'infinity'",
        "TIMESTAMP '2024-01-02 03:04:05'",
        "TIMESTAMP '2024-01-02 03:04:05.120'",
        "TIMESTAMP '2024-01-02 03:04:05.123456'",
        "TIMESTAMP '1969-12-31 23:59:59.999999'",
        "TIMESTAMP_NS '2024-01-02 03:04:05.123456789'",
        "TIMESTAMP_S '2024-01-02 03:04:05'",
        "TIMESTAMP_MS '2024-01-02 03:04:05.007'",
        "TIMESTAMPTZ '2024-01-02 03:04:05.5+00'",
        "TIMESTAMP 'infinity'",
        "TIME '13:14:15'",
        "TIME '13:14:15.000001'",
        "12.50::DECIMAL(10,2)",
        "(-0.05)::DECIMAL(10,2)",
        "(-7)::DECIMAL(10,0)",
        "0::DECIMAL(4,4)",
        "12345678901234567890123456789012345678::DECIMAL(38,0)",
        "'-0.99999999999999999999999999999999999999'::DECIMAL(38,38)",
        "9007199254740991::HUGEINT",
        "(-9007199254740992)::HUGEINT",
        "(-170141183460469231731687303715884105727)::HUGEINT",
        "340282366920938463463374607431768211455::UHUGEINT",
        "18446744073709551615::UBIGINT",
        "0.1::FLOAT",
        "3.4e38::FLOAT",
        "'nan'::FLOAT",
        "'-inf'::DOUBLE",
        "'x'::ENUM('x', 'y')",
        "['a\"b', NULL, 'c\\d']",
        "[1.5::DECIMAL(4,2), NULL]",
        "[DATE '2024-01-02']",
        "[[1, 2], [], NULL]",
        "[0.1::FLOAT, 2]::FLOAT[2]",
        "{'a': 1, 'b\"c': 'x', 'n': NULL, 'd': DATE '2024-01-02', 'l': [1::HUGEINT]}",
        "MAP {'k': 1, 'quoted\"key': 2}",
        "MAP {1: 'x', 2: NULL}",
        "MAP {DATE '2024-01-02': 1}",
        "MAP {[1, 2]: 'list key'}",
        "union_value(num := 2)",
        "'\\xAA\\x00'::BLOB",
        "['\\xAA'::BLOB]",
        "'0101'::BIT",
        "INTERVAL 1 DAY + INTERVAL 90 MINUTE",
        "[INTERVAL 1 DAY]",
        "'00000000-0000-0000-0000-000000000001'::UUID",
        "['00000000-0000-0000-0000-000000000001'::UUID]",
        "NULL",
        "true",
    ];
    for cell in cells {
        let sql = format!("SELECT {cell} AS v");
        let (_, rows) = query_all(&conn, &sql).unwrap_or_else(|error| panic!("{cell}: {error}"));
        for cap in [None, Some(5)] {
            assert_eq!(json_rows(&conn, &sql, cap).0[0]["v"], rows[0][0], "{cell}");
        }
    }
}

#[test]
fn cell_rendering_does_not_allocate_per_value() {
    let conn = Connection::open_in_memory().unwrap();
    for cell in [
        "(i * 1.25)::DECIMAL(18,2)",
        "(i / 7.0)::FLOAT",
        "i::HUGEINT",
        "DATE '2024-01-01' + (i % 365)::INTEGER",
        "TIMESTAMP '2024-01-01' + INTERVAL (i) SECOND",
    ] {
        let sql = format!("SELECT {cell} AS v FROM range(20000) t(i)");
        let before = crate::db::row_path_perf_tests::thread_allocations();
        let raw = run_sql_json(&conn, &sql, None).unwrap();
        let allocations = crate::db::row_path_perf_tests::thread_allocations() - before;
        println!("duckdb cells 20k {cell} allocations {allocations}");
        assert_eq!(raw.row_count, 20_000);
        assert!(allocations < 1_000, "{cell}: {allocations}");
    }
}

#[test]
fn capped_queries_stream_instead_of_materializing_the_result() {
    let conn = Connection::open_in_memory().unwrap();
    let sql = "SELECT CASE WHEN i = 4999999 THEN error('late') ELSE i END AS i, md5(i::VARCHAR) AS note FROM range(5000000) t(i)";
    assert!(conn.prepare(sql).unwrap().query([]).is_err());
    let (rows, count, truncated) = json_rows(&conn, sql, Some(1000));
    assert_eq!((count, truncated), (1000, true));
    assert_eq!(rows[999]["i"], 999);
    assert_eq!(query_limited(&conn, sql, 1000).unwrap().1.len(), 1000);
    let held = query_all(
        &conn,
        "SELECT coalesce(sum(memory_usage_bytes), 0)::BIGINT FROM duckdb_memory()",
    )
    .unwrap()
    .1[0][0]
        .as_i64()
        .unwrap();
    println!("duckdb capped query keeps {held} bytes");
    assert!(held < 8 * 1024 * 1024, "{held}");
}

#[test]
fn stopping_early_keeps_transactions_and_writes_complete() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "CREATE TABLE t (i BIGINT); CREATE SEQUENCE s; BEGIN; INSERT INTO t VALUES (1);",
    )
    .unwrap();
    let endless = "SELECT i FROM range(5000000) r(i)";
    assert!(json_rows(&conn, endless, Some(10)).2);
    conn.execute_batch("INSERT INTO t VALUES (2); ROLLBACK;")
        .unwrap();
    assert_eq!(
        json_rows(&conn, "SELECT count(*) AS n FROM t", Some(10)).0[0]["n"],
        0
    );

    assert!(json_rows(&conn, endless, Some(10)).2);
    conn.execute_batch("BEGIN; INSERT INTO t VALUES (3); COMMIT;")
        .unwrap();
    let other = conn.try_clone().unwrap();
    assert!(json_rows(&conn, endless, Some(10)).2);
    other
        .execute_batch("DROP TABLE t; CREATE TABLE t (i BIGINT);")
        .unwrap();

    let (_, count, truncated) = json_rows(
        &conn,
        "INSERT INTO t SELECT i FROM range(5000) r(i) RETURNING i",
        Some(10),
    );
    assert_eq!((count, truncated), (10, true));
    assert_eq!(
        json_rows(&conn, "SELECT count(*) AS n FROM t", Some(10)).0[0]["n"],
        5000
    );
    assert!(json_rows(&conn, "SELECT nextval('s') FROM range(5000)", Some(10)).2);
    assert_eq!(
        json_rows(&conn, "SELECT nextval('s') AS n", Some(10)).0[0]["n"],
        5001
    );
    assert_eq!(
        json_rows(&conn, "SELECT i FROM range(10) r(i)", Some(10)).1,
        10
    );
    assert!(run_sql_json(&conn, "SELECT error('boom')", Some(10)).is_err());
    assert_eq!(json_rows(&conn, "SELECT 1 AS n", Some(10)).0[0]["n"], 1);
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn perf_duckdb_capped_query() {
    let rows: usize = std::env::var("L8DB_PERF_ROWS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(5_000_000);
    let sql = std::env::var("L8DB_PERF_SQL").unwrap_or_else(|_| "SELECT * FROM big".into());
    let dir = tempfile::tempdir().unwrap();
    {
        let seed = file_db(&dir, "big.duckdb");
        seed.exec(format!(
            "CREATE TABLE big AS SELECT i AS id, 'name_' || i AS name, (i % 1000) * 1.25 AS amount, TIMESTAMP '2024-01-01' + INTERVAL (i) SECOND AS created_at, i % 500 AS t1_id, md5(i::VARCHAR) AS note FROM range({rows}) t(i)"
        ))
        .await
        .unwrap();
    }
    let db = file_db(&dir, "big.duckdb");
    db.execute_query_json("SELECT 1", Some(1000)).await.unwrap();
    let before = peak_rss_mb();
    let mut samples = Vec::new();
    for _ in 0..11 {
        let start = Instant::now();
        let raw = db.execute_query_json(&sql, Some(1000)).await.unwrap();
        samples.push(start.elapsed());
        assert!(raw.row_count <= 1000);
    }
    let after = peak_rss_mb();
    let memory = db
        .rows("SELECT coalesce(sum(memory_usage_bytes), 0)::BIGINT FROM duckdb_memory()".into())
        .await
        .unwrap();
    println!(
        "duckdb capped rows={rows} sql={sql:?} median/p95 {:?} peak_rss_before={before:.0}MB after={after:.0}MB duckdb_memory_idle={:.1}MB",
        percentiles(samples),
        memory[0][0].as_f64().unwrap_or(0.0) / 1_048_576.0
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn perf_duckdb_cells() {
    let dir = tempfile::tempdir().unwrap();
    let db = file_db(&dir, "cells.duckdb");
    db.exec(
        "CREATE TABLE cells AS SELECT i AS id, (i * 1.25)::DECIMAL(18,2) AS price, (i / 7.0)::FLOAT AS ratio, i::HUGEINT AS huge, DATE '2024-01-01' + (i % 365)::INTEGER AS day, TIMESTAMP '2024-01-01' + INTERVAL (i) SECOND AS ts, uuid() AS uid, 'name_' || i AS name, CASE WHEN i % 2 = 0 THEN 'a' ELSE 'b' END::ENUM('a','b') AS kind, [i, i + 1] AS list, {'a': i, 'b': 'x'} AS obj, (i / 3.0)::DOUBLE AS dbl FROM range(100000) t(i)"
            .into(),
    )
    .await
    .unwrap();
    for column in [
        "id", "price", "ratio", "huge", "day", "ts", "uid", "name", "kind", "list", "obj", "dbl",
        "*",
    ] {
        let sql = format!("SELECT {column} FROM cells");
        let mut samples = Vec::new();
        let mut allocations = u64::MAX;
        for _ in 0..7 {
            let sql = sql.clone();
            let (time, count) = db
                .run(move |c| {
                    let before = crate::db::row_path_perf_tests::thread_allocations();
                    let start = Instant::now();
                    let raw = run_sql_json(c, &sql, None)?;
                    assert_eq!(raw.row_count, 100_000);
                    Ok((
                        start.elapsed(),
                        crate::db::row_path_perf_tests::thread_allocations() - before,
                    ))
                })
                .await
                .unwrap();
            samples.push(time);
            allocations = allocations.min(count);
        }
        println!(
            "duckdb cells 100k {column:<6} median/p95 {:?} allocations {allocations}",
            percentiles(samples)
        );
    }
}
