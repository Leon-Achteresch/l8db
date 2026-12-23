use std::time::{Duration, Instant};

use super::*;
use crate::db::pool::create_pool_state;

fn adapter() -> PostgresAdapter {
    let url = std::env::var("L8DB_E2E_PG_URL")
        .unwrap_or_else(|_| "postgresql://postgres:testpw@127.0.0.1:5433/testdb".to_string());
    PostgresAdapter::from_connection_string(&url, None, create_pool_state()).expect("adapter")
}

fn percentiles(mut samples: Vec<Duration>) -> (Duration, Duration) {
    samples.sort();
    (
        samples[samples.len() / 2],
        samples[samples.len() * 95 / 100],
    )
}

const LARGE: &str =
    "SELECT a.i AS n FROM generate_series(1, 3000) a(i), generate_series(1, 1000) b(i)";

#[test]
fn only_plain_reads_may_be_stopped_early() {
    let db = PostgresAdapter::from_connection_string(
        "postgresql://app@db.example.com/app",
        None,
        create_pool_state(),
    )
    .unwrap();
    for sql in [LARGE, "with x as (select 1) table x", "VALUES (1)"] {
        assert!(db.cap_stop(sql, true).is_some(), "{sql}");
        assert!(db.cap_stop(sql, false).is_none(), "{sql}");
    }
    for sql in [
        "WITH d AS (DELETE FROM t) SELECT * FROM big",
        "SELECT * FROM big FOR UPDATE",
        "SELECT 1; SELECT * FROM big",
        "INSERT INTO t SELECT * FROM big RETURNING *",
        "CALL work()",
        "SHOW ALL",
    ] {
        assert!(db.cap_stop(sql, true).is_none(), "{sql}");
    }
    let huge = format!("SELECT '{}'", "x".repeat(CAP_STOP_SQL_BYTES));
    assert!(db.cap_stop(&huge, true).is_none());
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs PostgreSQL through L8DB_E2E_PG_URL"]
async fn capped_reads_stop_the_server_and_keep_the_connection_usable() {
    let db = adapter();
    let running = "SELECT count(*)::int AS n FROM pg_stat_activity WHERE state = 'active' AND query LIKE 'SELECT a.i AS n%'";
    for sql in [
        LARGE.to_string(),
        format!("{LARGE} WHERE 'it''s' <> E'\\\\'"),
    ] {
        for pooled in [false, true] {
            let raw = if pooled {
                db.execute_pooled_query_json(&sql, Some(1000)).await
            } else {
                db.execute_query_json(&sql, Some(1000)).await
            }
            .unwrap();
            assert_eq!((raw.row_count, raw.truncated), (1000, true));
            assert_eq!(raw.rows_affected, None, "read to the end: {sql}");
            let value: serde_json::Value = serde_json::from_str(&raw.json).unwrap();
            assert_eq!(value["rows"].as_array().unwrap().len(), 1000);
            let stopped = Instant::now();
            while db.execute_pooled_query(running).await.unwrap().rows[0]["n"] != "0" {
                assert!(stopped.elapsed() < Duration::from_secs(2), "{sql}");
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }
    }
    let limited = crate::db::execution::with_row_limit(10, db.execute_query(LARGE))
        .await
        .unwrap();
    assert_eq!((limited.rows.len(), limited.rows_affected), (10, None));

    let small = db
        .execute_query_json(&format!("{LARGE} LIMIT 1500"), Some(1000))
        .await
        .unwrap();
    assert_eq!((small.row_count, small.rows_affected), (1000, Some(1500)));
    let failed = db
        .execute_query_json(
            "SELECT 1 / (a.i - 5) AS n FROM generate_series(1, 9) a(i)",
            Some(1000),
        )
        .await;
    assert!(failed.err().unwrap().contains("division by zero"));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs PostgreSQL through L8DB_E2E_PG_URL"]
async fn capped_queries_with_side_effects_still_run_to_the_end() {
    let db = adapter();
    db.execute_query(
        "DROP TABLE IF EXISTS l8db_cap_effects; CREATE TABLE l8db_cap_effects (n int); INSERT INTO l8db_cap_effects VALUES (1); CREATE OR REPLACE FUNCTION l8db_cap_write(i int, last int) RETURNS int LANGUAGE plpgsql AS $$ BEGIN IF i = last THEN INSERT INTO l8db_cap_effects VALUES (i); END IF; RETURN i; END $$",
    )
    .await
    .unwrap();
    let written = "SELECT count(*)::int AS n FROM l8db_cap_effects";
    let late = "SELECT l8db_cap_write(a.i, 3000) AS n FROM generate_series(1, 3000) a(i), generate_series(1, 1000) b(i)";
    let raw = db.execute_query_json(late, Some(10)).await.unwrap();
    assert_eq!((raw.row_count, raw.rows_affected), (10, Some(3_000_000)));
    assert_eq!(
        db.execute_query(written).await.unwrap().rows[0]["n"],
        "1001"
    );

    let deleting = format!("WITH gone AS (DELETE FROM l8db_cap_effects) {LARGE}");
    let raw = db.execute_query_json(&deleting, Some(10)).await.unwrap();
    assert_eq!(raw.rows_affected, Some(3_000_000));
    assert_eq!(db.execute_query(written).await.unwrap().rows[0]["n"], "0");
    db.execute_query("DROP FUNCTION l8db_cap_write(int, int); DROP TABLE l8db_cap_effects")
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs PostgreSQL through L8DB_E2E_PG_URL"]
async fn side_effects_hidden_behind_views_and_policies_still_run_to_the_end() {
    let db = adapter();
    let long = "l8db_cap_".repeat(8);
    let rows = "FROM generate_series(1, 900000) a(i)";
    db.execute_query(&format!(
        r#"DROP SCHEMA IF EXISTS l8db_cap CASCADE;
        CREATE SCHEMA l8db_cap;
        CREATE TABLE l8db_cap.effects (n int);
        CREATE FUNCTION l8db_cap.write_late(i int, last int) RETURNS int LANGUAGE plpgsql AS $$
            BEGIN IF i = last THEN INSERT INTO l8db_cap.effects VALUES (i); END IF; RETURN i; END $$;
        CREATE FUNCTION l8db_cap.add_late(state int, i int) RETURNS int LANGUAGE plpgsql AS $$
            BEGIN RETURN l8db_cap.write_late(i, 900000); END $$;
        CREATE AGGREGATE l8db_cap.tally(int) (SFUNC = l8db_cap.add_late, STYPE = int);
        CREATE OPERATOR l8db_cap.<+> (LEFTARG = int, RIGHTARG = int, FUNCTION = l8db_cap.write_late);
        CREATE VIEW l8db_cap.writes AS SELECT l8db_cap.write_late(a.i, 900000) AS n {rows};
        CREATE VIEW l8db_cap."Middle ""View""" AS SELECT n FROM l8db_cap.writes;
        CREATE VIEW l8db_cap.nested AS SELECT n FROM l8db_cap."Middle ""View""";
        CREATE VIEW l8db_cap.{long} AS SELECT n FROM l8db_cap.writes;
        CREATE VIEW l8db_cap.operates AS SELECT a.i OPERATOR(l8db_cap.<+>) 900000 AS n {rows};
        CREATE VIEW l8db_cap.notifies AS SELECT pg_notify('l8db_cap', NULL)::text AS n {rows};
        CREATE TABLE l8db_cap.secured (id int);
        INSERT INTO l8db_cap.secured VALUES (1);
        CREATE POLICY guarded ON l8db_cap.secured USING (l8db_cap.write_late(id, 0) > 0);
        CREATE VIEW l8db_cap.plain AS SELECT a.i AS n {rows};
        CREATE VIEW l8db_cap.plain_outer AS SELECT n FROM l8db_cap.plain"#
    ))
    .await
    .unwrap();
    let cast = "CREATE TYPE l8db_cap.tag AS (n int); CREATE FUNCTION l8db_cap.to_tag(i int) RETURNS l8db_cap.tag LANGUAGE plpgsql AS $$ BEGIN RETURN ROW(l8db_cap.write_late(i, 900000)); END $$; CREATE CAST (int AS l8db_cap.tag) WITH FUNCTION l8db_cap.to_tag(int)";
    let domain = "DROP TYPE l8db_cap.tag CASCADE; CREATE DOMAIN l8db_cap.checked AS int CHECK (l8db_cap.write_late(VALUE, 900000) > 0)";
    let mut written = 0;
    for (setup, sql, writes) in [
        ("", "SELECT n FROM l8db_cap.nested".to_string(), 1),
        ("", "TABLE l8db_cap.\"Middle \"\"View\"\"\"".to_string(), 1),
        ("", format!("SELECT n FROM l8db_cap.{long}"), 1),
        (
            "",
            r#"SELECT n FROM l8db_cap.U&"n\0065sted""#.to_string(),
            1,
        ),
        ("", "SELECT n FROM l8db_cap.operates".to_string(), 1),
        (
            "",
            format!("SELECT a.i OPERATOR(l8db_cap.<+>) 900000 AS n {rows}"),
            1,
        ),
        ("", "SELECT n FROM l8db_cap.notifies".to_string(), 0),
        ("", format!("SELECT id AS n {rows}, l8db_cap.secured"), 0),
        (
            "",
            format!("SELECT l8db_cap.tally(a.i) OVER (ORDER BY a.i) AS n {rows}"),
            1,
        ),
        (
            cast,
            format!("SELECT (a.i::l8db_cap.tag)::text AS n {rows}"),
            1,
        ),
        (
            domain,
            format!("SELECT a.i::l8db_cap.checked AS n {rows}"),
            1,
        ),
    ] {
        db.execute_query(setup).await.unwrap();
        let raw = db.execute_query_json(&sql, Some(10)).await.unwrap();
        assert_eq!(
            (raw.row_count, raw.rows_affected),
            (10, Some(900_000)),
            "stopped early: {sql}"
        );
        written += writes;
        let effects = db
            .execute_query("SELECT count(*)::int AS n FROM l8db_cap.effects")
            .await
            .unwrap();
        assert_eq!(effects.rows[0]["n"], written.to_string(), "{sql}");
    }
    db.execute_query("DROP DOMAIN l8db_cap.checked")
        .await
        .unwrap();
    for sql in [
        "SELECT n FROM l8db_cap.plain",
        "SELECT n FROM l8db_cap.plain_outer",
    ] {
        let raw = db.execute_query_json(sql, Some(10)).await.unwrap();
        assert_eq!((raw.row_count, raw.rows_affected), (10, None), "{sql}");
    }
    db.execute_query("DROP SCHEMA l8db_cap CASCADE")
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs PostgreSQL through L8DB_E2E_PG_URL"]
async fn cancelling_a_query_before_the_cap_is_still_reported() {
    let db = adapter();
    let id = "postgres-cap-cancel";
    let options = crate::db::execution::ExecutionOptions {
        job_id: Some(id.into()),
        ..Default::default()
    };
    let query = crate::db::execution::run_query(Some(options), true, async {
        db.execute_query_json("SELECT 1 AS n FROM pg_sleep(20)", Some(1000))
            .await
    });
    let cancel = async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(crate::db::execution::cancel(id).unwrap());
    };
    let start = Instant::now();
    let (outcome, ()) = tokio::join!(query, cancel);
    assert!(outcome.err().is_some());
    assert!(start.elapsed() < Duration::from_secs(10));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs PostgreSQL through L8DB_E2E_PG_URL"]
async fn perf_postgres_capped_query() {
    let db = adapter();
    for sql in [
        "SELECT * FROM big",
        "SELECT * FROM big ORDER BY amount",
        "SELECT * FROM big LIMIT 1500",
        "SELECT * FROM big LIMIT 900",
        "SELECT 1",
    ] {
        for pooled in [false, true] {
            let mut samples = Vec::new();
            for _ in 0..11 {
                let start = Instant::now();
                let raw = if pooled {
                    db.execute_pooled_query_json(sql, Some(1000)).await.unwrap()
                } else {
                    db.execute_query_json(sql, Some(1000)).await.unwrap()
                };
                samples.push(start.elapsed());
                assert!(raw.row_count <= 1000);
            }
            println!(
                "postgres capped pooled={pooled} {sql:?} median/p95 {:?}",
                percentiles(samples)
            );
        }
    }
}

async fn sessions(client: &tokio_postgres::Client) -> i64 {
    tokio::time::sleep(Duration::from_millis(400)).await;
    let sql = "SELECT sessions FROM pg_stat_database WHERE datname = current_database()";
    let result = run_simple_query(client, sql).await.unwrap();
    result.rows[0]["sessions"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs PostgreSQL through L8DB_E2E_PG_URL"]
async fn perf_postgres_stop_candidates() {
    let db = adapter();
    let conn = crate::db::execution::connect_postgres(&db.config, &db.ssl)
        .await
        .unwrap();
    for sql in [
        "SELECT * FROM big",
        "SELECT * FROM big LIMIT 1500",
        "SELECT * FROM big LIMIT 5000",
        "SELECT * FROM big LIMIT 100000",
    ] {
        for grace in [None, Some(0), Some(10), Some(50)] {
            let mut samples = Vec::new();
            let mut stops = 0;
            let opened = sessions(&conn).await;
            for _ in 0..11 {
                let stop = grace.and_then(|millis| {
                    let mut stop = db.cap_stop(sql, true)?;
                    stop.grace = Duration::from_millis(millis);
                    Some(stop)
                });
                let start = Instant::now();
                let raw = run_simple_query_json(&conn, sql, Some(1000), stop.as_ref())
                    .await
                    .unwrap();
                samples.push(start.elapsed());
                assert_eq!(raw.row_count, 1000);
                stops += usize::from(stop.is_some_and(|stop| stop.requested()));
            }
            println!(
                "postgres stop grace={grace:?} {sql:?} median/p95 {:?} stops {stops}/11 extra connections {}",
                percentiles(samples),
                sessions(&conn).await - opened
            );
        }
    }
}
