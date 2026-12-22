use std::time::{Duration, Instant};

use super::execution::{self, ExecutionOptions};
use super::oracle::OracleAdapter;
use super::DatabaseAdapter;

fn lab(var: &str) -> String {
    std::env::var(var).unwrap_or_else(|_| panic!("Lab fehlt: {var} ist nicht gesetzt"))
}

fn adapter(key: &str) -> Option<OracleAdapter> {
    let url = lab("L8DB_SMOKE_ORACLE_URL");
    Some(OracleAdapter::new(&url, super::pool::create_pool_state(), key.into()).unwrap())
}

fn admin(key: &str) -> Option<OracleAdapter> {
    let url = lab("L8DB_SMOKE_ORACLE_ADMIN_URL");
    Some(OracleAdapter::new(&url, super::pool::create_pool_state(), key.into()).unwrap())
}

fn options(job: Option<&str>, timeout: u64) -> Option<ExecutionOptions> {
    Some(ExecutionOptions {
        job_id: job.map(str::to_string),
        query_timeout: Some(timeout),
        ..Default::default()
    })
}

fn text(result: &super::QueryResult, column: &str) -> String {
    result.rows[0][column]
        .as_str()
        .unwrap_or_default()
        .to_string()
}

fn percentile(samples: &mut [f64], p: f64) -> f64 {
    samples.sort_by(|a, b| a.partial_cmp(b).unwrap());
    samples[((samples.len() - 1) as f64 * p).round() as usize]
}

#[tokio::test]
#[ignore]
async fn live_script_statements_run_past_the_query_timeout() {
    let Some(db) = adapter("live-no-limit") else {
        return;
    };
    let sleep = "BEGIN DBMS_SESSION.SLEEP(7); END;";
    let limited = execution::run_query(options(None, 5), true, db.execute_query(sleep)).await;
    assert!(
        limited.as_ref().unwrap_err().contains("Timeout"),
        "{limited:?}"
    );
    db.execute_query("SELECT 1 FROM dual").await.unwrap();
    let started = Instant::now();
    let unbounded = options(None, 5).map(|o| execution::ExecutionOptions {
        no_time_limit: true,
        ..o
    });
    let unlimited = execution::run_query(unbounded, true, db.execute_query(sleep)).await;
    assert!(unlimited.is_ok(), "{unlimited:?}");
    assert!(started.elapsed() >= Duration::from_secs(7));
    let job = "live-no-limit-cancel";
    let canceller = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(800)).await;
        execution::cancel(job)
    });
    let started = Instant::now();
    let endless = options(Some(job), 120).map(|o| execution::ExecutionOptions {
        no_time_limit: true,
        ..o
    });
    let cancelled = execution::run_query(
        endless,
        true,
        db.execute_query("SELECT COUNT(*) AS c FROM all_objects a, all_objects b, all_objects c"),
    )
    .await;
    assert_eq!(canceller.await.unwrap(), Ok(true));
    assert_eq!(cancelled.unwrap_err(), "Abfrage vom Benutzer abgebrochen.");
    let stopped = started.elapsed();
    eprintln!(
        "performance oracle-unlimited-cancel: stopped_after_ms={}",
        stopped.as_millis()
    );
    assert!(stopped < Duration::from_secs(10), "{stopped:?}");
}

#[tokio::test]
#[ignore]
async fn live_user_cancel_stops_the_running_statement() {
    let Some(db) = adapter("live-cancel") else {
        return;
    };
    db.execute_query("SELECT 1 FROM dual").await.unwrap();
    let job = "live-cancel-job";
    let started = Instant::now();
    let canceller = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(800)).await;
        execution::cancel(job)
    });
    let result = execution::run_query(
        options(Some(job), 60),
        true,
        db.execute_query("SELECT COUNT(*) AS c FROM all_objects a, all_objects b, all_objects c"),
    )
    .await;
    assert_eq!(canceller.await.unwrap(), Ok(true));
    assert_eq!(result.unwrap_err(), "Abfrage vom Benutzer abgebrochen.");
    let broken = started.elapsed();
    assert!(broken < Duration::from_secs(10), "{broken:?}");
    let next = db
        .execute_query("SELECT 42 AS answer FROM dual")
        .await
        .unwrap();
    assert_eq!(next.rows.len(), 1);
    let Some(sys) = admin("live-cancel-kill") else {
        return;
    };
    sys.execute_query("SELECT 1 FROM dual").await.unwrap();
    let job = "live-cancel-kill-job";
    let started = Instant::now();
    let canceller = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(800)).await;
        execution::cancel(job)
    });
    let killed = execution::run_query(
        Some(ExecutionOptions {
            job_id: Some(job.into()),
            query_timeout: Some(60),
            connection_timeout: Some(3),
            ..Default::default()
        }),
        true,
        sys.execute_query("BEGIN DBMS_SESSION.SLEEP(30); END;"),
    )
    .await;
    assert_eq!(canceller.await.unwrap(), Ok(true));
    let error = killed.unwrap_err();
    let escalated = started.elapsed();
    assert!(
        error.contains("Sitzung wurde beendet") || error.contains("vom Benutzer abgebrochen"),
        "{error}"
    );
    assert!(escalated < Duration::from_secs(15), "{escalated:?}");
    let again = sys
        .execute_query("SELECT 42 AS answer FROM dual")
        .await
        .unwrap();
    assert_eq!(again.rows.len(), 1);
    eprintln!(
        "cancel: break after {broken:?}; sleep stopped after {escalated:?} ({})",
        error.lines().next().unwrap_or("")
    );
}

#[tokio::test]
#[ignore]
async fn live_native_cancel_keeps_the_query_deadline() {
    let Some(db) = adapter("live-deadline") else {
        return;
    };
    let started = Instant::now();
    let result = execution::run_query(
        options(None, 5),
        true,
        db.execute_query("BEGIN DBMS_SESSION.SLEEP(40); END;"),
    )
    .await;
    let error = result.unwrap_err();
    assert!(
        error.starts_with("Query-Timeout nach 5 Sekunden"),
        "{error}"
    );
    assert!(
        started.elapsed() < Duration::from_secs(12),
        "{:?}",
        started.elapsed()
    );
    assert!(db.execute_query("SELECT 1 FROM dual").await.is_ok());
}

#[tokio::test]
#[ignore]
async fn live_sessions_are_tagged_with_module_and_action() {
    let Some(db) = adapter("live-module") else {
        return;
    };
    let result = execution::run_query(
        options(None, 30),
        true,
        db.execute_query(
            "SELECT SYS_CONTEXT('USERENV', 'MODULE') AS module, SYS_CONTEXT('USERENV', 'ACTION') AS action FROM dual",
        ),
    )
    .await
    .unwrap();
    assert_eq!(text(&result, "MODULE"), "l8db");
    assert!(text(&result, "ACTION").starts_with("editor "), "{result:?}");
}

#[tokio::test]
#[ignore]
async fn live_row_limit_stops_reading_large_results() {
    let Some(db) = adapter("live-row-limit") else {
        return;
    };
    let sql = "SELECT LEVEL AS n, RPAD('x', 100, 'x') AS pad FROM dual CONNECT BY LEVEL <= 100000";
    db.execute_query("SELECT 1 FROM dual").await.unwrap();
    let mut capped = Vec::new();
    for _ in 0..7 {
        let started = Instant::now();
        let result = super::commands::capped_query(db.execute_query(sql))
            .await
            .unwrap();
        capped.push(started.elapsed().as_secs_f64() * 1000.0);
        assert_eq!(result.rows.len(), 1000);
        assert!(result.truncated);
    }
    let started = Instant::now();
    let full = db.execute_query(sql).await.unwrap();
    let full_ms = started.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(full.rows.len(), 100_000);
    let (median, p95) = (percentile(&mut capped, 0.5), percentile(&mut capped, 0.95));
    println!("oracle row limit: 100k rows x 100 B, capped median {median:.1} ms p95 {p95:.1} ms, uncapped {full_ms:.1} ms");
    assert!(p95 < 2_000.0, "p95 {p95} ms");
    assert!(
        median * 5.0 < full_ms,
        "median {median} ms vs full {full_ms} ms"
    );
}

#[tokio::test]
#[ignore]
async fn live_server_output_is_read_completely() {
    let Some(db) = adapter("live-output") else {
        return;
    };
    db.set_server_output(true).await.unwrap();
    db.execute_query(
        "BEGIN FOR i IN 1 .. 2500 LOOP DBMS_OUTPUT.PUT_LINE('line ' || i); END LOOP; DBMS_OUTPUT.PUT_LINE(NULL); END;",
    )
    .await
    .unwrap();
    let started = Instant::now();
    let first = db.take_server_output().await.unwrap();
    let elapsed = started.elapsed();
    assert_eq!(first.len(), 2501);
    assert_eq!(first[0].message, "line 1");
    assert_eq!(first[2499].message, "line 2500");
    assert_eq!(first[2500].message, "");
    assert!(db.take_server_output().await.unwrap().is_empty());
    println!(
        "oracle server output: 2501 lines in {:.1} ms",
        elapsed.as_secs_f64() * 1000.0
    );
    assert!(elapsed < Duration::from_secs(2), "{elapsed:?}");
}

#[tokio::test]
#[ignore]
async fn live_compile_reports_warnings_without_invalidating() {
    let Some(db) = adapter("live-compile") else {
        return;
    };
    let _ = db.execute_query("DROP PROCEDURE l8db_warn_proc").await;
    let _ = db.execute_query("DROP PROCEDURE l8db_err_proc").await;
    db.execute_query("ALTER SESSION SET PLSQL_WARNINGS = 'ENABLE:ALL'")
        .await
        .unwrap();
    db.execute_query(
        "CREATE OR REPLACE PROCEDURE l8db_warn_proc IS\n  x NUMBER;\nBEGIN\n  IF 1 = 2 THEN\n    x := 1;\n  END IF;\nEND;",
    )
    .await
    .unwrap();
    let owner = text(
        &db.execute_query("SELECT USER AS u FROM dual")
            .await
            .unwrap(),
        "U",
    );
    let oid = format!("{owner}\u{1f}L8DB_WARN_PROC\u{1f}PROCEDURE");
    let result = db.compile_object(&oid, "procedure").await.unwrap();
    assert_eq!(result.status, "VALID", "{result:?}");
    assert!(
        result.message.as_deref().unwrap_or("").contains("PLW-"),
        "{result:?}"
    );
    let error = db
        .execute_query(
            "CREATE OR REPLACE\nPROCEDURE l8db_err_proc IS\nBEGIN\n  l8db_missing_proc;\nEND;",
        )
        .await
        .unwrap_err();
    assert!(error.contains("Zeile 3, Spalte 3: PLS-00201"), "{error}");
    assert!(!error.contains("Statement ignored"), "{error}");
    let oid = format!("{owner}\u{1f}L8DB_ERR_PROC\u{1f}PROCEDURE");
    let invalid = db.compile_object(&oid, "procedure").await.unwrap();
    assert_eq!(invalid.status, "INVALID");
    assert_eq!((invalid.line, invalid.position), (Some(3), Some(3)));
    let errors = db.list_compile_errors(None).await.unwrap();
    assert!(errors
        .iter()
        .any(|e| e.name == "L8DB_WARN_PROC" && e.severity == "WARNING"));
    assert!(errors
        .iter()
        .any(|e| e.name == "L8DB_ERR_PROC" && e.severity == "ERROR"));
    assert!(errors.iter().all(|e| !e.name.starts_with("BIN$")));
    db.execute_query("DROP PROCEDURE l8db_warn_proc")
        .await
        .unwrap();
    db.execute_query("DROP PROCEDURE l8db_err_proc")
        .await
        .unwrap();
}

#[tokio::test]
#[ignore]
async fn live_reconnect_restores_session_settings() {
    let (Some(db), Some(sys)) = (adapter("live-reconnect"), admin("live-reconnect-admin")) else {
        return;
    };
    db.set_server_output(true).await.unwrap();
    db.execute_query("ALTER SESSION SET NLS_DATE_LANGUAGE = 'GERMAN'")
        .await
        .unwrap();
    let action = text(
        &db.execute_query("SELECT SYS_CONTEXT('USERENV', 'SID') AS sid FROM dual")
            .await
            .unwrap(),
        "SID",
    );
    sys.execute_query(&format!(
        "BEGIN FOR s IN (SELECT sid, serial# FROM v$session WHERE sid = {action}) LOOP EXECUTE IMMEDIATE 'ALTER SYSTEM KILL SESSION ''' || s.sid || ',' || s.serial# || ''' IMMEDIATE'; END LOOP; END;"
    ))
    .await
    .unwrap();
    let failed = db.execute_query("SELECT 1 FROM dual").await.unwrap_err();
    assert!(failed.contains("neu aufgebaut"), "{failed}");
    let language = db
        .execute_query(
            "SELECT value AS v FROM nls_session_parameters WHERE parameter = 'NLS_DATE_LANGUAGE'",
        )
        .await
        .unwrap();
    assert_eq!(text(&language, "V"), "GERMAN");
    db.execute_query("BEGIN DBMS_OUTPUT.PUT_LINE('after reconnect'); END;")
        .await
        .unwrap();
    let output = db.take_server_output().await.unwrap();
    assert!(
        output.iter().any(|m| m.message == "after reconnect"),
        "{output:?}"
    );
}

#[tokio::test]
#[ignore]
async fn live_metadata_lists_skip_noise_and_duplicates() {
    let Some(db) = adapter("live-noise") else {
        return;
    };
    for sql in [
        "DROP SYNONYM l8db_pkg_syn",
        "DROP PACKAGE l8db_syn_pkg",
        "DROP MATERIALIZED VIEW LOG ON l8db_noise_t",
        "DROP TABLE l8db_noise_t PURGE",
        "DROP TABLE l8db_bin_t",
        "PURGE RECYCLEBIN",
    ] {
        let _ = db.execute_query(sql).await;
    }
    db.execute_query("CREATE OR REPLACE PACKAGE l8db_syn_pkg IS PROCEDURE p; END;")
        .await
        .unwrap();
    db.execute_query(
        "CREATE OR REPLACE PACKAGE BODY l8db_syn_pkg IS PROCEDURE p IS BEGIN NULL; END; END;",
    )
    .await
    .unwrap();
    db.execute_query("CREATE SYNONYM l8db_pkg_syn FOR l8db_syn_pkg")
        .await
        .unwrap();
    db.execute_query("CREATE TABLE l8db_noise_t (id NUMBER PRIMARY KEY)")
        .await
        .unwrap();
    db.execute_query("CREATE MATERIALIZED VIEW LOG ON l8db_noise_t")
        .await
        .unwrap();
    db.execute_query("CREATE TABLE l8db_bin_t (id NUMBER)")
        .await
        .unwrap();
    db.execute_query("DROP TABLE l8db_bin_t").await.unwrap();
    let synonyms = db.list_synonyms(None).await.unwrap();
    let matches: Vec<_> = synonyms
        .iter()
        .filter(|s| s.name == "L8DB_PKG_SYN")
        .collect();
    assert_eq!(matches.len(), 1, "{matches:?}");
    assert_eq!(matches[0].target_type, "package");
    let tables: Vec<String> = db
        .list_tables(None)
        .await
        .unwrap()
        .into_iter()
        .map(|t| t.name)
        .collect();
    assert!(tables.contains(&"L8DB_NOISE_T".to_string()));
    assert!(
        tables
            .iter()
            .all(|t| !t.starts_with("BIN$") && !t.starts_with("MLOG$_")),
        "{tables:?}"
    );
    for sql in [
        "DROP SYNONYM l8db_pkg_syn",
        "DROP PACKAGE l8db_syn_pkg",
        "DROP TABLE l8db_noise_t PURGE",
        "PURGE RECYCLEBIN",
    ] {
        let _ = db.execute_query(sql).await;
    }
}

#[tokio::test]
#[ignore]
async fn live_plans_and_view_validation() {
    let (Some(db), Some(sys)) = (adapter("live-plan"), admin("live-plan-admin")) else {
        return;
    };
    let _ = db.execute_query("DROP VIEW l8db_plan_v").await;
    db.execute_query("CREATE VIEW l8db_plan_v AS SELECT 1 AS n FROM dual")
        .await
        .unwrap();
    let owner = text(
        &db.execute_query("SELECT USER AS u FROM dual")
            .await
            .unwrap(),
        "U",
    );
    let before = db
        .execute_query("SELECT COUNT(*) AS c FROM plan_table")
        .await
        .unwrap();
    db.update_view_definition(&owner, "L8DB_PLAN_V", "SELECT 2 AS n FROM dual", true)
        .await
        .unwrap();
    let broken = db
        .update_view_definition(&owner, "L8DB_PLAN_V", "SELECT nope FROM dual", true)
        .await
        .unwrap_err();
    assert!(broken.contains("ORA-00904"), "{broken}");
    let after = db
        .execute_query("SELECT COUNT(*) AS c FROM plan_table")
        .await
        .unwrap();
    assert_eq!(before.rows, after.rows);
    let _ = db.execute_query("DROP TABLE l8db_plan_t").await;
    db.execute_query("CREATE TABLE l8db_plan_t AS SELECT level AS id, MOD(level, 7) AS grp FROM dual CONNECT BY level <= 2000")
        .await
        .unwrap();
    let plan = db
        .explain_query(
            "SELECT * FROM l8db_plan_t a JOIN l8db_plan_t b ON b.grp = a.id",
            false,
        )
        .await
        .unwrap();
    assert!(plan[0]["Plan"]["Node Type"].is_string(), "{plan}");
    let analyzed = sys
        .explain_query(&format!("SELECT COUNT(*) FROM {owner}.l8db_plan_t a JOIN {owner}.l8db_plan_t b ON b.grp = a.id"), true)
        .await
        .unwrap();
    assert!(analyzed[0]["Execution Time"].is_number(), "{analyzed}");
    db.execute_query("DROP TABLE l8db_plan_t").await.unwrap();
    db.execute_query("DROP VIEW l8db_plan_v").await.unwrap();
}

#[tokio::test]
#[ignore]
async fn live_session_list_reports_module_and_blockers() {
    let Some(sys) = admin("live-sessions") else {
        return;
    };
    sys.execute_query("SELECT 1 FROM dual").await.unwrap();
    let sessions = sys.list_sessions().await.unwrap();
    let me = sessions.iter().find(|s| s.is_self).expect("own session");
    assert!(me.application.contains("l8db"), "{me:?}");
    assert!(me.backend_start.is_some());
}

fn sys_url() -> Option<String> {
    let admin = std::env::var("L8DB_SMOKE_ORACLE_ADMIN_URL").ok()?;
    let rest = admin.split_once('@')?.1;
    Some(format!(
        "oracle://sys:{}@{rest}?privilege=sysdba",
        admin
            .split_once("://")?
            .1
            .split_once('@')?
            .0
            .split_once(':')?
            .1
    ))
}

#[tokio::test]
#[ignore]
async fn live_probe_reports_version_rights_and_logins() {
    let (Some(db), Some(sys)) = (adapter("live-probe"), admin("live-probe-admin")) else {
        return;
    };
    let mut samples = Vec::new();
    for round in 0..5 {
        let fresh = adapter(&format!("live-probe-{round}")).unwrap();
        let started = Instant::now();
        fresh.server_info().await.unwrap();
        samples.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    let info = db.server_info().await.unwrap();
    assert!(info.major >= 19, "{info:?}");
    assert_eq!(info.user, "L8DB");
    assert_eq!(info.max_identifier, 128);
    assert!(info.container.is_some() && info.sid.is_some(), "{info:?}");
    let cached = Instant::now();
    assert_eq!(db.server_info().await.unwrap(), info);
    let cached = cached.elapsed();
    let admin_info = sys.server_info().await.unwrap();
    assert!(
        admin_info.reads("V$SESSION") && admin_info.reads("V$LOCK"),
        "{admin_info:?}"
    );
    assert!(
        !admin_info.limits.iter().any(|l| l.contains("V$SESSION")),
        "{admin_info:?}"
    );
    let (median, p95) = (
        percentile(&mut samples.clone(), 0.5),
        percentile(&mut samples, 0.95),
    );
    eprintln!(
        "probe: median {median:.1} ms, p95 {p95:.1} ms, cached {cached:?}; app limits {:?}",
        info.limits
    );
    assert!(cached < Duration::from_millis(5));
    assert!(p95 < 3000.0);
    if let Some(url) = sys_url() {
        let sysdba =
            OracleAdapter::new(&url, super::pool::create_pool_state(), "live-sysdba".into())
                .unwrap();
        assert_eq!(sysdba.server_info().await.unwrap().user, "SYS");
    }
    let sid_url = std::env::var("L8DB_SMOKE_ORACLE_ADMIN_URL").unwrap();
    let sid_url = format!("{}/?sid=FREE", sid_url.rsplit_once('/').unwrap().0);
    let by_sid = OracleAdapter::new(
        &sid_url,
        super::pool::create_pool_state(),
        "live-sid".into(),
    )
    .unwrap();
    assert_eq!(
        by_sid.server_info().await.unwrap().container.as_deref(),
        Some("CDB$ROOT")
    );
    let wrong = OracleAdapter::new(
        &format!(
            "{}/NOPE_SERVICE",
            std::env::var("L8DB_SMOKE_ORACLE_URL")
                .unwrap()
                .rsplit_once('/')
                .unwrap()
                .0
        ),
        super::pool::create_pool_state(),
        "live-wrong-service".into(),
    )
    .unwrap();
    let error = wrong.test_connection().await.unwrap_err();
    assert!(
        error.contains("ORA-12514") && error.contains("Hinweis:"),
        "{error}"
    );
}

#[tokio::test]
#[ignore]
async fn live_locks_list_row_locks_with_their_table() {
    let (Some(db), Some(sys)) = (adapter("live-locks"), admin("live-locks-admin")) else {
        return;
    };
    let _ = db.execute_query("DROP TABLE l8db_lock_t").await;
    db.execute_query("CREATE TABLE l8db_lock_t (id NUMBER PRIMARY KEY)")
        .await
        .unwrap();
    db.execute_query("INSERT INTO l8db_lock_t VALUES (1)")
        .await
        .unwrap();
    let url = std::env::var("L8DB_SMOKE_ORACLE_URL").unwrap();
    let parsed = super::oracle::parse_oracle_url(&url).unwrap();
    let holder =
        oracle::Connection::connect(&parsed.user, &parsed.password, &parsed.connect_string)
            .unwrap();
    holder
        .execute("UPDATE l8db_lock_t SET id = id WHERE id = 1", &[])
        .unwrap();
    let sid: i64 = holder
        .query_row_as::<(i64,)>("SELECT SYS_CONTEXT('USERENV', 'SID') FROM dual", &[])
        .unwrap()
        .0;
    let locks = sys.list_locks().await.unwrap();
    let mine: Vec<_> = locks.iter().filter(|l| l.pid as i64 == sid).collect();
    assert!(
        mine.iter().any(|l| l.lock_type == "TM"
            && l.relation.as_deref() == Some("L8DB.L8DB_LOCK_T")
            && l.granted),
        "{mine:?}"
    );
    assert!(
        mine.iter()
            .any(|l| l.lock_type == "TX" && l.mode.starts_with("Exclusive")),
        "{mine:?}"
    );
    holder.rollback().unwrap();
    db.execute_query("DROP TABLE l8db_lock_t").await.unwrap();
    let denied = db.list_locks().await;
    if let Err(message) = denied {
        assert!(message.contains("V$LOCK"), "{message}");
    }
}

#[tokio::test]
#[ignore]
async fn live_compile_pairs_spec_and_body_and_honours_warnings() {
    let (Some(db), Some(sys)) = (adapter("live-pair"), admin("live-pair-admin")) else {
        return;
    };
    let owner = text(
        &db.execute_query("SELECT USER AS u FROM dual")
            .await
            .unwrap(),
        "U",
    );
    db.execute_query("CREATE OR REPLACE PACKAGE l8db_pair AS PROCEDURE run; END;")
        .await
        .unwrap();
    db.execute_query("CREATE OR REPLACE PACKAGE BODY l8db_pair AS PROCEDURE run IS x NUMBER; BEGIN IF 1 = 2 THEN x := 1; END IF; END; END;").await.unwrap();
    db.execute_query("ALTER SESSION SET PLSQL_WARNINGS = 'ENABLE:ALL'")
        .await
        .unwrap();
    db.take_server_output().await.unwrap();
    db.execute_query("CREATE OR REPLACE PROCEDURE l8db_warned IS x NUMBER; BEGIN IF 1 = 2 THEN x := 1; END IF; END;").await.unwrap();
    let notes = db.take_server_output().await.unwrap();
    assert!(
        notes.iter().any(|n| n.level == "WARNING"
            && n.message.contains("mit Warnungen")
            && n.message.contains("PLW-")),
        "{notes:?}"
    );
    db.execute_query("DROP PROCEDURE l8db_warned")
        .await
        .unwrap();
    db.execute_query("ALTER SESSION SET PLSQL_WARNINGS = 'DISABLE:ALL'")
        .await
        .unwrap();
    let spec = format!("{owner}\u{1f}L8DB_PAIR\u{1f}PACKAGE");
    super::oracle_warnings::set(super::oracle_warnings::PlsqlWarnings::all());
    let warned = db.compile_object(&spec, "package_spec").await;
    let body_warnings = db.list_compile_errors(None).await.unwrap();
    let setting = text(
        &db.execute_query("SELECT DBMS_WARNING.GET_WARNING_SETTING_STRING AS w FROM dual")
            .await
            .unwrap(),
        "W",
    );
    super::oracle_warnings::set(super::oracle_warnings::PlsqlWarnings {
        ignore: vec![5018],
        ..super::oracle_warnings::PlsqlWarnings::all()
    });
    let ignored = text(
        &db.execute_query("SELECT DBMS_WARNING.GET_WARNING_SETTING_NUM(5018) AS w FROM dual")
            .await
            .unwrap(),
        "W",
    );
    super::oracle_warnings::set(super::oracle_warnings::PlsqlWarnings {
        severe: super::oracle_warnings::WarningLevel::Error,
        ..super::oracle_warnings::PlsqlWarnings::all()
    });
    let strict = db
        .execute_query("CREATE OR REPLACE PROCEDURE l8db_strict IS BEGIN NULL; END;")
        .await;
    super::oracle_warnings::set(super::oracle_warnings::PlsqlWarnings::default());
    db.execute_query("DROP PROCEDURE l8db_strict")
        .await
        .unwrap();
    let strict = strict.unwrap_err();
    assert!(
        strict.contains("ORA-24344") && strict.contains("05018"),
        "{strict}"
    );
    assert!(
        setting.contains("ENABLE") && !setting.contains("DISABLE"),
        "{setting}"
    );
    assert!(ignored.contains("DISABLE"), "{ignored}");
    let warned = warned.unwrap();
    assert_eq!(warned.status, "VALID");
    assert!(
        warned.message.as_deref().unwrap_or("").contains("PLW-"),
        "{warned:?}"
    );
    assert!(
        body_warnings.iter().any(|e| e.name == "L8DB_PAIR"
            && e.object_type == "PACKAGE BODY"
            && e.severity == "WARNING"),
        "{body_warnings:?}"
    );
    let status = text(&db.execute_query("SELECT status AS s FROM user_objects WHERE object_name = 'L8DB_PAIR' AND object_type = 'PACKAGE BODY'").await.unwrap(), "S");
    assert_eq!(status, "VALID");
    db.execute_query("CREATE OR REPLACE PACKAGE BODY l8db_pair AS PROCEDURE run IS BEGIN l8db_missing_proc; END; END;").await.unwrap_err();
    let broken = db.compile_object(&spec, "package_spec").await.unwrap();
    assert_eq!(broken.status, "INVALID", "{broken:?}");
    assert!(
        broken
            .message
            .as_deref()
            .unwrap_or("")
            .contains("Package Body"),
        "{broken:?}"
    );
    db.execute_query(
        "CREATE OR REPLACE PROCEDURE l8db_sleepy IS BEGIN DBMS_SESSION.SLEEP(6); END;",
    )
    .await
    .unwrap();
    let url = std::env::var("L8DB_SMOKE_ORACLE_URL").unwrap();
    let parsed = super::oracle::parse_oracle_url(&url).unwrap();
    let runner = std::thread::spawn(move || {
        let conn =
            oracle::Connection::connect(&parsed.user, &parsed.password, &parsed.connect_string)
                .unwrap();
        conn.execute("BEGIN l8db_sleepy; END;", &[]).map(|_| ())
    });
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let busy = sys
        .compile_object(
            &format!("{owner}\u{1f}L8DB_SLEEPY\u{1f}PROCEDURE"),
            "procedure",
        )
        .await
        .unwrap_err();
    assert!(
        busy.contains("wird gerade ausgeführt") && busy.contains("Sitzung"),
        "{busy}"
    );
    runner.join().unwrap().unwrap();
    db.execute_query("DROP PACKAGE l8db_pair").await.unwrap();
    db.execute_query("DROP PROCEDURE l8db_sleepy")
        .await
        .unwrap();
}

#[tokio::test]
#[ignore]
async fn live_dependencies_debug_check_and_implicit_results() {
    let Some(db) = adapter("live-deps") else {
        return;
    };
    let owner = text(
        &db.execute_query("SELECT USER AS u FROM dual")
            .await
            .unwrap(),
        "U",
    );
    for drop in [
        "DROP VIEW l8db_dep_v2",
        "DROP VIEW l8db_dep_v1",
        "DROP TABLE l8db_dep_t",
        "DROP PROCEDURE l8db_dbg_proc",
    ] {
        let _ = db.execute_query(drop).await;
    }
    db.execute_query("CREATE TABLE l8db_dep_t (id NUMBER)")
        .await
        .unwrap();
    db.execute_query("CREATE VIEW l8db_dep_v1 AS SELECT id FROM l8db_dep_t")
        .await
        .unwrap();
    db.execute_query("CREATE VIEW l8db_dep_v2 AS SELECT id FROM l8db_dep_v1")
        .await
        .unwrap();
    let deps = db.list_used_by(&owner, "L8DB_DEP_T").await.unwrap();
    let v1 = deps
        .iter()
        .find(|d| d.name == "L8DB_DEP_V1")
        .expect("direct view");
    let v2 = deps
        .iter()
        .find(|d| d.name == "L8DB_DEP_V2")
        .expect("indirect view");
    assert_eq!(v1.relation, "Abhängigkeit");
    assert_eq!(v2.relation, "indirekt (Ebene 2)");
    assert_eq!(v2.detail, format!("über {owner}.L8DB_DEP_V1"));
    db.execute_query("CREATE OR REPLACE PROCEDURE l8db_dbg_proc IS BEGIN NULL; END;")
        .await
        .unwrap();
    db.execute_query("ALTER PROCEDURE l8db_dbg_proc COMPILE DEBUG")
        .await
        .unwrap();
    let invalid = db.list_invalid_objects(None).await.unwrap();
    assert!(
        !invalid.iter().any(|o| o.name == "L8DB_DBG_PROC"),
        "{invalid:?}"
    );
    let listed = db.list_debug_compiled(None).await.unwrap();
    let debug = listed
        .iter()
        .find(|o| o.name == "L8DB_DBG_PROC" && o.status == "DEBUG")
        .unwrap_or_else(|| panic!("{listed:?}"));
    db.compile_object(&debug.oid, "procedure").await.unwrap();
    let after = db.list_debug_compiled(None).await.unwrap();
    assert!(
        !after.iter().any(|o| o.name == "L8DB_DBG_PROC"),
        "{after:?}"
    );
    db.take_server_output().await.unwrap();
    let result = db
        .execute_query("DECLARE c SYS_REFCURSOR; BEGIN OPEN c FOR SELECT 1 AS a FROM dual UNION ALL SELECT 2 FROM dual; DBMS_SQL.RETURN_RESULT(c); OPEN c FOR SELECT 3 AS b FROM dual; DBMS_SQL.RETURN_RESULT(c); END;")
        .await
        .unwrap();
    assert_eq!(result.columns, vec!["A".to_string()]);
    assert_eq!(result.rows.len(), 2);
    let notes = db.take_server_output().await.unwrap();
    assert!(
        notes
            .iter()
            .any(|m| m.message.contains("1 weitere Ergebnismenge")),
        "{notes:?}"
    );
    let plain = db.execute_query("BEGIN NULL; END;").await.unwrap();
    assert!(plain.columns.is_empty() && plain.rows_affected.is_none());
    for drop in [
        "DROP VIEW l8db_dep_v2",
        "DROP VIEW l8db_dep_v1",
        "DROP TABLE l8db_dep_t",
        "DROP PROCEDURE l8db_dbg_proc",
    ] {
        db.execute_query(drop).await.unwrap();
    }
}

#[tokio::test]
#[ignore]
async fn live_sql_log_records_metadata_and_counts_roundtrips() {
    let Some(db) = adapter("live-sql-log") else {
        return;
    };
    let owner = text(
        &db.execute_query("SELECT USER AS u FROM dual")
            .await
            .unwrap(),
        "U",
    );
    let _ = db.execute_query("DROP TABLE l8db_trg_t").await;
    let _ = db.execute_query("DROP VIEW l8db_log_v").await;
    db.execute_query("CREATE TABLE l8db_trg_t (id NUMBER)")
        .await
        .unwrap();
    for n in 1..=4 {
        db.execute_query(&format!("CREATE OR REPLACE TRIGGER l8db_trg_{n} BEFORE INSERT ON l8db_trg_t FOR EACH ROW BEGIN :NEW.id := NVL(:NEW.id, {n}); END;")).await.unwrap();
    }
    db.execute_query("CREATE VIEW l8db_log_v AS SELECT id FROM l8db_trg_t")
        .await
        .unwrap();
    super::sql_log::sql_log_clear();
    super::sql_log::sql_log_configure(true);
    let before = super::sql_log::sql_log_entries(0)
        .entries
        .last()
        .map_or(0, |e| e.id);
    let triggers = db.list_triggers(&owner, "L8DB_TRG_T").await.unwrap();
    let mid = super::sql_log::sql_log_entries(before).entries;
    let after_triggers = mid.last().map_or(before, |e| e.id);
    let view = db.get_view_definition(&owner, "L8DB_LOG_V").await.unwrap();
    let view_calls = super::sql_log::sql_log_entries(after_triggers).entries;
    db.list_tables(None).await.unwrap();
    let all = super::sql_log::sql_log_entries(0).entries;
    super::sql_log::sql_log_configure(false);
    assert_eq!(triggers.len(), 4);
    assert!(
        triggers
            .iter()
            .all(|t| t.definition.contains("CREATE OR REPLACE")),
        "{triggers:?}"
    );
    assert_eq!(mid.len(), 2, "trigger list roundtrips: {mid:?}");
    assert!(view.contains("L8DB_LOG_V"), "{view}");
    assert_eq!(
        view_calls.len(),
        2,
        "view definition roundtrips: {view_calls:?}"
    );
    assert!(
        all.iter()
            .any(|e| e.source == "meta" && e.kind == "query" && e.sql.contains("all_tables")),
        "{all:?}"
    );
    eprintln!(
        "sql_log: triggers {} queries, view {} queries, {} entries total",
        mid.len(),
        view_calls.len(),
        all.len()
    );
    super::sql_log::sql_log_clear();
    db.execute_query("DROP VIEW l8db_log_v").await.unwrap();
    db.execute_query("DROP TABLE l8db_trg_t").await.unwrap();
}

#[tokio::test]
#[ignore]
async fn live_data_compare_xplan_and_bulk_compile() {
    let Some(db) = adapter("live-batch3") else {
        return;
    };
    let owner = text(
        &db.execute_query("SELECT USER AS u FROM dual")
            .await
            .unwrap(),
        "U",
    );
    let _ = db.execute_query("DROP TABLE l8db_cmp_t").await;
    db.execute_query("CREATE TABLE l8db_cmp_t AS SELECT level AS id, 'row ' || level AS name, SYSDATE AS at, CASE WHEN level <= 3 THEN TO_CLOB(RPAD('x', 4000, 'x')) || 'yz' END AS doc, CASE WHEN level = 1 THEN TO_BLOB(HEXTORAW('00FF')) END AS bin FROM dual CONNECT BY level <= 50000")
        .await
        .unwrap();
    let request = |max_rows| super::snapshot::SnapshotRequest {
        schema: owner.clone(),
        table: "L8DB_CMP_T".into(),
        filter: None,
        allow_raw_filter: false,
        order_by: Some("ID".into()),
        order_desc: false,
        is_view: false,
        max_rows,
    };
    let started = Instant::now();
    let snapshot = db.snapshot_rows(&request(60_000)).await.unwrap();
    let elapsed = started.elapsed();
    assert_eq!(
        snapshot.columns,
        vec![
            "ID".to_string(),
            "NAME".into(),
            "AT".into(),
            "DOC".into(),
            "BIN".into()
        ]
    );
    assert_eq!(snapshot.rows.len(), 50_000);
    assert_eq!(snapshot.rows[0]["NAME"], "row 1");
    assert_eq!(snapshot.rows[2]["DOC"].as_str().map(str::len), Some(4002));
    assert_eq!(snapshot.rows[0]["BIN"], "\\x00ff");
    assert!(snapshot.rows[3]["DOC"].is_null());
    let limited = db.snapshot_rows(&request(10)).await.unwrap_err();
    assert!(limited.contains("Zeilenlimit"), "{limited}");
    eprintln!("oracle snapshot: 50k rows in {elapsed:?}");
    assert!(elapsed < Duration::from_secs(20));

    let plan = db
        .explain_query("SELECT * FROM l8db_cmp_t WHERE id = 7", false)
        .await
        .unwrap();
    let text = plan[0]["Plan"]["Plan Text"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    assert!(
        text.contains("Plan hash value") && text.contains("L8DB_CMP_T"),
        "{text}"
    );
    let leftover = db
        .execute_query("SELECT COUNT(*) AS c FROM plan_table")
        .await
        .unwrap();
    assert_eq!(leftover.rows[0]["C"].to_string().trim_matches('"'), "0");

    let error = db.execute_query("DESC l8db_cmp_t").await.unwrap_err();
    assert!(error.contains("SQL*Plus-Befehle"), "{error}");

    for n in 1..=5 {
        db.execute_query(&format!(
            "CREATE OR REPLACE PROCEDURE l8db_bulk_{n} IS BEGIN l8db_bulk_dep; END;"
        ))
        .await
        .unwrap_err();
    }
    db.execute_query("CREATE OR REPLACE PROCEDURE l8db_bulk_dep IS BEGIN NULL; END;")
        .await
        .unwrap();
    super::sql_log::sql_log_clear();
    super::sql_log::sql_log_configure(true);
    let outcomes = db.compile_invalid_objects(None).await.unwrap();
    let calls = super::sql_log::sql_log_entries(0).entries.len();
    super::sql_log::sql_log_configure(false);
    super::sql_log::sql_log_clear();
    let bulk: Vec<_> = outcomes
        .iter()
        .filter(|o| o.name.starts_with("L8DB_BULK_"))
        .collect();
    assert_eq!(bulk.len(), 5, "{outcomes:?}");
    assert!(bulk.iter().all(|o| o.status == "VALID"), "{bulk:?}");
    eprintln!(
        "bulk compile: {} objects, {calls} database calls",
        outcomes.len()
    );
    assert!(
        calls <= 2 * outcomes.len() + 4,
        "{calls} calls for {} objects",
        outcomes.len()
    );
    for n in 1..=5 {
        db.execute_query(&format!("DROP PROCEDURE l8db_bulk_{n}"))
            .await
            .unwrap();
    }
    db.execute_query("DROP PROCEDURE l8db_bulk_dep")
        .await
        .unwrap();
    db.execute_query("DROP TABLE l8db_cmp_t").await.unwrap();
}

#[tokio::test]
#[ignore]
async fn live_caller_check_transaction_state_and_cursor_plan() {
    let Some(db) = adapter("live-batch4") else {
        return;
    };
    let owner = text(
        &db.execute_query("SELECT USER AS u FROM dual")
            .await
            .unwrap(),
        "U",
    );
    for sql in [
        "CREATE OR REPLACE PROCEDURE l8db_callee(n NUMBER) AS BEGIN NULL; END;",
        "CREATE OR REPLACE PROCEDURE l8db_caller_1 AS BEGIN l8db_callee(1); END;",
        "CREATE OR REPLACE PROCEDURE l8db_caller_2 AS BEGIN l8db_callee(2); END;",
    ] {
        db.execute_query(sql).await.unwrap();
    }
    let oid = format!("{owner}\u{1f}L8DB_CALLEE\u{1f}PROCEDURE");
    super::sql_log::sql_log_clear();
    super::sql_log::sql_log_configure(true);
    let unchanged = db.compile_object(&oid, "procedure").await.unwrap();
    let unchanged_calls = super::sql_log::sql_log_entries(0).entries.len();
    super::sql_log::sql_log_clear();
    db.execute_query(
        "CREATE OR REPLACE PROCEDURE l8db_callee(n NUMBER, m NUMBER) AS BEGIN NULL; END;",
    )
    .await
    .unwrap();
    let before = super::sql_log::sql_log_entries(0).entries.len();
    let broken = db.compile_object(&oid, "procedure").await.unwrap();
    let broken_calls = super::sql_log::sql_log_entries(0).entries.len() - before;
    super::sql_log::sql_log_configure(false);
    super::sql_log::sql_log_clear();
    assert_eq!(unchanged.status, "VALID");
    assert!(unchanged.message.is_none(), "{:?}", unchanged.message);
    let message = broken.message.unwrap_or_default();
    assert!(
        message.contains("L8DB_CALLER_1") && message.contains("L8DB_CALLER_2"),
        "{message}"
    );
    assert!(
        unchanged_calls <= 4,
        "valid callers are not recompiled: {unchanged_calls}"
    );
    eprintln!(
        "caller check: unchanged {unchanged_calls} calls, 2 broken callers {broken_calls} calls"
    );
    for name in ["l8db_caller_1", "l8db_caller_2", "l8db_callee"] {
        db.execute_query(&format!("DROP PROCEDURE {name}"))
            .await
            .unwrap();
    }

    let _ = db.execute_query("DROP TABLE l8db_txs").await;
    db.execute_query("CREATE TABLE l8db_txs (id NUMBER PRIMARY KEY)")
        .await
        .unwrap();
    let mut conn = db.open_connection().await.unwrap().into_inner().unwrap();
    let (idle, changed, idle_ms, idle_p95) = tokio::task::spawn_blocking(move || {
        super::oracle::tx_begin(&mut conn);
        let mut samples = vec![];
        let mut idle = None;
        for _ in 0..20 {
            let started = Instant::now();
            idle = Some(super::oracle::tx_table_changes(&conn).map(|t| t.len()));
            samples.push(started.elapsed().as_secs_f64() * 1000.0);
        }
        super::oracle::tx_execute(&conn, "INSERT INTO l8db_txs VALUES (1)").unwrap();
        let changed = super::oracle::tx_table_changes(&conn)
            .map(|tables| tables.iter().any(|t| t.table == "L8DB_TXS"));
        super::oracle::tx_finish(&mut conn, false).unwrap();
        (
            idle.unwrap(),
            changed,
            percentile(&mut samples, 0.5),
            percentile(&mut samples, 0.95),
        )
    })
    .await
    .unwrap();
    assert_eq!(idle, Ok(0));
    match &changed {
        Ok(found) => assert!(found),
        Err(error) => assert!(error.contains("offene Änderungen"), "{error}"),
    }
    eprintln!("transaction state: idle check median {idle_ms:.2} ms, p95 {idle_p95:.2} ms (20 runs), open transaction {changed:?}");
    assert!(idle_ms < 20.0 && idle_p95 < 50.0);
    db.execute_query("DROP TABLE l8db_txs").await.unwrap();

    let plain = db
        .explain_query("SELECT COUNT(*) FROM dual", false)
        .await
        .unwrap();
    assert!(!plan_text(&plain).contains("Cursor-Cache"));
    let Some(sys) = admin("live-batch4-admin") else {
        return;
    };
    let sql = "SELECT /* l8db cursor plan */ COUNT(*) AS n FROM dual";
    sys.execute_query(sql).await.unwrap();
    let mut samples = vec![];
    let mut cached = String::new();
    for _ in 0..5 {
        let started = Instant::now();
        cached = plan_text(&sys.explain_query(sql, false).await.unwrap());
        samples.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    let fresh = plan_text(
        &sys.explain_query("SELECT /* l8db never ran */ COUNT(*) AS n FROM dual", false)
            .await
            .unwrap(),
    );
    assert!(cached.contains("Cursor-Cache"), "{cached}");
    assert_eq!(cached.matches("Plan hash value").count(), 2, "{cached}");
    assert!(!fresh.contains("Cursor-Cache"), "{fresh}");
    let (median, p95) = (
        percentile(&mut samples, 0.5),
        percentile(&mut samples, 0.95),
    );
    eprintln!("explain with cursor cache: median {median:.1} ms, p95 {p95:.1} ms (5 runs)");
    assert!(median < 500.0 && p95 < 1500.0);
}

fn plan_text(plan: &serde_json::Value) -> String {
    plan.pointer("/0/Plan/Plan Text")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default()
        .to_string()
}

fn principal_change(value: serde_json::Value) -> super::principals::PrincipalChange {
    serde_json::from_value(value).unwrap()
}

#[tokio::test]
#[ignore]
async fn live_principals_are_managed_end_to_end() {
    let (Some(db), Some(limited)) = (admin("live-principals"), adapter("live-principals-limited"))
    else {
        return;
    };
    let (user, role, profile, table) = (
        "L8DB_SEC_USER",
        "L8DB_SEC_ROLE",
        "L8DB_SEC_PROFILE",
        "L8DB_SEC_T",
    );
    let drop_all = || async {
        for (kind, name) in [("user", user), ("role", role), ("profile", profile)] {
            let _ = db
                .apply_principal_change(
                    &principal_change(serde_json::json!({
                        "kind": kind, "name": name, "action": "drop", "cascade": true
                    })),
                    false,
                )
                .await;
        }
        let _ = db
            .execute_query(&format!("DROP TABLE system.{table} PURGE"))
            .await;
    };
    drop_all().await;
    let outcome = futures_util::FutureExt::catch_unwind(std::panic::AssertUnwindSafe(async {
        db.execute_query(&format!(
            "CREATE TABLE system.{table} (id NUMBER, name VARCHAR2(10))"
        ))
        .await
        .unwrap();

        let options = db.principal_options().await.unwrap();
        assert!(options.tablespaces.iter().any(|t| t == "USERS"));
        assert!(options.temporary_tablespaces.iter().any(|t| t == "TEMP"));
        assert!(options
            .system_privileges
            .iter()
            .any(|p| p == "CREATE SESSION"));

        let apply = |value: serde_json::Value| {
            let db = &db;
            async move {
                db.apply_principal_change(&principal_change(value), false)
                    .await
            }
        };
        apply(serde_json::json!({
            "kind": "profile", "name": profile, "action": "create",
            "limits": [{ "resource": "FAILED_LOGIN_ATTEMPTS", "value": "7" }]
        }))
        .await
        .unwrap();
        apply(serde_json::json!({
            "kind": "role", "name": role, "action": "create",
            "grant_system_privileges": [{ "name": "CREATE SESSION", "admin": false }]
        }))
        .await
        .unwrap();

        let create = serde_json::json!({
            "kind": "user", "name": user, "action": "create", "password": "L8db#Sec\u{00e4}1",
            "default_tablespace": "USERS", "temporary_tablespace": "TEMP", "profile": profile,
            "quotas": [{ "tablespace": "USERS", "max_bytes": 10 * 1024 * 1024 }],
            "grant_roles": [{ "name": role, "admin": false }],
            "grant_system_privileges": [{ "name": "CREATE TABLE", "admin": true }],
            "grant_object_privileges": [
                { "owner": "SYSTEM", "object": table, "object_type": "TABLE", "privilege": "SELECT", "grantable": true },
                { "owner": "SYSTEM", "object": table, "object_type": "TABLE", "privilege": "UPDATE", "column": "NAME" }
            ]
        });
        let preview = db
            .apply_principal_change(&principal_change(create.clone()), true)
            .await
            .unwrap();
        assert!(preview[0].contains("IDENTIFIED BY ***"), "{preview:?}");
        assert!(!preview.join("\n").contains("L8db#Sec"));
        assert!(db
            .principal_detail("user", user)
            .await
            .unwrap_err()
            .contains("nicht gefunden"));
        assert_eq!(apply(create).await.unwrap().len(), preview.len());

        let list = db.list_principals().await.unwrap();
        assert!(!list.limited);
        let listed = |kind: &str, name: &str| {
            list.items
                .iter()
                .find(|p| p.kind == kind && p.name == name)
                .cloned()
        };
        assert_eq!(
            listed("user", user).unwrap().status.as_deref(),
            Some("OPEN")
        );
        assert!(listed("role", role).is_some());
        assert!(listed("profile", profile).is_some());
        assert!(listed("user", "SYS").unwrap().system);

        let detail = db.principal_detail("user", user).await.unwrap();
        assert_eq!(detail.profile.as_deref(), Some(profile));
        assert_eq!(detail.default_tablespace.as_deref(), Some("USERS"));
        assert_eq!(detail.temporary_tablespace.as_deref(), Some("TEMP"));
        assert!(!detail.locked && !detail.expired && !detail.system && !detail.limited);
        assert_eq!(detail.quotas.len(), 1);
        assert_eq!(detail.quotas[0].max_bytes, 10 * 1024 * 1024);
        assert_eq!(detail.roles.len(), 1);
        assert!(detail.roles[0].name == role && detail.roles[0].default && !detail.roles[0].admin);
        assert_eq!(detail.system_privileges.len(), 1);
        assert!(detail.system_privileges[0].admin);
        let select = detail
            .object_privileges
            .iter()
            .find(|g| g.privilege == "SELECT")
            .unwrap();
        assert!(select.grantable && select.object == table && select.object_type == "TABLE");
        assert!(detail
            .object_privileges
            .iter()
            .any(|g| g.privilege == "UPDATE" && g.column.as_deref() == Some("NAME")));
        assert!(
            detail
                .script
                .starts_with(&format!("CREATE USER \"{user}\"")),
            "{}",
            detail.script
        );

        apply(serde_json::json!({
            "kind": "user", "name": user, "action": "alter", "locked": true, "expire_password": true,
            "default_roles": [],
            "revoke_system_privileges": ["CREATE TABLE"],
            "revoke_object_privileges": [
                { "owner": "SYSTEM", "object": table, "object_type": "TABLE", "privilege": "UPDATE", "column": "NAME" }
            ],
            "quotas": [{ "tablespace": "USERS", "max_bytes": -1 }]
        }))
        .await
        .unwrap();
        let altered = db.principal_detail("user", user).await.unwrap();
        assert!(altered.locked && altered.expired, "{:?}", altered.status);
        assert!(!altered.roles[0].default);
        assert!(altered.system_privileges.is_empty());
        assert!(altered
            .object_privileges
            .iter()
            .all(|g| g.privilege == "SELECT"));
        assert_eq!(altered.quotas[0].max_bytes, -1);

        apply(serde_json::json!({
            "kind": "role", "name": role, "action": "alter", "revoke_members": [user]
        }))
        .await
        .unwrap();
        assert!(db
            .principal_detail("role", role)
            .await
            .unwrap()
            .members
            .iter()
            .all(|m| m.name != user));
        apply(serde_json::json!({
            "kind": "role", "name": role, "action": "alter",
            "grant_members": [{ "name": user, "admin": true }]
        }))
        .await
        .unwrap();
        let role_detail = db.principal_detail("role", role).await.unwrap();
        assert!(role_detail
            .members
            .iter()
            .any(|m| m.name == user && m.admin));
        assert_eq!(role_detail.system_privileges[0].name, "CREATE SESSION");

        let profile_detail = db.principal_detail("profile", profile).await.unwrap();
        assert!(profile_detail
            .limits
            .iter()
            .any(|l| l.resource == "FAILED_LOGIN_ATTEMPTS" && l.value == "7"));
        assert_eq!(profile_detail.members[0].name, user);

        let found = db
            .list_grantable_objects("SYSTEM", "l8db_sec")
            .await
            .unwrap();
        assert!(found
            .iter()
            .any(|o| o.name == table && o.object_type == "TABLE"));

        let failed = apply(serde_json::json!({
            "kind": "user", "name": user, "action": "alter", "locked": false,
            "grant_roles": [{ "name": "L8DB_SEC_MISSING" }]
        }))
        .await
        .unwrap_err();
        assert!(
            failed.contains("Bereits ausgeführt (1 von 2):"),
            "{failed}"
        );

        let own = limited.list_principals().await.unwrap();
        assert!(own.limited);
        assert!(own
            .items
            .iter()
            .any(|p| p.kind == "user" && p.name == own.current_user));
        let me = limited
            .principal_detail("user", &own.current_user)
            .await
            .unwrap();
        assert!(me.limited && !me.roles.is_empty() && me.default_tablespace.is_some());
        let other = limited.principal_detail("user", "SYSTEM").await.unwrap();
        assert!(other.limited && other.system && other.roles.is_empty());
        let session_role = &me.roles[0].name;
        limited
            .principal_detail("role", session_role)
            .await
            .unwrap();
        assert!(limited
            .principal_detail("profile", "DEFAULT")
            .await
            .is_err());
        assert!(limited
            .apply_principal_change(
                &principal_change(serde_json::json!({
                    "kind": "user", "name": user, "action": "alter", "locked": true
                })),
                false
            )
            .await
            .unwrap_err()
            .contains("ORA-01031"));

        super::sql_log::sql_log_configure(true);
        let logged = || {
            super::sql_log::sql_log_entries(0)
                .entries
                .last()
                .map_or(0, |entry| entry.id)
        };
        let before = logged();
        db.list_principals().await.unwrap();
        let after_list = logged();
        db.principal_detail("user", user).await.unwrap();
        let after_detail = logged();
        super::sql_log::sql_log_configure(false);
        assert_eq!(after_list - before, 1);
        assert_eq!(after_detail - after_list, 5);

        let mut list_ms = Vec::new();
        let mut detail_ms = Vec::new();
        for _ in 0..15 {
            let started = Instant::now();
            let count = db.list_principals().await.unwrap().items.len();
            list_ms.push(started.elapsed().as_secs_f64() * 1000.0);
            assert!(count > 50);
            let started = Instant::now();
            db.principal_detail("user", user).await.unwrap();
            detail_ms.push(started.elapsed().as_secs_f64() * 1000.0);
        }
        let started = Instant::now();
        let public = db.principal_detail("role", "SELECT_CATALOG_ROLE").await;
        let public_ms = started.elapsed().as_secs_f64() * 1000.0;
        let public_grants = public
            .as_ref()
            .map(|d| (d.object_privileges.len(), d.object_privileges_truncated));
        println!(
            "principals: list median {:.1} ms p95 {:.1} ms; detail median {:.1} ms p95 {:.1} ms; SELECT_CATALOG_ROLE {:?} in {:.1} ms",
            percentile(&mut list_ms, 0.5),
            percentile(&mut list_ms, 0.95),
            percentile(&mut detail_ms, 0.5),
            percentile(&mut detail_ms, 0.95),
            public_grants,
            public_ms
        );
        assert!(percentile(&mut list_ms, 0.95) < 1500.0);
        assert!(percentile(&mut detail_ms, 0.95) < 1500.0);
        assert!(public.unwrap().object_privileges.len() <= 5000);
        assert!(public_ms < 3000.0);

    }))
    .await;
    drop_all().await;
    if let Err(panic) = outcome {
        std::panic::resume_unwind(panic);
    }
    assert!(db.principal_detail("user", user).await.is_err());
}

#[tokio::test]
#[ignore]
async fn live_scripts_json_and_row_writes_follow_oracle() {
    let Some(db) = adapter("live-scripts-writes") else {
        return;
    };
    let p = std::env::var("L8DB_LIVE_PREFIX").unwrap_or_else(|_| "L8_LIVE".into());
    let (t, mv, part) = (
        format!("{p}_DDL"),
        format!("{p}_DDL_MV"),
        format!("{p}_PART"),
    );
    let drop = format!(
        "BEGIN FOR o IN (SELECT object_name, object_type FROM user_objects WHERE (object_name = '{mv}' AND object_type = 'MATERIALIZED VIEW') OR (object_name IN ('{t}', '{part}') AND object_type = 'TABLE') ORDER BY DECODE(object_type, 'MATERIALIZED VIEW', 0, 1)) LOOP EXECUTE IMMEDIATE 'DROP ' || o.object_type || ' \"' || o.object_name || '\"' || CASE o.object_type WHEN 'TABLE' THEN ' PURGE' END; END LOOP; END;"
    );
    db.execute_query(&drop).await.unwrap();
    for sql in [
        format!("CREATE TABLE {t} (id NUMBER PRIMARY KEY, js JSON, notes CLOB, payload BLOB)"),
        format!("COMMENT ON TABLE {t} IS 'kommentiert'"),
        format!("CREATE OR REPLACE TRIGGER {t}_TRG BEFORE INSERT ON {t} FOR EACH ROW BEGIN NULL; END;"),
        format!("INSERT INTO {t} (id, js) VALUES (1, JSON('{{\"a\":1}}'))"),
        format!("CREATE MATERIALIZED VIEW {mv} BUILD IMMEDIATE REFRESH COMPLETE ON DEMAND AS SELECT id FROM {t}"),
        format!("CREATE TABLE {part} (id NUMBER PRIMARY KEY, d DATE, v NUMBER) PARTITION BY RANGE (d) (PARTITION p1 VALUES LESS THAN (DATE '2024-03-01'), PARTITION p2 VALUES LESS THAN (MAXVALUE)) ENABLE ROW MOVEMENT"),
        format!("INSERT INTO {part} VALUES (1, DATE '2024-01-15', 10)"),
    ] {
        db.execute_query(&sql).await.unwrap_or_else(|e| panic!("{sql}: {e}"));
    }
    let schema = db.execute_query("SELECT USER u FROM dual").await.unwrap();
    let schema = text(&schema, "U");

    let json = db
        .execute_query(&format!("SELECT * FROM {t}"))
        .await
        .unwrap();
    assert_eq!(json.rows[0]["JS"], serde_json::json!("{\"a\":1}"));

    let ddl = db.get_table_ddl(&schema, &t).await.unwrap();
    assert!(ddl.contains("CREATE TABLE"), "{ddl}");
    assert!(ddl.contains("COMMENT ON TABLE"), "{ddl}");
    assert!(ddl.contains("TRIGGER"), "{ddl}");
    let mv_ddl = db.get_table_ddl(&schema, &mv).await.unwrap();
    assert!(mv_ddl.contains("CREATE MATERIALIZED VIEW"), "{mv_ddl}");
    let mv_view = db.get_view_definition(&schema, &mv).await.unwrap();
    assert!(mv_view.contains("CREATE MATERIALIZED VIEW"), "{mv_view}");
    let tables = db.list_tables(Some(&schema)).await.unwrap();
    assert!(!tables.iter().any(|x| x.name == mv));
    let views = db.list_views(Some(&schema)).await.unwrap();
    assert!(views.iter().any(|x| x.name == mv));
    let again = db.get_table_ddl(&schema, &t).await.unwrap();
    assert_eq!(again, ddl);
    let mut lists = Vec::new();
    for _ in 0..5 {
        let started = Instant::now();
        db.list_tables(Some(&schema)).await.unwrap();
        db.list_views(Some(&schema)).await.unwrap();
        lists.push(started.elapsed().as_secs_f64());
    }
    let (median, p95) = (percentile(&mut lists, 0.5), percentile(&mut lists, 0.95));
    eprintln!("list_tables + list_views: median {median:.3}s p95 {p95:.3}s");
    assert!(p95 < 2.0, "list_tables + list_views p95 {p95:.3}s");

    let conn = db.open_connection().await.unwrap();
    let mut conn = conn.into_inner().unwrap();
    super::oracle::tx_begin(&mut conn);
    let rowid = |c: &oracle::Connection| -> String {
        c.query_row_as::<String>(
            &format!("SELECT ROWIDTOCHAR(ROWID) FROM {part} WHERE id = 1"),
            &[],
        )
        .unwrap()
    };
    let before = rowid(&conn);
    let set = |col: &str, v: &str| {
        std::collections::HashMap::from([(col.to_string(), Some(v.to_string()))])
    };
    let moved = super::oracle::tx_update_row(
        &conn,
        &schema,
        &part,
        &before,
        &set("D", "2024-06-01 00:00:00"),
    )
    .unwrap();
    assert_ne!(moved, before);
    assert_eq!(moved, rowid(&conn));
    super::oracle::tx_update_row(&conn, &schema, &part, &moved, &set("V", "11")).unwrap();

    let long_text = "a".repeat(9000);
    let long_blob = format!("\\x{}", "ab".repeat(5000));
    let row = super::oracle::tx_insert_row(
        &conn,
        &schema,
        &t,
        &std::collections::HashMap::from([
            ("ID".to_string(), Some("2".to_string())),
            ("NOTES".to_string(), Some(long_text.clone())),
            ("PAYLOAD".to_string(), Some(long_blob.clone())),
        ]),
    )
    .unwrap();
    let inserted = row["__ctid__"].as_str().unwrap().to_string();
    super::oracle::tx_update_row(
        &conn,
        &schema,
        &t,
        &inserted,
        &set("NOTES", &"b".repeat(8000)),
    )
    .unwrap();
    let (len, bytes): (i64, i64) = conn
        .query_row_as(&format!("SELECT DBMS_LOB.GETLENGTH(notes), DBMS_LOB.GETLENGTH(payload) FROM {t} WHERE id = 2"), &[])
        .unwrap();
    assert_eq!((len, bytes), (8000, 5000));
    super::oracle::tx_finish(&mut conn, false).unwrap();
    let _ = conn.close();
    db.execute_query(&drop).await.unwrap();
}

#[tokio::test]
#[ignore]
async fn live_catalog_stays_fast_with_many_tables() {
    const TABLES: usize = 200;
    let Some(db) = adapter("live-catalog-perf") else {
        return;
    };
    let owner = text(
        &db.execute_query("SELECT USER AS owner FROM dual")
            .await
            .unwrap(),
        "OWNER",
    );
    let drop = format!(
        "BEGIN FOR i IN REVERSE 1..{TABLES} LOOP BEGIN EXECUTE IMMEDIATE 'DROP TABLE l8cat_' || TO_CHAR(i, 'FM000') || ' PURGE'; EXCEPTION WHEN OTHERS THEN NULL; END; END LOOP; END;"
    );
    db.execute_query(&drop).await.unwrap();
    db.execute_query(&format!(
        "BEGIN FOR i IN 1..{TABLES} LOOP EXECUTE IMMEDIATE 'CREATE TABLE l8cat_' || TO_CHAR(i, 'FM000') || ' (id NUMBER PRIMARY KEY, parent_id NUMBER' || CASE WHEN i > 1 THEN ' REFERENCES l8cat_' || TO_CHAR(i - 1, 'FM000') || '(id)' END || ', bez VARCHAR2(80), menge NUMBER(12,3), datum DATE, kz CHAR(1), text_1 VARCHAR2(200), text_2 VARCHAR2(200), wert_1 NUMBER, wert_2 NUMBER)'; END LOOP; EXECUTE IMMEDIATE 'COMMENT ON TABLE l8cat_001 IS ''Katalogtest'''; END;"
    ))
    .await
    .unwrap();

    let started = Instant::now();
    let map = crate::mcp::schema_map(&db, crate::db::DatabaseKind::Oracle, &owner)
        .await
        .unwrap();
    let map_ms = started.elapsed().as_secs_f64() * 1000.0;
    let seeded = map
        .tables
        .iter()
        .filter(|table| table.name.starts_with("L8CAT_"))
        .count();
    let (mut columns, mut indexes, mut keys) = (Vec::new(), Vec::new(), Vec::new());
    for i in (TABLES / 10..=TABLES).step_by(TABLES / 10) {
        let table = format!("L8CAT_{i:03}");
        let started = Instant::now();
        let detailed = db
            .list_table_columns_detailed(&owner, &table)
            .await
            .unwrap();
        columns.push(started.elapsed().as_secs_f64() * 1000.0);
        assert_eq!(detailed.len(), 10);
        assert_eq!(
            detailed
                .iter()
                .filter(|column| column.is_primary_key)
                .map(|column| column.name.as_str())
                .collect::<Vec<_>>(),
            ["ID"]
        );
        let started = Instant::now();
        let listed = db.list_indexes(&owner, &table).await.unwrap();
        indexes.push(started.elapsed().as_secs_f64() * 1000.0);
        assert!(listed.len() == 1 && listed[0].is_primary, "{table}");
        let started = Instant::now();
        let foreign = db.list_foreign_keys(&owner, &table).await.unwrap();
        keys.push(started.elapsed().as_secs_f64() * 1000.0);
        assert_eq!(foreign.len(), if i == TABLES { 1 } else { 2 }, "{table}");
    }
    db.execute_query(&drop).await.unwrap();
    println!(
        "performance oracle-catalog: tables={TABLES} schema_map_ms={map_ms:.0} links={} columns_ms={:.0}/{:.0} indexes_ms={:.0}/{:.0} foreign_keys_ms={:.0}/{:.0} (median/p95)",
        map.links.len(),
        percentile(&mut columns.clone(), 0.5),
        percentile(&mut columns, 0.95),
        percentile(&mut indexes.clone(), 0.5),
        percentile(&mut indexes, 0.95),
        percentile(&mut keys.clone(), 0.5),
        percentile(&mut keys, 0.95),
    );
    assert_eq!(seeded, TABLES);
    assert!(map.warning.is_none(), "{:?}", map.warning);
    let commented: Vec<_> = map
        .tables
        .iter()
        .filter(|table| table.comment.as_deref() == Some("Katalogtest"))
        .map(|table| table.name.as_str())
        .collect();
    assert_eq!(commented, ["L8CAT_001"]);
    assert!(map_ms < 5_000.0, "schema map {map_ms} ms");
    assert!(percentile(&mut columns, 0.95) < 1_000.0, "{columns:?}");
    assert!(percentile(&mut indexes, 0.95) < 1_000.0, "{indexes:?}");
    assert!(percentile(&mut keys, 0.95) < 1_500.0, "{keys:?}");
}

#[tokio::test]
#[ignore]
async fn live_object_times_follow_create_replace_and_compile() {
    let Some(db) = adapter("live-object-times") else {
        return;
    };
    let owner = text(
        &db.execute_query("SELECT USER AS u FROM dual")
            .await
            .unwrap(),
        "U",
    );
    let drop = "BEGIN
      FOR o IN (SELECT object_name, object_type FROM user_objects
                WHERE UPPER(object_name) LIKE 'L8OT%' AND object_type IN
                ('PACKAGE','PROCEDURE','TABLE','MATERIALIZED VIEW','SEQUENCE')
                AND NOT (object_type = 'TABLE' AND object_name IN (SELECT mview_name FROM user_mviews))
                ORDER BY DECODE(object_type, 'MATERIALIZED VIEW', 0, 1)) LOOP
        EXECUTE IMMEDIATE 'DROP ' || o.object_type || ' \"' || o.object_name || '\"'
          || CASE WHEN o.object_type = 'TABLE' THEN ' PURGE' END;
      END LOOP;
    END;";
    db.execute_query(drop).await.unwrap();
    let times = |name: &'static str| {
        let db = &db;
        let owner = owner.clone();
        async move { db.object_times(&owner, name).await.unwrap() }
    };
    let pick = |rows: &[super::ObjectTimes], t: &str| {
        rows.iter()
            .find(|r| r.object_type == t)
            .unwrap_or_else(|| panic!("{t} fehlt: {rows:?}"))
            .clone()
    };
    let wait = || tokio::time::sleep(Duration::from_millis(1_100));

    db.execute_query("CREATE PACKAGE l8ot_pkg AS PROCEDURE p; END;")
        .await
        .unwrap();
    wait().await;
    db.execute_query("CREATE PACKAGE BODY l8ot_pkg AS PROCEDURE p IS BEGIN NULL; END; END;")
        .await
        .unwrap();
    let first = times("L8OT_PKG").await;
    assert_eq!(
        first
            .iter()
            .map(|r| r.object_type.as_str())
            .collect::<Vec<_>>(),
        ["PACKAGE", "PACKAGE BODY"]
    );
    let iso = regex::Regex::new(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$").unwrap();
    for row in &first {
        assert!(
            iso.is_match(&row.created) && iso.is_match(&row.last_ddl),
            "{row:?}"
        );
        assert_eq!(row.status, "VALID");
    }
    let (spec, body) = (pick(&first, "PACKAGE"), pick(&first, "PACKAGE BODY"));
    let now = text(
        &db.execute_query("SELECT TO_CHAR(SYSDATE, 'YYYY-MM-DD\"T\"HH24:MI:SS') AS n FROM dual")
            .await
            .unwrap(),
        "N",
    );
    assert!(spec.created < body.created, "{spec:?} {body:?}");
    assert!(body.last_ddl <= now, "{body:?} {now}");
    assert_eq!(spec.created, spec.last_ddl);

    wait().await;
    db.execute_query(
        "CREATE OR REPLACE PACKAGE BODY l8ot_pkg AS PROCEDURE p IS n NUMBER; BEGIN n := 1; END; END;",
    )
    .await
    .unwrap();
    let replaced = times("L8OT_PKG").await;
    let replaced_body = pick(&replaced, "PACKAGE BODY");
    assert_eq!(pick(&replaced, "PACKAGE").last_ddl, spec.last_ddl);
    assert_eq!(replaced_body.created, body.created);
    assert!(replaced_body.last_ddl > body.last_ddl, "{replaced_body:?}");

    wait().await;
    db.execute_query("ALTER PACKAGE l8ot_pkg COMPILE BODY")
        .await
        .unwrap();
    let compiled = pick(&times("L8OT_PKG").await, "PACKAGE BODY");
    assert_eq!(compiled.created, body.created);
    assert!(compiled.last_ddl > replaced_body.last_ddl, "{compiled:?}");

    db.execute_query("CREATE PROCEDURE \"L8ot_Mixed\" AS BEGIN NULL; END;")
        .await
        .unwrap();
    assert_eq!(times("L8ot_Mixed").await.len(), 1);
    assert!(times("L8OT_MIXED").await.is_empty());
    assert!(times("L8OT_NOPE").await.is_empty());

    let _ = db
        .execute_query("CREATE PROCEDURE l8ot_broken AS n NUMBER; BEGIN SELECT COUNT(*) INTO n FROM l8ot_missing; END;")
        .await;
    assert_eq!(
        pick(&times("L8OT_BROKEN").await, "PROCEDURE").status,
        "INVALID"
    );

    db.execute_query(
        "CREATE TABLE l8ot_part (id NUMBER) PARTITION BY RANGE (id) \
         (PARTITION p1 VALUES LESS THAN (10), PARTITION p2 VALUES LESS THAN (MAXVALUE))",
    )
    .await
    .unwrap();
    let part = times("L8OT_PART").await;
    assert_eq!(part.len(), 1, "{part:?}");
    assert_eq!(part[0].object_type, "TABLE");

    db.execute_query("CREATE TABLE l8ot_base (id NUMBER PRIMARY KEY)")
        .await
        .unwrap();
    db.execute_query("CREATE MATERIALIZED VIEW l8ot_mv AS SELECT id FROM l8ot_base")
        .await
        .unwrap();
    let mv = times("L8OT_MV").await;
    pick(&mv, "MATERIALIZED VIEW");
    pick(&mv, "TABLE");

    db.execute_query("CREATE SEQUENCE l8ot_seq").await.unwrap();
    pick(&times("L8OT_SEQ").await, "SEQUENCE");

    let mut samples = Vec::new();
    for _ in 0..40 {
        let started = Instant::now();
        assert_eq!(times("L8OT_PKG").await.len(), 2);
        samples.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    db.execute_query(drop).await.unwrap();
    let (median, p95) = (
        percentile(&mut samples.clone(), 0.5),
        percentile(&mut samples, 0.95),
    );
    println!("performance oracle-object-times: calls=40 median_ms={median:.1} p95_ms={p95:.1}");
    assert!(p95 < 250.0, "{samples:?}");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn live_edits_refuse_rows_replaced_since_loading() {
    let db = adapter("row-identity").unwrap();
    let schema = text(
        &db.execute_query("SELECT USER AS U FROM dual")
            .await
            .unwrap(),
        "U",
    );
    let table = "L8_ROW_IDENTITY";
    let _ = db.execute_query(&format!("DROP TABLE {table} PURGE")).await;
    for sql in [
        format!("CREATE TABLE {table} (ID NUMBER PRIMARY KEY, V VARCHAR2(20))"),
        format!("INSERT INTO {table} VALUES (1, 'a')"),
        format!("INSERT INTO {table} VALUES (2, 'b')"),
    ] {
        db.execute_query(&sql).await.unwrap();
    }
    let page = db
        .fetch_rows(&schema, table, None, 10, 0, Some("ID"), false, false, false)
        .await
        .unwrap();
    let id = |row: &serde_json::Value| row["__ctid__"].as_str().unwrap().to_string();
    let (first, second) = (id(&page.rows[0]), id(&page.rows[1]));
    assert!(first.contains(r#"{"ID":"#), "{first}");
    db.execute_query(&format!("UPDATE {table} SET ID = 99 WHERE ID = 1"))
        .await
        .unwrap();

    let conn = db.open_connection().await.unwrap();
    let mut conn = conn.into_inner().unwrap();
    super::oracle::tx_begin(&mut conn);
    let set = |col: &str, v: &str| {
        std::collections::HashMap::from([(col.to_string(), Some(v.to_string()))])
    };
    let changed = "Zeile wurde seit dem Laden geändert oder gelöscht. Tabelle neu laden.";
    assert_eq!(
        super::oracle::tx_update_row(&conn, &schema, table, &first, &set("V", "x")).unwrap_err(),
        changed
    );
    assert_eq!(
        super::oracle::tx_delete_row(&conn, &schema, table, &first).unwrap_err(),
        changed
    );
    assert!(super::oracle::tx_duplicate_row(&conn, &schema, table, &first).is_err());

    let mut edits = Vec::new();
    let mut current = second.clone();
    for n in 0..20 {
        let started = Instant::now();
        current = super::oracle::tx_update_row(
            &conn,
            &schema,
            table,
            &current,
            &set("V", &n.to_string()),
        )
        .unwrap();
        edits.push(started.elapsed().as_secs_f64());
    }
    assert_eq!(current, second);
    let (median, p95) = (percentile(&mut edits, 0.5), percentile(&mut edits, 0.95));
    eprintln!("tx_update_row mit Schlüsselprüfung: median {median:.4}s p95 {p95:.4}s");
    assert!(p95 < 1.0, "tx_update_row p95 {p95:.3}s");
    let moved =
        super::oracle::tx_update_row(&conn, &schema, table, &second, &set("ID", "3")).unwrap();
    assert!(moved.contains(r#"{"ID":"#) && moved != second, "{moved}");
    assert_eq!(
        super::oracle::tx_delete_row(&conn, &schema, table, &second).unwrap_err(),
        changed
    );

    let request = super::transaction::TransactionTableRead {
        schema: schema.clone(),
        table: table.to_string(),
        filter: None,
        limit: 10,
        offset: 0,
        order_by: Some("ID".into()),
        order_desc: false,
        is_view: false,
        allow_raw: false,
    };
    let mut reads = Vec::new();
    let mut rows = Vec::new();
    for _ in 0..10 {
        let started = Instant::now();
        rows = super::oracle::tx_fetch_rows(&conn, &request).unwrap().rows;
        reads.push(started.elapsed().as_secs_f64());
    }
    let (median, p95) = (percentile(&mut reads, 0.5), percentile(&mut reads, 0.95));
    eprintln!("tx_fetch_rows: median {median:.4}s p95 {p95:.4}s");
    assert!(p95 < 2.0, "tx_fetch_rows p95 {p95:.3}s");
    assert_eq!(id(&rows[0]), moved);
    super::oracle::tx_delete_row(&conn, &schema, table, &moved).unwrap();
    assert_eq!(
        super::oracle::tx_fetch_rows(&conn, &request)
            .unwrap()
            .rows
            .len(),
        1
    );
    conn.rollback().unwrap();
    drop(conn);
    db.execute_query(&format!("DROP TABLE {table} PURGE"))
        .await
        .unwrap();
}

#[tokio::test]
#[ignore]
async fn live_object_search_reads_source_views_and_columns() {
    let Some(db) = adapter("live-search") else {
        return;
    };
    let schema = db
        .execute_query("SELECT USER AS u FROM dual")
        .await
        .unwrap();
    let schema = text(&schema, "U");
    let long_view = format!(
        "CREATE OR REPLACE VIEW FIXS_WIDE AS SELECT {} dummy /* fixs_marke */ FROM dual",
        (1..400).fold(String::new(), |sql, n| sql + &format!("dummy AS c_{n},\n"))
    );
    for sql in [
        "CREATE TABLE FIXS_ORDERS (order_id NUMBER(10), fixs_status VARCHAR2(20))",
        "CREATE OR REPLACE PACKAGE FIXS_API IS\n  PROCEDURE a;\nEND;",
        "CREATE OR REPLACE PACKAGE BODY FIXS_API IS\n  PROCEDURE a IS\n    n NUMBER;\n  BEGIN\n    SELECT COUNT(*) INTO n FROM fixs_orders; -- FIXS_MARKE\n    DELETE FROM fixs_orders; -- fixs_marke\n  END;\nEND;",
        "CREATE OR REPLACE TRIGGER FIXS_TRG BEFORE INSERT ON FIXS_ORDERS FOR EACH ROW\nBEGIN\n  :NEW.fixs_status := 'fixs_marke';\nEND;",
        "CREATE OR REPLACE VIEW FIXS_SHORT AS SELECT order_id\n  /* fixs_marke */ FROM FIXS_ORDERS",
        long_view.as_str(),
        "BEGIN DBMS_DDL.CREATE_WRAPPED('CREATE OR REPLACE PROCEDURE FIXS_SECRET IS BEGIN NULL; END;'); END;",
    ] {
        db.execute_query(sql).await.unwrap();
    }
    let found = db
        .search_source(Some(&schema), "fixs_marke", 500)
        .await
        .unwrap();
    let stopped = db
        .search_source(Some(&schema), "fixs_marke", 1)
        .await
        .unwrap();
    let wildcard = db
        .search_source(Some(&schema), "fixs%marke", 500)
        .await
        .unwrap();
    let columns = db
        .search_columns(Some(&schema), "Fixs_Status", 500)
        .await
        .unwrap();
    let mut samples = Vec::new();
    for _ in 0..10 {
        let started = Instant::now();
        db.search_source(None, "fixs_marke", 500).await.unwrap();
        samples.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    let job = "live-search-job";
    let canceller = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(30)).await;
        execution::cancel(job)
    });
    let started = Instant::now();
    let cancelled = execution::run(
        options(Some(job), 5),
        true,
        db.search_source(None, "e", 1_000_000),
    )
    .await;
    let cancel_after = started.elapsed();
    let accepted = canceller.await.unwrap();
    for sql in [
        "DROP PROCEDURE FIXS_SECRET",
        "DROP VIEW FIXS_WIDE",
        "DROP VIEW FIXS_SHORT",
        "DROP PACKAGE FIXS_API",
        "DROP TABLE FIXS_ORDERS PURGE",
    ] {
        db.execute_query(sql).await.unwrap();
    }
    let hits: Vec<(&str, &str, Vec<i32>)> = found
        .matches
        .iter()
        .map(|entry| {
            (
                entry.name.as_str(),
                entry.object_type.as_str(),
                entry.lines.iter().map(|hit| hit.line).collect(),
            )
        })
        .collect();
    assert_eq!(
        hits,
        [
            ("FIXS_API", "package_body", vec![5, 6]),
            ("FIXS_SHORT", "view", vec![2]),
            ("FIXS_TRG", "trigger", vec![3]),
            ("FIXS_WIDE", "view", vec![400]),
        ]
    );
    assert_eq!(found.matches[2].table.as_deref(), Some("FIXS_ORDERS"));
    assert!(found.unreadable >= 1);
    assert!(!found.limited);
    assert!(stopped.limited);
    assert!(wildcard.matches.is_empty());
    assert_eq!(columns.len(), 1, "{columns:?}");
    assert_eq!(columns[0].data_type, "VARCHAR2(20)");
    assert_eq!(columns[0].object_type, "BASE TABLE");
    assert_eq!(accepted, Ok(true));
    assert_eq!(
        cancelled.map(|_| ()).unwrap_err(),
        "Abfrage vom Benutzer abgebrochen."
    );
    assert!(cancel_after < Duration::from_secs(3), "{cancel_after:?}");
    let median = percentile(&mut samples, 0.5);
    let p95 = percentile(&mut samples, 0.95);
    eprintln!(
        "object search, all schemas: median {median:.0} ms, p95 {p95:.0} ms; cancel after {cancel_after:?}"
    );
    assert!(p95 < 6000.0, "{samples:?}");
}
