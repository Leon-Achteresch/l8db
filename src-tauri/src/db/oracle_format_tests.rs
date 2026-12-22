use super::execution::{self, ExecutionOptions};
use super::oracle::OracleAdapter;
use super::DatabaseAdapter;

fn adapter(key: &str) -> OracleAdapter {
    let url = std::env::var("L8DB_SMOKE_ORACLE_URL").expect("Lab fehlt: L8DB_SMOKE_ORACLE_URL");
    OracleAdapter::new(&url, super::pool::create_pool_state(), key.into()).unwrap()
}

async fn run(db: &OracleAdapter, german: bool, sql: &str) -> Result<super::QueryResult, String> {
    let options = ExecutionOptions {
        query_timeout: Some(20),
        german_format: german,
        ..Default::default()
    };
    execution::run_query(Some(options), true, db.execute_query(sql)).await
}

fn text(result: Result<super::QueryResult, String>) -> String {
    match &result.unwrap().rows[0]["V"] {
        serde_json::Value::String(value) => value.clone(),
        other => other.to_string(),
    }
}

const SESSION: &str = "SELECT LISTAGG(value, '|') WITHIN GROUP (ORDER BY parameter) AS v FROM nls_session_parameters WHERE parameter IN ('NLS_NUMERIC_CHARACTERS','NLS_DATE_FORMAT','NLS_TIMESTAMP_FORMAT','NLS_TIMESTAMP_TZ_FORMAT')";

#[test]
fn options_carry_the_german_format() {
    let options: ExecutionOptions = serde_json::from_str(r#"{"germanFormat":true}"#).unwrap();
    assert!(options.german_format);
    let options: ExecutionOptions = serde_json::from_str("{}").unwrap();
    assert!(!options.german_format);
}

#[tokio::test]
#[ignore]
async fn live_german_literals_are_read_and_the_session_stays_iso() {
    let db = adapter("live-german");
    let before = text(run(&db, false, SESSION).await);
    assert!(before.contains("YYYY-MM-DD HH24:MI:SS"), "{before}");

    let day = "SELECT TO_CHAR(d, 'YYYY-MM-DD HH24:MI') AS v FROM (SELECT DATE '2026-12-24' + 554/1440 AS d FROM dual) WHERE d > '24.12.2026' AND d >= '24.12.2026 09:14' AND d < '25.12.26'";
    assert_eq!(text(run(&db, true, day).await), "2026-12-24 09:14");
    let loud = "SELECT COUNT(*) AS v FROM user_objects WHERE created > '01.01.2099'";
    for _ in 0..3 {
        assert!(run(&db, false, loud).await.is_err());
        assert_eq!(text(run(&db, true, loud).await), "0");
    }
    let rows = "SELECT COUNT(*) AS v FROM (SELECT DATE '2015-01-01' + LEVEL * 365 AS d FROM dual CONNECT BY LEVEL <= 10) WHERE d > '01.01.2020'";
    for _ in 0..3 {
        assert_eq!(text(run(&db, true, rows).await), "5");
        assert_eq!(text(run(&db, false, rows).await), "10");
    }
    let quiet = "SELECT TO_CHAR(TO_DATE('01.01.2020'), 'YYYY-MM-DD') AS v FROM dual";
    for _ in 0..3 {
        assert_eq!(text(run(&db, false, quiet).await), "0001-01-20");
        assert_eq!(text(run(&db, true, quiet).await), "2020-01-01");
    }

    let number = "SELECT TO_CHAR(TO_NUMBER('1,5') * 2, 'FM90') AS v FROM dual";
    assert_eq!(text(run(&db, true, number).await), "3");
    assert!(run(&db, false, number)
        .await
        .unwrap_err()
        .contains("ORA-01722"));

    let native = text(run(&db, true, "SELECT DATE '2026-12-24' AS v FROM dual").await);
    assert!(native.starts_with("2026-12-24"), "{native}");
    let native = text(run(&db, true, "SELECT 1.5 AS v FROM dual").await);
    assert_eq!(native, "1.5");

    assert!(
        run(&db, true, "SELECT TO_DATE('99.99.2026') AS v FROM dual")
            .await
            .is_err()
    );
    for _ in 0..4 {
        assert_eq!(text(run(&db, false, SESSION).await), before);
    }
}

#[tokio::test]
#[ignore]
async fn live_german_format_works_in_transactions_and_respects_the_users_session() {
    let url = std::env::var("L8DB_SMOKE_ORACLE_URL").expect("Lab fehlt: L8DB_SMOKE_ORACLE_URL");
    let transactions = super::transaction::create_transaction_state();
    let tx = transactions
        .begin(
            super::provider::DatabaseKind::Oracle,
            &url,
            None,
            &super::pool::create_pool_state(),
        )
        .await
        .unwrap();
    let step = |german_format: bool, sql: &'static str| {
        let options = ExecutionOptions {
            query_timeout: Some(20),
            german_format,
            ..Default::default()
        };
        execution::run_query(Some(options), true, transactions.execute(&tx, sql))
    };
    let german = "SELECT TO_CHAR(TO_DATE('24.12.2026'), 'YYYY-MM-DD') AS v FROM dual";
    let before = text(step(false, SESSION).await);
    assert_eq!(text(step(true, german).await), "2026-12-24");
    assert_eq!(text(step(false, SESSION).await), before);

    step(false, "ALTER SESSION SET NLS_DATE_FORMAT = 'MM/DD/YYYY'")
        .await
        .unwrap();
    let own = "SELECT TO_CHAR(TO_DATE('05/11/2010'), 'YYYY-MM-DD') AS v FROM dual";
    assert_eq!(text(step(true, own).await), "2010-05-11");
    assert!(text(step(false, SESSION).await).contains("MM/DD/YYYY"));
    transactions.rollback(&tx).await.unwrap();
}

#[tokio::test]
#[ignore]
async fn live_a_timeout_leaves_the_session_in_iso() {
    let db = adapter("live-german-timeout");
    let before = text(run(&db, false, SESSION).await);
    let options = ExecutionOptions {
        query_timeout: Some(1),
        german_format: true,
        ..Default::default()
    };
    let sleep = db.execute_query("BEGIN DBMS_SESSION.SLEEP(8); END;");
    assert!(execution::run_query(Some(options), true, sleep)
        .await
        .is_err());
    for _ in 0..4 {
        assert_eq!(text(run(&db, false, SESSION).await), before);
    }
}

#[tokio::test]
#[ignore]
async fn live_german_format_costs_two_roundtrips_at_most() {
    let db = adapter("live-german-perf");
    run(&db, false, "SELECT 1 AS v FROM dual").await.unwrap();
    let mut medians = Vec::new();
    for german in [false, true] {
        let mut samples = Vec::new();
        for _ in 0..60 {
            let started = std::time::Instant::now();
            run(&db, german, "SELECT 1 AS v FROM dual").await.unwrap();
            samples.push(started.elapsed().as_secs_f64() * 1000.0);
        }
        samples.sort_by(f64::total_cmp);
        println!(
            "german={german} median={:.2} ms p95={:.2} ms",
            samples[30], samples[56]
        );
        medians.push(samples[30]);
    }
    assert!(medians[1] - medians[0] < 15.0, "{medians:?}");
}

#[tokio::test]
#[ignore]
async fn live_measured_plans_read_german_dates_and_stop_at_the_timeout() {
    let db = adapter("live-german-measured-plan");
    let measure = |german_format, sql: &'static str, seconds| {
        let options = ExecutionOptions {
            query_timeout: Some(seconds),
            german_format,
            ..Default::default()
        };
        execution::run_query(Some(options), true, db.explain_query(sql, true))
    };
    let sql = "SELECT COUNT(*) FROM all_objects WHERE created < '24.12.2026'";
    let plan = measure(true, sql, 50).await.unwrap();
    assert!(plan[0]["Execution Time"].is_number(), "{plan}");
    assert!(measure(false, sql, 50).await.is_err());
    let started = std::time::Instant::now();
    let slow =
        "SELECT COUNT(*) FROM all_objects a CROSS JOIN all_objects b CROSS JOIN all_objects c";
    assert!(measure(false, slow, 3).await.is_err());
    assert!(started.elapsed() < std::time::Duration::from_secs(40));
}
