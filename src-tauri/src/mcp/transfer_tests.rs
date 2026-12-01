use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::config::{McpConfig, McpConnection};
use super::server::{listed_tools, Server};
use crate::db::pool::create_pool_state;
use crate::db::DatabaseKind;

const SEED: &str = "
CREATE TABLE customer (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT);
CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customer(id), total REAL);
CREATE TABLE audit (id INTEGER PRIMARY KEY, note TEXT);
CREATE INDEX orders_customer ON orders (customer_id);
INSERT INTO customer VALUES (1, 'Ada', 'ada@example.com'), (2, 'Bo', NULL);
INSERT INTO orders VALUES (1, 1, 9.5), (2, 1, 20.0), (3, 2, 1.25);
CREATE TRIGGER orders_log AFTER INSERT ON orders BEGIN INSERT INTO audit (note) VALUES ('order ' || new.id); END;
CREATE VIEW order_totals AS SELECT customer_id, SUM(total) AS total FROM orders GROUP BY customer_id;
";

fn connection(name: &str, path: &Path, read_only: bool) -> McpConnection {
    McpConnection {
        id: name.to_lowercase(),
        name: name.into(),
        kind: DatabaseKind::Sqlite,
        connection_string: format!("sqlite:{}", path.display()),
        schemas: vec![],
        ssh: false,
        exposed: true,
        read_only,
        allow_ddl: !read_only,
        allow_scripts: false,
        redact_columns: vec![],
        mask_rules: vec![],
        environment: None,
        allow_production_writes: false,
        database: None,
    }
}

struct Lab {
    _env: std::sync::MutexGuard<'static, ()>,
    dir: tempfile::TempDir,
    runtime: tokio::runtime::Runtime,
    server: Server,
    config: McpConfig,
}

impl Lab {
    fn new(seed: &str) -> Self {
        let env = super::TEST_ENV_LOCK
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let dir = tempfile::tempdir().unwrap();
        std::env::set_var("L8DB_MCP_CONFIG", dir.path().join("mcp.json"));
        let source = dir.path().join("source.db");
        rusqlite::Connection::open(&source)
            .unwrap()
            .execute_batch(seed)
            .unwrap();
        let config = McpConfig {
            enabled: true,
            connections: vec![connection("Quelle", &source, true)],
            ..McpConfig::default()
        };
        let mut lab = Self {
            _env: env,
            dir,
            runtime: tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap(),
            server: Server {
                pool: create_pool_state(),
                columns: Default::default(),
            },
            config,
        };
        lab.target("Ziel");
        lab
    }

    fn target(&mut self, name: &str) -> &mut McpConnection {
        let path = self.dir.path().join(format!("{name}.db"));
        rusqlite::Connection::open(&path)
            .unwrap()
            .execute_batch("PRAGMA user_version = 1;")
            .unwrap();
        self.config.connections.push(connection(name, &path, false));
        self.config.connections.last_mut().unwrap()
    }

    fn call(&mut self, args: Value) -> Result<String, String> {
        let result = self.runtime.block_on(self.server.call_with_config(
            &json!({"name": "transfer", "arguments": args}),
            &self.config,
        ));
        let text = result["content"][0]["text"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        if result["isError"] == true {
            Err(text)
        } else {
            Ok(text)
        }
    }

    fn objects(&self, name: &str) -> Vec<String> {
        let db = rusqlite::Connection::open(self.dir.path().join(format!("{name}.db"))).unwrap();
        let mut statement = db
            .prepare("SELECT type || ' ' || name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY 1")
            .unwrap();
        let rows = statement
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap();
        rows.map(Result::unwrap).collect()
    }

    fn count(&self, name: &str, table: &str) -> i64 {
        rusqlite::Connection::open(self.dir.path().join(format!("{name}.db")))
            .unwrap()
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap()
    }
}

fn whole(target: &str) -> Value {
    json!({"source": "Quelle", "target": target, "schemas": [{"source": "main"}]})
}

fn confirmed(mut args: Value) -> Value {
    args["confirm"] = json!(true);
    args
}

#[test]
fn plan_then_confirm_copies_rows_indexes_triggers_and_views() {
    let mut lab = Lab::new(SEED);
    let plan = lab.call(whole("Ziel")).unwrap();
    assert!(plan.contains("Tabellen (3)"), "{plan}");
    for kind in ["1 index", "1 trigger", "1 view", "3 table"] {
        assert!(plan.contains(kind), "{kind}: {plan}");
    }
    assert!(plan.contains("confirm=true"), "{plan}");
    assert!(lab.objects("Ziel").is_empty());

    let done = lab.call(confirmed(whole("Ziel"))).unwrap();
    assert!(done.starts_with("ok, 3 Tabellen, 5 Zeilen"), "{done}");
    assert_eq!(
        lab.objects("Ziel"),
        [
            "index orders_customer",
            "table audit",
            "table customer",
            "table orders",
            "trigger orders_log",
            "view order_totals"
        ]
    );
    assert_eq!(lab.count("Ziel", "orders"), 3);
    assert_eq!(lab.count("Ziel", "audit"), 0);

    let again = lab.call(confirmed(whole("Ziel"))).unwrap_err();
    assert!(again.contains("existieren bereits"), "{again}");
    assert_eq!(lab.count("Ziel", "orders"), 3);
}

#[test]
fn table_subset_keeps_table_parts_and_named_objects() {
    let mut lab = Lab::new(SEED);
    lab.target("Teil");
    let args = json!({"source": "Quelle", "target": "Teil", "confirm": true, "schemas": [
        {"source": "main", "tables": ["customer", "orders"], "objects": ["order_totals"]}
    ]});
    lab.call(args).unwrap();
    assert_eq!(
        lab.objects("Teil"),
        [
            "index orders_customer",
            "table customer",
            "table orders",
            "trigger orders_log",
            "view order_totals"
        ]
    );
    lab.target("Ohne");
    let args = json!({"source": "Quelle", "target": "Ohne", "confirm": true, "schemas": [
        {"source": "main", "tables": ["customer", "Orders"]}
    ]});
    let done = lab.call(args).unwrap();
    assert!(
        done.contains("nicht gefunden und übersprungen: Orders"),
        "{done}"
    );
    assert_eq!(lab.objects("Ohne"), ["table customer"]);
}

#[test]
fn refuses_what_the_connection_settings_forbid() {
    let mut lab = Lab::new(SEED);
    let read_only = lab
        .call(confirmed(
            json!({"source": "Ziel", "target": "Quelle", "schemas": [{"source": "main"}]}),
        ))
        .unwrap_err();
    assert!(read_only.contains("read-only"), "{read_only}");

    let same = lab
        .call(confirmed(json!({"source": "Ziel", "target": "Ziel", "replace": true, "content": "data", "schemas": [{"source": "main"}]})))
        .unwrap_err();
    assert!(same.contains("dasselbe Schema"), "{same}");

    lab.target("Starr").allow_ddl = false;
    let ddl = lab.call(confirmed(whole("Starr"))).unwrap_err();
    assert!(ddl.contains("DDL"), "{ddl}");

    lab.target("Eng").schemas = vec!["other".into()];
    let schema = lab.call(confirmed(whole("Eng"))).unwrap_err();
    assert!(schema.contains("nicht freigegeben"), "{schema}");

    let production = lab.target("Prod");
    production.environment = Some(super::config::PRODUCTION.into());
    let blocked = lab.call(confirmed(whole("Prod"))).unwrap_err();
    assert!(blocked.contains("Produktion"), "{blocked}");

    lab.config.connections[0].redact_columns = vec!["total".into()];
    let redacted = lab.call(confirmed(whole("Ziel"))).unwrap_err();
    assert!(redacted.contains("main.orders.total"), "{redacted}");
    let mut structure = whole("Ziel");
    structure["content"] = json!("structure");
    assert!(lab.call(structure).is_ok());
    lab.config.connections[1].redact_columns = vec!["TOTAL".into()];
    assert!(lab.call(whole("Ziel")).is_ok());
    for name in ["Ziel", "Starr", "Eng", "Prod"] {
        assert!(lab.objects(name).is_empty(), "{name}");
    }
}

#[test]
fn tool_is_listed_only_with_a_writable_connection() {
    let mut lab = Lab::new(SEED);
    let listed = |config: &McpConfig| {
        listed_tools(config)
            .iter()
            .any(|tool| tool["name"] == "transfer")
    };
    assert!(listed(&lab.config));
    lab.config.connections[1].read_only = true;
    assert!(!listed(&lab.config));
}

#[test]
fn plans_a_large_schema_within_budget() {
    const TABLES: usize = 1500;
    const VIEWS: usize = 200;
    let mut seed = String::new();
    for i in 0..TABLES {
        seed.push_str(&format!(
            "CREATE TABLE t{i} (id INTEGER PRIMARY KEY, parent INTEGER, label TEXT NOT NULL, amount REAL, changed TEXT);
             CREATE INDEX t{i}_parent ON t{i} (parent);
             CREATE INDEX t{i}_label ON t{i} (label, changed);
             CREATE TRIGGER t{i}_touch AFTER UPDATE ON t{i} BEGIN UPDATE t{i} SET changed = 'x' WHERE id = new.id; END;\n"
        ));
    }
    for i in 0..VIEWS {
        seed.push_str(&format!(
            "CREATE VIEW v{i} AS SELECT a.id, b.label FROM t{i} a JOIN t{} b ON b.id = a.parent;\n",
            i + 1
        ));
    }
    let mut lab = Lab::new(&seed);
    let mut structure = whole("Ziel");
    structure["content"] = json!("structure");
    let mut samples: Vec<Duration> = (0..5)
        .map(|_| {
            let started = Instant::now();
            let plan = lab.call(structure.clone()).unwrap();
            let elapsed = started.elapsed();
            for kind in [
                format!("{} index", TABLES * 2),
                format!("{TABLES} trigger"),
                format!("{TABLES} table"),
                format!("{VIEWS} view"),
            ] {
                assert!(
                    plan.contains(&kind),
                    "{kind}: {}",
                    &plan[..plan.len().min(600)]
                );
            }
            assert!(plan.len() < 4000, "{}", plan.len());
            elapsed
        })
        .collect();
    samples.sort();
    let (median, p95) = (samples[2], samples[4]);
    println!(
        "transfer plan: {TABLES} tables, {} indexes, {TABLES} triggers, {VIEWS} views; median {median:?}, p95 {p95:?}",
        TABLES * 2
    );
    assert!(median < Duration::from_secs(3), "median {median:?}");
    assert!(p95 < Duration::from_secs(5), "p95 {p95:?}");
    assert!(lab.objects("Ziel").is_empty());
}

#[test]
#[ignore]
fn live_postgres_copies_materialized_views_triggers_and_indexes() {
    let url = std::env::var("L8DB_E2E_PG_URL")
        .unwrap_or_else(|_| "postgres://postgres:testpw@127.0.0.1:5433/testdb".into());
    let (src, dst) = (
        format!("l8db_transfer_src_{}", std::process::id()),
        format!("l8db_transfer_dst_{}", std::process::id()),
    );
    let mut lab = Lab::new(SEED);
    let mut postgres = lab.config.connections[1].clone();
    postgres.id = "pg".into();
    postgres.name = "PG".into();
    postgres.kind = DatabaseKind::Postgres;
    postgres.connection_string = url;
    lab.config.connections = vec![postgres.clone()];
    let adapter = super::server::adapter(&postgres, &lab.server.pool).unwrap();
    let run = |lab: &Lab, sql: String| {
        lab.runtime
            .block_on(adapter.execute_query(&sql))
            .unwrap_or_else(|e| panic!("{sql}: {e}"))
    };
    let value = |lab: &Lab, sql: String| -> String {
        let result = run(lab, sql);
        let row = result.rows.first().expect("row");
        let cell = row.as_object().and_then(|row| row.values().next());
        crate::db::export::value_text(cell.expect("column")).unwrap_or_default()
    };
    for sql in [
        format!("DROP SCHEMA IF EXISTS {src} CASCADE"),
        format!("DROP SCHEMA IF EXISTS {dst} CASCADE"),
        format!("CREATE SCHEMA {src}"),
        format!("CREATE SCHEMA {dst}"),
        format!("CREATE TABLE {src}.customer(id bigint PRIMARY KEY, name text NOT NULL)"),
        format!("CREATE TABLE {src}.orders(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, customer_id bigint NOT NULL REFERENCES {src}.customer(id), total numeric(12,2))"),
        format!("CREATE TABLE {src}.audit(id bigserial PRIMARY KEY, note text)"),
        format!("CREATE INDEX orders_customer ON {src}.orders(customer_id)"),
        format!("INSERT INTO {src}.customer SELECT i, 'Kunde ' || i FROM generate_series(1, 1000) i"),
        format!("INSERT INTO {src}.orders(customer_id, total) SELECT 1 + i % 1000, i * 1.5 FROM generate_series(1, 20000) i"),
        format!("CREATE FUNCTION {src}.log_order() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO {src}.audit(note) VALUES ('order ' || NEW.id); RETURN NEW; END $$"),
        format!("CREATE TRIGGER orders_log AFTER INSERT ON {src}.orders FOR EACH ROW EXECUTE FUNCTION {src}.log_order()"),
        format!("CREATE MATERIALIZED VIEW {src}.order_totals AS SELECT customer_id, sum(total) AS total FROM {src}.orders GROUP BY customer_id"),
        format!("CREATE UNIQUE INDEX order_totals_customer ON {src}.order_totals(customer_id)"),
    ] {
        run(&lab, sql);
    }
    let args = json!({"source": "PG", "target": "PG", "schemas": [{"source": src, "target": dst}]});
    let plan = lab.call(args.clone()).unwrap();
    for kind in ["1 materialized_view", "1 trigger", "1 function", "3 table"] {
        assert!(plan.contains(kind), "{kind}: {plan}");
    }
    let started = Instant::now();
    let done = lab.call(confirmed(args)).unwrap();
    println!(
        "postgres transfer: 21000 rows in {:?}\n{plan}\n{done}",
        started.elapsed()
    );
    assert!(done.starts_with("ok, 3 Tabellen, 21000 Zeilen"), "{done}");
    let count = |lab: &Lab, sql: &str| value(lab, sql.replace("{dst}", &dst));
    assert_eq!(count(&lab, "SELECT count(*) FROM {dst}.orders"), "20000");
    assert_eq!(count(&lab, "SELECT count(*) FROM {dst}.audit"), "0");
    assert_eq!(
        count(&lab, "SELECT count(*) FROM {dst}.order_totals"),
        "1000"
    );
    assert_eq!(
        count(&lab, "SELECT ispopulated::text FROM pg_matviews WHERE schemaname = '{dst}' AND matviewname = 'order_totals'"),
        "true"
    );
    assert_eq!(
        count(&lab, "SELECT string_agg(indexname, ',' ORDER BY indexname) FROM pg_indexes WHERE schemaname = '{dst}' AND indexname IN ('orders_customer', 'order_totals_customer')"),
        "order_totals_customer,orders_customer"
    );
    assert_eq!(
        count(&lab, "SELECT count(*) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = '{dst}' AND t.tgname = 'orders_log'"),
        "1"
    );
    assert_eq!(
        count(&lab, "SELECT max(id)::text FROM {dst}.orders"),
        "20000"
    );
    run(
        &lab,
        format!("INSERT INTO {dst}.orders(customer_id, total) VALUES (1, 1)"),
    );
    assert_eq!(
        count(&lab, "SELECT max(id)::text FROM {dst}.orders"),
        "20001"
    );
    for schema in [&src, &dst] {
        run(&lab, format!("DROP SCHEMA {schema} CASCADE"));
    }
}
