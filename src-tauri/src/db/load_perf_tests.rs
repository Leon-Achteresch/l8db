use std::future::Future;
use std::time::{Duration, Instant};

use super::execution::{self, ExecutionOptions};
use super::pool::create_pool_state;
use super::{create_adapter_from_string, DatabaseAdapter, DatabaseKind};

fn perf_url() -> String {
    std::env::var("L8DB_PERF_PG_URL")
        .unwrap_or_else(|_| "postgresql://leon@127.0.0.1:5432/l8db_perf".to_string())
}

async fn report<F, Fut, T>(name: &str, mut run: F)
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<T, String>>,
{
    const RUNS: usize = 21;
    if let Err(error) = run().await {
        assert!(
            std::env::var_os("L8DB_PERF_KIND").is_some(),
            "warmup failed: {error}"
        );
        println!("{name:<44} skipped: {}", error.lines().next().unwrap_or(""));
        return;
    }
    let mut samples = Vec::with_capacity(RUNS);
    for _ in 0..RUNS {
        let start = Instant::now();
        run().await.expect("query failed");
        samples.push(start.elapsed());
    }
    samples.sort();
    println!(
        "{name:<44} median {:>8.2} ms, p95 {:>8.2} ms ({RUNS} runs)",
        samples[RUNS / 2].as_secs_f64() * 1000.0,
        samples[(RUNS * 95).div_ceil(100) - 1].as_secs_f64() * 1000.0,
    );
}

struct Fixture {
    kind: DatabaseKind,
    url: String,
    schema: String,
    big: String,
    small: String,
    id: String,
    name: String,
    filter: String,
}

fn fixture() -> Fixture {
    let text = |key: &str, fallback: &str| std::env::var(key).unwrap_or_else(|_| fallback.into());
    let kind = serde_json::from_value(serde_json::Value::String(text(
        "L8DB_PERF_KIND",
        "postgres",
    )))
    .expect("L8DB_PERF_KIND");
    Fixture {
        kind,
        url: std::env::var("L8DB_PERF_URL").unwrap_or_else(|_| perf_url()),
        schema: text("L8DB_PERF_SCHEMA", "public"),
        big: text("L8DB_PERF_BIG", "big"),
        small: text("L8DB_PERF_SMALL", "t_1"),
        id: text("L8DB_PERF_ID", "id"),
        name: text("L8DB_PERF_NAME", "name"),
        filter: text("L8DB_PERF_FILTER", "amount > 500"),
    }
}

async fn table_open(
    adapter: &dyn DatabaseAdapter,
    schema: &str,
    table: &str,
) -> Result<(), String> {
    let (rows, count, columns, keys, views) = tokio::join!(
        adapter.fetch_rows(schema, table, None, 100, 0, None, false, false, false),
        adapter.count_rows_capped(schema, table, None, true, 100_000),
        adapter.list_table_columns_detailed(schema, table),
        adapter.list_foreign_keys(schema, table),
        adapter.list_views(Some(schema)),
    );
    rows?;
    count?;
    columns?;
    keys?;
    views?;
    Ok(())
}

#[tokio::test]
#[ignore]
async fn perf_table_loading() {
    let fixture = fixture();
    let (schema, big, small) = (
        fixture.schema.as_str(),
        fixture.big.as_str(),
        fixture.small.as_str(),
    );
    let (id, name, filter) = (
        fixture.id.as_str(),
        fixture.name.as_str(),
        fixture.filter.as_str(),
    );
    println!("perf_table_loading {:?} {schema}.{big}", fixture.kind);
    let adapter = create_adapter_from_string(fixture.kind, &fixture.url, None, create_pool_state())
        .expect("adapter");
    let adapter = adapter.as_ref();
    if let Ok(setup) = std::env::var("L8DB_PERF_SETUP") {
        for statement in setup.split(';').filter(|s| !s.trim().is_empty()) {
            adapter.execute_query(statement).await.expect(statement);
        }
    }
    let options = ExecutionOptions {
        query_timeout: Some(300),
        ..Default::default()
    };
    execution::run(Some(options), true, async {
        adapter.list_schemas().await?;
        report("open big (parallel like frontend)", || {
            table_open(adapter, schema, big)
        })
        .await;
        report("open small (parallel like frontend)", || {
            table_open(adapter, schema, small)
        })
        .await;
        report("rows big page 1 unsorted", || {
            adapter.fetch_rows(schema, big, None, 100, 0, None, false, false, false)
        })
        .await;
        report("rows big page 1 sorted by id (indexed)", || {
            adapter.fetch_rows(schema, big, None, 100, 0, Some(id), false, false, false)
        })
        .await;
        report("rows big page 1 sorted by name", || {
            adapter.fetch_rows(schema, big, None, 100, 0, Some(name), false, false, false)
        })
        .await;
        report("rows big offset 1M unsorted", || {
            adapter.fetch_rows(schema, big, None, 100, 1_000_000, None, false, false, false)
        })
        .await;
        report("rows big offset 1M sorted by name", || {
            adapter.fetch_rows(
                schema,
                big,
                None,
                100,
                1_000_000,
                Some(name),
                false,
                false,
                false,
            )
        })
        .await;
        report("rows small page 1 unsorted", || {
            adapter.fetch_rows(schema, small, None, 100, 0, None, false, false, false)
        })
        .await;
        report("count big exact", || {
            adapter.count_rows(schema, big, None, false)
        })
        .await;
        report("count big filtered exact", || {
            adapter.count_rows(schema, big, Some(filter), false)
        })
        .await;
        report("count big capped 100k", || {
            adapter.count_rows_capped(schema, big, None, false, 100_000)
        })
        .await;
        report("count big filtered capped 100k", || {
            adapter.count_rows_capped(schema, big, Some(filter), false, 100_000)
        })
        .await;
        let capped = adapter
            .count_rows_capped(schema, big, None, false, 100_000)
            .await?;
        let all = adapter.count_rows(schema, big, None, false).await?;
        println!("capped count big: {capped:?}, exact {all}");
        assert!(
            capped.exact && capped.count == all || !capped.exact && capped.count == 100_001,
            "{capped:?}"
        );
        let small_count = adapter
            .count_rows_capped(schema, small, None, false, 100_000)
            .await?;
        assert!(small_count.exact, "{small_count:?}");
        assert_eq!(
            small_count.count,
            adapter.count_rows(schema, small, None, false).await?
        );
        let filtered = adapter
            .count_rows_capped(schema, big, Some(filter), false, 100_000)
            .await?;
        assert_eq!(filtered.estimate, None, "{filtered:?}");
        if matches!(
            fixture.kind,
            DatabaseKind::Postgres
                | DatabaseKind::Mysql
                | DatabaseKind::Mssql
                | DatabaseKind::Oracle
        ) {
            let pool = create_pool_state();
            let transactions = super::transaction::create_transaction_state();
            let tx = transactions
                .begin(fixture.kind, &fixture.url, None, &pool)
                .await?;
            let in_transaction = transactions
                .count_rows_capped(&tx, schema, big, None, false, 100_000)
                .await?;
            transactions.rollback(&tx).await?;
            assert_eq!(in_transaction, capped);
        }
        if let Ok(outgoing) = adapter.list_foreign_keys(schema, big).await {
            let incoming = adapter.list_foreign_keys(schema, small).await?;
            let link = |keys: &[super::ForeignKeyInfo]| {
                keys.iter()
                    .filter(|key| {
                        key.from_table.eq_ignore_ascii_case(big)
                            && key.to_table.eq_ignore_ascii_case(small)
                            && key.from_column.eq_ignore_ascii_case("t1_id")
                            && key.to_column.eq_ignore_ascii_case(id)
                    })
                    .count()
            };
            assert_eq!(link(&outgoing), 1, "{outgoing:?}");
            assert!(link(&incoming) <= 1, "{incoming:?}");
            if matches!(fixture.kind, DatabaseKind::Postgres | DatabaseKind::Oracle) {
                assert_eq!(link(&incoming), 1, "{incoming:?}");
            }
        }
        report("columns detailed big", || {
            adapter.list_table_columns_detailed(schema, big)
        })
        .await;
        report("foreign keys big", || {
            adapter.list_foreign_keys(schema, big)
        })
        .await;
        report("list tables", || adapter.list_tables(Some(schema))).await;
        report("list views", || adapter.list_views(Some(schema))).await;
        Ok::<_, String>(())
    })
    .await
    .expect("perf run");
}

#[tokio::test]
#[ignore]
async fn perf_catalog_loading() {
    let fixture = fixture();
    let (schema, table) = (fixture.schema.as_str(), fixture.small.as_str());
    println!("perf_catalog_loading {:?} {schema}.{table}", fixture.kind);
    let adapter = create_adapter_from_string(fixture.kind, &fixture.url, None, create_pool_state())
        .expect("adapter");
    let adapter = adapter.as_ref();
    let options = ExecutionOptions {
        query_timeout: Some(300),
        ..Default::default()
    };
    execution::run(Some(options), true, async {
        adapter.list_schemas().await?;
        report("list tables", || adapter.list_tables(Some(schema))).await;
        report("list views", || adapter.list_views(Some(schema))).await;
        report("list materialized views", || {
            adapter.list_materialized_views(Some(schema))
        })
        .await;
        report("list functions", || adapter.list_functions(Some(schema))).await;
        report("list procedures", || adapter.list_procedures(Some(schema))).await;
        report("list sequences", || adapter.list_sequences(Some(schema))).await;
        report("list synonyms", || adapter.list_synonyms(Some(schema))).await;
        report("list invalid objects", || {
            adapter.list_invalid_objects(Some(schema))
        })
        .await;
        report("list columns of schema", || {
            adapter.list_columns(Some(schema), None, None)
        })
        .await;
        report("list columns of table", || {
            adapter.list_columns(Some(schema), Some(table), None)
        })
        .await;
        report("table columns detailed", || {
            adapter.list_table_columns_detailed(schema, table)
        })
        .await;
        report("table column metadata", || {
            adapter.list_table_column_metadata(schema, table)
        })
        .await;
        report("table indexes", || adapter.list_indexes(schema, table)).await;
        report("table index metadata", || {
            adapter.list_index_metadata(schema, table)
        })
        .await;
        report("table constraints", || {
            adapter.list_constraints(schema, table)
        })
        .await;
        report("table triggers", || adapter.list_triggers(schema, table)).await;
        report("table foreign keys", || {
            adapter.list_foreign_keys(schema, table)
        })
        .await;
        report("table partitions", || {
            adapter.get_partition_info(schema, table)
        })
        .await;
        report("table ddl", || adapter.get_table_ddl(schema, table)).await;
        report("table grants", || adapter.list_object_grants(schema, table)).await;
        report("table used by", || adapter.list_used_by(schema, table)).await;
        report("database overview", || adapter.get_database_overview()).await;
        report("sessions", || adapter.list_sessions()).await;
        report("locks", || adapter.list_locks()).await;
        report("roles", || adapter.list_roles()).await;
        report("live metrics", || adapter.live_metrics(false)).await;
        report("live metrics with details", || adapter.live_metrics(true)).await;
        report("catalog fingerprint", || adapter.catalog_fingerprint()).await;
        let schemas = [schema.to_string()];
        report("catalog columns of schema", || {
            adapter.list_catalog_columns(&schemas)
        })
        .await;
        report("search columns", || {
            adapter.search_columns(Some(schema), "amount", 200)
        })
        .await;
        report("search source", || {
            adapter.search_source(Some(schema), "amount", 200)
        })
        .await;
        report("er schema", || adapter.get_er_schema(Some(schema))).await;
        Ok::<_, String>(())
    })
    .await
    .expect("perf run");
}

#[tokio::test]
#[ignore]
async fn perf_large_result() {
    let fixture = fixture();
    let target = std::env::var("L8DB_PERF_TARGET")
        .unwrap_or_else(|_| format!("{}.{}", fixture.schema, fixture.big));
    let sql = match fixture.kind {
        DatabaseKind::Mssql => format!("SELECT TOP 100000 * FROM {target}"),
        DatabaseKind::Oracle => format!("SELECT * FROM {target} WHERE ROWNUM <= 100000"),
        _ => format!("SELECT * FROM {target} LIMIT 100000"),
    };
    println!("perf_large_result {:?} {sql}", fixture.kind);
    let adapter = create_adapter_from_string(fixture.kind, &fixture.url, None, create_pool_state())
        .expect("adapter");
    let adapter = adapter.as_ref();
    let options = ExecutionOptions {
        query_timeout: Some(300),
        max_rows: Some(100_000),
        ..Default::default()
    };
    execution::run(Some(options), true, async {
        let result = adapter.execute_query(&sql).await?;
        assert_eq!(result.rows.len(), 100_000);
        let json = serde_json::to_string(&result).map_err(|error| error.to_string())?;
        println!(
            "result: {} rows, {} columns, {:.1} MB JSON",
            result.rows.len(),
            result.columns.len(),
            json.len() as f64 / 1_048_576.0
        );
        report("query 100k rows", || adapter.execute_query(&sql)).await;
        report("serialize 100k rows", || async {
            serde_json::to_string(&result)
                .map(|json| json.len())
                .map_err(|error| error.to_string())
        })
        .await;
        Ok::<_, String>(())
    })
    .await
    .expect("perf run");
}

fn guard_url() -> String {
    std::env::var("L8DB_GUARD_PG_URL")
        .unwrap_or_else(|_| "postgresql://leon@127.0.0.1:5432/l8db_small".to_string())
}

async fn probe_count(probe: &tokio_postgres::Client, sql: &str) -> i64 {
    probe.query_one(sql, &[]).await.expect("probe").get(0)
}

#[tokio::test]
#[ignore]
async fn database_load_guards() {
    let url = guard_url();
    let pool = create_pool_state();
    let adapter = create_adapter_from_string(DatabaseKind::Postgres, &url, None, pool.clone())
        .expect("adapter");
    let (probe, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .expect("probe connection");
    tokio::spawn(connection);
    let table = format!("l8db_guard_{}", std::process::id());
    let target = format!("public.{table}");
    probe
        .batch_execute(&format!(
            "DROP TABLE IF EXISTS {target}; CREATE TABLE {target} (id int)"
        ))
        .await
        .expect("create table");
    let short = || {
        Some(ExecutionOptions {
            query_timeout: Some(5),
            ..Default::default()
        })
    };

    adapter.list_schemas().await.expect("schemas");
    assert!(
        probe_count(
            &probe,
            "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'l8db'"
        )
        .await
            > 0
    );
    let started = Instant::now();
    let error = execution::run(short(), true, adapter.execute_query("SELECT pg_sleep(60)"))
        .await
        .expect_err("timeout");
    assert!(error.contains("Query-Timeout"), "{error}");
    assert!(started.elapsed() < Duration::from_secs(15));
    assert_eq!(
        probe_count(&probe, "SELECT count(*) FROM pg_stat_activity WHERE state = 'active' AND query = 'SELECT pg_sleep(60)'").await,
        0
    );

    let (holder, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .expect("lock holder");
    tokio::spawn(connection);
    holder
        .batch_execute(&format!("BEGIN; LOCK TABLE {target} IN ACCESS SHARE MODE"))
        .await
        .expect("hold lock");
    let started = Instant::now();
    let error = execution::run(
        Some(ExecutionOptions {
            query_timeout: Some(60),
            ..Default::default()
        }),
        true,
        adapter.add_column(
            "public",
            &table,
            &super::AddColumnRequest {
                name: "blocked".into(),
                data_type: "int".into(),
                is_nullable: true,
                default_value: None,
            },
        ),
    )
    .await
    .expect_err("lock timeout");
    assert!(error.contains("55P03"), "{error}");
    assert!(started.elapsed() < Duration::from_secs(10));
    holder
        .batch_execute("ROLLBACK")
        .await
        .expect("release lock");

    adapter
        .validate_sql(&format!("INSERT INTO {target} VALUES (1)"))
        .await
        .expect("validate");
    assert!(adapter
        .validate_sql(&format!("INSERT INTO {target} VALUES (2); COMMIT"))
        .await
        .is_err());
    adapter
        .explain_query(&format!("INSERT INTO {target} VALUES (3)"), true)
        .await
        .expect("explain analyze");
    assert_eq!(
        probe_count(&probe, &format!("SELECT count(*) FROM {target}")).await,
        0
    );
    assert_eq!(
        probe_count(&probe, "SELECT count(*) FROM pg_stat_activity WHERE application_name = 'l8db' AND state LIKE 'idle in transaction%'").await,
        0
    );

    probe
        .batch_execute(&format!(
            "INSERT INTO {target} SELECT g FROM generate_series(1, 50) g; ANALYZE {target}"
        ))
        .await
        .expect("seed");
    let capped = adapter
        .count_rows_capped("public", &table, None, false, 10)
        .await
        .expect("capped");
    assert_eq!(
        (capped.count, capped.exact, capped.estimate),
        (11, false, Some(50))
    );
    assert_eq!(
        adapter
            .count_rows_capped("public", &table, Some("id <= 5"), false, 10)
            .await
            .expect("filtered exact"),
        super::RowCount::exact(5)
    );
    let filtered = adapter
        .count_rows_capped("public", &table, Some("id > 5"), false, 10)
        .await
        .expect("filtered capped");
    assert_eq!(
        (filtered.count, filtered.exact, filtered.estimate),
        (11, false, None)
    );

    let transactions = super::transaction::create_transaction_state();
    let tx = transactions
        .begin(DatabaseKind::Postgres, &url, None, &pool)
        .await
        .expect("begin");
    let setting = transactions
        .execute(&tx, "SHOW idle_in_transaction_session_timeout")
        .await
        .expect("show");
    assert!(
        setting.rows[0].to_string().contains("30min"),
        "{:?}",
        setting.rows
    );
    let pid = transactions
        .execute(&tx, "SELECT pg_backend_pid()::text AS pid")
        .await
        .expect("pid");
    let pid = pid.rows[0]["pid"].as_str().expect("pid text").to_string();
    probe
        .batch_execute(&format!("SELECT pg_terminate_backend({pid})"))
        .await
        .expect("terminate");
    tokio::time::sleep(Duration::from_millis(300)).await;
    let error = transactions
        .commit(&tx)
        .await
        .expect_err("commit after kill");
    assert!(error.contains("Sitzung beendet"), "{error}");
    transactions.rollback(&tx).await.expect("rollback clears");

    probe
        .batch_execute(&format!("DROP TABLE {target}"))
        .await
        .expect("drop table");
}

async fn deep_forward_pages(
    kind: DatabaseKind,
    url_env: &str,
    schema: &str,
    table: &str,
    id: &str,
    name: &str,
) {
    let url = std::env::var(url_env).expect("set fixture URL");
    let adapter = create_adapter_from_string(kind, &url, None, create_pool_state()).unwrap();
    let make_request = |order: &str, offset| super::transaction::TransactionTableRead {
        schema: schema.into(),
        table: table.into(),
        filter: None,
        limit: 100,
        offset,
        order_by: Some(order.into()),
        order_desc: false,
        is_view: false,
        allow_raw: false,
    };
    for (col, desc) in [(name, false), (id, false), (id, true), (name, true)] {
        let mut request = make_request(col, 1_000_000);
        request.order_desc = desc;
        let before = adapter
            .fetch_rows(
                schema,
                table,
                None,
                100,
                request.offset - 100,
                Some(col),
                desc,
                false,
                false,
            )
            .await
            .unwrap();
        let last = before.rows.last().unwrap();
        let anchor = super::PageBoundary {
            key: id.into(),
            value: last[id].as_i64().unwrap(),
            sort_text: (col != id).then(|| last[col].as_str().unwrap().into()),
        };
        let expected = adapter
            .fetch_rows(
                schema,
                table,
                None,
                100,
                request.offset,
                Some(col),
                desc,
                false,
                false,
            )
            .await
            .unwrap();
        assert_eq!(expected.rows.len(), 100);
        assert!(expected.rows.iter().all(|row| row["__ctid__"].is_string()));
        let mut jumps = Vec::new();
        let mut forward = Vec::new();
        for n in 0..22 {
            for pass in 0..2 {
                let seek = (pass + n) % 2 == 0;
                let start = Instant::now();
                let page = if seek {
                    adapter.fetch_rows_after(&request, &anchor).await
                } else {
                    adapter
                        .fetch_rows(
                            schema,
                            table,
                            None,
                            100,
                            request.offset,
                            Some(col),
                            desc,
                            false,
                            false,
                        )
                        .await
                }
                .unwrap();
                let elapsed = start.elapsed();
                assert_eq!(page.rows, expected.rows);
                assert_eq!(page.columns, expected.columns);
                if n > 0 {
                    if seek {
                        forward.push(elapsed);
                    } else {
                        jumps.push(elapsed);
                    }
                }
            }
        }
        for (mode, mut samples, budget) in [("jump", jumps, 300), ("forward", forward, 20)] {
            samples.sort();
            println!(
                "{kind:?} {mode} {col} desc={desc} median {:?} p95 {:?}",
                samples[10], samples[19]
            );
            assert!(
                samples[19] < Duration::from_millis(budget),
                "{kind:?} {mode} {col}: {samples:?}"
            );
        }
        let invalid = super::PageBoundary {
            key: "missing".into(),
            value: -1,
            sort_text: None,
        };
        let fallback = adapter.fetch_rows_after(&request, &invalid).await.unwrap();
        assert_eq!(fallback.rows, expected.rows);
    }
}

#[tokio::test]
#[ignore = "requires indexed two-million-row BIG fixture"]
async fn deep_forward_postgres() {
    deep_forward_pages(
        DatabaseKind::Postgres,
        "L8DB_PERF_PG_URL",
        "public",
        "big",
        "id",
        "name",
    )
    .await;
}

#[tokio::test]
#[ignore = "requires indexed two-million-row BIG fixture and Oracle Instant Client"]
async fn deep_forward_oracle() {
    deep_forward_pages(
        DatabaseKind::Oracle,
        "L8DB_PERF_ORACLE_URL",
        "L8DB",
        "BIG",
        "ID",
        "NAME",
    )
    .await;
}

#[tokio::test]
#[ignore]
async fn oracle_round_trips_stay_bounded() {
    let fixture = fixture();
    let adapter = create_adapter_from_string(fixture.kind, &fixture.url, None, create_pool_state())
        .expect("adapter");
    let adapter = adapter.as_ref();
    let (schema, big, small) = (
        fixture.schema.as_str(),
        fixture.big.as_str(),
        fixture.small.as_str(),
    );
    let stat = || async {
        let result = adapter
            .execute_query("SELECT SUM(s.value) AS V FROM v$sesstat s JOIN v$statname n ON n.statistic# = s.statistic# JOIN v$session x ON x.sid = s.sid WHERE n.name = 'SQL*Net roundtrips to/from client' AND x.username = USER")
            .await
            .expect("stat");
        let value = result.rows[0]
            .as_object()
            .unwrap()
            .values()
            .next()
            .unwrap()
            .clone();
        value
            .as_i64()
            .or_else(|| value.as_str()?.parse().ok())
            .unwrap()
    };
    adapter.list_schemas().await.unwrap();
    adapter
        .fetch_rows(schema, big, None, 100, 0, None, false, false, false)
        .await
        .unwrap();
    adapter.list_tables(Some(schema)).await.unwrap();
    adapter.list_foreign_keys(schema, small).await.unwrap();
    adapter
        .count_rows(schema, small, None, false)
        .await
        .unwrap();
    let a = stat().await;
    let b = stat().await;
    let base = b - a;
    macro_rules! trips {
        ($name:expr, $call:expr) => {{
            let before = stat().await;
            $call.await.unwrap();
            let after = stat().await;
            let trips = after - before - base;
            println!("roundtrips {:<28} {}", $name, trips);
            trips
        }};
    }
    println!("stat query itself: {base}");
    let page = trips!(
        "rows page 100",
        adapter.fetch_rows(schema, big, None, 100, 0, None, false, false, false)
    );
    let wide = trips!(
        "rows page 500",
        adapter.fetch_rows(schema, big, None, 500, 0, None, false, false, false)
    );
    let count = trips!("count", adapter.count_rows(schema, small, None, false));
    let tables = trips!("list tables", adapter.list_tables(Some(schema)));
    let keys = trips!("foreign keys", adapter.list_foreign_keys(schema, small));
    let columns = trips!(
        "columns detailed",
        adapter.list_table_columns_detailed(schema, small)
    );
    let single = trips!("query 1 row", adapter.execute_query("SELECT 1 FROM DUAL"));
    let many = trips!(
        "query 5000 rows",
        adapter.execute_query(&format!(
            "SELECT {} FROM {schema}.{big} WHERE ROWNUM <= 5000",
            fixture.id
        ))
    );
    assert!(page <= 1 && wide <= 1, "page {page}, wide {wide}");
    let scratch = "L8DB_PAGE_CACHE";
    let _ = adapter
        .execute_query(&format!("DROP TABLE {schema}.{scratch} PURGE"))
        .await;
    adapter
        .execute_query(&format!(
            "CREATE TABLE {schema}.{scratch} (ID NUMBER PRIMARY KEY, A NUMBER)"
        ))
        .await
        .unwrap();
    adapter
        .execute_query(&format!("INSERT INTO {schema}.{scratch} VALUES (1, 2)"))
        .await
        .unwrap();
    let columns_of = || async {
        adapter
            .fetch_rows(schema, scratch, None, 100, 0, None, false, false, false)
            .await
            .unwrap()
            .columns
    };
    assert_eq!(columns_of().await, ["ID", "A"]);
    adapter
        .execute_query(&format!("ALTER TABLE {schema}.{scratch} ADD (B NUMBER)"))
        .await
        .unwrap();
    assert_eq!(columns_of().await, ["ID", "A", "B"]);
    adapter
        .execute_query(&format!("ALTER TABLE {schema}.{scratch} DROP COLUMN A"))
        .await
        .unwrap();
    assert_eq!(columns_of().await, ["ID", "B"]);
    adapter
        .execute_query(&format!(
            "ALTER TABLE {schema}.{scratch} RENAME COLUMN B TO C"
        ))
        .await
        .unwrap();
    let sorted = adapter
        .fetch_rows(
            schema,
            scratch,
            None,
            100,
            0,
            Some("C"),
            false,
            false,
            false,
        )
        .await
        .unwrap();
    assert_eq!(sorted.columns, ["ID", "C"]);
    assert_eq!(sorted.rows.len(), 1);
    assert_eq!(columns_of().await, ["ID", "C"]);
    adapter
        .execute_query(&format!("DROP TABLE {schema}.{scratch} PURGE"))
        .await
        .unwrap();
    assert!(
        count <= 1 && keys <= 1 && single <= 1,
        "{count} {keys} {single}"
    );
    assert!(columns <= 2 && many <= 11, "{columns} {many}");
    assert!(tables <= 8, "{tables}");
}

#[tokio::test]
#[ignore]
async fn perf_er_schema() {
    let fixture = fixture();
    let schema = fixture.schema.as_str();
    let adapter = create_adapter_from_string(fixture.kind, &fixture.url, None, create_pool_state())
        .expect("adapter");
    let adapter = adapter.as_ref();
    let start = std::time::Instant::now();
    let diagram = adapter.get_er_schema(Some(schema)).await.unwrap();
    let elapsed = start.elapsed();
    let listed = adapter.list_tables(Some(schema)).await.unwrap();
    println!(
        "er schema: {} tables, {} foreign key columns in {elapsed:?}",
        diagram.tables.len(),
        diagram.foreign_keys.len()
    );
    assert_eq!(
        diagram
            .tables
            .iter()
            .map(|table| table.name.as_str())
            .collect::<Vec<_>>(),
        listed
            .iter()
            .map(|table| table.name.as_str())
            .collect::<Vec<_>>()
    );
    for table in diagram.tables.iter().step_by(diagram.tables.len() / 8 + 1) {
        let detailed = adapter
            .list_table_columns_detailed(schema, &table.name)
            .await
            .unwrap();
        assert!(
            table
                .columns
                .iter()
                .zip(&detailed)
                .all(|(drawn, column)| column.data_type.starts_with(&drawn.data_type)),
            "{}",
            table.name
        );
        assert_eq!(
            table
                .columns
                .iter()
                .map(|c| (&c.name, c.is_nullable, c.is_primary_key))
                .collect::<Vec<_>>(),
            detailed
                .iter()
                .map(|c| (&c.name, c.is_nullable, c.is_primary_key))
                .collect::<Vec<_>>(),
            "{}",
            table.name
        );
        let outgoing = adapter
            .list_foreign_keys(schema, &table.name)
            .await
            .unwrap()
            .into_iter()
            .filter(|key| {
                key.from_table == table.name && key.from_schema.eq_ignore_ascii_case(schema)
            })
            .map(|key| {
                (
                    key.constraint_name,
                    key.from_column,
                    key.to_table,
                    key.to_column,
                )
            })
            .collect::<Vec<_>>();
        let drawn = diagram
            .foreign_keys
            .iter()
            .filter(|key| {
                key.from_table == table.name && key.from_schema.eq_ignore_ascii_case(schema)
            })
            .map(|key| {
                (
                    key.constraint_name.clone(),
                    key.from_column.clone(),
                    key.to_table.clone(),
                    key.to_column.clone(),
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(drawn, outgoing, "{}", table.name);
    }
    assert!(elapsed < std::time::Duration::from_secs(10), "{elapsed:?}");
}

async fn session_round_trips(adapter: &dyn DatabaseAdapter) -> i64 {
    let result = adapter
        .execute_query("SELECT SUM(s.value) AS V FROM v$sesstat s JOIN v$statname n ON n.statistic# = s.statistic# JOIN v$session x ON x.sid = s.sid WHERE n.name = 'SQL*Net roundtrips to/from client' AND x.username = USER")
        .await
        .expect("stat");
    let value = result.rows[0]
        .as_object()
        .unwrap()
        .values()
        .next()
        .unwrap()
        .clone();
    value
        .as_i64()
        .or_else(|| value.as_str()?.parse().ok())
        .unwrap()
}

#[tokio::test]
#[ignore]
async fn perf_oracle_objects() {
    let fixture = fixture();
    let adapter = create_adapter_from_string(fixture.kind, &fixture.url, None, create_pool_state())
        .expect("adapter");
    let adapter = adapter.as_ref();
    let schema = fixture.schema.as_str();
    let body_oid = format!("{schema}\u{1f}PKG_1\u{1f}PACKAGE BODY");
    let spec_oid = format!("{schema}\u{1f}PKG_1\u{1f}PACKAGE");
    let proc_oid = format!("{schema}\u{1f}SP_1\u{1f}PROCEDURE");
    let bad_oid = format!("{schema}\u{1f}BAD_1\u{1f}PROCEDURE");
    let pkg_oid = format!("{schema}\u{1f}PKG_2\u{1f}PACKAGE");
    let only = std::env::var("L8DB_PERF_ONLY").unwrap_or_default();
    let script = (1..=200)
        .map(|n| format!("SELECT {n} AS N FROM DUAL;"))
        .collect::<Vec<_>>()
        .join("\n");
    let output = "BEGIN FOR i IN 1 .. 2000 LOOP DBMS_OUTPUT.PUT_LINE('line ' || i); END LOOP; END;";
    let short_output = "BEGIN DBMS_OUTPUT.PUT_LINE('a'); DBMS_OUTPUT.PUT_LINE('b'); DBMS_OUTPUT.PUT_LINE('c'); END;";
    adapter.set_server_output(true).await.unwrap();
    let a = session_round_trips(adapter).await;
    let base = session_round_trips(adapter).await - a;
    macro_rules! measure {
        ($name:expr, $call:expr) => {{
            if only.is_empty() || $name.contains(only.as_str()) {
                $call.await.unwrap();
                let before = session_round_trips(adapter).await;
                let size = format!("{:?}", $call.await.unwrap()).len();
                let trips = session_round_trips(adapter).await - before - base;
                println!("roundtrips {:<28} {trips:>5}  ({size} bytes debug)", $name);
                report($name, || $call).await;
                trips
            } else {
                0
            }
        }};
    }
    measure!("list functions", adapter.list_functions(Some(schema)));
    measure!("list procedures", adapter.list_procedures(Some(schema)));
    let members = measure!(
        "package members",
        adapter.list_package_members(Some(schema))
    );
    measure!("list views", adapter.list_views(Some(schema)));
    measure!("list synonyms", adapter.list_synonyms(Some(schema)));
    measure!("list sequences", adapter.list_sequences(Some(schema)));
    let schemas = vec![schema.to_string()];
    let columns = measure!("catalog columns", adapter.list_catalog_columns(&schemas));
    let tables = measure!("list tables", adapter.list_tables(Some(schema)));
    measure!(
        "package body source",
        adapter.get_function_definition(&body_oid)
    );
    measure!(
        "package spec source",
        adapter.get_function_definition(&spec_oid)
    );
    measure!(
        "procedure source",
        adapter.get_function_definition(&proc_oid)
    );
    let ddl = measure!("table ddl", adapter.get_table_ddl(schema, "P_1"));
    let wide = "L8DB_WIDE_DDL";
    let _ = adapter
        .execute_query(&format!("DROP TABLE {schema}.{wide} PURGE"))
        .await;
    let columns_sql = (1..=300)
        .map(|n| format!("COLUMN_WITH_LONG_NAME_{n} VARCHAR2(100)"))
        .collect::<Vec<_>>()
        .join(", ");
    adapter
        .execute_query(&format!(
            "CREATE TABLE {schema}.{wide} (ID NUMBER PRIMARY KEY, {columns_sql})"
        ))
        .await
        .unwrap();
    let wide_ddl = measure!("table ddl wide", adapter.get_table_ddl(schema, wide));
    let metadata_trips = measure!(
        "column metadata wide",
        adapter.list_table_column_metadata(schema, wide)
    );
    let long_default = format!(
        "SUBSTR('{}', 1, 10) || SUBSTR('{}', 1, 10)",
        "ä".repeat(1_500),
        "ö".repeat(1_500)
    );
    adapter
        .execute_query(&format!(
            "ALTER TABLE {schema}.{wide} ADD (LONG_DEFAULT VARCHAR2(20 CHAR) DEFAULT {long_default}, SHORT_DEFAULT VARCHAR2(20) DEFAULT 'Größe')"
        ))
        .await
        .unwrap();
    let metadata = adapter
        .list_table_column_metadata(schema, wide)
        .await
        .unwrap();
    let default_of = |name: &str| {
        metadata
            .iter()
            .find(|c| c.column.name == name)
            .and_then(|c| c.column.column_default.clone())
    };
    assert_eq!(
        default_of("LONG_DEFAULT").as_deref(),
        Some(long_default.as_str())
    );
    assert_eq!(default_of("SHORT_DEFAULT").as_deref(), Some("'Größe'"));
    assert_eq!(default_of("ID"), None);
    let long_default_trips = measure!(
        "column metadata long default",
        adapter.list_table_column_metadata(schema, wide)
    );
    if only.is_empty() {
        assert!(metadata_trips <= 2, "{metadata_trips}");
        assert!(long_default_trips <= 2, "{long_default_trips}");
    }
    adapter
        .execute_query(&format!("DROP TABLE {schema}.{wide} PURGE"))
        .await
        .unwrap();
    let view_trips = measure!(
        "view definition",
        adapter.get_view_definition(schema, "V_1")
    );
    let trigger_trips = measure!("triggers", adapter.list_triggers(schema, "P_1"));
    let long_text = |name: String| async move {
        adapter
            .execute_query(&format!(
                "SELECT text FROM all_views WHERE owner = '{schema}' AND view_name = '{name}'"
            ))
            .await
            .unwrap()
            .rows
            .first()
            .and_then(|r| r["TEXT"].as_str().map(str::to_string))
            .unwrap()
    };
    let text = long_text("V_1".into()).await;
    assert!(adapter
        .get_view_definition(schema, "V_1")
        .await
        .unwrap()
        .contains(&text));
    let long_table = "L8DB_LONG_TEXT";
    let _ = adapter
        .execute_query(&format!("DROP TABLE {schema}.{long_table} PURGE"))
        .await;
    adapter
        .execute_query(&format!(
            "CREATE TABLE {schema}.{long_table} (ID NUMBER, NOTE VARCHAR2(4000))"
        ))
        .await
        .unwrap();
    for (n, size) in [(1, 5_000), (2, 40_000)] {
        let literal = "Größe äöü ÄÖÜ ß € ".repeat(50);
        let select = format!(
            "SELECT {} FROM DUAL",
            (1..)
                .map(|c| format!("'{literal}{c}' AS \"Spalte_ä_{c}\""))
                .scan(0, |len, part| {
                    let keep = *len < size;
                    *len += part.len() + 2;
                    keep.then_some(part)
                })
                .collect::<Vec<_>>()
                .join(", ")
        );
        let name = format!("L8DB_LONG_V{n}");
        adapter
            .execute_query(&format!(
                "CREATE OR REPLACE VIEW {schema}.{name} AS {select}"
            ))
            .await
            .unwrap();
        let definition = adapter.get_view_definition(schema, &name).await.unwrap();
        assert!(definition.contains(&select), "{name}: {}", definition.len());
        assert!(
            definition.contains(&long_text(name.clone()).await),
            "{name}"
        );
        let body = (0..size / 30)
            .map(|line| format!("  v := 'Größe äöü ß € {line:06}';\n"))
            .collect::<String>();
        let trigger = format!("L8DB_LONG_T{n}");
        adapter
            .execute_query(&format!(
                "CREATE OR REPLACE TRIGGER {schema}.{trigger} BEFORE INSERT ON {schema}.{long_table} FOR EACH ROW\nDECLARE\n  v VARCHAR2(100);\nBEGIN\n{body}  :NEW.NOTE := v;\nEND;"
            ))
            .await
            .unwrap();
        let view_long = measure!(
            &format!("view definition {}", select.len()),
            adapter.get_view_definition(schema, &name)
        );
        assert!(view_long <= 3, "{view_long}");
    }
    let umlauts = format!("SELECT '{0}' AS A, '{0}' AS B FROM DUAL", "ä".repeat(1_750));
    adapter
        .execute_query(&format!(
            "CREATE OR REPLACE VIEW {schema}.L8DB_LONG_V3 AS {umlauts}"
        ))
        .await
        .unwrap();
    let definition = adapter
        .get_view_definition(schema, "L8DB_LONG_V3")
        .await
        .unwrap();
    assert!(definition.contains(&umlauts), "{}", definition.len());
    for _ in 0..2 {
        assert!(adapter.get_table_ddl(schema, "L8DB_MISSING").await.is_err());
    }
    assert!(adapter.get_table_ddl(schema, "P_1").await.is_ok());
    let triggers = adapter.list_triggers(schema, long_table).await.unwrap();
    assert_eq!(triggers.len(), 2);
    for (trigger, size) in triggers.iter().zip([5_000, 40_000]) {
        assert!(
            trigger.definition.len() > size,
            "{}",
            trigger.definition.len()
        );
        assert!(trigger.definition.contains("Größe äöü ß € 000000"));
        assert!(trigger
            .definition
            .contains(&format!("Größe äöü ß € {:06}", size / 30 - 1)));
        assert!(trigger.definition.contains(":NEW.NOTE := v;\nEND;"));
    }
    let long_trips = measure!("triggers long", adapter.list_triggers(schema, long_table));
    let values = (0..400)
        .map(|n| format!("'Größe äöü {n:04}'"))
        .collect::<Vec<_>>()
        .join(", ");
    adapter
        .execute_query(&format!(
            "ALTER TABLE {schema}.{long_table} ADD CONSTRAINT L8DB_LONG_CHECK CHECK (NOTE IN ({values}))"
        ))
        .await
        .unwrap();
    let check = adapter
        .list_constraints(schema, long_table)
        .await
        .unwrap()
        .into_iter()
        .find(|c| c.name == "L8DB_LONG_CHECK")
        .unwrap();
    assert_eq!(check.definition, format!("CHECK (NOTE IN ({values}))"));
    let catalog = adapter
        .schema_catalog(schema, &["constraint".to_string()])
        .await
        .unwrap();
    let check_ddl = &catalog
        .iter()
        .find(|o| o.name.contains("L8DB_LONG_CHECK"))
        .unwrap()
        .ddl;
    assert!(
        check_ddl.contains(&format!("CHECK (NOTE IN ({values}))")),
        "{check_ddl}"
    );
    let check_trips = measure!(
        "constraints long check",
        adapter.list_constraints(schema, long_table)
    );
    adapter
        .execute_query(&format!("DROP TABLE {schema}.{long_table} PURGE"))
        .await
        .unwrap();
    for n in [1, 2] {
        adapter
            .execute_query(&format!("DROP VIEW {schema}.L8DB_LONG_V{n}"))
            .await
            .unwrap();
    }
    if only.is_empty() {
        assert!(view_trips <= 1, "{view_trips}");
        assert!(trigger_trips <= 1, "{trigger_trips}");
        assert!(long_trips <= 2, "{long_trips}");
        assert!(check_trips <= 3, "{check_trips}");
    }
    measure!("indexes", adapter.list_indexes(schema, "P_1"));
    let constraint_trips = measure!("constraints", adapter.list_constraints(schema, "C_1"));
    if only.is_empty() {
        assert!(constraint_trips <= 1, "{constraint_trips}");
    }
    measure!("object times", adapter.object_times(schema, "P_1"));
    measure!(
        "invalid objects",
        adapter.list_invalid_objects(Some(schema))
    );
    measure!("compile errors", adapter.list_compile_errors(Some(schema)));
    measure!("debug compiled", adapter.list_debug_compiled(Some(schema)));
    measure!(
        "compile invalid proc",
        adapter.compile_object(&bad_oid, "PROCEDURE")
    );
    measure!(
        "compile valid package",
        adapter.compile_object(&pkg_oid, "PACKAGE")
    );
    measure!("used by package", adapter.list_used_by(schema, "PKG_1"));
    measure!("used by table", adapter.list_used_by(schema, "P_1"));
    measure!(
        "used by hot table",
        adapter.list_used_by(schema, &fixture.small)
    );
    if only.is_empty() || "used by hot table".contains(only.as_str()) {
        let start = Instant::now();
        adapter.list_used_by(schema, &fixture.small).await.unwrap();
        let elapsed = start.elapsed();
        assert!(elapsed < Duration::from_secs(2), "{elapsed:?}");
    }
    measure!("object grants", adapter.list_object_grants(schema, "P_1"));
    measure!(
        "explain",
        adapter.explain_query("SELECT * FROM BIG WHERE ID = 5", false)
    );
    measure!("sessions", adapter.list_sessions());
    measure!("locks", adapter.list_locks());
    measure!("principals", adapter.list_principals());
    measure!("principal detail", adapter.principal_detail("user", schema));
    measure!("principal options", adapter.principal_options());
    measure!("overview", adapter.get_database_overview());
    measure!("script 200 selects", adapter.execute_script(&script));
    let printed = measure!("dbms_output 3 lines", async {
        adapter.execute_query(short_output).await?;
        adapter.take_server_output().await
    });
    measure!("dbms_output 2000 lines", async {
        adapter.execute_query(output).await?;
        adapter.take_server_output().await
    });
    assert!(
        ddl <= 2 && wide_ddl <= 4 && printed <= 3,
        "table ddl {ddl}, wide {wide_ddl}, output {printed}"
    );
    assert!(
        members <= 12 && columns <= 7 && tables <= 3,
        "members {members}, columns {columns}, tables {tables}"
    );
}

async fn redis_calls(probe: &mut redis::aio::MultiplexedConnection) -> Vec<(String, i64)> {
    let text: String = redis::cmd("INFO")
        .arg("commandstats")
        .query_async(probe)
        .await
        .unwrap();
    redis::cmd("CONFIG")
        .arg("RESETSTAT")
        .query_async::<()>(probe)
        .await
        .unwrap();
    text.lines()
        .filter_map(|line| {
            let (name, rest) = line.strip_prefix("cmdstat_")?.split_once(':')?;
            let calls = rest
                .strip_prefix("calls=")?
                .split(',')
                .next()?
                .parse()
                .ok()?;
            Some((name.to_string(), calls))
        })
        .filter(|(name, _)| name != "info" && name != "config|resetstat")
        .collect()
}

#[tokio::test]
#[ignore]
async fn perf_redis_keys() {
    let url = std::env::var("L8DB_PERF_REDIS_URL")
        .unwrap_or_else(|_| "redis://127.0.0.1:15379/0".to_string());
    let adapter = create_adapter_from_string(DatabaseKind::Redis, &url, None, create_pool_state())
        .expect("adapter");
    let adapter = adapter.as_ref();
    let mut probe = redis::Client::open(url.as_str())
        .unwrap()
        .get_multiplexed_async_connection()
        .await
        .unwrap();
    let total: i64 = redis::cmd("DBSIZE").query_async(&mut probe).await.unwrap();
    println!("perf_redis_keys {total} keys");
    let page = |filter: Option<&'static str>, offset: i64| {
        adapter.fetch_rows(
            "keys", "keys", filter, 100, offset, None, false, false, false,
        )
    };
    let count = |filter: &'static str| {
        adapter.count_rows_capped("keys", "keys", Some(filter), false, 100_000)
    };
    let mut budget = Vec::new();
    macro_rules! measure {
        ($name:expr, $limit:expr, $run:expr) => {{
            redis_calls(&mut probe).await;
            let result = format!("{:?}", $run.await.expect($name));
            let calls = redis_calls(&mut probe).await;
            let scans: i64 = calls
                .iter()
                .filter(|(name, _)| name == "scan")
                .map(|(_, n)| n)
                .sum();
            let sum: i64 = calls.iter().map(|(_, n)| n).sum();
            let digest = result
                .bytes()
                .fold(0u64, |h, b| h.wrapping_mul(31).wrapping_add(b as u64));
            println!(
                "{:<44} {scans} scans, {sum} commands, result {digest:x}",
                $name
            );
            report($name, || $run).await;
            budget.push(($name, scans, $limit));
        }};
    }
    measure!("first page", 1, page(None, 0));
    measure!("page 51", 4, page(None, 5_000));
    measure!("prefix first page", 2, page(Some("key LIKE 'hash:%'"), 0));
    measure!(
        "rare pattern first page",
        20,
        page(Some("key LIKE 'stream:%'"), 0)
    );
    measure!("count prefix capped", 60, count("key LIKE 'hash:%'"));
    measure!(
        "count rare pattern capped",
        160,
        count("key LIKE 'stream:%'")
    );
    for (name, query) in [
        ("get hash before HGETALL", "HGETALL big:hash"),
        (
            "get hash after HLEN+HSCAN 1000",
            "HLEN big:hash\nHSCAN big:hash 0 COUNT 1000",
        ),
        ("get list before LRANGE 0 -1", "LRANGE big:list 0 -1"),
        (
            "get list after LLEN+LRANGE 0 999",
            "LLEN big:list\nLRANGE big:list 0 999",
        ),
        ("get set before SMEMBERS", "SMEMBERS big:set"),
        (
            "get set after SCARD+SSCAN 1000",
            "SCARD big:set\nSSCAN big:set 0 COUNT 1000",
        ),
        (
            "get zset before ZRANGE 0 -1",
            "ZRANGE big:zset 0 -1 WITHSCORES",
        ),
        (
            "get zset after ZCARD+ZRANGE 0 999",
            "ZCARD big:zset\nZRANGE big:zset 0 999 WITHSCORES",
        ),
        ("get stream before XRANGE - +", "XRANGE big:stream - +"),
        (
            "get stream after XLEN+XRANGE COUNT 1000",
            "XLEN big:stream\nXRANGE big:stream - + COUNT 1000",
        ),
    ] {
        if let Ok(result) = adapter.execute_query(query).await {
            let bytes = serde_json::to_vec(&result.rows).unwrap().len();
            println!("{name:<44} result {bytes} bytes JSON");
        }
        report(name, || adapter.execute_query(query)).await;
    }
    for (name, sum, limit) in budget {
        assert!(sum <= limit, "{name}: {sum} SCAN calls > {limit}");
    }
}

async fn mongo_aggregates(probe: &mongodb::Client) -> i64 {
    let status = probe
        .database("admin")
        .run_command(mongodb::bson::doc! { "serverStatus": 1 })
        .await
        .unwrap();
    let total = status
        .get_document("metrics")
        .and_then(|m| m.get_document("commands"))
        .and_then(|c| c.get_document("aggregate"))
        .unwrap()
        .get("total")
        .unwrap();
    total.as_i64().or(total.as_i32().map(i64::from)).unwrap()
}

#[tokio::test]
#[ignore]
async fn perf_mongo_many_collections() {
    let url = std::env::var("L8DB_PERF_MONGO_URL")
        .unwrap_or_else(|_| "mongodb://127.0.0.1:15017/l8db_many".to_string());
    let schema = std::env::var("L8DB_PERF_SCHEMA").unwrap_or_else(|_| "l8db_many".to_string());
    let adapter =
        create_adapter_from_string(DatabaseKind::Mongodb, &url, None, create_pool_state())
            .expect("adapter");
    let adapter = adapter.as_ref();
    let probe = mongodb::Client::with_uri_str(&url).await.unwrap();
    let tables = adapter.list_tables(Some(&schema)).await.unwrap().len() as i64;
    let before = mongo_aggregates(&probe).await;
    let columns = adapter
        .list_columns(Some(&schema), None, None)
        .await
        .unwrap();
    let aggregates = mongo_aggregates(&probe).await - before;
    let digest = format!("{columns:?}")
        .bytes()
        .fold(0u64, |h, b| h.wrapping_mul(31).wrapping_add(b as u64));
    println!(
        "perf_mongo_many_collections {tables} collections, {} columns, {aggregates} aggregates, result {digest:x}",
        columns.len()
    );
    report("columns of all collections", || {
        adapter.list_columns(Some(&schema), None, None)
    })
    .await;
    assert!(aggregates <= tables, "{aggregates} aggregates > {tables}");
}
