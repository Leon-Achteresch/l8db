use super::*;
use crate::db::pool::create_pool_state;
use crate::db::{create_adapter_from_string, ForeignKeyInfo};
use std::collections::BTreeSet;

#[test]
fn folds_simple_identifiers_to_target_convention() {
    assert_eq!(fold(Dialect::Oracle, "customer_id", true), "CUSTOMER_ID");
    assert_eq!(fold(Dialect::Postgres, "CUSTOMER_ID", true), "customer_id");
    assert_eq!(fold(Dialect::Postgres, "Order Items", true), "Order Items");
    assert_eq!(fold(Dialect::Mysql, "Orders", true), "Orders");
    assert_eq!(fold(Dialect::Oracle, "orders", false), "orders");
}

#[test]
fn names_are_deduplicated_and_truncated() {
    let mut names = Names::new(Dialect::Postgres);
    let long = "x".repeat(80);
    let first = names.take(&long);
    let second = names.take(&long);
    assert_eq!(first.len(), 63);
    assert_eq!(second.len(), 63);
    assert!(second.ends_with("_2"));
    assert_eq!(names.take("Users_pkey"), "Users_pkey");
    assert_eq!(names.take("users_pkey"), "users_pkey_2");
}

#[test]
fn parses_defaults_of_each_family() {
    use DefaultValue::*;
    let pg = DatabaseKind::Postgres;
    assert_eq!(
        parse_default(pg, "'abc'::character varying"),
        Some(Ok(Text("abc".into())))
    );
    assert_eq!(parse_default(pg, "now()"), Some(Ok(Now)));
    assert!(matches!(
        parse_default(pg, "nextval('t_id_seq'::regclass)"),
        Some(Err(_))
    ));
    assert_eq!(
        parse_default(DatabaseKind::Mssql, "((0))"),
        Some(Ok(Number("0".into())))
    );
    assert_eq!(
        parse_default(DatabaseKind::Mssql, "(getdate())"),
        Some(Ok(Now))
    );
    assert_eq!(
        parse_default(DatabaseKind::Mssql, "(N'it''s')"),
        Some(Ok(Text("it's".into())))
    );
    assert_eq!(
        parse_default(DatabaseKind::Oracle, "SYSDATE \n"),
        Some(Ok(Now))
    );
    assert_eq!(
        parse_default(DatabaseKind::Mysql, "open"),
        Some(Ok(Text("open".into())))
    );
    assert_eq!(parse_default(DatabaseKind::Sqlite, "NULL"), None);
    assert_eq!(parse_default(pg, "true"), Some(Ok(Bool(true))));
}

#[test]
fn renders_defaults_per_target() {
    use DefaultValue::*;
    assert_eq!(
        render_default(
            Dialect::Mysql,
            Canonical::Text,
            "LONGTEXT",
            &Text("x".into())
        ),
        Some("('x')".into())
    );
    assert_eq!(
        render_default(
            Dialect::Postgres,
            Canonical::Bool,
            "boolean",
            &Number("1".into())
        ),
        Some("TRUE".into())
    );
    assert_eq!(
        render_default(Dialect::Mysql, Canonical::Timestamp, "DATETIME(6)", &Now),
        Some("CURRENT_TIMESTAMP(6)".into())
    );
    assert_eq!(
        render_default(Dialect::Postgres, Canonical::Int, "integer", &Now),
        None
    );
    assert_eq!(
        render_default(
            Dialect::Mssql,
            Canonical::Varchar(Some(5)),
            "NVARCHAR(5)",
            &Text("a".into())
        ),
        Some("N'a'".into())
    );
}

#[test]
fn groups_composite_foreign_keys_and_reads_actions() {
    let row = |from: &str, to: &str| ForeignKeyInfo {
        constraint_name: "fk_line_order".into(),
        from_schema: "s".into(),
        from_table: "line".into(),
        from_column: from.into(),
        to_schema: "s".into(),
        to_table: "orders".into(),
        to_column: to.into(),
    };
    let actions = HashMap::from([(
        "fk_line_order".to_string(),
        "FOREIGN KEY (a, b) REFERENCES s.orders(x, y) ON UPDATE NO ACTION ON DELETE CASCADE"
            .to_string(),
    )]);
    let grouped = group_foreign_keys(vec![row("a", "x"), row("b", "y")], &actions);
    assert_eq!(grouped.len(), 1);
    assert_eq!(grouped[0].columns, vec!["a", "b"]);
    assert_eq!(grouped[0].ref_columns, vec!["x", "y"]);
    assert_eq!(grouped[0].on_delete.as_deref(), Some("CASCADE"));
    assert_eq!(grouped[0].on_update, None);
    let mut warnings = Vec::new();
    assert_eq!(
        action_sql(Dialect::Oracle, &grouped[0], &mut warnings),
        " ON DELETE CASCADE"
    );
    assert_eq!(action_sql(Dialect::Duckdb, &grouped[0], &mut warnings), "");
    assert_eq!(warnings.len(), 1);
}

fn table(name: &str, parents: &[&str]) -> SourceTable {
    SourceTable {
        pair: SchemaPair {
            source: "s".into(),
            target: "t".into(),
            tables: None,
        },
        name: name.into(),
        columns: Vec::new(),
        identity: HashSet::new(),
        generated: HashSet::new(),
        primary_key: Vec::new(),
        indexes: Vec::new(),
        constraints: Vec::new(),
        foreign_keys: parents
            .iter()
            .map(|parent| ForeignKey {
                name: format!("{name}_{parent}"),
                columns: vec!["p".into()],
                ref_schema: "s".into(),
                ref_table: parent.to_string(),
                ref_columns: vec!["id".into()],
                on_delete: None,
                on_update: None,
            })
            .collect(),
        partitioned: false,
    }
}

#[test]
fn loads_parents_before_children_and_survives_cycles() {
    let tables = vec![
        table("line", &["orders", "product"]),
        table("orders", &["customer"]),
        table("customer", &["customer"]),
        table("product", &[]),
    ];
    let names: Vec<&str> = load_order(&tables)
        .into_iter()
        .map(|i| tables[i].name.as_str())
        .collect();
    assert_eq!(names, vec!["customer", "orders", "product", "line"]);
    let cycle = vec![table("a", &["b"]), table("b", &["a"]), table("c", &[])];
    let order = load_order(&cycle);
    assert_eq!(order.len(), 3);
    assert_eq!(cycle[order[0]].name, "c");
}

fn quadratic_order(tables: &[SourceTable]) -> Vec<usize> {
    let index: HashMap<(&str, &str), usize> = tables
        .iter()
        .enumerate()
        .map(|(i, t)| ((t.pair.source.as_str(), t.name.as_str()), i))
        .collect();
    let parents: Vec<HashSet<usize>> = tables
        .iter()
        .enumerate()
        .map(|(i, t)| {
            t.foreign_keys
                .iter()
                .filter_map(|fk| index.get(&(fk.ref_schema.as_str(), fk.ref_table.as_str())))
                .copied()
                .filter(|parent| *parent != i)
                .collect()
        })
        .collect();
    let mut placed = vec![false; tables.len()];
    let mut order = Vec::new();
    while order.len() < tables.len() {
        let next = (0..tables.len())
            .find(|i| !placed[*i] && parents[*i].iter().all(|p| placed[*p]))
            .or_else(|| (0..tables.len()).find(|i| !placed[*i]))
            .unwrap_or_default();
        placed[next] = true;
        order.push(next);
    }
    order
}

#[test]
fn selected_partitioned_parents_bring_their_partitions() {
    let partitions: HashMap<String, String> = [
        ("umsatz_2025", "umsatz"),
        ("umsatz_2026", "umsatz"),
        ("umsatz_2026_q1", "umsatz_2026"),
        ("log_alt", "log"),
    ]
    .into_iter()
    .map(|(child, parent)| (child.to_string(), parent.to_string()))
    .collect();
    let chosen: HashSet<&str> = ["umsatz", "kunde"].into_iter().collect();
    let kept: Vec<&str> = [
        "umsatz",
        "umsatz_2025",
        "umsatz_2026",
        "umsatz_2026_q1",
        "log",
        "log_alt",
        "kunde",
    ]
    .into_iter()
    .filter(|name| within(&partitions, &chosen, name))
    .collect();
    assert_eq!(
        kept,
        [
            "umsatz",
            "umsatz_2025",
            "umsatz_2026",
            "umsatz_2026_q1",
            "kunde"
        ]
    );
    let looped: HashMap<String, String> = [("a", "b"), ("b", "a")]
        .into_iter()
        .map(|(child, parent)| (child.to_string(), parent.to_string()))
        .collect();
    assert!(!within(&looped, &chosen, "a"));
}

#[test]
fn load_order_matches_reference_and_scales_to_huge_schemas() {
    let mut seed = 7u64;
    let mut next = move || {
        seed = seed
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (seed >> 33) as usize
    };
    for size in [1, 2, 5, 30, 200, 1000] {
        let names: Vec<String> = (0..size).map(|i| format!("t{i}")).collect();
        let tables: Vec<SourceTable> = (0..size)
            .map(|i| {
                let parents: Vec<&str> = (0..next() % 4)
                    .map(|_| names[next() % size].as_str())
                    .collect();
                table(&names[i], &parents)
            })
            .collect();
        assert_eq!(load_order(&tables), quadratic_order(&tables), "size {size}");
    }
    let size = 50_000;
    let names: Vec<String> = (0..size).map(|i| format!("t{i}")).collect();
    let tables: Vec<SourceTable> = (0..size)
        .map(|i| {
            let parents: Vec<&str> = names.get(i + 1).map(String::as_str).into_iter().collect();
            table(&names[i], &parents)
        })
        .collect();
    let started = std::time::Instant::now();
    let order = load_order(&tables);
    let elapsed = started.elapsed();
    eprintln!("load order for {size} chained tables: {elapsed:?}");
    assert_eq!(order.first(), Some(&(size - 1)));
    assert_eq!(order.last(), Some(&0));
    assert!(elapsed < std::time::Duration::from_secs(1), "{elapsed:?}");
}

#[test]
fn plan_requests_default_to_everything() {
    let request: PlanRequest = serde_json::from_value(serde_json::json!({
        "source": { "kind": "sqlite", "connectionString": "sqlite://x", "database": null },
        "schemas": [{ "source": "main", "target": "main" }],
    }))
    .unwrap();
    assert_eq!(request.content, Content::All);
    assert_eq!(request.schemas[0].tables, None);
    let scoped: PlanRequest = serde_json::from_value(serde_json::json!({
        "source": { "kind": "sqlite", "connectionString": "sqlite://x", "database": null },
        "schemas": [{ "source": "main", "target": "main", "tables": ["a"] }],
        "content": "data",
    }))
    .unwrap();
    assert_eq!(scoped.content, Content::Data);
    assert_eq!(scoped.schemas[0].tables, Some(vec!["a".to_string()]));
    let plan: TransferPlan = serde_json::from_value(serde_json::json!({
        "native": true, "atomic": true, "schemas": [], "createSchemas": [], "tables": [],
        "preData": [], "beforeLoad": [], "postData": [], "finalize": [], "sequences": [],
        "manual": [], "warnings": [], "conflicts": [],
    }))
    .unwrap();
    assert_eq!(plan.content, Content::All);
}

#[test]
fn reads_exact_numerics_as_text() {
    assert_eq!(
        read_expr(Dialect::Mysql, "amount", "decimal(30,10)"),
        "CAST(`amount` AS CHAR)"
    );
    assert_eq!(read_expr(Dialect::Mysql, "ratio", "double"), "`ratio`");
    assert_eq!(
        read_expr(Dialect::Mssql, "price", "money"),
        "CONVERT(NVARCHAR(100), CAST([price] AS DECIMAL(19,4)))"
    );
    assert_eq!(read_expr(Dialect::Mssql, "id", "bigint"), "[id]");
    assert_eq!(
        read_expr(Dialect::Oracle, "ID", "NUMBER"),
        "TO_CHAR(\"ID\", 'TM9', 'NLS_NUMERIC_CHARACTERS=''.,''')"
    );
    assert_eq!(
        read_expr(Dialect::Oracle, "CREATED", "DATE"),
        "TO_CHAR(\"CREATED\", 'YYYY-MM-DD HH24:MI:SS')"
    );
    assert_eq!(read_expr(Dialect::Oracle, "R", "BINARY_DOUBLE"), "\"R\"");
    assert_eq!(read_expr(Dialect::Postgres, "n", "numeric"), "\"n\"");
    assert_eq!(
        read_expr(Dialect::Clickhouse, "n", "UInt64"),
        "toString(`n`)"
    );
}

#[test]
fn normalizes_values_for_the_target() {
    assert_eq!(
        normalize(
            Dialect::Oracle,
            TypeClass::Bool,
            TypeClass::Decimal,
            Some("t".into())
        ),
        Some("1".into())
    );
    assert_eq!(
        normalize(
            Dialect::Mysql,
            TypeClass::TimestampTz,
            TypeClass::Timestamp,
            Some("2024-03-01 10:30:00+02".into())
        ),
        Some("2024-03-01 08:30:00.000000".into())
    );
    assert_eq!(
        normalize(Dialect::Postgres, TypeClass::Text, TypeClass::Text, None),
        None
    );
}

#[test]
fn compensation_drops_only_journaled_objects() {
    let statement = |kind: &str, name: &str| Statement::object("", kind, "APP", name);
    assert_eq!(
        drop_sql(Dialect::Oracle, &statement("table", "T")).as_deref(),
        Some("DROP TABLE \"APP\".\"T\" CASCADE CONSTRAINTS PURGE")
    );
    assert_eq!(
        drop_sql(Dialect::Oracle, &statement("package", "PKG")).as_deref(),
        Some("DROP PACKAGE \"APP\".\"PKG\"")
    );
    assert_eq!(
        drop_sql(Dialect::Oracle, &statement("package_body", "PKG")),
        None
    );
    assert_eq!(drop_sql(Dialect::Oracle, &statement("index", "IX")), None);
    assert_eq!(
        drop_sql(Dialect::Mysql, &statement("procedure", "p")).as_deref(),
        Some("DROP PROCEDURE IF EXISTS `APP`.`p`")
    );
    assert_eq!(drop_sql(Dialect::Oracle, &Statement::plain("x")), None);
}

struct Lab {
    dir: std::path::PathBuf,
}

impl Lab {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("l8db-transfer-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Self { dir }
    }

    fn url(&self, scheme: &str, file: &str) -> String {
        format!("{scheme}://{}?mode=rwc", self.dir.join(file).display())
    }
}

impl Drop for Lab {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn endpoint(kind: DatabaseKind, url: &str) -> Endpoint {
    Endpoint {
        kind,
        connection_string: url.into(),
        database: None,
    }
}

async fn seed_source(url: &str) {
    let source =
        create_adapter_from_string(DatabaseKind::Sqlite, url, None, create_pool_state()).unwrap();
    let script = [
        "CREATE TABLE customer (id INTEGER PRIMARY KEY, name VARCHAR(40) NOT NULL, email VARCHAR(80) UNIQUE, vip BOOLEAN DEFAULT 0, created TIMESTAMP DEFAULT CURRENT_TIMESTAMP)",
        "CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customer(id) ON DELETE CASCADE, total NUMERIC(18,4), note TEXT, payload BLOB, CHECK (total >= 0))",
        "CREATE INDEX orders_customer ON orders(customer_id)",
        "CREATE TABLE tag (label TEXT, weight REAL)",
        "CREATE VIEW big_orders AS SELECT * FROM orders WHERE total > 100",
    ];
    for sql in script {
        source.execute_query(sql).await.unwrap();
    }
    let customers: Vec<String> = (1..=50)
        .map(|i| {
            format!(
                "({i}, 'Kunde {i}', 'k{i}@example.com', {}, '2024-01-{:02} 10:00:00')",
                i % 2,
                i % 28 + 1
            )
        })
        .collect();
    source
        .execute_query(&format!(
            "INSERT INTO customer VALUES {}",
            customers.join(", ")
        ))
        .await
        .unwrap();
    for chunk in (1..=12_345).collect::<Vec<i64>>().chunks(1000) {
        let rows: Vec<String> = chunk
            .iter()
            .map(|i| {
                format!(
                    "({i}, {}, {}.{:04}, 'Notiz ''{i}''', X'00ff{:02x}')",
                    i % 50 + 1,
                    i,
                    i % 10_000,
                    i % 256
                )
            })
            .collect();
        source
            .execute_query(&format!("INSERT INTO orders VALUES {}", rows.join(", ")))
            .await
            .unwrap();
    }
    source
        .execute_query("INSERT INTO tag VALUES ('a', 1.5), ('a', 1.5), (NULL, NULL)")
        .await
        .unwrap();
}

fn no_progress(_: Progress) {}

async fn count(url: &str, kind: DatabaseKind, table: &str) -> i64 {
    let adapter = create_adapter_from_string(kind, url, None, create_pool_state()).unwrap();
    let result = adapter
        .execute_query(&format!("SELECT COUNT(*) AS n FROM {table}"))
        .await
        .unwrap();
    super::super::export::value_text(&result.rows[0]["n"])
        .unwrap()
        .parse()
        .unwrap()
}

#[cfg(feature = "duckdb")]
#[tokio::test]
async fn sqlite_to_duckdb_transfers_structure_and_data() {
    let lab = Lab::new("duck");
    let source_url = lab.url("sqlite", "source.sqlite");
    let target_url = lab.url("duckdb", "target.duckdb");
    seed_source(&source_url).await;
    let pool = create_pool_state();
    let target = endpoint(DatabaseKind::Duckdb, &target_url);
    let request = PlanRequest {
        source: endpoint(DatabaseKind::Sqlite, &source_url),
        schemas: vec![SchemaPair {
            source: "main".into(),
            target: "shop".into(),
            tables: None,
        }],
        fold_names: true,
        replace: false,
        mirror: false,
        content: Content::All,
    };
    let absent = plan(&target, &request, pool.clone()).await.unwrap_err();
    assert!(
        absent.contains("Zielschema shop existiert nicht"),
        "{absent}"
    );
    let duck =
        create_adapter_from_string(DatabaseKind::Duckdb, &target_url, None, pool.clone()).unwrap();
    duck.execute_query("CREATE SCHEMA shop").await.unwrap();
    let plan = plan(&target, &request, pool.clone()).await.unwrap();
    assert!(!plan.native);
    assert!(plan.atomic);
    let order: Vec<&str> = plan.tables.iter().map(|t| t.target_name.as_str()).collect();
    assert!(
        order.iter().position(|t| *t == "customer") < order.iter().position(|t| *t == "orders")
    );
    assert!(plan
        .manual
        .iter()
        .any(|m| m.object_type == "view" && m.name == "big_orders"));
    assert!(plan.manual.iter().any(|m| m.object_type == "check"));
    assert!(plan.conflicts.is_empty());
    let orders_ddl = plan
        .pre_data
        .iter()
        .find(|s| s.name.as_deref() == Some("orders"))
        .unwrap();
    assert!(
        orders_ddl
            .sql
            .contains("FOREIGN KEY (\"customer_id\") REFERENCES \"shop\".\"customer\" (\"id\")"),
        "{}",
        orders_ddl.sql
    );
    assert!(plan
        .post_data
        .iter()
        .any(|s| s.sql.starts_with("CREATE INDEX")));

    let outcome = run(
        &target,
        &RunRequest {
            source: request.source.clone(),
            plan: plan.clone(),
        },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap();
    assert_eq!(outcome.error, None, "{outcome:?}");
    assert!(outcome.committed);
    assert_eq!(outcome.rows, 12_345 + 50 + 3);
    assert_eq!(
        count(&target_url, DatabaseKind::Duckdb, "shop.orders").await,
        12_345
    );
    let row = duck
        .execute_query("SELECT CAST(total AS VARCHAR) AS total, note, hex(payload) AS payload FROM shop.orders WHERE id = 12345")
        .await
        .unwrap();
    assert_eq!(row.rows[0]["total"], "12345.2345");
    assert_eq!(row.rows[0]["note"], "Notiz '12345'");
    assert_eq!(row.rows[0]["payload"], "00FF39");
    let rejected = duck
        .execute_query("INSERT INTO shop.orders (id, customer_id) VALUES (999999, 4242)")
        .await;
    assert!(rejected.is_err(), "foreign key must exist in the target");

    duck.execute_query("CREATE TABLE shop.extra (id INTEGER)")
        .await
        .unwrap();
    duck.execute_query("DELETE FROM shop.orders WHERE id > 100")
        .await
        .unwrap();
    let conflicting = super::plan(&target, &request, pool.clone()).await.unwrap();
    assert!(!conflicting.conflicts.is_empty());
    let mirror = PlanRequest {
        replace: true,
        mirror: true,
        ..request.clone()
    };
    let mirrored = super::plan(&target, &mirror, pool.clone()).await.unwrap();
    assert!(mirrored.conflicts.is_empty());
    assert!(
        mirrored.replaced.contains(&"TABLE shop.extra".to_string()),
        "{:?}",
        mirrored.replaced
    );
    let outcome = run(
        &target,
        &RunRequest {
            source: request.source.clone(),
            plan: mirrored,
        },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap();
    assert_eq!(outcome.error, None, "{outcome:?}");
    assert_eq!(
        count(&target_url, DatabaseKind::Duckdb, "shop.orders").await,
        12_345
    );
    let tables: Vec<String> = duck
        .list_tables(Some("shop"))
        .await
        .unwrap()
        .into_iter()
        .map(|t| t.name)
        .collect();
    assert!(!tables.contains(&"extra".to_string()), "{tables:?}");
    let schemas = duck.list_schemas().await.unwrap();
    assert!(schemas.contains(&"shop".to_string()));
}

#[cfg(feature = "duckdb")]
#[tokio::test]
async fn sqlite_to_duckdb_selected_tables_structure_then_data() {
    let lab = Lab::new("scope");
    let source_url = lab.url("sqlite", "source.sqlite");
    let target_url = lab.url("duckdb", "target.duckdb");
    seed_source(&source_url).await;
    let pool = create_pool_state();
    let target = endpoint(DatabaseKind::Duckdb, &target_url);
    let duck =
        create_adapter_from_string(DatabaseKind::Duckdb, &target_url, None, pool.clone()).unwrap();
    let rows = |table: &'static str| {
        let duck = &duck;
        async move {
            let result = duck
                .execute_query(&format!("SELECT COUNT(*) AS n FROM shop.{table}"))
                .await
                .unwrap();
            super::super::export::value_text(&result.rows[0]["n"]).unwrap()
        }
    };
    let source = endpoint(DatabaseKind::Sqlite, &source_url);
    let request = |content: Content, tables: &[&str]| PlanRequest {
        source: source.clone(),
        schemas: vec![SchemaPair {
            source: "main".into(),
            target: "shop".into(),
            tables: Some(tables.iter().map(|t| t.to_string()).collect()),
        }],
        fold_names: true,
        replace: false,
        mirror: false,
        content,
    };
    let empty = plan(&target, &request(Content::All, &[]), pool.clone())
        .await
        .unwrap_err();
    assert!(empty.contains("keine Tabelle ausgewählt"), "{empty}");
    let missing = plan(
        &target,
        &request(Content::Data, &["customer"]),
        pool.clone(),
    )
    .await
    .unwrap_err();
    assert!(
        missing.contains("Zielschema shop existiert nicht"),
        "{missing}"
    );
    duck.execute_query("CREATE SCHEMA shop").await.unwrap();

    let structure = plan(
        &target,
        &request(Content::Structure, &["orders", "customer", "gone"]),
        pool.clone(),
    )
    .await
    .unwrap();
    assert_eq!(structure.content, Content::Structure);
    let names: Vec<&str> = structure
        .tables
        .iter()
        .map(|t| t.target_name.as_str())
        .collect();
    assert_eq!(names, vec!["customer", "orders"]);
    assert!(structure.manual.iter().all(|m| m.object_type != "view"));
    assert!(
        structure.warnings.iter().any(|w| w.contains("gone")),
        "{:?}",
        structure.warnings
    );
    let built = run(
        &target,
        &RunRequest {
            source: source.clone(),
            plan: structure,
        },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap();
    assert_eq!(built.error, None, "{built:?}");
    assert!(built.committed);
    assert_eq!(built.rows, 0);
    assert_eq!(rows("orders").await, "0");

    let absent = plan(
        &target,
        &request(Content::Data, &["customer", "tag"]),
        pool.clone(),
    )
    .await
    .unwrap_err();
    assert!(absent.contains("shop.tag"), "{absent}");

    let data = plan(
        &target,
        &request(Content::Data, &["orders", "customer"]),
        pool.clone(),
    )
    .await
    .unwrap();
    assert!(data.pre_data.is_empty() && data.post_data.is_empty());
    assert!(data.conflicts.is_empty() && data.manual.is_empty());
    let names: Vec<&str> = data.tables.iter().map(|t| t.target_name.as_str()).collect();
    assert_eq!(names, vec!["customer", "orders"]);
    let loaded = run(
        &target,
        &RunRequest {
            source: source.clone(),
            plan: data.clone(),
        },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap();
    assert_eq!(loaded.error, None, "{loaded:?}");
    assert_eq!(loaded.rows, 12_345 + 50);
    assert_eq!(rows("orders").await, "12345");
    let refused = run(
        &target,
        &RunRequest {
            source: source.clone(),
            plan: data,
        },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap_err();
    assert!(refused.contains("enthält bereits Zeilen"), "{refused}");
    assert_eq!(rows("customer").await, "50");

    duck.execute_query("DELETE FROM shop.orders WHERE id > 10")
        .await
        .unwrap();
    let overwrite = PlanRequest {
        replace: true,
        ..request(Content::Data, &["orders", "customer"])
    };
    let refill = plan(&target, &overwrite, pool.clone()).await.unwrap();
    assert_eq!(refill.replaced.len(), 2);
    let replaced = run(
        &target,
        &RunRequest {
            source: source.clone(),
            plan: refill,
        },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap();
    assert_eq!(replaced.error, None, "{replaced:?}");
    assert_eq!(rows("orders").await, "12345");
    assert_eq!(rows("customer").await, "50");

    let partial = PlanRequest {
        replace: true,
        ..request(Content::All, &["orders"])
    };
    let rebuild = plan(&target, &partial, pool.clone()).await.unwrap();
    assert_eq!(rebuild.replaced, vec!["TABLE shop.orders".to_string()]);
    duck.execute_query("DELETE FROM shop.orders WHERE id > 20")
        .await
        .unwrap();
    for tables in [&["orders"][..], &["orders", "customer"][..]] {
        let both = PlanRequest {
            replace: true,
            ..request(Content::All, tables)
        };
        let mut broken = plan(&target, &both, pool.clone()).await.unwrap();
        assert!(broken.atomic);
        broken.post_data.push(Statement::plain(
            "CREATE INDEX kaputt ON shop.gibtsnicht (x)",
        ));
        let failed = run(
            &target,
            &RunRequest {
                source: source.clone(),
                plan: broken,
            },
            pool.clone(),
            &no_progress,
        )
        .await
        .unwrap();
        assert!(
            failed
                .error
                .as_deref()
                .is_some_and(|e| e.contains("gibtsnicht")),
            "{failed:?}"
        );
        assert!(
            failed.rolled_back && failed.leftovers.is_empty(),
            "{failed:?}"
        );
        assert!(failed.warnings.is_empty(), "{:?}", failed.warnings);
        assert_eq!(rows("orders").await, "20", "{tables:?}");
        assert_eq!(rows("customer").await, "50", "{tables:?}");
    }
    let rebuilt = run(
        &target,
        &RunRequest {
            source,
            plan: rebuild,
        },
        pool,
        &no_progress,
    )
    .await
    .unwrap();
    assert_eq!(rebuilt.error, None, "{rebuilt:?}");
    assert_eq!(rows("orders").await, "12345");
    assert_eq!(rows("customer").await, "50");
}

#[tokio::test]
async fn sqlite_native_transfer_rolls_back_completely_on_failure() {
    let lab = Lab::new("rollback");
    let source_url = lab.url("sqlite", "source.sqlite");
    let target_url = lab.url("sqlite", "target.sqlite");
    seed_source(&source_url).await;
    let pool = create_pool_state();
    let target = endpoint(DatabaseKind::Sqlite, &target_url);
    let source = endpoint(DatabaseKind::Sqlite, &source_url);
    let request = PlanRequest {
        source: source.clone(),
        schemas: vec![SchemaPair {
            source: "main".into(),
            target: "main".into(),
            tables: None,
        }],
        fold_names: true,
        replace: false,
        mirror: false,
        content: Content::All,
    };
    let mut plan = plan(&target, &request, pool.clone()).await.unwrap();
    assert!(plan.native);
    let adapter =
        create_adapter_from_string(DatabaseKind::Sqlite, &source_url, None, pool.clone()).unwrap();
    let ddl = adapter
        .execute_query(
            "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        )
        .await
        .unwrap();
    plan.pre_data = ddl
        .rows
        .iter()
        .map(|row| {
            let name = row["name"].as_str().unwrap();
            Statement::object(row["sql"].as_str().unwrap(), "table", "main", name)
        })
        .collect();

    let mut broken = plan.clone();
    broken.post_data = vec![Statement::plain("CREATE INDEX broken ON no_such_table (x)")];
    let failed = run(
        &target,
        &RunRequest {
            source: source.clone(),
            plan: broken,
        },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap();
    assert!(failed.error.is_some());
    assert!(failed.rolled_back);
    assert!(!failed.committed);
    let target_adapter =
        create_adapter_from_string(DatabaseKind::Sqlite, &target_url, None, pool.clone()).unwrap();
    assert!(target_adapter
        .list_tables(Some("main"))
        .await
        .unwrap()
        .is_empty());

    let done = run(
        &target,
        &RunRequest {
            source: source.clone(),
            plan: plan.clone(),
        },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap();
    assert_eq!(done.error, None);
    assert_eq!(
        count(&target_url, DatabaseKind::Sqlite, "orders").await,
        12_345
    );
    assert_eq!(count(&target_url, DatabaseKind::Sqlite, "tag").await, 3);

    let again = run(&target, &RunRequest { source, plan }, pool, &no_progress)
        .await
        .unwrap_err();
    assert!(again.contains("existieren bereits"), "{again}");
    assert_eq!(
        count(&target_url, DatabaseKind::Sqlite, "orders").await,
        12_345
    );
}

fn live_url(name: &str) -> Option<String> {
    std::env::var(format!("L8DB_TR_{name}_URL"))
        .ok()
        .filter(|v| !v.is_empty())
}

fn required_url(name: &str) -> String {
    live_url(name).unwrap_or_else(|| panic!("Lab fehlt: L8DB_TR_{name}_URL ist nicht gesetzt"))
}

async fn exec_all(adapter: &dyn DatabaseAdapter, script: &[&str]) {
    for sql in script {
        if let Err(error) = adapter.execute_query(sql).await {
            panic!("{sql}: {error}");
        }
    }
}

async fn scalar(adapter: &dyn DatabaseAdapter, sql: &str) -> Option<String> {
    let result = adapter
        .execute_query(sql)
        .await
        .unwrap_or_else(|e| panic!("{sql}: {e}"));
    let column = result.columns.first()?.clone();
    result
        .rows
        .first()?
        .get(&column)
        .and_then(super::super::export::value_text)
}

async fn seed_postgres(url: &str) {
    let pg =
        create_adapter_from_string(DatabaseKind::Postgres, url, None, create_pool_state()).unwrap();
    for schema in [
        "tr_src",
        "tr_back_mysql",
        "tr_back_oracle",
        "tr_back_mssql",
        "tr_native",
    ] {
        pg.execute_query(&format!("DROP SCHEMA IF EXISTS {schema} CASCADE"))
            .await
            .unwrap();
    }
    exec_all(pg.as_ref(), &[
        "CREATE SCHEMA tr_src",
        "CREATE SCHEMA tr_native",
        "CREATE TABLE tr_src.customer (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name varchar(40) NOT NULL, email varchar(80) UNIQUE, vip boolean DEFAULT false, balance numeric(20,6) DEFAULT 0, created timestamptz DEFAULT now(), meta jsonb, tags text[])",
        "CREATE TABLE tr_src.orders (id bigserial PRIMARY KEY, customer_id integer NOT NULL REFERENCES tr_src.customer(id) ON DELETE CASCADE, total numeric(18,4) CHECK (total >= 0), note text, payload bytea, placed date)",
        "CREATE INDEX orders_customer_ix ON tr_src.orders(customer_id)",
        "CREATE TABLE tr_src.emp (id integer PRIMARY KEY, boss integer REFERENCES tr_src.emp(id), name varchar(20))",
        "CREATE VIEW tr_src.big AS SELECT * FROM tr_src.orders WHERE total > 100",
        "CREATE FUNCTION tr_src.answer() RETURNS integer LANGUAGE sql AS 'SELECT 42'",
        "CREATE SEQUENCE tr_src.invoice_seq START 1000",
        "SELECT nextval('tr_src.invoice_seq') FROM generate_series(1, 5)",
        "INSERT INTO tr_src.customer (name, email, vip, balance, created, meta, tags) SELECT 'Kunde ' || g, 'k' || g || '@example.com', g % 3 = 0, g::numeric * 1000000007 / 1000000 + 0.123456, timestamptz '2024-01-01 12:00:00+02' + g * interval '1 hour', jsonb_build_object('n', g), ARRAY['a', 'b' || g] FROM generate_series(1, 200) g",
        "INSERT INTO tr_src.orders (customer_id, total, note, payload, placed) SELECT g % 200 + 1, g + 0.0001 * (g % 10000), CASE WHEN g % 7 = 0 THEN NULL ELSE 'Notiz ''' || g || ''' äöü' END, decode(lpad(to_hex(g % 65536), 4, '0') || '00ff', 'hex'), date '2024-01-01' + g % 400 FROM generate_series(1, 12000) g",
        "INSERT INTO tr_src.emp VALUES (1, NULL, 'Chefin'), (2, 1, 'A'), (3, 2, 'B'), (4, 2, 'C')",
    ]).await;
}

struct Live {
    pool: PoolState,
}

impl Live {
    async fn transfer(
        &self,
        source: &Endpoint,
        target: &Endpoint,
        pairs: &[(&str, &str)],
    ) -> (TransferPlan, TransferOutcome) {
        let request = PlanRequest {
            source: source.clone(),
            schemas: pairs
                .iter()
                .map(|(s, t)| SchemaPair {
                    source: s.to_string(),
                    target: t.to_string(),
                    tables: None,
                })
                .collect(),
            fold_names: true,
            replace: false,
            mirror: false,
            content: Content::All,
        };
        let plan = plan(target, &request, self.pool.clone())
            .await
            .unwrap_or_else(|e| panic!("plan {:?} -> {:?}: {e}", source.kind, target.kind));
        assert!(plan.conflicts.is_empty(), "{:?}", plan.conflicts);
        let outcome = self.run(source, target, plan.clone()).await;
        (plan, outcome)
    }

    async fn run(
        &self,
        source: &Endpoint,
        target: &Endpoint,
        plan: TransferPlan,
    ) -> TransferOutcome {
        run(
            target,
            &RunRequest {
                source: source.clone(),
                plan,
            },
            self.pool.clone(),
            &no_progress,
        )
        .await
        .unwrap()
    }
}

async fn assert_round_trip(pg: &dyn DatabaseAdapter, schema: &str, customers: u64) {
    for (table, expected) in [("customer", customers), ("orders", 12000), ("emp", 4)] {
        let n = scalar(pg, &format!("SELECT COUNT(*) FROM {schema}.{table}"))
            .await
            .unwrap();
        assert_eq!(n, expected.to_string(), "{schema}.{table}");
    }
    let diff = scalar(pg, &format!(
        "SELECT COUNT(*) FROM tr_src.orders o JOIN {schema}.orders c ON c.id = o.id WHERE c.total::numeric <> o.total OR c.customer_id::bigint <> o.customer_id OR COALESCE(c.note::text, '<null>') <> COALESCE(o.note, '<null>')"
    )).await.unwrap();
    assert_eq!(diff, "0", "{schema}.orders values differ");
    let balance = scalar(pg, &format!(
        "SELECT COUNT(*) FROM tr_src.customer o JOIN {schema}.customer c ON c.id = o.id WHERE c.balance::numeric <> o.balance OR c.name::text <> o.name"
    )).await.unwrap();
    assert_eq!(balance, "0", "{schema}.customer values differ");
}

#[tokio::test]
#[ignore]
async fn transfer_live_matrix() {
    let pg_url = required_url("PG");
    seed_postgres(&pg_url).await;
    let live = Live {
        pool: create_pool_state(),
    };
    let pg = endpoint(DatabaseKind::Postgres, &pg_url);
    let pg_adapter =
        create_adapter_from_string(DatabaseKind::Postgres, &pg_url, None, live.pool.clone())
            .unwrap();

    let (plan_pg, native) = live.transfer(&pg, &pg, &[("tr_src", "tr_native")]).await;
    assert!(plan_pg.native);
    assert!(
        native.error.is_some(),
        "native plan without structure must fail loudly"
    );
    assert!(native.rolled_back);
    let catalog = pg_adapter
        .schema_catalog(
            "tr_src",
            &[
                "sequence".into(),
                "table".into(),
                "constraint".into(),
                "index".into(),
            ],
        )
        .await
        .unwrap();
    let requalify = |ddl: &str| {
        ddl.replace("tr_src.", "tr_native.")
            .replace("\"tr_src\".", "\"tr_native\".")
    };
    let mut native_plan = plan_pg.clone();
    native_plan.pre_data = catalog
        .iter()
        .filter(|o| o.object_type == "sequence" || o.object_type == "table")
        .map(|o| Statement::object(requalify(&o.ddl), &o.object_type, "tr_native", &o.name))
        .collect();
    let mut post: Vec<&crate::db::schema_catalog::CatalogObject> = catalog
        .iter()
        .filter(|o| o.object_type == "constraint" || o.object_type == "index")
        .filter(|o| !o.ddl.is_empty())
        .collect();
    post.sort_by_key(|o| o.ddl.contains("FOREIGN KEY"));
    native_plan.post_data = post
        .iter()
        .map(|o| Statement::plain(requalify(&o.ddl)))
        .collect();
    let done = live.run(&pg, &pg, native_plan).await;
    assert_eq!(done.error, None, "{done:?}");
    assert_round_trip(pg_adapter.as_ref(), "tr_native", 200).await;
    exec_all(
        pg_adapter.as_ref(),
        &["INSERT INTO tr_native.customer (name) VALUES ('neu')"],
    )
    .await;
    assert_eq!(
        scalar(
            pg_adapter.as_ref(),
            "SELECT MAX(id) FROM tr_native.customer"
        )
        .await
        .unwrap(),
        "201"
    );
    assert_eq!(
        scalar(
            pg_adapter.as_ref(),
            "SELECT nextval('tr_native.invoice_seq')"
        )
        .await
        .unwrap(),
        "1005"
    );

    let targets = [
        ("MYSQL", DatabaseKind::Mysql, "tr_copy", "tr_back_mysql"),
        ("ORACLE", DatabaseKind::Oracle, "L8DB", "tr_back_oracle"),
        ("MSSQL", DatabaseKind::Mssql, "tr_copy", "tr_back_mssql"),
    ];
    for (name, kind, schema, back) in targets {
        let Some(url) = live_url(name) else {
            eprintln!("transfer matrix: {name} übersprungen, L8DB_TR_{name}_URL fehlt");
            continue;
        };
        let target = endpoint(kind, &url);
        let adapter = create_adapter_from_string(kind, &url, None, live.pool.clone()).unwrap();
        match kind {
            DatabaseKind::Mysql => {
                let _ = adapter
                    .execute_query("DROP DATABASE IF EXISTS tr_copy")
                    .await;
            }
            DatabaseKind::Oracle => {
                for t in ["ORDERS", "EMP", "CUSTOMER"] {
                    let _ = adapter
                        .execute_query(&format!("DROP TABLE L8DB.{t} CASCADE CONSTRAINTS PURGE"))
                        .await;
                }
                let _ = adapter
                    .execute_query("DROP SEQUENCE L8DB.INVOICE_SEQ")
                    .await;
            }
            _ => {
                for t in ["orders", "emp", "customer"] {
                    let _ = adapter
                        .execute_query(&format!("DROP TABLE IF EXISTS tr_copy.{t}"))
                        .await;
                }
                let _ = adapter
                    .execute_query("DROP SEQUENCE IF EXISTS tr_copy.invoice_seq")
                    .await;
                let _ = adapter.execute_query("DROP SCHEMA IF EXISTS tr_copy").await;
                let _ = adapter.execute_query("CREATE SCHEMA tr_copy").await;
            }
        }

        let (plan, broken_first) = {
            let request = PlanRequest {
                source: pg.clone(),
                schemas: vec![SchemaPair {
                    source: "tr_src".into(),
                    target: schema.into(),
                    tables: None,
                }],
                fold_names: true,
                replace: false,
                mirror: false,
                content: Content::All,
            };
            let plan = plan(&target, &request, live.pool.clone())
                .await
                .unwrap_or_else(|e| panic!("{name}: {e}"));
            let mut broken = plan.clone();
            broken.post_data.push(Statement::plain(
                "CREATE INDEX l8db_broken ON l8db_missing_table (x)",
            ));
            (plan, live.run(&pg, &target, broken).await)
        };
        assert!(broken_first.error.is_some(), "{name}");
        assert!(broken_first.rolled_back, "{name}: {broken_first:?}");
        assert!(
            broken_first.leftovers.is_empty(),
            "{name}: {:?}",
            broken_first.leftovers
        );
        let remaining = adapter.list_tables(Some(schema)).await.unwrap_or_default();
        assert!(
            !remaining
                .iter()
                .any(|t| ["customer", "orders", "emp"]
                    .contains(&t.name.to_ascii_lowercase().as_str())),
            "{name}: {remaining:?}"
        );

        let outcome = live.run(&pg, &target, plan.clone()).await;
        assert_eq!(outcome.error, None, "{name}: {outcome:?}");
        assert_eq!(outcome.rows, 12_204, "{name}");
        let q = |t: &str| {
            Dialect::from_kind(kind)
                .unwrap()
                .target(schema, &fold(Dialect::from_kind(kind).unwrap(), t, true))
        };
        let created = fold(Dialect::from_kind(kind).unwrap(), "created", true);
        let utc = match kind {
            DatabaseKind::Mssql => {
                format!("CONVERT(VARCHAR(19), SWITCHOFFSET({created}, '+00:00'), 120)")
            }
            DatabaseKind::Oracle => {
                format!("TO_CHAR(SYS_EXTRACT_UTC({created}), 'YYYY-MM-DD HH24:MI:SS')")
            }
            _ => format!("DATE_FORMAT({created}, '%Y-%m-%d %H:%i:%s')"),
        };
        let id = fold(Dialect::from_kind(kind).unwrap(), "id", true);
        assert_eq!(
            scalar(
                adapter.as_ref(),
                &format!("SELECT {utc} FROM {} WHERE {id} = 1", q("customer"))
            )
            .await
            .unwrap(),
            "2024-01-01 11:00:00",
            "{name}: timestamptz"
        );
        let orphan = adapter
            .execute_query(&format!(
                "INSERT INTO {} ({}, {}) VALUES (999999, 424242)",
                q("orders"),
                fold(Dialect::from_kind(kind).unwrap(), "id", true),
                fold(Dialect::from_kind(kind).unwrap(), "customer_id", true)
            ))
            .await;
        assert!(orphan.is_err(), "{name}: foreign key missing");
        let name_column = fold(Dialect::from_kind(kind).unwrap(), "name", true);
        adapter
            .execute_query(&format!(
                "INSERT INTO {} ({name_column}) VALUES ('neu')",
                q("customer")
            ))
            .await
            .unwrap_or_else(|e| panic!("{name}: identity insert: {e}"));

        let _ = pg_adapter
            .execute_query(&format!("CREATE SCHEMA IF NOT EXISTS {back}"))
            .await;
        let (_, returned) = live.transfer(&target, &pg, &[(schema, back)]).await;
        assert_eq!(returned.error, None, "{name} back: {returned:?}");
        assert_round_trip(pg_adapter.as_ref(), back, 201).await;
    }
}

#[test]
fn oracle_integer_numbers_map_to_integer_types() {
    let ora = DatabaseKind::Oracle;
    assert_eq!(
        column_canonical(ora, "NUMBER(10,0)", None, false),
        Canonical::BigInt
    );
    assert_eq!(
        column_canonical(ora, "NUMBER(5)", None, false),
        Canonical::Int
    );
    assert_eq!(
        column_canonical(ora, "NUMBER(4)", None, false),
        Canonical::SmallInt
    );
    assert_eq!(
        column_canonical(ora, "NUMBER(19)", None, false),
        Canonical::Decimal(Some((19, 0)))
    );
    assert_eq!(
        column_canonical(ora, "NUMBER", None, true),
        Canonical::BigInt
    );
    assert_eq!(
        column_canonical(ora, "NUMBER(12,2)", None, false),
        Canonical::Decimal(Some((12, 2)))
    );
    assert_eq!(
        column_canonical(DatabaseKind::Postgres, "numeric(10,0)", None, false),
        Canonical::Decimal(Some((10, 0)))
    );
}

#[tokio::test]
#[ignore]
async fn transfer_live_oracle_native_packages() {
    let (url, system) = (required_url("ORACLE"), required_url("ORACLE_SYSTEM"));
    let pool = create_pool_state();
    let admin =
        create_adapter_from_string(DatabaseKind::Oracle, &system, None, pool.clone()).unwrap();
    for user in ["TR_SRC", "TR_DST"] {
        let _ = admin
            .execute_query(&format!("DROP USER {user} CASCADE"))
            .await;
        exec_all(admin.as_ref(), &[
            &format!("CREATE USER {user} IDENTIFIED BY l8dbtest QUOTA UNLIMITED ON USERS"),
            &format!("GRANT CREATE SESSION, CREATE TABLE, CREATE SEQUENCE, CREATE PROCEDURE, CREATE VIEW TO {user}"),
        ]).await;
    }
    exec_all(admin.as_ref(), &[
        "CREATE TABLE TR_SRC.KUNDE (ID NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, NAME VARCHAR2(40) NOT NULL, SALDO NUMBER(14,4), ANGELEGT DATE DEFAULT SYSDATE)",
        "CREATE TABLE TR_SRC.AUFTRAG (ID NUMBER(10) PRIMARY KEY, KUNDE_ID NUMBER NOT NULL REFERENCES TR_SRC.KUNDE(ID), BETRAG NUMBER(12,2))",
        "INSERT INTO TR_SRC.KUNDE (NAME, SALDO, ANGELEGT) SELECT 'Kunde ' || LEVEL, LEVEL * 1.2345, DATE '2024-01-01' + LEVEL FROM DUAL CONNECT BY LEVEL <= 300",
        "INSERT INTO TR_SRC.AUFTRAG SELECT LEVEL, MOD(LEVEL, 300) + 1, LEVEL / 7 FROM DUAL CONNECT BY LEVEL <= 2500",
        "CREATE SEQUENCE TR_SRC.BELEG_SEQ START WITH 500",
        "CREATE OR REPLACE VIEW TR_SRC.GROSSE_AUFTRAEGE AS SELECT * FROM TR_SRC.AUFTRAG WHERE BETRAG > 100",
    ]).await;
    let src = create_adapter_from_string(
        DatabaseKind::Oracle,
        &url.replace("l8db:l8dbtest", "TR_SRC:l8dbtest"),
        None,
        pool.clone(),
    )
    .unwrap();
    for sql in [
        "CREATE OR REPLACE PACKAGE TR_SRC.KONTO AS\n  FUNCTION SALDO_VON(P_ID NUMBER) RETURN NUMBER;\n  ZAEHLER NUMBER := 0;\nEND KONTO;",
        "CREATE OR REPLACE PACKAGE BODY TR_SRC.KONTO AS\n  FUNCTION SALDO_VON(P_ID NUMBER) RETURN NUMBER IS\n    V NUMBER;\n  BEGIN\n    ZAEHLER := ZAEHLER + 1;\n    SELECT SALDO INTO V FROM TR_SRC.KUNDE WHERE ID = P_ID;\n    RETURN V;\n  END;\nEND KONTO;",
    ] {
        let results = src.execute_script(sql).await.unwrap();
        assert!(results.iter().all(|r| r.success), "{results:?}");
    }
    let _ = scalar(src.as_ref(), "SELECT TR_SRC.BELEG_SEQ.NEXTVAL FROM DUAL").await;

    let source = endpoint(
        DatabaseKind::Oracle,
        &url.replace("l8db:l8dbtest", "TR_SRC:l8dbtest"),
    );
    let target = endpoint(
        DatabaseKind::Oracle,
        &url.replace("l8db:l8dbtest", "TR_DST:l8dbtest"),
    );
    let request = PlanRequest {
        source: source.clone(),
        schemas: vec![SchemaPair {
            source: "TR_SRC".into(),
            target: "TR_DST".into(),
            tables: None,
        }],
        fold_names: true,
        replace: false,
        mirror: false,
        content: Content::All,
    };
    let mut plan = plan(&target, &request, pool.clone()).await.unwrap();
    assert!(plan.native && !plan.atomic);
    assert_eq!(plan.before_load.len(), 1, "{:?}", plan.before_load);
    let catalog = src
        .schema_catalog(
            "TR_SRC",
            &[
                "table",
                "constraint",
                "sequence",
                "view",
                "package",
                "package_body",
            ]
            .map(String::from),
        )
        .await
        .unwrap();
    let requalify = |ddl: &str| {
        ddl.replace("\"TR_SRC\"", "\"TR_DST\"")
            .replace("TR_SRC.", "TR_DST.")
    };
    let pick = |kinds: &[&str]| -> Vec<Statement> {
        let mut objects: Vec<_> = catalog
            .iter()
            .filter(|o| kinds.contains(&o.object_type.as_str()))
            .collect();
        objects.sort_by_key(|o| {
            (
                kinds.iter().position(|k| *k == o.object_type),
                o.ddl.contains("FOREIGN KEY"),
            )
        });
        objects
            .into_iter()
            .map(|o| match o.object_type.as_str() {
                "constraint" | "package_body" => Statement::plain(requalify(&o.ddl)),
                kind => Statement::object(requalify(&o.ddl), kind, "TR_DST", &o.name),
            })
            .collect()
    };
    plan.pre_data = pick(&["sequence", "table"]);
    plan.post_data = pick(&["constraint", "view", "package", "package_body"]);

    let mut broken = plan.clone();
    broken.post_data.push(Statement::plain(
        "CREATE INDEX TR_DST.KAPUTT ON TR_DST.GIBTSNICHT (X)",
    ));
    let failed = run(
        &target,
        &RunRequest {
            source: source.clone(),
            plan: broken,
        },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap();
    assert!(failed.rolled_back, "{failed:?}");
    assert!(failed.leftovers.is_empty(), "{:?}", failed.leftovers);
    let left = scalar(
        admin.as_ref(),
        "SELECT COUNT(*) FROM all_objects WHERE owner = 'TR_DST'",
    )
    .await
    .unwrap();
    assert_eq!(
        left, "0",
        "compensation must remove tables, views, sequences and packages"
    );

    let done = run(
        &target,
        &RunRequest { source, plan },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap();
    assert_eq!(done.error, None, "{done:?}");
    assert_eq!(done.rows, 2800);
    let dst = create_adapter_from_string(
        DatabaseKind::Oracle,
        &target.connection_string,
        None,
        pool.clone(),
    )
    .unwrap();
    assert_eq!(
        scalar(
            dst.as_ref(),
            "SELECT TO_CHAR(TR_DST.KONTO.SALDO_VON(7)) FROM DUAL"
        )
        .await
        .unwrap(),
        "8.6415"
    );
    assert_eq!(
        scalar(dst.as_ref(), "SELECT COUNT(*) FROM TR_DST.GROSSE_AUFTRAEGE")
            .await
            .unwrap(),
        scalar(src.as_ref(), "SELECT COUNT(*) FROM TR_SRC.GROSSE_AUFTRAEGE")
            .await
            .unwrap()
    );
    assert_eq!(
        scalar(admin.as_ref(), "SELECT generation_type FROM all_tab_identity_cols WHERE owner = 'TR_DST' AND table_name = 'KUNDE'").await.unwrap(),
        "ALWAYS"
    );
    exec_all(
        dst.as_ref(),
        &["INSERT INTO TR_DST.KUNDE (NAME) VALUES ('neu')"],
    )
    .await;
    assert_eq!(
        scalar(dst.as_ref(), "SELECT MAX(ID) FROM TR_DST.KUNDE")
            .await
            .unwrap(),
        "301"
    );
    let next: i64 = scalar(dst.as_ref(), "SELECT TR_DST.BELEG_SEQ.NEXTVAL FROM DUAL")
        .await
        .unwrap()
        .parse()
        .unwrap();
    assert!(next > 500, "{next}");
    assert_eq!(
        scalar(
            dst.as_ref(),
            "SELECT TO_CHAR(ANGELEGT, 'YYYY-MM-DD') FROM TR_DST.KUNDE WHERE ID = 1"
        )
        .await
        .unwrap(),
        "2024-01-02"
    );
    for user in ["TR_SRC", "TR_DST"] {
        let _ = admin
            .execute_query(&format!("DROP USER {user} CASCADE"))
            .await;
    }
}

async fn oracle_state(admin: &dyn DatabaseAdapter, owner: &str) -> Vec<String> {
    let mut state = Vec::new();
    for sql in [
        "SELECT 'O ' || object_type || ' ' || object_name || ' ' || status AS x FROM all_objects WHERE owner = '{o}' AND object_name NOT LIKE 'SYS\\_%' ESCAPE '\\' ORDER BY 1",
        "SELECT 'C ' || table_name || ' ' || constraint_name || ' ' || constraint_type || ' ' || status || ' ' || validated AS x FROM all_constraints WHERE owner = '{o}' AND constraint_name NOT LIKE 'SYS\\_%' ESCAPE '\\' ORDER BY 1",
        "SELECT 'I ' || table_name || ' ' || index_name || ' ' || uniqueness || ' ' || status || ' ' || funcidx_status AS x FROM all_indexes WHERE owner = '{o}' AND index_name NOT LIKE 'SYS\\_%' ESCAPE '\\' ORDER BY 1",
        "SELECT 'T ' || trigger_name || ' ' || table_name || ' ' || status AS x FROM all_triggers WHERE owner = '{o}' ORDER BY 1",
        "SELECT 'G ' || grantee || ' ' || privilege || ' ' || table_name || ' ' || grantable AS x FROM dba_tab_privs WHERE owner = '{o}' ORDER BY 1",
        "SELECT 'S ' || table_name || ' ' || column_name || ' ' || data_type || ' ' || nullable AS x FROM all_tab_columns WHERE owner = '{o}' ORDER BY 1",
        "SELECT 'L ' || master || ' ' || primary_key AS x FROM all_mview_logs WHERE log_owner = '{o}' ORDER BY 1",
    ] {
        let result = admin
            .execute_query(&sql.replace("{o}", owner))
            .await
            .unwrap_or_else(|e| panic!("{sql}: {e}"));
        state.extend(
            result
                .rows
                .iter()
                .filter_map(|row| row.get("X").and_then(super::super::export::value_text)),
        );
    }
    state
}

#[tokio::test]
#[ignore]
async fn transfer_live_oracle_overwrite_restores_previous_state() {
    let (url, system) = (required_url("ORACLE"), required_url("ORACLE_SYSTEM"));
    let bulk: usize = std::env::var("L8DB_TR_ORACLE_BACKUP_TABLES")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(150);
    let pool = create_pool_state();
    let admin =
        create_adapter_from_string(DatabaseKind::Oracle, &system, None, pool.clone()).unwrap();
    for user in ["TR_BK_SRC", "TR_BK_DST"] {
        let _ = admin
            .execute_query(&format!("DROP USER {user} CASCADE"))
            .await;
        exec_all(admin.as_ref(), &[
            &format!("CREATE USER {user} IDENTIFIED BY l8dbtest QUOTA UNLIMITED ON USERS"),
            &format!("GRANT CREATE SESSION, CREATE TABLE, CREATE SEQUENCE, CREATE PROCEDURE, CREATE VIEW, CREATE TRIGGER, CREATE MATERIALIZED VIEW, CREATE SYNONYM, CREATE TYPE TO {user}"),
        ]).await;
    }
    exec_all(admin.as_ref(), &[
        "CREATE TABLE TR_BK_SRC.KUNDE (ID NUMBER CONSTRAINT KUNDE_PK PRIMARY KEY, NAME VARCHAR2(40) CONSTRAINT KUNDE_NAME_NN NOT NULL, SALDO NUMBER(14,4))",
        "CREATE TABLE TR_BK_SRC.AUFTRAG (ID NUMBER(10) CONSTRAINT AUFTRAG_PK PRIMARY KEY, KUNDE_ID NUMBER NOT NULL CONSTRAINT AUFTRAG_KUNDE_FK REFERENCES TR_BK_SRC.KUNDE(ID), BETRAG NUMBER(12,2) CONSTRAINT AUFTRAG_BETRAG_CK CHECK (BETRAG >= 0))",
        "INSERT INTO TR_BK_SRC.KUNDE SELECT LEVEL, 'Neu ' || LEVEL, LEVEL FROM DUAL CONNECT BY LEVEL <= 300",
        "INSERT INTO TR_BK_SRC.AUFTRAG SELECT LEVEL, MOD(LEVEL, 300) + 1, LEVEL / 7 FROM DUAL CONNECT BY LEVEL <= 2500",
        "CREATE SEQUENCE TR_BK_SRC.BELEG_SEQ START WITH 9000",
        "CREATE OR REPLACE VIEW TR_BK_SRC.GROSSE_AUFTRAEGE AS SELECT * FROM TR_BK_SRC.AUFTRAG WHERE BETRAG > 100",
        "CREATE TABLE TR_BK_DST.KUNDE (ID NUMBER CONSTRAINT KUNDE_PK PRIMARY KEY, NAME VARCHAR2(40) CONSTRAINT KUNDE_NAME_NN NOT NULL, ALT VARCHAR2(10), NOTIZ CLOB)",
        "CREATE TABLE TR_BK_DST.AUFTRAG (ID NUMBER(10) CONSTRAINT AUFTRAG_PK PRIMARY KEY, KUNDE_ID NUMBER NOT NULL CONSTRAINT AUFTRAG_KUNDE_FK REFERENCES TR_BK_DST.KUNDE(ID), BETRAG NUMBER(12,2) CONSTRAINT AUFTRAG_BETRAG_CK CHECK (BETRAG >= 0))",
        "CREATE INDEX TR_BK_DST.AUFTRAG_KUNDE_IX ON TR_BK_DST.AUFTRAG (KUNDE_ID)",
        "CREATE TABLE TR_BK_DST.ARCHIV (ID NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, INHALT CLOB, NR NUMBER, CONSTRAINT ARCHIV_NR_UQ UNIQUE (NR) DISABLE)",
        "CREATE TABLE TR_BK_DST.SORTIERT (ID NUMBER, CONSTRAINT SORTIERT_PK PRIMARY KEY (ID)) ORGANIZATION INDEX",
        "INSERT INTO TR_BK_DST.KUNDE SELECT LEVEL, 'Alt ' || LEVEL, 'x', RPAD('n', 5000, 'n') FROM DUAL CONNECT BY LEVEL <= 40",
        "INSERT INTO TR_BK_DST.AUFTRAG SELECT LEVEL, MOD(LEVEL, 40) + 1, LEVEL FROM DUAL CONNECT BY LEVEL <= 500",
        "INSERT INTO TR_BK_DST.ARCHIV (INHALT) SELECT 'Archiv ' || LEVEL FROM DUAL CONNECT BY LEVEL <= 25",
        "CREATE SEQUENCE TR_BK_DST.BELEG_SEQ START WITH 700 INCREMENT BY 5 CACHE 20",
        "CREATE MATERIALIZED VIEW LOG ON TR_BK_DST.KUNDE WITH PRIMARY KEY, ROWID (ALT) INCLUDING NEW VALUES",
        "CREATE MATERIALIZED VIEW TR_BK_DST.KUNDE_MV REFRESH FAST ON DEMAND AS SELECT ID, ALT FROM TR_BK_DST.KUNDE",
        "CREATE OR REPLACE VIEW TR_BK_DST.GROSSE_AUFTRAEGE AS SELECT ID, BETRAG FROM TR_BK_DST.AUFTRAG WHERE BETRAG > 400",
        "CREATE OR REPLACE SYNONYM TR_BK_DST.KD FOR TR_BK_DST.KUNDE",
        "CREATE OR REPLACE TYPE TR_BK_DST.PAAR AS OBJECT (A NUMBER, B NUMBER)",
        "GRANT SELECT, UPDATE ON TR_BK_DST.KUNDE TO TR_BK_SRC",
        "GRANT SELECT ON TR_BK_DST.GROSSE_AUFTRAEGE TO TR_BK_SRC WITH GRANT OPTION",
    ]).await;
    let _ = admin
        .execute_query("CREATE OR REPLACE FORCE VIEW TR_BK_DST.NUR_ALT AS SELECT K.ID, TR_BK_DST.DOPPELT(K.ID) AS D FROM TR_BK_DST.KUNDE K")
        .await;
    let script = |sql: String| {
        let admin = admin.as_ref();
        async move {
            let results = admin.execute_script(&sql).await.unwrap();
            assert!(results.iter().all(|r| r.success), "{sql}: {results:?}");
        }
    };
    for sql in [
        "CREATE OR REPLACE FUNCTION TR_BK_DST.DOPPELT(P NUMBER) RETURN NUMBER DETERMINISTIC IS\nBEGIN\n  RETURN P * 2;\nEND;",
        "CREATE OR REPLACE PACKAGE TR_BK_DST.KONTO AS\n  FUNCTION ALT_VON(P_ID NUMBER) RETURN VARCHAR2;\nEND KONTO;",
        "CREATE OR REPLACE PACKAGE BODY TR_BK_DST.KONTO AS\n  FUNCTION ALT_VON(P_ID NUMBER) RETURN VARCHAR2 IS\n    V VARCHAR2(40);\n  BEGIN\n    SELECT NAME INTO V FROM TR_BK_DST.KUNDE WHERE ID = P_ID;\n    RETURN V;\n  END;\nEND KONTO;",
        "CREATE OR REPLACE TRIGGER TR_BK_DST.KUNDE_BI BEFORE INSERT ON TR_BK_DST.KUNDE FOR EACH ROW\nBEGIN\n  :NEW.ALT := NVL(:NEW.ALT, 'trg');\nEND;",
        "CREATE OR REPLACE TRIGGER TR_BK_DST.AUFTRAG_AUS BEFORE DELETE ON TR_BK_DST.AUFTRAG\nBEGIN\n  NULL;\nEND;",
        "CREATE OR REPLACE PACKAGE TR_BK_SRC.KONTO AS\n  FUNCTION SALDO_VON(P_ID NUMBER) RETURN NUMBER;\nEND KONTO;",
        "CREATE OR REPLACE PACKAGE BODY TR_BK_SRC.KONTO AS\n  FUNCTION SALDO_VON(P_ID NUMBER) RETURN NUMBER IS\n    V NUMBER;\n  BEGIN\n    SELECT SALDO INTO V FROM TR_BK_SRC.KUNDE WHERE ID = P_ID;\n    RETURN V;\n  END;\nEND KONTO;",
    ] {
        script(sql.to_string()).await;
    }
    exec_all(
        admin.as_ref(),
        &[
            "ALTER TRIGGER TR_BK_DST.AUFTRAG_AUS DISABLE",
            "CREATE INDEX TR_BK_DST.KUNDE_DOPPELT_IX ON TR_BK_DST.KUNDE (TR_BK_DST.DOPPELT(ID))",
            "GRANT EXECUTE ON TR_BK_DST.KONTO TO TR_BK_SRC",
        ],
    )
    .await;
    script(format!(
        "BEGIN\n  FOR I IN 1..{bulk} LOOP\n    EXECUTE IMMEDIATE 'CREATE TABLE TR_BK_DST.MASSE_' || I || ' (ID NUMBER CONSTRAINT MASSE_' || I || '_PK PRIMARY KEY, V VARCHAR2(20) CONSTRAINT MASSE_' || I || '_CK CHECK (V IS NOT NULL), W NUMBER)';\n    EXECUTE IMMEDIATE 'CREATE INDEX TR_BK_DST.MASSE_' || I || '_IX ON TR_BK_DST.MASSE_' || I || ' (W)';\n    EXECUTE IMMEDIATE 'INSERT INTO TR_BK_DST.MASSE_' || I || ' VALUES (1, ''a'', ' || I || ')';\n  END LOOP;\n  COMMIT;\n  DBMS_UTILITY.COMPILE_SCHEMA('TR_BK_DST', FALSE);\nEND;"
    ))
    .await;
    let rows = |table: &'static str| {
        let admin = admin.as_ref();
        async move {
            scalar(admin, &format!("SELECT COUNT(*) FROM TR_BK_DST.{table}"))
                .await
                .unwrap()
        }
    };
    let before = oracle_state(admin.as_ref(), "TR_BK_DST").await;
    assert!(
        before.contains(&"T AUFTRAG_AUS AUFTRAG DISABLED".to_string()),
        "{before:?}"
    );
    assert!(before.contains(&"L KUNDE YES".to_string()), "{before:?}");
    assert!(
        !before.iter().any(|line| line.contains("INVALID")),
        "{before:?}"
    );

    let src = create_adapter_from_string(
        DatabaseKind::Oracle,
        &url.replace("l8db:l8dbtest", "TR_BK_SRC:l8dbtest"),
        None,
        pool.clone(),
    )
    .unwrap();
    let source = endpoint(
        DatabaseKind::Oracle,
        &url.replace("l8db:l8dbtest", "TR_BK_SRC:l8dbtest"),
    );
    let catalog = src
        .schema_catalog(
            "TR_BK_SRC",
            &[
                "table",
                "constraint",
                "sequence",
                "view",
                "package",
                "package_body",
            ]
            .map(String::from),
        )
        .await
        .unwrap();
    let requalify = |ddl: &str| {
        ddl.replace("\"TR_BK_SRC\"", "\"TR_BK_DST\"")
            .replace("TR_BK_SRC.", "TR_BK_DST.")
    };
    let pick = |kinds: &[&str], only: Option<&str>| -> Vec<Statement> {
        let mut objects: Vec<_> = catalog
            .iter()
            .filter(|o| kinds.contains(&o.object_type.as_str()))
            .filter(|o| only.is_none_or(|t| o.name == t || o.parent.as_deref() == Some(t)))
            .collect();
        objects.sort_by_key(|o| {
            (
                kinds.iter().position(|k| *k == o.object_type),
                o.ddl.contains("FOREIGN KEY"),
            )
        });
        objects
            .into_iter()
            .map(|o| match o.object_type.as_str() {
                "constraint" | "package_body" => Statement::plain(requalify(&o.ddl)),
                kind => Statement::object(requalify(&o.ddl), kind, "TR_BK_DST", &o.name),
            })
            .collect()
    };
    let kaputt = Statement::plain("CREATE INDEX TR_BK_DST.KAPUTT ON TR_BK_DST.GIBTSNICHT (X)");

    for (login, tables) in [
        ("TR_BK_DST:l8dbtest", None),
        ("system:l8dbtest", None),
        ("TR_BK_DST:l8dbtest", Some(vec!["AUFTRAG".to_string()])),
    ] {
        let case = format!("{login} {tables:?}");
        let target = endpoint(DatabaseKind::Oracle, &url.replace("l8db:l8dbtest", login));
        let subset = tables.is_some();
        let request = PlanRequest {
            source: source.clone(),
            schemas: vec![SchemaPair {
                source: "TR_BK_SRC".into(),
                target: "TR_BK_DST".into(),
                tables,
            }],
            fold_names: true,
            replace: true,
            mirror: !subset,
            content: Content::All,
        };
        let mut broken = plan(&target, &request, pool.clone()).await.unwrap();
        assert!(broken.native && !broken.atomic && broken.secured, "{case}");
        assert!(
            !broken.warnings.iter().any(|w| w.contains("nicht sichern")),
            "{case}: {:?}",
            broken.warnings
        );
        if subset {
            broken.pre_data = pick(&["table"], Some("AUFTRAG"));
            broken.post_data = pick(&["constraint"], Some("AUFTRAG"));
        } else {
            broken.pre_data = pick(&["sequence", "table"], None);
            broken.post_data = pick(&["constraint", "view", "package", "package_body"], None);
        }
        broken.post_data.push(kaputt.clone());
        let started = std::time::Instant::now();
        let failed = run(
            &target,
            &RunRequest {
                source: source.clone(),
                plan: broken,
            },
            pool.clone(),
            &no_progress,
        )
        .await
        .unwrap();
        eprintln!(
            "oracle backup: {case}, {bulk} Massentabellen, Fehlschlag samt Wiederherstellung {:?}",
            started.elapsed()
        );
        assert!(
            failed
                .error
                .as_deref()
                .is_some_and(|e| e.contains(if subset {
                    "AUFTRAG_KUNDE_FK"
                } else {
                    "GIBTSNICHT"
                })),
            "{case}: {failed:?}"
        );
        assert!(
            failed.leftovers.is_empty(),
            "{case}: {:?}",
            failed.leftovers
        );
        assert!(
            failed.secured && failed.rolled_back && !failed.kept,
            "{case}: {failed:?}"
        );
        let after = oracle_state(admin.as_ref(), "TR_BK_DST").await;
        assert_eq!(before, after, "{case}");
        assert_eq!(rows("KUNDE").await, "40", "{case}");
        assert_eq!(rows("AUFTRAG").await, "500", "{case}");
        assert_eq!(rows("ARCHIV").await, "25", "{case}");
        assert_eq!(rows("KUNDE_MV").await, "40", "{case}");
        assert_eq!(rows("MASSE_1").await, "1", "{case}");
        assert_eq!(
            scalar(
                admin.as_ref(),
                "SELECT TR_BK_DST.KONTO.ALT_VON(7) || '/' || D FROM TR_BK_DST.NUR_ALT WHERE ID = 7"
            )
            .await
            .unwrap(),
            "Alt 7/14",
            "{case}"
        );
        let next: i64 = scalar(
            admin.as_ref(),
            "SELECT TR_BK_DST.BELEG_SEQ.NEXTVAL FROM DUAL",
        )
        .await
        .unwrap()
        .parse()
        .unwrap();
        assert!(
            (700..9000).contains(&next) && next % 5 == 0,
            "{case}: {next}"
        );
        assert!(
            started.elapsed() < std::time::Duration::from_secs(120),
            "{case}"
        );
    }

    let target = endpoint(
        DatabaseKind::Oracle,
        &url.replace("l8db:l8dbtest", "TR_BK_DST:l8dbtest"),
    );
    let request = PlanRequest {
        source: source.clone(),
        schemas: vec![SchemaPair {
            source: "TR_BK_SRC".into(),
            target: "TR_BK_DST".into(),
            tables: None,
        }],
        fold_names: true,
        replace: true,
        mirror: true,
        content: Content::All,
    };
    let mut good = plan(&target, &request, pool.clone()).await.unwrap();
    good.pre_data = pick(&["sequence", "table"], None);
    good.post_data = pick(&["constraint", "view", "package", "package_body"], None);
    let started = std::time::Instant::now();
    let done = run(
        &target,
        &RunRequest {
            source: source.clone(),
            plan: good,
        },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap();
    eprintln!(
        "oracle backup: Erfolg samt Entfernen der Sicherung {:?}",
        started.elapsed()
    );
    assert_eq!(done.error, None, "{done:?}");
    assert!(done.committed && done.secured, "{done:?}");
    assert!(
        !done.warnings.iter().any(|w| w.contains("Sicherung")),
        "{:?}",
        done.warnings
    );
    assert_eq!(done.rows, 2800);
    let state = oracle_state(admin.as_ref(), "TR_BK_DST").await;
    assert!(!state.iter().any(|line| line.contains("L8B$")), "{state:?}");
    assert!(
        !state
            .iter()
            .any(|line| line.contains("MASSE_") || line.contains("ARCHIV")),
        "{state:?}"
    );
    assert_eq!(rows("KUNDE").await, "300");
    assert_eq!(
        scalar(
            admin.as_ref(),
            "SELECT TO_CHAR(TR_BK_DST.KONTO.SALDO_VON(7)) FROM DUAL"
        )
        .await
        .unwrap(),
        "7"
    );

    exec_all(
        admin.as_ref(),
        &[
            "CREATE OR REPLACE TYPE TR_BK_DST.PAAR AS OBJECT (A NUMBER, B NUMBER)",
            "CREATE TABLE TR_BK_DST.MIT_TYP (ID NUMBER, P TR_BK_DST.PAAR)",
        ],
    )
    .await;
    let blocked = plan(&target, &request, pool.clone()).await.unwrap();
    assert!(!blocked.secured);
    assert!(
        blocked
            .warnings
            .iter()
            .any(|w| w.contains("nicht sichern") && w.contains("MIT_TYP.P")),
        "{:?}",
        blocked.warnings
    );
    for user in ["TR_BK_SRC", "TR_BK_DST"] {
        let _ = admin
            .execute_query(&format!("DROP USER {user} CASCADE"))
            .await;
    }
}

#[tokio::test]
#[ignore]
async fn transfer_live_clickhouse_overwrite_restores_previous_state() {
    let url = required_url("CLICKHOUSE");
    let lab = Lab::new("ch-backup");
    let source_url = lab.url("sqlite", "source.sqlite");
    seed_source(&source_url).await;
    let pool = create_pool_state();
    let ch =
        create_adapter_from_string(DatabaseKind::Clickhouse, &url, None, pool.clone()).unwrap();
    exec_all(
        ch.as_ref(),
        &[
            "DROP DATABASE IF EXISTS tr_bk",
            "CREATE DATABASE tr_bk",
            "CREATE TABLE tr_bk.customer (alt Int32) ENGINE = MergeTree ORDER BY alt",
            "CREATE TABLE tr_bk.orders (legacy String) ENGINE = MergeTree ORDER BY legacy",
            "CREATE TABLE tr_bk.extra (x Int32) ENGINE = MergeTree ORDER BY x",
            "CREATE VIEW tr_bk.alt AS SELECT alt * 2 AS doppelt FROM tr_bk.customer",
            "INSERT INTO tr_bk.customer VALUES (1), (2), (3)",
            "INSERT INTO tr_bk.orders VALUES ('a'), ('b')",
            "INSERT INTO tr_bk.extra VALUES (7)",
        ],
    )
    .await;
    let state = || {
        let ch = ch.as_ref();
        async move {
            scalar(ch, "SELECT arrayStringConcat(arraySort(groupArray(concat(name, ':', engine, ':', ifNull(toString(total_rows), '-')))), ',') FROM system.tables WHERE database = 'tr_bk'")
                .await
                .unwrap_or_default()
        }
    };
    let before = state().await;
    assert_eq!(
        before,
        "alt:View:-,customer:MergeTree:3,extra:MergeTree:1,orders:MergeTree:2"
    );
    let target = endpoint(DatabaseKind::Clickhouse, &url);
    let source = endpoint(DatabaseKind::Sqlite, &source_url);
    let request = |mirror: bool| PlanRequest {
        source: source.clone(),
        schemas: vec![SchemaPair {
            source: "main".into(),
            target: "tr_bk".into(),
            tables: None,
        }],
        fold_names: true,
        replace: true,
        mirror,
        content: Content::All,
    };
    for mirror in [false, true] {
        let mut broken = plan(&target, &request(mirror), pool.clone()).await.unwrap();
        assert!(!broken.atomic && broken.secured, "{:?}", broken.warnings);
        broken.post_data.push(Statement::plain(
            "ALTER TABLE tr_bk.gibtsnicht ADD COLUMN x Int8",
        ));
        let started = std::time::Instant::now();
        let failed = run(
            &target,
            &RunRequest {
                source: source.clone(),
                plan: broken,
            },
            pool.clone(),
            &no_progress,
        )
        .await
        .unwrap();
        eprintln!(
            "clickhouse backup: mirror={mirror}, Fehlschlag samt Wiederherstellung {:?}",
            started.elapsed()
        );
        assert!(
            failed
                .error
                .as_deref()
                .is_some_and(|e| e.contains("gibtsnicht")),
            "{failed:?}"
        );
        assert!(failed.leftovers.is_empty(), "{:?}", failed.leftovers);
        assert!(
            failed.secured && failed.rolled_back && !failed.kept,
            "{failed:?}"
        );
        assert_eq!(state().await, before, "mirror={mirror}");
        assert_eq!(
            scalar(ch.as_ref(), "SELECT sum(doppelt) FROM tr_bk.alt")
                .await
                .unwrap(),
            "12"
        );
    }
    let good = plan(&target, &request(true), pool.clone()).await.unwrap();
    let done = run(
        &target,
        &RunRequest {
            source: source.clone(),
            plan: good,
        },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap();
    assert_eq!(done.error, None, "{done:?}");
    assert!(done.committed && done.secured, "{done:?}");
    assert!(
        !done.warnings.iter().any(|w| w.contains("Sicherung")),
        "{:?}",
        done.warnings
    );
    let after = state().await;
    assert!(
        !after.contains("L8B$") && !after.contains("extra") && !after.contains("alt:"),
        "{after}"
    );
    assert!(after.contains("customer:MergeTree:50"), "{after}");

    exec_all(
        ch.as_ref(),
        &[
            "CREATE TABLE tr_bk.ziel (id Int64) ENGINE = MergeTree ORDER BY id",
            "CREATE MATERIALIZED VIEW tr_bk.mv TO tr_bk.ziel AS SELECT id FROM tr_bk.customer",
        ],
    )
    .await;
    let blocked = plan(&target, &request(true), pool.clone()).await.unwrap();
    assert!(!blocked.secured);
    assert!(
        blocked
            .warnings
            .iter()
            .any(|w| w.contains("nicht sichern") && w.contains("tr_bk.mv")),
        "{:?}",
        blocked.warnings
    );
    exec_all(ch.as_ref(), &["DROP DATABASE IF EXISTS tr_bk"]).await;
}

#[tokio::test]
#[ignore]
async fn transfer_live_mysql_overwrite_restores_previous_state() {
    let url = required_url("MYSQL");
    let lab = Lab::new("mysql-backup");
    let source_url = lab.url("sqlite", "source.sqlite");
    seed_source(&source_url).await;
    let pool = create_pool_state();
    let my = create_adapter_from_string(DatabaseKind::Mysql, &url, None, pool.clone()).unwrap();
    exec_all(
        my.as_ref(),
        &["DROP DATABASE IF EXISTS tr_bk", "CREATE DATABASE tr_bk"],
    )
    .await;
    let target = endpoint(DatabaseKind::Mysql, &url);
    let source = endpoint(DatabaseKind::Sqlite, &source_url);
    let request = |replace: bool, mirror: bool| PlanRequest {
        source: source.clone(),
        schemas: vec![SchemaPair {
            source: "main".into(),
            target: "tr_bk".into(),
            tables: None,
        }],
        fold_names: true,
        replace,
        mirror,
        content: Content::All,
    };
    let first = plan(&target, &request(false, false), pool.clone())
        .await
        .unwrap();
    let seeded = run(
        &target,
        &RunRequest {
            source: source.clone(),
            plan: first,
        },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap();
    assert_eq!(seeded.error, None, "{seeded:?}");
    exec_all(
        my.as_ref(),
        &[
            "DELETE FROM tr_bk.orders WHERE id > 30",
            "ALTER TABLE tr_bk.customer ADD COLUMN alt INT DEFAULT 7, ADD CONSTRAINT customer_alt_ck CHECK (alt > 0)",
            "CREATE TABLE tr_bk.extra (id INT PRIMARY KEY, customer_id INT, CONSTRAINT extra_customer_fk FOREIGN KEY (customer_id) REFERENCES tr_bk.customer (id))",
            "INSERT INTO tr_bk.extra VALUES (1, 1)",
            "CREATE TRIGGER tr_bk.orders_bi BEFORE INSERT ON tr_bk.orders FOR EACH ROW SET NEW.note = COALESCE(NEW.note, 'trg')",
            "CREATE FUNCTION tr_bk.doppelt(p INT) RETURNS INT DETERMINISTIC RETURN p * 2",
            "CREATE VIEW tr_bk.alt_v AS SELECT id, tr_bk.doppelt(alt) AS d FROM tr_bk.customer",
        ],
    )
    .await
    ;
    let state = || {
        let my = my.as_ref();
        async move {
            let mut lines = Vec::new();
            for sql in [
                "SELECT CONCAT('T ', TABLE_NAME, ' ', TABLE_TYPE) AS x FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'tr_bk' ORDER BY 1",
                "SELECT CONCAT('C ', TABLE_NAME, ' ', CONSTRAINT_NAME, ' ', CONSTRAINT_TYPE) AS x FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = 'tr_bk' ORDER BY 1",
                "SELECT CONCAT('R ', TABLE_NAME, ' ', CONSTRAINT_NAME, ' ', REFERENCED_TABLE_NAME, ' ', DELETE_RULE) AS x FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = 'tr_bk' ORDER BY 1",
                "SELECT CONCAT('G ', TRIGGER_NAME, ' ', EVENT_OBJECT_TABLE) AS x FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = 'tr_bk' ORDER BY 1",
                "SELECT CONCAT('P ', ROUTINE_TYPE, ' ', ROUTINE_NAME) AS x FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = 'tr_bk' ORDER BY 1",
                "SELECT CONCAT('I ', TABLE_NAME, ' ', INDEX_NAME, ' ', COLUMN_NAME) AS x FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = 'tr_bk' ORDER BY 1",
                "SELECT CONCAT('N ', (SELECT COUNT(*) FROM tr_bk.customer), ' ', (SELECT COUNT(*) FROM tr_bk.orders), ' ', (SELECT COUNT(*) FROM tr_bk.extra), ' ', (SELECT SUM(d) FROM tr_bk.alt_v)) AS x",
            ] {
                let result = my
                    .execute_query(sql)
                    .await
                    .unwrap_or_else(|e| panic!("{sql}: {e}"));
                lines.extend(
                    result
                        .rows
                        .iter()
                        .filter_map(|row| row.get("x").and_then(super::super::export::value_text)),
                );
            }
            lines
        }
    };
    let before = state().await;
    assert!(before.contains(&"N 50 30 1 700".to_string()), "{before:?}");
    assert!(
        before.iter().any(|l| l.starts_with("R orders ")),
        "{before:?}"
    );
    assert!(
        before.contains(&"G orders_bi orders".to_string()),
        "{before:?}"
    );

    for mirror in [false, true] {
        let mut broken = plan(&target, &request(true, mirror), pool.clone())
            .await
            .unwrap();
        assert!(!broken.atomic && broken.secured, "{:?}", broken.warnings);
        broken.post_data.push(Statement::plain(
            "CREATE INDEX kaputt ON tr_bk.gibtsnicht (x)",
        ));
        let started = std::time::Instant::now();
        let failed = run(
            &target,
            &RunRequest {
                source: source.clone(),
                plan: broken,
            },
            pool.clone(),
            &no_progress,
        )
        .await
        .unwrap();
        eprintln!(
            "mysql backup: mirror={mirror}, Fehlschlag samt Wiederherstellung {:?}",
            started.elapsed()
        );
        assert!(
            failed
                .error
                .as_deref()
                .is_some_and(|e| e.contains("gibtsnicht")),
            "{failed:?}"
        );
        assert!(failed.leftovers.is_empty(), "{:?}", failed.leftovers);
        assert!(
            failed.secured && failed.rolled_back && !failed.kept,
            "{failed:?}"
        );
        assert_eq!(state().await, before, "mirror={mirror}");
    }
    let good = plan(&target, &request(true, true), pool.clone())
        .await
        .unwrap();
    let done = run(
        &target,
        &RunRequest {
            source: source.clone(),
            plan: good,
        },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap();
    assert_eq!(done.error, None, "{done:?}");
    assert!(done.committed && done.secured, "{done:?}");
    assert!(
        !done.warnings.iter().any(|w| w.contains("Sicherung")),
        "{:?}",
        done.warnings
    );
    let tables = scalar(my.as_ref(), "SELECT GROUP_CONCAT(TABLE_NAME ORDER BY TABLE_NAME) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'tr_bk'")
        .await
        .unwrap();
    assert_eq!(tables, "customer,orders,tag");
    assert_eq!(
        scalar(my.as_ref(), "SELECT COUNT(*) FROM tr_bk.orders")
            .await
            .unwrap(),
        "12345"
    );
    exec_all(my.as_ref(), &["DROP DATABASE IF EXISTS tr_bk"]).await;
}

#[tokio::test]
#[ignore]
async fn transfer_live_mssql_snapshot_source() {
    let url = required_url("MSSQL");
    let pool = create_pool_state();
    let master = create_adapter_from_string(DatabaseKind::Mssql, &url, None, pool.clone()).unwrap();
    let _ = master
        .execute_query("DROP DATABASE IF EXISTS tr_snap")
        .await;
    exec_all(
        master.as_ref(),
        &[
            "CREATE DATABASE tr_snap",
            "ALTER DATABASE tr_snap SET ALLOW_SNAPSHOT_ISOLATION ON",
        ],
    )
    .await;
    let snap_url = url.replace("/master", "/tr_snap");
    let snap =
        create_adapter_from_string(DatabaseKind::Mssql, &snap_url, None, pool.clone()).unwrap();
    exec_all(snap.as_ref(), &[
        "CREATE TABLE dbo.konto (id INT IDENTITY(1,1) PRIMARY KEY, betrag MONEY NOT NULL, wert DECIMAL(28,10), stempel DATETIMEOFFSET, flag BIT)",
        "INSERT INTO dbo.konto (betrag, wert, stempel, flag) SELECT TOP 7000 1234.5678, 123456789012345678.0123456789, '2024-05-01T10:00:00+02:00', 1 FROM sys.all_objects a CROSS JOIN sys.all_objects b",
    ]).await;
    let lab = Lab::new("mssql-snap");
    let target_url = lab.url("sqlite", "target.sqlite");
    let source = endpoint(DatabaseKind::Mssql, &snap_url);
    let target = endpoint(DatabaseKind::Sqlite, &target_url);
    let request = PlanRequest {
        source: source.clone(),
        schemas: vec![SchemaPair {
            source: "dbo".into(),
            target: "main".into(),
            tables: None,
        }],
        fold_names: true,
        replace: false,
        mirror: false,
        content: Content::All,
    };
    let plan = plan(&target, &request, pool.clone()).await.unwrap();
    let outcome = run(
        &target,
        &RunRequest { source, plan },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap();
    assert_eq!(outcome.error, None, "{outcome:?}");
    assert!(
        !outcome.warnings.iter().any(|w| w.contains("SNAPSHOT")),
        "{:?}",
        outcome.warnings
    );
    assert_eq!(
        count(&target_url, DatabaseKind::Sqlite, "konto").await,
        7000
    );
    let sqlite =
        create_adapter_from_string(DatabaseKind::Sqlite, &target_url, None, pool.clone()).unwrap();
    assert_eq!(
        scalar(
            sqlite.as_ref(),
            "SELECT CAST(betrag AS TEXT) FROM konto WHERE id = 1"
        )
        .await
        .unwrap(),
        "1234.5678"
    );
    assert_eq!(
        scalar(sqlite.as_ref(), "SELECT stempel FROM konto WHERE id = 1")
            .await
            .unwrap(),
        "2024-05-01 08:00:00.000000"
    );
    let _ = master
        .execute_query("DROP DATABASE IF EXISTS tr_snap")
        .await;
}

#[test]
fn oracle_copy_keeps_exotic_values_lossless() {
    use super::oracle_copy::{bind_type, drop_statement, insert_expr, select_expr, unsupported};
    use oracle::sql_type::OracleType;
    assert_eq!(
        select_expr("T", "TIMESTAMP(6) WITH TIME ZONE"),
        "TO_CHAR(\"T\", 'SYYYY-MM-DD HH24:MI:SS.FF9 TZR TZD')"
    );
    assert_eq!(
        select_expr("T", "TIMESTAMP(6) WITH LOCAL TIME ZONE"),
        "\"T\""
    );
    assert_eq!(
        insert_expr(3, "TIMESTAMP(9) WITH TIME ZONE"),
        "TO_TIMESTAMP_TZ(:3, 'SYYYY-MM-DD HH24:MI:SS.FF9 TZR TZD')"
    );
    assert_eq!(
        select_expr("X", "XMLTYPE"),
        "XMLSERIALIZE(CONTENT \"X\" AS CLOB)"
    );
    assert_eq!(
        insert_expr(1, "XMLTYPE"),
        "XMLPARSE(DOCUMENT :1 WELLFORMED)"
    );
    assert_eq!(insert_expr(2, "JSON"), "JSON(:2)");
    assert_eq!(insert_expr(2, "NUMBER(12,2)"), ":2");
    assert_eq!(
        bind_type(&OracleType::Number(12, 2)),
        Some(OracleType::Number(0, 0))
    );
    assert_eq!(bind_type(&OracleType::BLOB), Some(OracleType::LongRaw));
    assert_eq!(bind_type(&OracleType::Varchar2(10)), None);
    for kind in ["BFILE", "ANYDATA", "VECTOR(3, FLOAT32)", "REF T_ADRESSE"] {
        assert!(unsupported(kind), "{kind}");
    }
    for kind in [
        "T_ADRESSE",
        "SDO_GEOMETRY",
        "XMLTYPE",
        "LONG RAW",
        "INTERVAL DAY(5) TO SECOND(9)",
    ] {
        assert!(!unsupported(kind), "{kind}");
    }
    assert_eq!(
        drop_statement("S", "TABLE", "T"),
        "DROP TABLE \"S\".\"T\" CASCADE CONSTRAINTS PURGE"
    );
    assert_eq!(
        drop_statement("S", "TYPE", "T"),
        "DROP TYPE \"S\".\"T\" FORCE"
    );
    assert_eq!(
        drop_statement("S", "PACKAGE", "P"),
        "DROP PACKAGE \"S\".\"P\""
    );
    assert_eq!(
        drop_statement("S", "JOB", "J"),
        "BEGIN DBMS_SCHEDULER.DROP_JOB('\"S\".\"J\"', TRUE); END;"
    );
}

fn resident_kib() -> u64 {
    std::process::Command::new("ps")
        .args(["-o", "rss=", "-p", &std::process::id().to_string()])
        .output()
        .ok()
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .and_then(|text| text.trim().parse().ok())
        .unwrap_or(0)
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn transfer_live_oracle_bulk_budget() {
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    let (url, system) = (required_url("ORACLE"), required_url("ORACLE_SYSTEM"));
    let rows: u64 = std::env::var("L8DB_TR_ORACLE_PERF_ROWS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(100_000);
    let pool = create_pool_state();
    let admin =
        create_adapter_from_string(DatabaseKind::Oracle, &system, None, pool.clone()).unwrap();
    let columns = "(ID NUMBER(12) PRIMARY KEY, WERT NUMBER, NAME VARCHAR2(60), ZEIT TIMESTAMP(6), ZONE TIMESTAMP WITH TIME ZONE, ROH RAW(16), NOTIZ CLOB)";
    for user in ["TR_PERF_SRC", "TR_PERF_DST"] {
        let _ = admin
            .execute_query(&format!("DROP USER {user} CASCADE"))
            .await;
        exec_all(
            admin.as_ref(),
            &[
                &format!("CREATE USER {user} IDENTIFIED BY l8dbtest QUOTA UNLIMITED ON USERS"),
                &format!("GRANT CREATE SESSION, CREATE TABLE TO {user}"),
            ],
        )
        .await;
    }
    exec_all(admin.as_ref(), &[
        &format!("CREATE TABLE TR_PERF_SRC.MESSUNG {columns}"),
        &format!("INSERT INTO TR_PERF_SRC.MESSUNG SELECT LEVEL, LEVEL / 7, 'Messung ' || LEVEL, TIMESTAMP '2024-01-01 00:00:00' + NUMTODSINTERVAL(LEVEL, 'SECOND'), FROM_TZ(TIMESTAMP '2024-01-01 00:00:00', 'Europe/Berlin') + NUMTODSINTERVAL(LEVEL, 'MINUTE'), HEXTORAW(LPAD(TO_CHAR(LEVEL, 'FMXXXXXXXX'), 32, '0')), CASE WHEN MOD(LEVEL, 10) = 0 THEN TO_CLOB(RPAD('x', 4000, 'y')) END FROM DUAL CONNECT BY LEVEL <= {rows}"),
    ]).await;
    let user = |name: &str| url.replace("l8db:l8dbtest", &format!("{name}:l8dbtest"));
    let source = endpoint(DatabaseKind::Oracle, &user("TR_PERF_SRC"));
    let target = endpoint(DatabaseKind::Oracle, &user("TR_PERF_DST"));
    let request = PlanRequest {
        source: source.clone(),
        schemas: vec![SchemaPair {
            source: "TR_PERF_SRC".into(),
            target: "TR_PERF_DST".into(),
            tables: None,
        }],
        fold_names: true,
        replace: false,
        mirror: false,
        content: Content::All,
    };
    let mut plan = plan(&target, &request, pool.clone()).await.unwrap();
    plan.pre_data = vec![Statement::object(
        format!("CREATE TABLE TR_PERF_DST.MESSUNG {columns}"),
        "table",
        "TR_PERF_DST",
        "MESSUNG",
    )];
    let inserts = || async {
        scalar(
            admin.as_ref(),
            "SELECT TO_CHAR(NVL(SUM(executions), 0)) FROM v$sql WHERE parsing_schema_name = 'TR_PERF_DST' AND sql_text LIKE 'INSERT INTO \"TR_PERF_DST\".\"MESSUNG\"%'",
        )
        .await
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0)
    };
    let objects = || async {
        scalar(
            admin.as_ref(),
            "SELECT TO_CHAR(COUNT(*)) FROM all_objects WHERE owner = 'TR_PERF_DST'",
        )
        .await
        .unwrap_or_default()
    };

    let cancelled_at = Mutex::new(None::<Instant>);
    let cancelled = crate::db::execution::run(
        Some(crate::db::execution::ExecutionOptions {
            job_id: Some("tr-perf-cancel".into()),
            ..Default::default()
        }),
        true,
        run(
            &target,
            &RunRequest {
                source: source.clone(),
                plan: plan.clone(),
            },
            pool.clone(),
            &|progress: Progress| {
                if progress.phase == "data" && progress.rows > 0 {
                    let mut at = cancelled_at.lock().unwrap();
                    if at.is_none() {
                        *at = Some(Instant::now());
                        let _ = crate::db::execution::cancel("tr-perf-cancel");
                    }
                }
            },
        ),
    )
    .await
    .unwrap();
    let reaction = cancelled_at
        .lock()
        .unwrap()
        .expect("data progress before cancel")
        .elapsed();
    assert!(
        cancelled
            .error
            .as_deref()
            .is_some_and(|e| e.contains("abgebrochen")),
        "{cancelled:?}"
    );
    assert!(
        cancelled.rolled_back && cancelled.leftovers.is_empty(),
        "{cancelled:?}"
    );
    assert_eq!(objects().await, "0");
    assert!(
        reaction < Duration::from_secs(2),
        "cancel took {reaction:?}"
    );

    let before = inserts().await;
    let stamps = Mutex::new(Vec::new());
    let baseline = resident_kib();
    let peak = Arc::new(AtomicU64::new(baseline));
    let stop = Arc::new(AtomicBool::new(false));
    let sampler = std::thread::spawn({
        let (peak, stop) = (peak.clone(), stop.clone());
        move || {
            while !stop.load(Ordering::Relaxed) {
                peak.fetch_max(resident_kib(), Ordering::Relaxed);
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    });
    let started = Instant::now();
    let done = run(
        &target,
        &RunRequest { source, plan },
        pool.clone(),
        &|progress: Progress| {
            if progress.phase == "data" && progress.rows > 0 {
                stamps.lock().unwrap().push(Instant::now());
            }
        },
    )
    .await
    .unwrap();
    let elapsed = started.elapsed();
    stop.store(true, Ordering::Relaxed);
    sampler.join().unwrap();
    assert!(done.error.is_none(), "{done:?}");
    assert_eq!(done.rows, rows);

    let digest = |owner: &str| {
        format!(
            "SELECT TO_CHAR(COUNT(*)) || '/' || TO_CHAR(SUM(ID)) || '/' || TO_CHAR(SUM(DBMS_LOB.GETLENGTH(NOTIZ))) || '/' || \
             TO_CHAR(SUM(ORA_HASH(DBMS_LOB.SUBSTR(NOTIZ, 4000, 1)))) || '/' || \
             TO_CHAR(SUM(ORA_HASH(TO_CHAR(WERT) || NAME || TO_CHAR(ZEIT, 'YYYYMMDDHH24MISSFF6') || TO_CHAR(ZONE, 'YYYYMMDDHH24MISSFF6 TZR TZD') || RAWTOHEX(ROH)))) FROM {owner}.MESSUNG"
        )
    };
    assert_eq!(
        scalar(admin.as_ref(), &digest("TR_PERF_SRC")).await,
        scalar(admin.as_ref(), &digest("TR_PERF_DST")).await
    );

    let executions = inserts().await - before;
    let stamps = stamps.into_inner().unwrap();
    let mut gaps: Vec<u128> = stamps
        .windows(2)
        .map(|pair| pair[1].duration_since(pair[0]).as_millis())
        .collect();
    gaps.sort_unstable();
    let pick = |q: f64| {
        gaps.get(((gaps.len().saturating_sub(1)) as f64 * q).round() as usize)
            .copied()
            .unwrap_or_default()
    };
    let (median, p95) = (pick(0.5), pick(0.95));
    let grown = peak.load(Ordering::Relaxed).saturating_sub(baseline) / 1024;
    let throughput = rows as f64 / elapsed.as_secs_f64();
    eprintln!(
        "oracle bulk transfer: {rows} rows in {:.2}s ({throughput:.0} rows/s), batch median {median} ms, p95 {p95} ms, {executions} array inserts, peak RSS +{grown} MiB, cancel reaction {reaction:?}",
        elapsed.as_secs_f64()
    );
    assert!(executions <= rows.div_ceil(500) + 1, "{executions} inserts");
    assert!(grown < 64, "peak RSS grew by {grown} MiB");
    assert!(p95 < 500, "batch p95 {p95} ms");
    assert!(throughput > 5_000.0, "{throughput:.0} rows/s");

    for user in ["TR_PERF_SRC", "TR_PERF_DST"] {
        let _ = admin
            .execute_query(&format!("DROP USER {user} CASCADE"))
            .await;
    }
}

fn shape(table: &SourceTable, defaults: bool) -> String {
    let mut identity: Vec<&String> = table.identity.iter().collect();
    identity.sort();
    let mut generated: Vec<&String> = table.generated.iter().collect();
    generated.sort();
    let mut ordered: Vec<&DetailedColumnInfo> = table.columns.iter().collect();
    ordered.sort_by_key(|c| (c.ordinal_position == 0).then(|| c.name.clone()));
    let columns: Vec<String> = ordered
        .into_iter()
        .map(|c| {
            format!(
                "{}|{}|{}|{:?}|{}|{}|{:?}",
                c.name,
                c.data_type,
                c.is_nullable,
                if defaults {
                    c.column_default.clone()
                } else {
                    None
                },
                c.is_primary_key,
                c.ordinal_position,
                c.character_maximum_length
            )
        })
        .collect();
    let mut constraints: Vec<String> = table
        .constraints
        .iter()
        .map(|c| {
            format!(
                "{}|{}|{:?}|{}",
                c.name, c.constraint_type, c.columns, c.definition
            )
        })
        .collect();
    constraints.sort();
    let indexes: Vec<String> = table
        .indexes
        .iter()
        .map(|i| {
            format!(
                "{}|{}|{}|{:?}|{}|{}",
                i.name, i.is_unique, i.is_primary, i.columns, i.index_type, i.definition
            )
        })
        .collect();
    format!(
        "{}\n{columns:?}\n{identity:?}\n{generated:?}\n{:?}\n{indexes:?}\n{constraints:?}\n{:?}",
        table.name, table.primary_key, table.foreign_keys
    )
}

async fn per_table(
    source: &dyn DatabaseAdapter,
    pair: &SchemaPair,
    names: &[String],
    need: Need,
) -> Vec<SourceTable> {
    let mut actions: HashMap<String, HashMap<String, String>> = HashMap::new();
    if need.details {
        for object in source
            .schema_catalog(&pair.source, &["constraint".to_string()])
            .await
            .unwrap()
        {
            if let Some(definition) = object.attributes.get("definition").cloned() {
                actions
                    .entry(object.parent.unwrap_or_default())
                    .or_default()
                    .insert(object.name, definition);
            }
        }
    }
    let none = HashMap::new();
    let mut out = Vec::new();
    for name in names {
        let meta = fetch_meta(source, Dialect::Oracle, &pair.source, name.clone(), need)
            .await
            .unwrap();
        let actions = actions.get(name).unwrap_or(&none);
        out.extend(assemble(
            DatabaseKind::Oracle,
            pair,
            meta,
            actions,
            false,
            need,
        ));
    }
    out
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn transfer_live_oracle_plan_budget() {
    use std::time::{Duration, Instant};

    let (url, system) = (required_url("ORACLE"), required_url("ORACLE_SYSTEM"));
    let count: usize = std::env::var("L8DB_TR_ORACLE_PLAN_TABLES")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(1500);
    assert!(
        count >= 1500,
        "L8DB_TR_ORACLE_PLAN_TABLES={count}: der Abbruch-Teil braucht mindestens 1500 Tabellen"
    );
    let pool = create_pool_state();
    let admin =
        create_adapter_from_string(DatabaseKind::Oracle, &system, None, pool.clone()).unwrap();
    for user in ["TR_BIG_SRC", "TR_BIG_DST"] {
        let _ = admin
            .execute_query(&format!("DROP USER {user} CASCADE"))
            .await;
        exec_all(
            admin.as_ref(),
            &[
                &format!("CREATE USER {user} IDENTIFIED BY l8dbtest QUOTA UNLIMITED ON USERS"),
                &format!(
                    "GRANT CREATE SESSION, CREATE TABLE, CREATE SEQUENCE, CREATE VIEW TO {user}"
                ),
            ],
        )
        .await;
    }
    let started = Instant::now();
    let script = format!(
        "BEGIN
  FOR i IN 1 .. {count} LOOP
    EXECUTE IMMEDIATE 'CREATE TABLE TR_BIG_SRC.T_' || i || ' (ID NUMBER(10) PRIMARY KEY, PARENT_ID NUMBER(10)'
      || CASE WHEN i > 1 THEN ' REFERENCES TR_BIG_SRC.T_' || (i - 1) || ' (ID) ON DELETE CASCADE' END
      || ', NAME VARCHAR2(40 CHAR) DEFAULT ''neu'' NOT NULL, BETRAG NUMBER(12,2) CHECK (BETRAG >= 0), ZEIT TIMESTAMP(6), KURZ CHAR(3), NOTIZ VARCHAR2(200), MENGE NUMBER, FLAG NUMBER(1), CODE NVARCHAR2(20)'
      || ', CONSTRAINT T_' || i || '_UK UNIQUE (NAME, KURZ))';
    EXECUTE IMMEDIATE 'CREATE INDEX TR_BIG_SRC.T_' || i || '_IX ON TR_BIG_SRC.T_' || i || ' (ZEIT, MENGE)';
  END LOOP;
END;"
    );
    let results = admin.execute_script(&script).await.unwrap();
    assert!(results.iter().all(|r| r.success), "{results:?}");
    exec_all(admin.as_ref(), &[
        "CREATE TABLE TR_BIG_SRC.SPEZIAL (ID NUMBER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, NAME VARCHAR2(30) NOT NULL, GEHEIM VARCHAR2(10) INVISIBLE, BRUTTO NUMBER GENERATED ALWAYS AS (ID * 1.19) VIRTUAL, NETTO NUMBER INVISIBLE GENERATED ALWAYS AS (ID * 2) VIRTUAL, NOTE CLOB)",
        "CREATE INDEX TR_BIG_SRC.SPEZIAL_UPPER_IX ON TR_BIG_SRC.SPEZIAL (UPPER(NAME))",
        "CREATE TABLE TR_BIG_SRC.ZWEI (A NUMBER, B VARCHAR2(5), C DATE, CONSTRAINT ZWEI_PK PRIMARY KEY (B, A))",
        "CREATE TABLE TR_BIG_DST.T_1 (ID NUMBER(10) PRIMARY KEY, PARENT_ID NUMBER(10), NAME VARCHAR2(40 CHAR) DEFAULT 'neu' NOT NULL, BETRAG NUMBER(12,2) CHECK (BETRAG >= 0), ZEIT TIMESTAMP(6), KURZ CHAR(3), NOTIZ VARCHAR2(200), MENGE NUMBER, FLAG NUMBER(1), CODE NVARCHAR2(20))",
        "CREATE TABLE TR_BIG_DST.T_2 (ID NUMBER(10) PRIMARY KEY, PARENT_ID NUMBER(10) REFERENCES TR_BIG_DST.T_1 (ID), NAME VARCHAR2(40 CHAR) DEFAULT 'neu' NOT NULL, BETRAG NUMBER(12,2), ZEIT TIMESTAMP(6), KURZ CHAR(3), NOTIZ VARCHAR2(200), MENGE NUMBER, FLAG NUMBER(1), CODE NVARCHAR2(20))",
        "CREATE TABLE TR_BIG_DST.T_3 (ID NUMBER(10) PRIMARY KEY, PARENT_ID NUMBER(10) REFERENCES TR_BIG_DST.T_2 (ID), NAME VARCHAR2(40 CHAR) DEFAULT 'neu' NOT NULL, BETRAG NUMBER(12,2) CONSTRAINT T3_KLEIN CHECK (BETRAG < 900), ZEIT TIMESTAMP(6), KURZ CHAR(3), NOTIZ VARCHAR2(200), MENGE NUMBER, FLAG NUMBER(1), CODE NVARCHAR2(20))",
        "CREATE TABLE TR_BIG_DST.SPEZIAL (ID NUMBER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, NAME VARCHAR2(30) NOT NULL, GEHEIM VARCHAR2(10) INVISIBLE, BRUTTO NUMBER GENERATED ALWAYS AS (ID * 1.19) VIRTUAL, NETTO NUMBER INVISIBLE GENERATED ALWAYS AS (ID * 2) VIRTUAL, NOTE CLOB)",
        "INSERT INTO TR_BIG_SRC.T_1 (ID, NAME, BETRAG, KURZ) SELECT LEVEL, 'Eins ' || LEVEL, LEVEL, 'A' FROM DUAL CONNECT BY LEVEL <= 800",
        "INSERT INTO TR_BIG_SRC.T_2 (ID, PARENT_ID, NAME, BETRAG, KURZ) SELECT LEVEL, MOD(LEVEL, 800) + 1, 'Zwei ' || LEVEL, LEVEL, 'B' FROM DUAL CONNECT BY LEVEL <= 1200",
        "INSERT INTO TR_BIG_SRC.T_3 (ID, PARENT_ID, NAME, BETRAG, KURZ) SELECT LEVEL, MOD(LEVEL, 1200) + 1, 'Drei ' || LEVEL, LEVEL, 'C' FROM DUAL CONNECT BY LEVEL <= 1000",
        "INSERT INTO TR_BIG_SRC.SPEZIAL (NAME, GEHEIM, NOTE) SELECT 'S' || LEVEL, 'g', RPAD('n', 50, 'x') FROM DUAL CONNECT BY LEVEL <= 40",
        "COMMIT",
    ])
    .await;
    eprintln!(
        "oracle plan lab: {count} tables created in {:.1}s",
        started.elapsed().as_secs_f64()
    );
    let user = |name: &str| url.replace("l8db:l8dbtest", &format!("{name}:l8dbtest"));
    let source = endpoint(DatabaseKind::Oracle, &user("TR_BIG_SRC"));
    let target = endpoint(DatabaseKind::Oracle, &user("TR_BIG_DST"));
    let src = create_adapter_from_string(
        DatabaseKind::Oracle,
        &source.connection_string,
        None,
        pool.clone(),
    )
    .unwrap();
    let pair = SchemaPair {
        source: "TR_BIG_SRC".into(),
        target: "TR_BIG_DST".into(),
        tables: None,
    };
    let names: Vec<String> = src
        .list_tables(Some("TR_BIG_SRC"))
        .await
        .unwrap()
        .into_iter()
        .map(|t| t.name)
        .collect();
    assert_eq!(names.len(), count + 2);

    let mut sample: Vec<String> = names.iter().step_by(25).cloned().collect();
    sample.extend(["SPEZIAL".to_string(), "ZWEI".to_string(), "T_2".to_string()]);
    sample.sort();
    sample.dedup();
    for (need, defaults) in [
        (
            Need {
                details: false,
                foreign_keys: false,
            },
            false,
        ),
        (
            Need {
                details: false,
                foreign_keys: true,
            },
            false,
        ),
        (
            Need {
                details: true,
                foreign_keys: false,
            },
            true,
        ),
    ] {
        let subset = SchemaPair {
            tables: Some(sample.clone()),
            ..pair.clone()
        };
        let mut warnings = Vec::new();
        let bulk = read_tables(src.as_ref(), &source, &pool, &subset, need, &mut warnings)
            .await
            .unwrap();
        let ordered: Vec<String> = names
            .iter()
            .filter(|n| sample.contains(n))
            .cloned()
            .collect();
        let reference = per_table(src.as_ref(), &subset, &ordered, need).await;
        assert!(warnings.is_empty(), "{warnings:?}");
        assert_eq!(bulk.len(), reference.len());
        for (mut left, right) in bulk.into_iter().zip(&reference) {
            if left.name == "SPEZIAL" {
                assert!(left.generated.remove("NETTO"), "{need:?}");
            }
            assert_eq!(shape(&left, defaults), shape(right, defaults), "{need:?}");
        }
    }
    let spezial = read_tables(
        src.as_ref(),
        &source,
        &pool,
        &SchemaPair {
            tables: Some(vec!["SPEZIAL".into()]),
            ..pair.clone()
        },
        Need {
            details: true,
            foreign_keys: true,
        },
        &mut Vec::new(),
    )
    .await
    .unwrap();
    assert!(spezial[0].identity.contains("ID"));
    assert!(spezial[0].generated.contains("BRUTTO"));
    assert!(spezial[0].generated.contains("NETTO"));
    assert!(spezial[0].columns.iter().any(|c| c.name == "GEHEIM"));
    assert!(spezial[0]
        .columns
        .iter()
        .all(|c| !c.name.starts_with("SYS_")));

    let baseline_started = Instant::now();
    let baseline = per_table(
        src.as_ref(),
        &pair,
        &names,
        Need {
            details: false,
            foreign_keys: false,
        },
    )
    .await;
    let baseline_time = baseline_started.elapsed();
    assert_eq!(baseline.len(), names.len());

    let request = |content: Content, tables: Option<Vec<&str>>| PlanRequest {
        source: source.clone(),
        schemas: vec![SchemaPair {
            tables: tables.map(|t| t.into_iter().map(String::from).collect()),
            ..pair.clone()
        }],
        fold_names: true,
        replace: false,
        mirror: false,
        content,
    };
    let full = request(Content::All, None);
    let mut times = Vec::new();
    let baseline_rss = resident_kib();
    let mut peak = baseline_rss;
    let mut planned = None;
    for _ in 0..5 {
        let started = Instant::now();
        let result = plan(&target, &full, pool.clone()).await.unwrap();
        times.push(started.elapsed());
        peak = peak.max(resident_kib());
        planned = Some(result);
    }
    let planned = planned.unwrap();
    assert_eq!(planned.tables.len(), count + 2);
    assert_eq!(planned.conflicts.len(), 4, "{:?}", planned.conflicts);
    times.sort();
    let (median, p95) = (times[2], times[4]);
    let grown = peak.saturating_sub(baseline_rss) / 1024;

    let subset_started = Instant::now();
    let small = plan(
        &target,
        &request(Content::All, Some(vec!["T_7", "T_8"])),
        pool.clone(),
    )
    .await
    .unwrap();
    let subset_time = subset_started.elapsed();
    assert_eq!(small.tables.len(), 2);
    assert!(small.sequences.is_empty());

    let job = "tr-plan-cancel";
    let cancel = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(150)).await;
        let at = Instant::now();
        while crate::db::execution::cancel(job).ok() != Some(true) && at.elapsed().as_secs() < 5 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        at
    });
    let cancelled = crate::db::execution::run(
        Some(crate::db::execution::ExecutionOptions {
            job_id: Some(job.into()),
            ..Default::default()
        }),
        true,
        plan(&target, &full, pool.clone()),
    )
    .await;
    let reaction = cancel.await.unwrap().elapsed();
    assert_eq!(cancelled.err().as_deref(), Some(PLAN_CANCELLED));

    eprintln!(
        "oracle plan: {} tables, per-table read (old path) {:.2}s, full plan median {:.2}s p95 {:.2}s, 2-table plan {:.2}s, peak RSS +{grown} MiB, cancel reaction {reaction:?}",
        count + 2,
        baseline_time.as_secs_f64(),
        median.as_secs_f64(),
        p95.as_secs_f64(),
        subset_time.as_secs_f64()
    );
    assert!(
        median * 5 < baseline_time,
        "plan {median:?} vs old read {baseline_time:?}"
    );
    assert!(subset_time < Duration::from_secs(3), "{subset_time:?}");
    assert!(grown < 128, "peak RSS grew by {grown} MiB");
    assert!(
        reaction < Duration::from_secs(2),
        "cancel took {reaction:?}"
    );

    let data = plan(
        &target,
        &request(Content::Data, Some(vec!["T_3", "SPEZIAL", "T_1", "T_2"])),
        pool.clone(),
    )
    .await
    .unwrap();
    let order: Vec<&str> = data.tables.iter().map(|t| t.target_name.as_str()).collect();
    let at = |name: &str| order.iter().position(|t| *t == name).unwrap();
    assert!(at("T_1") < at("T_2") && at("T_2") < at("T_3"), "{order:?}");
    assert!(data.pre_data.is_empty() && data.post_data.is_empty());
    assert_eq!(data.before_load.len(), 1, "{:?}", data.before_load);
    let missing = plan(
        &target,
        &request(Content::Data, Some(vec!["T_4"])),
        pool.clone(),
    )
    .await
    .unwrap_err();
    assert!(missing.contains("TR_BIG_DST.T_4"), "{missing}");

    let live = Live { pool: pool.clone() };
    let failed = live.run(&source, &target, data.clone()).await;
    assert!(
        failed
            .error
            .as_deref()
            .is_some_and(|e| e.contains("ORA-02290")),
        "{failed:?}"
    );
    assert!(failed.rolled_back, "{failed:?}");
    for table in ["T_1", "T_2", "T_3", "SPEZIAL"] {
        assert_eq!(
            scalar(
                admin.as_ref(),
                &format!("SELECT TO_CHAR(COUNT(*)) FROM TR_BIG_DST.{table}")
            )
            .await
            .as_deref(),
            Some("0"),
            "{table} after rollback"
        );
    }
    assert_eq!(
        scalar(admin.as_ref(), "SELECT generation_type FROM all_tab_identity_cols WHERE owner = 'TR_BIG_DST' AND table_name = 'SPEZIAL'").await.as_deref(),
        Some("ALWAYS")
    );
    exec_all(
        admin.as_ref(),
        &["ALTER TABLE TR_BIG_DST.T_3 DROP CONSTRAINT T3_KLEIN"],
    )
    .await;
    let done = live.run(&source, &target, data.clone()).await;
    assert_eq!(done.error, None, "{done:?}");
    assert_eq!(done.rows, 800 + 1200 + 1000 + 40);
    let digest = |owner: &str| {
        format!(
            "SELECT TO_CHAR(COUNT(*)) || '/' || TO_CHAR(SUM(ORA_HASH(ID || NAME || PARENT_ID || BETRAG || KURZ))) FROM {owner}.T_3"
        )
    };
    assert_eq!(
        scalar(admin.as_ref(), &digest("TR_BIG_SRC")).await,
        scalar(admin.as_ref(), &digest("TR_BIG_DST")).await
    );
    assert_eq!(
        scalar(admin.as_ref(), "SELECT generation_type FROM all_tab_identity_cols WHERE owner = 'TR_BIG_DST' AND table_name = 'SPEZIAL'").await.as_deref(),
        Some("ALWAYS")
    );
    exec_all(
        admin.as_ref(),
        &[
            "INSERT INTO TR_BIG_DST.SPEZIAL (NAME) VALUES ('neu')",
            "COMMIT",
        ],
    )
    .await;
    assert_eq!(
        scalar(
            admin.as_ref(),
            "SELECT TO_CHAR(MAX(ID)) FROM TR_BIG_DST.SPEZIAL WHERE NAME = 'neu'"
        )
        .await
        .as_deref(),
        Some("41")
    );
    let again = run(
        &target,
        &RunRequest {
            source: source.clone(),
            plan: data,
        },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap_err();
    assert!(
        again.contains("TR_BIG_DST.SPEZIAL enthält bereits Zeilen"),
        "{again}"
    );
    for user in ["TR_BIG_SRC", "TR_BIG_DST"] {
        let _ = admin
            .execute_query(&format!("DROP USER {user} CASCADE"))
            .await;
    }
}

#[tokio::test]
#[ignore]
async fn postgres_replace_mirrors_and_overwrites_selection() {
    let url = std::env::var("L8DB_E2E_PG_URL")
        .unwrap_or_else(|_| "postgres://postgres:testpw@127.0.0.1:5433/testdb".into());
    let lab = Lab::new("pg-replace");
    let source_url = lab.url("sqlite", "source.sqlite");
    seed_source(&source_url).await;
    let pool = create_pool_state();
    let pg = create_adapter_from_string(DatabaseKind::Postgres, &url, None, pool.clone()).unwrap();
    exec_all(
        pg.as_ref(),
        &[
            "DROP SCHEMA IF EXISTS tr_rep CASCADE",
            "CREATE SCHEMA tr_rep",
            "CREATE EXTENSION IF NOT EXISTS citext SCHEMA tr_rep",
            "CREATE TABLE tr_rep.extra (id integer)",
            "CREATE TABLE tr_rep.orders (legacy text)",
            "CREATE VIEW tr_rep.v AS SELECT * FROM tr_rep.extra",
            "CREATE FUNCTION tr_rep.f(integer) RETURNS integer LANGUAGE sql AS 'SELECT 1'",
            "CREATE FUNCTION tr_rep.f(text) RETURNS integer LANGUAGE sql AS 'SELECT 2'",
        ],
    )
    .await;
    let target = endpoint(DatabaseKind::Postgres, &url);
    let source = endpoint(DatabaseKind::Sqlite, &source_url);
    let request = |replace: bool, mirror: bool, tables: Option<Vec<String>>| PlanRequest {
        source: source.clone(),
        schemas: vec![SchemaPair {
            source: "main".into(),
            target: "tr_rep".into(),
            tables,
        }],
        fold_names: true,
        replace,
        mirror,
        content: Content::All,
    };
    let blocked = plan(&target, &request(false, false, None), pool.clone())
        .await
        .unwrap();
    assert!(blocked.conflicts.contains(&"tr_rep.orders".to_string()));

    let mirrored = plan(&target, &request(true, true, None), pool.clone())
        .await
        .unwrap();
    for label in [
        "TABLE tr_rep.extra",
        "VIEW tr_rep.v",
        "FUNCTION tr_rep.f(integer)",
        "FUNCTION tr_rep.f(text)",
    ] {
        assert!(
            mirrored.replaced.contains(&label.to_string()),
            "{label}: {:?}",
            mirrored.replaced
        );
    }
    assert!(
        !mirrored.replaced.iter().any(|l| l.contains("citext")),
        "{:?}",
        mirrored.replaced
    );
    let outcome = run(
        &target,
        &RunRequest {
            source: source.clone(),
            plan: mirrored,
        },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap();
    assert_eq!(outcome.error, None, "{outcome:?}");
    assert_eq!(
        scalar(pg.as_ref(), "SELECT count(*) FROM tr_rep.orders")
            .await
            .as_deref(),
        Some("12345")
    );
    assert_eq!(
        scalar(
            pg.as_ref(),
            "SELECT count(*) FROM pg_tables WHERE schemaname = 'tr_rep' AND tablename = 'extra'"
        )
        .await
        .as_deref(),
        Some("0")
    );
    assert_eq!(
        scalar(pg.as_ref(), "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'tr_rep' AND p.proname = 'f'").await.as_deref(),
        Some("0")
    );

    pg.execute_query("DELETE FROM tr_rep.orders WHERE id > 5")
        .await
        .unwrap();
    let partial = plan(
        &target,
        &request(true, false, Some(vec!["orders".into()])),
        pool.clone(),
    )
    .await
    .unwrap();
    assert_eq!(partial.replaced, vec!["TABLE tr_rep.orders".to_string()]);
    let outcome = run(
        &target,
        &RunRequest {
            source: source.clone(),
            plan: partial,
        },
        pool.clone(),
        &no_progress,
    )
    .await
    .unwrap();
    assert_eq!(outcome.error, None, "{outcome:?}");
    assert_eq!(
        scalar(pg.as_ref(), "SELECT count(*) FROM tr_rep.orders")
            .await
            .as_deref(),
        Some("12345")
    );
    assert_eq!(
        scalar(pg.as_ref(), "SELECT count(*) FROM tr_rep.customer")
            .await
            .as_deref(),
        Some("50")
    );

    let missing = plan(
        &target,
        &PlanRequest {
            schemas: vec![SchemaPair {
                source: "main".into(),
                target: "tr_rep_missing".into(),
                tables: None,
            }],
            ..request(false, false, None)
        },
        pool.clone(),
    )
    .await
    .unwrap_err();
    assert!(missing.contains("existiert nicht"), "{missing}");
    assert_eq!(
        scalar(
            pg.as_ref(),
            "SELECT count(*) FROM pg_namespace WHERE nspname = 'tr_rep_missing'"
        )
        .await
        .as_deref(),
        Some("0")
    );
    pg.execute_query("DROP SCHEMA tr_rep CASCADE")
        .await
        .unwrap();
}

#[test]
fn overwrite_failures_are_collected_instead_of_aborting() {
    let mut failed = Vec::new();
    assert!(skip(true, &mut failed, Err("ORA-00942".into())).is_ok());
    assert!(skip(true, &mut failed, Ok(())).is_ok());
    assert_eq!(failed, vec!["ORA-00942".to_string()]);
    assert!(skip(false, &mut failed, Err("x".into())).is_err());
    assert_eq!(failed.len(), 1);
    let many: Vec<String> = (0..25).map(|n| format!("Fehler {n}")).collect();
    let summary = failure_summary(&many);
    assert!(summary.starts_with("Fehlgeschlagene Schritte: 25."));
    assert!(summary.contains("Fehler 19") && !summary.contains("Fehler 20"));
    assert!(summary.ends_with("… und 5 weitere"));
}

async fn oracle_data(admin: &dyn DatabaseAdapter, owner: &str) -> Vec<String> {
    let columns = admin
        .execute_query(&format!(
            "SELECT c.table_name AS t, c.column_name AS c, c.data_type AS d, NVL(c.data_type_owner, '-') AS o \
             FROM all_tab_cols c JOIN all_tables t ON t.owner = c.owner AND t.table_name = c.table_name \
             WHERE c.owner = '{owner}' AND c.hidden_column = 'NO' AND t.temporary = 'N' AND t.nested = 'NO' \
             AND NOT EXISTS (SELECT 1 FROM all_mviews m WHERE m.owner = t.owner AND m.mview_name = t.table_name) \
             AND t.table_name NOT LIKE 'MLOG$%' AND t.table_name NOT LIKE 'RUPD$%' \
             ORDER BY c.table_name, c.column_id"
        ))
        .await
        .unwrap();
    let text = |row: &serde_json::Value, key: &str| {
        row.get(key)
            .and_then(super::super::export::value_text)
            .unwrap_or_default()
    };
    let mut tables: Vec<(String, Vec<String>)> = Vec::new();
    for row in &columns.rows {
        let (table, column, kind, owner) = (
            text(row, "T"),
            text(row, "C"),
            text(row, "D"),
            text(row, "O"),
        );
        let quoted = format!("\"{column}\"");
        let expr = match kind.as_str() {
            "CLOB" | "NCLOB" | "BLOB" => format!(
                "NVL(SUM(DBMS_LOB.GETLENGTH({quoted})), -1) || '/' || NVL(SUM(ORA_HASH(DBMS_LOB.SUBSTR({quoted}, 1000, 1))), -1) || '/' || COUNT(CASE WHEN {quoted} IS NOT NULL THEN 1 END)"
            ),
            "LONG" | "LONG RAW" => "'long'".to_string(),
            "XMLTYPE" => format!(
                "NVL(SUM(ORA_HASH(XMLSERIALIZE(CONTENT {quoted} AS VARCHAR2(4000)))), -1)"
            ),
            "JSON" => format!("NVL(SUM(ORA_HASH(JSON_SERIALIZE({quoted}))), -1)"),
            "BOOLEAN" => format!("NVL(SUM(CASE WHEN {quoted} THEN 1 ELSE 2 END), -1)"),
            _ if owner != "-" => format!("COUNT(CASE WHEN {quoted} IS NOT NULL THEN 1 END)"),
            _ => format!("NVL(SUM(ORA_HASH({quoted})), -1)"),
        };
        let expr = format!("'{column}=' || {expr}");
        match tables.last_mut() {
            Some((name, list)) if *name == table => list.push(expr),
            _ => tables.push((table, vec![expr])),
        }
    }
    let mut out = Vec::new();
    for (table, exprs) in tables {
        let sql = format!(
            "SELECT COUNT(*) || ' ' || {} AS x FROM \"{owner}\".\"{table}\"",
            exprs.join(" || ' ' || ")
        );
        let line = match admin.execute_query(&sql).await {
            Ok(result) => result
                .rows
                .first()
                .and_then(|row| row.get("X").and_then(super::super::export::value_text))
                .unwrap_or_default(),
            Err(error) => format!("FEHLER {error}"),
        };
        out.push(format!("D {table} {line}"));
    }
    out
}

const ORACLE_TRANSFER_SEED: &[&str] = &[
    "CREATE SEQUENCE BELEG_SEQ START WITH 1000 INCREMENT BY 5 CACHE 20",
    "CREATE SEQUENCE AUFTRAG_SEQ NOCACHE",
    "CREATE TABLE KUNDE (ID NUMBER GENERATED BY DEFAULT ON NULL AS IDENTITY CONSTRAINT KUNDE_PK PRIMARY KEY, NAME VARCHAR2(40 CHAR) NOT NULL, EMAIL VARCHAR2(120), SALDO NUMBER(14,4) DEFAULT 0, ANGELEGT DATE DEFAULT SYSDATE, AKTIV CHAR(1) DEFAULT 'J' CONSTRAINT KUNDE_AKTIV_CK CHECK (AKTIV IN ('J','N')), NOTIZ CLOB, FOTO BLOB, GEAENDERT TIMESTAMP(6) WITH TIME ZONE, LOKAL TIMESTAMP WITH LOCAL TIME ZONE, DAUER INTERVAL DAY TO SECOND, LAUFZEIT INTERVAL YEAR TO MONTH, BRUTTO NUMBER GENERATED ALWAYS AS (SALDO * 1.19) VIRTUAL, KENNUNG RAW(16) DEFAULT SYS_GUID(), MESSWERT BINARY_DOUBLE, KURS BINARY_FLOAT, NNAME NVARCHAR2(30), GROSS NUMBER, FLIESS FLOAT(20), CONSTRAINT KUNDE_EMAIL_UK UNIQUE (EMAIL))",
    "INSERT INTO KUNDE (NAME, EMAIL, SALDO, ANGELEGT, AKTIV, NOTIZ, FOTO, GEAENDERT, LOKAL, DAUER, LAUFZEIT, MESSWERT, KURS, NNAME, GROSS, FLIESS) SELECT 'Künde ' || LEVEL || ' €', 'k' || LEVEL || '@example.com', LEVEL * 1.2345, DATE '2024-01-01' + LEVEL, CASE MOD(LEVEL, 3) WHEN 0 THEN 'N' ELSE 'J' END, CASE WHEN MOD(LEVEL, 2) = 0 THEN RPAD('Notiz äöü ' || LEVEL, 3000, 'x') END, UTL_RAW.CAST_TO_RAW(RPAD('bild' || LEVEL, 1500, 'y')), TIMESTAMP '2024-03-31 02:30:00.123456 +02:00' + NUMTODSINTERVAL(LEVEL, 'HOUR'), TIMESTAMP '2024-06-01 12:00:00' + NUMTODSINTERVAL(LEVEL, 'MINUTE'), NUMTODSINTERVAL(LEVEL * 1.5, 'SECOND'), NUMTOYMINTERVAL(LEVEL, 'MONTH'), LEVEL / 3, LEVEL / 7, N'Ünï ' || LEVEL, 12345678901234567890123456789012345678 - LEVEL, LEVEL / 9 FROM DUAL CONNECT BY LEVEL <= 500",
    "INSERT INTO KUNDE (NAME, SALDO, ANGELEGT, GEAENDERT, MESSWERT, KURS) VALUES ('Alt', -0.0001, DATE '-4712-01-01', TIMESTAMP '1999-12-31 23:59:59.999999 Europe/Berlin', BINARY_DOUBLE_INFINITY, BINARY_FLOAT_NAN)",
    "CREATE TABLE AUFTRAG (ID NUMBER(10) CONSTRAINT AUFTRAG_PK PRIMARY KEY, KUNDE_ID NUMBER NOT NULL CONSTRAINT AUFTRAG_KUNDE_FK REFERENCES KUNDE(ID) ON DELETE CASCADE, NUMMER VARCHAR2(20) DEFAULT ON NULL 'N/A', BETRAG NUMBER(12,2), STATUS VARCHAR2(10) DEFAULT 'NEU' NOT NULL, ERFASST TIMESTAMP DEFAULT SYSTIMESTAMP, CONSTRAINT AUFTRAG_UK UNIQUE (KUNDE_ID, NUMMER), CONSTRAINT AUFTRAG_BETRAG_CK CHECK (BETRAG >= 0))",
    "INSERT INTO AUFTRAG (ID, KUNDE_ID, NUMMER, BETRAG) SELECT LEVEL, MOD(LEVEL, 500) + 1, 'A-' || LEVEL, LEVEL / 7 FROM DUAL CONNECT BY LEVEL <= 5000",
    "CREATE TABLE POSITION (AUFTRAG_ID NUMBER(10), POS NUMBER(4), ARTIKEL VARCHAR2(30), MENGE NUMBER(8,3), CONSTRAINT POSITION_PK PRIMARY KEY (AUFTRAG_ID, POS), CONSTRAINT POSITION_AUFTRAG_FK FOREIGN KEY (AUFTRAG_ID) REFERENCES AUFTRAG(ID))",
    "INSERT INTO POSITION SELECT MOD(LEVEL, 5000) + 1, TRUNC(LEVEL / 5000) + 1, 'ART' || MOD(LEVEL, 97), LEVEL / 3 FROM DUAL CONNECT BY LEVEL <= 15000",
    "CREATE TABLE KUNDE_LOG (KUNDE_ID NUMBER, ALT NUMBER, NEU NUMBER, AM TIMESTAMP)",
    "CREATE OR REPLACE FUNCTION MWST(P NUMBER) RETURN NUMBER DETERMINISTIC IS BEGIN RETURN ROUND(P * 0.19, 2); END;",
    "CREATE OR REPLACE PROCEDURE BUCHE(P_KUNDE NUMBER, P_BETRAG NUMBER) IS BEGIN UPDATE KUNDE SET SALDO = SALDO + P_BETRAG WHERE ID = P_KUNDE; END;",
    "CREATE OR REPLACE PACKAGE KONTO AS FUNCTION SALDO_VON(P_ID NUMBER) RETURN NUMBER; PROCEDURE SPERRE(P_ID NUMBER); END KONTO;",
    "CREATE OR REPLACE PACKAGE BODY KONTO AS FUNCTION SALDO_VON(P_ID NUMBER) RETURN NUMBER IS V NUMBER; BEGIN SELECT SALDO INTO V FROM TRX.KUNDE WHERE ID = P_ID; RETURN V + MWST(V); END; PROCEDURE SPERRE(P_ID NUMBER) IS BEGIN UPDATE KUNDE SET AKTIV = 'N' WHERE ID = P_ID; BUCHE(P_ID, 0); END; END KONTO;",
    "CREATE INDEX KUNDE_NAME_UPPER_IX ON KUNDE (UPPER(NAME))",
    "CREATE BITMAP INDEX KUNDE_AKTIV_BIX ON KUNDE (AKTIV)",
    "CREATE INDEX AUFTRAG_STATUS_IX ON AUFTRAG (STATUS, ERFASST DESC)",
    "CREATE INDEX POSITION_ARTIKEL_IX ON POSITION (ARTIKEL) REVERSE",
    "CREATE INDEX AUFTRAG_MWST_IX ON AUFTRAG (MWST(BETRAG))",
    "CREATE OR REPLACE VIEW V_KUNDE AS SELECT ID, NAME, SALDO FROM KUNDE WHERE AKTIV = 'J'",
    "CREATE OR REPLACE VIEW V_UMSATZ AS SELECT K.ID, K.NAME, SUM(A.BETRAG) AS UMSATZ FROM V_KUNDE K JOIN TRX.AUFTRAG A ON A.KUNDE_ID = K.ID GROUP BY K.ID, K.NAME",
    "CREATE OR REPLACE VIEW A_ERSTE AS SELECT * FROM V_UMSATZ WHERE UMSATZ > 100",
    "CREATE OR REPLACE TRIGGER AUFTRAG_BI BEFORE INSERT ON AUFTRAG FOR EACH ROW BEGIN IF :NEW.ID IS NULL THEN :NEW.ID := AUFTRAG_SEQ.NEXTVAL; END IF; :NEW.STATUS := NVL(:NEW.STATUS, 'NEU'); END;",
    "CREATE OR REPLACE TRIGGER KUNDE_AUD AFTER UPDATE OF SALDO ON TRX.KUNDE FOR EACH ROW BEGIN INSERT INTO KUNDE_LOG (KUNDE_ID, ALT, NEU, AM) VALUES (:OLD.ID, :OLD.SALDO, :NEW.SALDO, SYSTIMESTAMP); END;",
    "CREATE OR REPLACE TRIGGER POSITION_AUS BEFORE DELETE ON POSITION BEGIN RAISE_APPLICATION_ERROR(-20001, 'gesperrt'); END;",
    "ALTER TRIGGER POSITION_AUS DISABLE",
    "CREATE OR REPLACE TRIGGER V_KUNDE_IOI INSTEAD OF INSERT ON V_KUNDE FOR EACH ROW BEGIN INSERT INTO KUNDE (NAME, SALDO) VALUES (:NEW.NAME, :NEW.SALDO); END;",
    "COMMENT ON TABLE KUNDE IS 'Kundenstamm – \"wichtig\" und ''zitiert'''",
    "COMMENT ON COLUMN KUNDE.SALDO IS 'Saldo in €; siehe Buchhaltung'",
    "GRANT SELECT ON KUNDE TO PUBLIC",
    "GRANT SELECT, UPDATE ON AUFTRAG TO TRX_LESER",
    "GRANT EXECUTE ON KONTO TO TRX_ROLLE",
    "CREATE SYNONYM KD FOR KUNDE",
    "CREATE OR REPLACE TYPE ADRESSE_T AS OBJECT (STRASSE VARCHAR2(60), PLZ VARCHAR2(10), ORT VARCHAR2(60), MEMBER FUNCTION ZEILE RETURN VARCHAR2)",
    "CREATE OR REPLACE TYPE BODY ADRESSE_T AS MEMBER FUNCTION ZEILE RETURN VARCHAR2 IS BEGIN RETURN STRASSE || ', ' || PLZ || ' ' || ORT; END; END;",
    "CREATE OR REPLACE TYPE TEL_ARRAY AS VARRAY(5) OF VARCHAR2(20)",
    "CREATE OR REPLACE TYPE TAG_LISTE AS TABLE OF VARCHAR2(30)",
    "CREATE TABLE STANDORT (ID NUMBER PRIMARY KEY, ANSCHRIFT ADRESSE_T, TELEFON TEL_ARRAY)",
    "INSERT INTO STANDORT VALUES (1, ADRESSE_T('Hauptstr. 1', '12345', 'Köln'), TEL_ARRAY('0221-1', '0221-2'))",
    "CREATE TABLE ARTIKEL_TAGS (ID NUMBER PRIMARY KEY, TAGS TAG_LISTE) NESTED TABLE TAGS STORE AS ARTIKEL_TAGS_NT",
    "INSERT INTO ARTIKEL_TAGS VALUES (1, TAG_LISTE('rot', 'neu'))",
    "CREATE TABLE ALT_TEXT (ID NUMBER PRIMARY KEY, TXT LONG)",
    "INSERT INTO ALT_TEXT VALUES (1, RPAD('lang', 3000, 'z'))",
    "CREATE TABLE ALT_BILD (ID NUMBER PRIMARY KEY, BILD LONG RAW)",
    "INSERT INTO ALT_BILD VALUES (1, UTL_RAW.CAST_TO_RAW(RPAD('raw', 1500, 'q')))",
    "CREATE TABLE UMSATZ (ID NUMBER, DATUM DATE NOT NULL, REGION VARCHAR2(10), BETRAG NUMBER(12,2), CONSTRAINT UMSATZ_PK PRIMARY KEY (ID, DATUM)) PARTITION BY RANGE (DATUM) INTERVAL (NUMTOYMINTERVAL(1, 'MONTH')) (PARTITION P_ALT VALUES LESS THAN (DATE '2024-01-01'))",
    "INSERT INTO UMSATZ SELECT LEVEL, DATE '2023-11-01' + LEVEL, CASE MOD(LEVEL, 3) WHEN 0 THEN 'NORD' WHEN 1 THEN 'SUED' ELSE 'WEST' END, LEVEL FROM DUAL CONNECT BY LEVEL <= 400",
    "CREATE INDEX UMSATZ_REGION_LIX ON UMSATZ (REGION) LOCAL",
    "CREATE TABLE REGIONEN (ID NUMBER PRIMARY KEY, REGION VARCHAR2(10)) PARTITION BY LIST (REGION) (PARTITION P_NORD VALUES ('NORD'), PARTITION P_REST VALUES (DEFAULT))",
    "INSERT INTO REGIONEN VALUES (1, 'NORD')",
    "CREATE TABLE HASHED (ID NUMBER PRIMARY KEY, X VARCHAR2(10)) PARTITION BY HASH (ID) PARTITIONS 4",
    "INSERT INTO HASHED SELECT LEVEL, 'x' FROM DUAL CONNECT BY LEVEL <= 50",
    "CREATE TABLE LOOKUP (CODE VARCHAR2(10) PRIMARY KEY, TEXT VARCHAR2(100)) ORGANIZATION INDEX",
    "INSERT INTO LOOKUP VALUES ('A', 'Alpha')",
    "CREATE GLOBAL TEMPORARY TABLE TMP_ARBEIT (ID NUMBER, WERT VARCHAR2(50)) ON COMMIT PRESERVE ROWS",
    "CREATE TABLE \"Gemischt Tabelle\" (\"Id\" NUMBER PRIMARY KEY, \"Spalte Eins\" VARCHAR2(20), \"select\" NUMBER, \"ÜBER\" DATE)",
    "INSERT INTO \"Gemischt Tabelle\" VALUES (1, 'eins', 2, SYSDATE)",
    "CREATE INDEX \"Gemischt Ix\" ON \"Gemischt Tabelle\" (\"Spalte Eins\")",
    "CREATE TABLE ART$STAMM#1 (ID NUMBER PRIMARY KEY, BEZ VARCHAR2(30))",
    "INSERT INTO ART$STAMM#1 VALUES (1, 'x')",
    "CREATE OR REPLACE VIEW \"v gemischt\" AS SELECT \"Id\", \"Spalte Eins\" FROM \"Gemischt Tabelle\"",
    "CREATE MATERIALIZED VIEW LOG ON KUNDE WITH PRIMARY KEY, ROWID (SALDO) INCLUDING NEW VALUES",
    "CREATE MATERIALIZED VIEW MV_SALDO BUILD IMMEDIATE REFRESH COMPLETE ON DEMAND AS SELECT AKTIV, SUM(SALDO) AS SUMME, COUNT(*) AS ANZAHL FROM KUNDE GROUP BY AKTIV",
    "CREATE INDEX MV_SALDO_IX ON MV_SALDO (SUMME)",
    "CREATE TABLE DOKUMENT (ID NUMBER PRIMARY KEY, X XMLTYPE, J JSON, OK BOOLEAN, JC CLOB CONSTRAINT DOKUMENT_JC_CK CHECK (JC IS JSON))",
    "INSERT INTO DOKUMENT VALUES (1, XMLTYPE('<a><b>ä</b></a>'), JSON('{\"a\":[1,2,{\"b\":\"ü\"}]}'), TRUE, '{\"k\":1}')",
    "INSERT INTO DOKUMENT VALUES (2, NULL, NULL, NULL, NULL)",
    "CREATE OR REPLACE FORCE VIEW V_KAPUTT AS SELECT * FROM GIBTS_NICHT",
    "CREATE OR REPLACE PROCEDURE P_KAPUTT IS BEGIN NICHT_DA(1); END;",
    "CREATE TABLE MITARBEITER (ID NUMBER PRIMARY KEY, NAME VARCHAR2(30), CHEF_ID NUMBER CONSTRAINT MITARBEITER_CHEF_FK REFERENCES MITARBEITER(ID))",
    "INSERT INTO MITARBEITER SELECT LEVEL, 'M' || LEVEL, CASE WHEN LEVEL > 1 THEN LEVEL - 1 END FROM DUAL CONNECT BY LEVEL <= 20",
    "UPDATE MITARBEITER SET CHEF_ID = 20 WHERE ID = 1",
    "CREATE TABLE HENNE (ID NUMBER PRIMARY KEY, EI_ID NUMBER)",
    "CREATE TABLE EI (ID NUMBER PRIMARY KEY, HENNE_ID NUMBER CONSTRAINT EI_HENNE_FK REFERENCES HENNE(ID) DEFERRABLE INITIALLY DEFERRED)",
    "ALTER TABLE HENNE ADD CONSTRAINT HENNE_EI_FK FOREIGN KEY (EI_ID) REFERENCES EI(ID) DEFERRABLE INITIALLY DEFERRED",
    "INSERT INTO HENNE VALUES (1, NULL)",
    "INSERT INTO EI VALUES (1, 1)",
    "UPDATE HENNE SET EI_ID = 1",
    "CREATE TABLE SCHMUTZ (ID NUMBER, WERT NUMBER)",
    "INSERT INTO SCHMUTZ VALUES (1, -5)",
    "INSERT INTO SCHMUTZ VALUES (1, -6)",
    "ALTER TABLE SCHMUTZ ADD CONSTRAINT SCHMUTZ_CK CHECK (WERT > 0) ENABLE NOVALIDATE",
    "ALTER TABLE SCHMUTZ ADD CONSTRAINT SCHMUTZ_PK PRIMARY KEY (ID) DISABLE",
    "CREATE TABLE LAGER (ID NUMBER PRIMARY KEY USING INDEX TABLESPACE L8DB_TR_QUELLE, BEZ VARCHAR2(30), INHALT CLOB) TABLESPACE L8DB_TR_QUELLE LOB (INHALT) STORE AS SECUREFILE (TABLESPACE L8DB_TR_QUELLE)",
    "INSERT INTO LAGER VALUES (1, 'x', 'y')",
    "CREATE INDEX LAGER_BEZ_IX ON LAGER (BEZ) TABLESPACE L8DB_TR_QUELLE",
    "CREATE TABLE GROSS (ID NUMBER PRIMARY KEY, TXT CLOB, BIN BLOB)",
    "DECLARE c CLOB; b BLOB; BEGIN DBMS_LOB.CREATETEMPORARY(c, TRUE); DBMS_LOB.CREATETEMPORARY(b, TRUE); FOR i IN 1..600 LOOP DBMS_LOB.WRITEAPPEND(c, 4000, RPAD('ä' || i, 4000, 'c')); DBMS_LOB.WRITEAPPEND(b, 2000, UTL_RAW.CAST_TO_RAW(RPAD('b' || i, 2000, 'b'))); END LOOP; INSERT INTO GROSS VALUES (1, c, b); INSERT INTO GROSS VALUES (2, EMPTY_CLOB(), EMPTY_BLOB()); INSERT INTO GROSS VALUES (3, NULL, NULL); COMMIT; END;",
    "CREATE TABLE VIELE (ID NUMBER PRIMARY KEY, A VARCHAR2(100), B NUMBER, C DATE)",
    "INSERT INTO VIELE SELECT LEVEL, RPAD('v' || LEVEL, 80, 'v'), LEVEL * 3.3, DATE '2024-01-01' - LEVEL / 1000 FROM DUAL CONNECT BY LEVEL <= 200000",
    "CREATE TABLE LEER_LOB (ID NUMBER PRIMARY KEY, TXT CLOB DEFAULT EMPTY_CLOB() NOT NULL, BIN BLOB DEFAULT EMPTY_BLOB() NOT NULL, NTXT NCLOB)",
    "INSERT INTO LEER_LOB (ID) VALUES (1)",
    "INSERT INTO LEER_LOB VALUES (2, 'x', HEXTORAW('00'), EMPTY_CLOB())",
    "CREATE OR REPLACE PACKAGE RECHNE AS FUNCTION DOPPELT(P NUMBER) RETURN NUMBER DETERMINISTIC; END RECHNE;",
    "CREATE OR REPLACE PACKAGE BODY RECHNE AS FUNCTION DOPPELT(P NUMBER) RETURN NUMBER DETERMINISTIC IS BEGIN RETURN P * 2; END; END RECHNE;",
    "CREATE INDEX POSITION_DOPPELT_IX ON POSITION (RECHNE.DOPPELT(MENGE))",
    "CREATE MATERIALIZED VIEW MV_MWST BUILD IMMEDIATE REFRESH COMPLETE ON DEMAND AS SELECT KUNDE_ID, SUM(MWST(BETRAG)) AS STEUER FROM AUFTRAG GROUP BY KUNDE_ID",
    "CREATE INDEX MV_MWST_IX ON MV_MWST (STEUER)",
    "CREATE MATERIALIZED VIEW MV_AUF_MV AS SELECT COUNT(*) AS N FROM MV_MWST",
    "CREATE SYNONYM AUFTRAEGE FOR AUFTRAG",
    "CREATE MATERIALIZED VIEW MV_SYN AS SELECT COUNT(*) AS N FROM AUFTRAEGE",
    "CREATE TABLE RECHNUNG (ID NUMBER PRIMARY KEY, NETTO NUMBER(12,2), STEUER NUMBER GENERATED ALWAYS AS (MWST(NETTO)) VIRTUAL)",
    "INSERT INTO RECHNUNG (ID, NETTO) VALUES (1, 100)",
];

async fn oracle_tablespace(admin: &dyn DatabaseAdapter, name: &str) {
    let directory = scalar(
        admin,
        "SELECT SUBSTR(file_name, 1, INSTR(file_name, '/', -1)) FROM dba_data_files WHERE tablespace_name = 'SYSTEM' FETCH FIRST 1 ROW ONLY",
    )
    .await
    .unwrap();
    let _ = admin
        .execute_query(&format!(
            "CREATE TABLESPACE {name} DATAFILE '{directory}{}01.dbf' SIZE 20M AUTOEXTEND ON NEXT 20M",
            name.to_lowercase()
        ))
        .await;
}

async fn oracle_snapshot(admin: &dyn DatabaseAdapter, owner: &str) -> BTreeSet<String> {
    let mut state = oracle_state(admin, owner).await;
    state.extend(oracle_data(admin, owner).await);
    state
        .into_iter()
        .filter(|line| {
            !line.starts_with("G TRX_LESER ")
                && !line.starts_with("G TRX_ROLLE ")
                && !line.contains("ISEQ$$_")
        })
        .map(|line| match line.strip_prefix("O MATERIALIZED VIEW ") {
            Some(rest) => format!(
                "O MATERIALIZED VIEW {}",
                rest.rsplit_once(' ').map_or(rest, |(name, _)| name)
            ),
            None => line,
        })
        .collect()
}

#[tokio::test]
#[ignore]
async fn transfer_live_oracle_between_databases() {
    let system = required_url("ORACLE_SYSTEM");
    let system2 = live_url("ORACLE2_SYSTEM").unwrap_or_else(|| system.clone());
    let pool = create_pool_state();
    let admin =
        create_adapter_from_string(DatabaseKind::Oracle, &system, None, pool.clone()).unwrap();
    let admin2 =
        create_adapter_from_string(DatabaseKind::Oracle, &system2, None, pool.clone()).unwrap();
    let owned = if system2 == system { "TRX_ZIEL" } else { "TRX" };
    for sql in [
        "DROP USER TRX_ZIEL CASCADE",
        "DROP USER TRX_DBA CASCADE",
        "DROP USER TRX CASCADE",
    ] {
        let _ = admin2.execute_query(sql).await;
    }
    for sql in [
        "DROP USER TRX CASCADE",
        "DROP USER TRX_LESER CASCADE",
        "DROP ROLE TRX_ROLLE",
    ] {
        let _ = admin.execute_query(sql).await;
    }
    oracle_tablespace(admin.as_ref(), "L8DB_TR_QUELLE").await;
    oracle_tablespace(admin2.as_ref(), "L8DB_TR_ZIEL").await;
    exec_all(admin.as_ref(), &[
        "CREATE USER TRX IDENTIFIED BY l8dbtest DEFAULT TABLESPACE USERS QUOTA UNLIMITED ON USERS QUOTA UNLIMITED ON L8DB_TR_QUELLE",
        "GRANT CONNECT, RESOURCE, CREATE VIEW, CREATE MATERIALIZED VIEW, CREATE SYNONYM TO TRX",
        "CREATE USER TRX_LESER IDENTIFIED BY l8dbtest",
        "CREATE ROLE TRX_ROLLE",
    ]).await;
    for user in [owned, "TRX_DBA"] {
        exec_all(admin2.as_ref(), &[
            &format!("CREATE USER {user} IDENTIFIED BY l8dbtest DEFAULT TABLESPACE L8DB_TR_ZIEL QUOTA UNLIMITED ON L8DB_TR_ZIEL"),
            &format!("GRANT CONNECT, RESOURCE, CREATE TABLE, CREATE SEQUENCE, CREATE PROCEDURE, CREATE TRIGGER, CREATE TYPE, CREATE VIEW, CREATE MATERIALIZED VIEW, CREATE SYNONYM TO {user}"),
        ]).await;
    }
    let source_url = system.replace("system:l8dbtest", "TRX:l8dbtest");
    let src =
        create_adapter_from_string(DatabaseKind::Oracle, &source_url, None, pool.clone()).unwrap();
    for sql in ORACLE_TRANSFER_SEED {
        if let Err(error) = src.execute_query(sql).await {
            assert!(error.contains("ORA-24344"), "{sql}: {error}");
        }
    }
    tokio::time::sleep(std::time::Duration::from_secs(6)).await;
    let scenarios = [
        (
            source_url.clone(),
            system2.replace("system:l8dbtest", &format!("{owned}:l8dbtest")),
            owned,
            &["fresh", "data", "mirror"][..],
        ),
        (
            system.clone(),
            system2.clone(),
            "TRX_DBA",
            &["fresh", "data"][..],
        ),
    ];
    for (source_url, target_url, target_user, steps) in scenarios {
        let source = endpoint(DatabaseKind::Oracle, &source_url);
        let target = endpoint(DatabaseKind::Oracle, &target_url);
        for step in steps {
            let label = format!("{target_user}/{step}");
            if *step != "fresh" {
                exec_all(src.as_ref(), &[
                    "INSERT INTO KUNDE (NAME, SALDO) VALUES ('Neu ' || TO_CHAR(SYSTIMESTAMP, 'FF6'), 1)",
                    "UPDATE AUFTRAG SET BETRAG = BETRAG + 1 WHERE ID <= 10",
                    "DELETE FROM POSITION WHERE AUFTRAG_ID = 4999",
                ])
                .await;
            }
            let request = PlanRequest {
                source: source.clone(),
                schemas: vec![SchemaPair {
                    source: "TRX".into(),
                    target: target_user.into(),
                    tables: None,
                }],
                fold_names: true,
                replace: *step != "fresh",
                mirror: *step == "mirror",
                content: if *step == "data" {
                    Content::Data
                } else {
                    Content::All
                },
            };
            let plan = plan_complete(&target, &request, &Default::default(), pool.clone())
                .await
                .unwrap_or_else(|error| panic!("{label}: {error}"));
            let outcome = run(
                &target,
                &RunRequest {
                    source: source.clone(),
                    plan,
                },
                pool.clone(),
                &no_progress,
            )
            .await
            .unwrap_or_else(|error| panic!("{label}: {error}"));
            assert_eq!(outcome.error, None, "{label}: {outcome:?}");
            assert!(
                outcome.committed && outcome.rows > 220_000,
                "{label}: {outcome:?}"
            );
            assert!(
                !outcome
                    .warnings
                    .iter()
                    .any(|w| w.starts_with("Nach dem Transfer ungültig")),
                "{label}: {:?}",
                outcome.warnings
            );
            let before = oracle_snapshot(admin.as_ref(), "TRX").await;
            let after = oracle_snapshot(admin2.as_ref(), target_user).await;
            let missing: Vec<_> = before.difference(&after).collect();
            let extra: Vec<_> = after.difference(&before).collect();
            assert!(
                missing.is_empty() && extra.is_empty(),
                "{label}: fehlt {missing:#?}, zusätzlich {extra:#?}"
            );
            assert!(before.len() > 250, "{label}: {}", before.len());
        }
    }
    for sql in [
        "DROP USER TRX_ZIEL CASCADE",
        "DROP USER TRX_DBA CASCADE",
        "DROP USER TRX CASCADE",
    ] {
        let _ = admin2.execute_query(sql).await;
    }
    for sql in [
        "DROP USER TRX CASCADE",
        "DROP USER TRX_LESER CASCADE",
        "DROP ROLE TRX_ROLLE",
        "DROP TABLESPACE L8DB_TR_QUELLE INCLUDING CONTENTS AND DATAFILES",
    ] {
        let _ = admin.execute_query(sql).await;
    }
    let _ = admin2
        .execute_query("DROP TABLESPACE L8DB_TR_ZIEL INCLUDING CONTENTS AND DATAFILES")
        .await;
}

struct Scripted {
    log: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
    count: u64,
}

#[async_trait::async_trait]
impl TxSession for Scripted {
    async fn execute(&mut self, sql: &str) -> Result<crate::db::QueryResult, String> {
        self.log.lock().unwrap().push(sql.to_string());
        let counting = sql.starts_with("SELECT COUNT(*)");
        Ok(crate::db::QueryResult {
            columns: vec!["n".into()],
            rows: if counting {
                vec![serde_json::json!({ "n": self.count })]
            } else {
                Vec::new()
            },
            rows_affected: None,
            execution_time_ms: 0,
            truncated: false,
        })
    }
    async fn commit(&mut self) -> Result<(), String> {
        Ok(())
    }
    async fn rollback(&mut self) -> Result<(), String> {
        Ok(())
    }
}

fn source_table(columns: &[(&str, &str)], key: &[&str]) -> TransferTable {
    TransferTable {
        source_schema: "s".into(),
        source_name: "t".into(),
        target_schema: "s".into(),
        target_name: "t".into(),
        columns: columns
            .iter()
            .map(|(name, data_type)| TransferColumn {
                source: name.to_string(),
                target: name.to_string(),
                source_type: data_type.to_string(),
                target_type: data_type.to_string(),
                identity: false,
            })
            .collect(),
        key: key.iter().map(|name| name.to_string()).collect(),
        only: false,
    }
}

fn scripted_reader(
    dialect: Dialect,
    count: u64,
    isolated: bool,
) -> (Reader, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
    let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let reader = Reader {
        dialect,
        session: Box::new(Scripted {
            log: log.clone(),
            count,
        }),
        page: Page::Single,
        done: true,
        isolated,
    };
    (reader, log)
}

async fn first_page(dialect: Dialect, table: &TransferTable) -> String {
    let (mut reader, log) = scripted_reader(dialect, 0, true);
    reader.start(table).await.unwrap();
    reader.next(table).await.unwrap();
    let sql = log.lock().unwrap().last().cloned().unwrap();
    sql
}

#[tokio::test]
async fn sources_without_unique_key_are_read_in_a_total_order() {
    let mixed = source_table(&[("a", "int"), ("note", "text")], &[]);
    let sql = first_page(Dialect::Mysql, &mixed).await;
    assert!(
        !sql.contains("ORDER BY") && sql.ends_with(&format!(" LIMIT {}", SINGLE_READ_LIMIT + 1)),
        "{sql}"
    );
    let plain = source_table(&[("a", "int"), ("b", "varchar(20)")], &[]);
    assert!(first_page(Dialect::Mysql, &plain)
        .await
        .ends_with(" ORDER BY `a`, CAST(`b` AS BINARY) LIMIT 5000 OFFSET 0"));
    assert!(first_page(Dialect::Oracle, &mixed)
        .await
        .ends_with(" ORDER BY ROWID OFFSET 0 ROWS FETCH NEXT 5000 ROWS ONLY"));
    let sql = first_page(Dialect::Mssql, &mixed).await;
    assert!(
        !sql.contains("ORDER BY") && !sql.contains("physloc"),
        "{sql}"
    );
    let typed = source_table(
        &[("a", "int"), ("b", "nvarchar(20)"), ("c", "datetimeoffset")],
        &[],
    );
    assert!(first_page(Dialect::Mssql, &typed).await.ends_with(
        " ORDER BY [a], CAST([b] AS VARBINARY(MAX)), CAST([c] AS VARBINARY(MAX)) OFFSET 0 ROWS FETCH NEXT 5000 ROWS ONLY"
    ));
    for dialect in [Dialect::Sqlite, Dialect::Duckdb] {
        let sql = first_page(dialect, &mixed).await;
        assert!(
            sql.contains(", rowid AS \"l8db_rid\" FROM ")
                && sql.ends_with(" ORDER BY rowid LIMIT 5000"),
            "{sql}"
        );
    }
    let sorted = source_table(&[("b", "String"), ("a", "Int64")], &["a", "b"]);
    let nested = source_table(&[("a", "Int64"), ("tags", "Array(String)")], &["a"]);
    for table in [&sorted, &nested] {
        let sql = first_page(Dialect::Clickhouse, table).await;
        assert!(sql.ends_with(" ORDER BY `a` LIMIT 5000 OFFSET 0"), "{sql}");
        assert!(!sql.contains("WHERE"), "{sql}");
    }
    let nullable = source_table(&[("a", "Nullable(Int64)"), ("b", "String")], &["a"]);
    assert!(first_page(Dialect::Clickhouse, &nullable)
        .await
        .ends_with(" ORDER BY `a`, `b` LIMIT 5000 OFFSET 0"));
    let state = source_table(
        &[("a", "Int64"), ("s", "AggregateFunction(sum, UInt64)")],
        &[],
    );
    let sql = first_page(Dialect::Clickhouse, &state).await;
    assert!(!sql.contains("ORDER BY"), "{sql}");
    let composite = source_table(&[("a", "int"), ("note", "text")], &["a", "hidden"]);
    assert!(first_page(Dialect::Mysql, &composite)
        .await
        .ends_with(" ORDER BY `a`, `hidden` LIMIT 5000 OFFSET 0"));
    let keyed = source_table(&[("a", "int"), ("note", "text")], &["a"]);
    assert!(first_page(Dialect::Mysql, &keyed)
        .await
        .ends_with(" ORDER BY `a` LIMIT 5000"));
}

#[tokio::test]
async fn read_rows_are_verified_against_the_source_count() {
    let table = source_table(&[("a", "int")], &[]);
    let (mut reader, log) = scripted_reader(Dialect::Mysql, 3, true);
    let error = reader.verify(&table, 2).await.unwrap_err();
    assert!(
        error.contains("2 Zeilen gelesen, 3 in der Quelle gezählt"),
        "{error}"
    );
    assert_eq!(
        log.lock().unwrap().as_slice(),
        ["SELECT COUNT(*) AS n FROM `s`.`t`"]
    );
    reader.verify(&table, 3).await.unwrap();
    let (mut live, log) = scripted_reader(Dialect::Clickhouse, 3, false);
    live.verify(&table, 2).await.unwrap();
    assert!(log.lock().unwrap().is_empty());
}

async fn read_all(kind: DatabaseKind, url: &str, table: &TransferTable) -> Vec<String> {
    let (mut reader, _) = Reader::open(&endpoint(kind, url), &create_pool_state())
        .await
        .unwrap();
    reader.start(table).await.unwrap();
    let mut seen = Vec::new();
    let mut requests = 0;
    loop {
        let rows = reader.next(table).await.unwrap();
        if rows.is_empty() {
            break;
        }
        requests += 1;
        seen.extend(rows.into_iter().map(|row| row[2].clone().unwrap()));
    }
    assert_eq!(requests, 3);
    reader.verify(table, seen.len() as u64).await.unwrap();
    reader.close().await;
    seen
}

#[tokio::test]
async fn keyless_tables_with_equal_sort_values_are_read_once() {
    let lab = Lab::new("keyless");
    let table = TransferTable {
        source_schema: "main".into(),
        ..source_table(&[("g", "INTEGER"), ("note", "TEXT"), ("n", "INTEGER")], &[])
    };
    let expected: BTreeSet<String> = (0..12001).map(|n| n.to_string()).collect();
    let mut sources = vec![(
        DatabaseKind::Sqlite,
        lab.url("sqlite", "keyless.sqlite"),
        "WITH RECURSIVE s(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM s WHERE n < 12000) INSERT INTO t SELECT 7, 'x', n FROM s",
    )];
    if cfg!(feature = "duckdb") {
        sources.push((
            DatabaseKind::Duckdb,
            lab.url("duckdb", "keyless.duckdb"),
            "INSERT INTO t SELECT 7, 'x', range FROM range(12001)",
        ));
    }
    for (kind, url, fill) in sources {
        let adapter = create_adapter_from_string(kind, &url, None, create_pool_state()).unwrap();
        exec_all(
            adapter.as_ref(),
            &["CREATE TABLE t (g INTEGER, note TEXT, n INTEGER)", fill],
        )
        .await;
        drop(adapter);
        let seen = read_all(kind, &url, &table).await;
        assert_eq!(seen.len(), 12001, "{kind:?}");
        assert_eq!(
            seen.into_iter().collect::<BTreeSet<_>>(),
            expected,
            "{kind:?}"
        );
    }
}

struct Pages {
    log: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
    pages: std::collections::VecDeque<Vec<i64>>,
    truncated: bool,
}

#[async_trait::async_trait]
impl TxSession for Pages {
    async fn execute(&mut self, sql: &str) -> Result<crate::db::QueryResult, String> {
        self.log.lock().unwrap().push(sql.to_string());
        let keys = self.pages.pop_front().unwrap_or_default();
        Ok(crate::db::QueryResult {
            columns: vec!["l8db_c0".into(), "l8db_c1".into()],
            rows: keys
                .iter()
                .enumerate()
                .map(|(n, key)| serde_json::json!({ "l8db_c0": key, "l8db_c1": n }))
                .collect(),
            rows_affected: None,
            execution_time_ms: 0,
            truncated: self.truncated,
        })
    }
    async fn commit(&mut self) -> Result<(), String> {
        Ok(())
    }
    async fn rollback(&mut self) -> Result<(), String> {
        Ok(())
    }
}

fn paged_reader(
    dialect: Dialect,
    pages: Vec<Vec<i64>>,
    truncated: bool,
) -> (Reader, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
    let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let reader = Reader {
        dialect,
        session: Box::new(Pages {
            log: log.clone(),
            pages: pages.into(),
            truncated,
        }),
        page: Page::Single,
        done: true,
        isolated: false,
    };
    (reader, log)
}

#[tokio::test]
async fn clickhouse_pages_never_split_a_sort_key_group() {
    let table = source_table(&[("a", "Int64"), ("b", "String")], &["a"]);
    let mut first: Vec<i64> = (0..4998).collect();
    first.extend([4998, 4998]);
    let (mut reader, log) = paged_reader(
        Dialect::Clickhouse,
        vec![first, vec![4998, 4998, 4998, 4999]],
        false,
    );
    reader.start(&table).await.unwrap();
    let mut keys = Vec::new();
    loop {
        let rows = reader.next(&table).await.unwrap();
        if rows.is_empty() {
            break;
        }
        keys.extend(rows.into_iter().map(|row| row[0].clone().unwrap()));
    }
    assert_eq!(keys.len(), 4998 + 4);
    assert_eq!(keys.iter().filter(|key| *key == "4998").count(), 3);
    let log = log.lock().unwrap();
    assert_eq!(log.len(), 2);
    assert!(
        log[1].contains(" WHERE `a` >= 4998 ORDER BY `a` LIMIT 5000"),
        "{}",
        log[1]
    );

    let (mut reader, log) = paged_reader(
        Dialect::Clickhouse,
        vec![vec![7; 5000], vec![7; 6000], vec![8]],
        false,
    );
    reader.start(&table).await.unwrap();
    assert_eq!(reader.next(&table).await.unwrap().len(), 6000);
    assert_eq!(reader.next(&table).await.unwrap().len(), 1);
    assert!(reader.next(&table).await.unwrap().is_empty());
    let log = log.lock().unwrap();
    assert!(log[1].ends_with(" WHERE `a` = 7"), "{}", log[1]);
    assert!(log[2].contains(" WHERE `a` > 7 ORDER BY `a`"), "{}", log[2]);
}

#[tokio::test]
async fn truncated_source_reads_fail_instead_of_copying_a_prefix() {
    let table = source_table(&[("a", "Int64"), ("tags", "Array(String)")], &[]);
    let (mut reader, _) = paged_reader(Dialect::Clickhouse, vec![vec![1, 2]], true);
    reader.start(&table).await.unwrap();
    let error = reader.next(&table).await.unwrap_err();
    assert!(
        error.contains("mehr Zeilen als in einem Abruf erlaubt"),
        "{error}"
    );
}

fn live_sources() -> Vec<(DatabaseKind, String, &'static str)> {
    [
        (DatabaseKind::Mysql, "L8DB_SMOKE_MYSQL_URL", ""),
        (DatabaseKind::Mssql, "L8DB_SMOKE_MSSQL_URL", "dbo"),
        (DatabaseKind::Clickhouse, "L8DB_SMOKE_CLICKHOUSE_URL", ""),
    ]
    .into_iter()
    .filter_map(|(kind, var, schema)| std::env::var(var).ok().map(|url| (kind, url, schema)))
    .collect()
}

#[tokio::test]
#[ignore]
async fn transfer_live_keyless_sources_are_read_exactly_once() {
    let sources = live_sources();
    assert!(
        !sources.is_empty(),
        "Lab fehlt: keine L8DB_SMOKE_*_URL gesetzt"
    );
    for (kind, url, schema) in sources {
        let adapter = create_adapter_from_string(kind, &url, None, create_pool_state()).unwrap();
        let schema = match kind {
            DatabaseKind::Mysql => scalar(adapter.as_ref(), "SELECT DATABASE() AS n").await,
            DatabaseKind::Clickhouse => {
                scalar(adapter.as_ref(), "SELECT currentDatabase() AS n").await
            }
            _ => Some(schema.to_string()),
        }
        .unwrap_or_default();
        let (create, text) = match kind {
            DatabaseKind::Clickhouse => (
                "CREATE TABLE l8db_keyless (g Int64, s String) ENGINE = MergeTree ORDER BY g",
                "String",
            ),
            DatabaseKind::Mssql => (
                "CREATE TABLE l8db_keyless (g INT, s NVARCHAR(20))",
                "nvarchar(20)",
            ),
            _ => (
                "CREATE TABLE l8db_keyless (g INT, s VARCHAR(20))",
                "varchar(20)",
            ),
        };
        let _ = adapter.execute_query("DROP TABLE l8db_keyless").await;
        adapter.execute_query(create).await.unwrap();
        let total = 12001;
        let label = |n: usize| format!("{}{}", if n % 2 == 0 { "k" } else { "K" }, n / 2);
        let group = |n: usize| if n < 6000 { 0 } else { n / 2000 };
        for chunk in (0..total).collect::<Vec<_>>().chunks(1000) {
            let values = chunk
                .iter()
                .map(|n| format!("({}, '{}')", group(*n), label(*n)))
                .collect::<Vec<_>>()
                .join(", ");
            adapter
                .execute_query(&format!("INSERT INTO l8db_keyless (g, s) VALUES {values}"))
                .await
                .unwrap();
        }
        let key = if kind == DatabaseKind::Clickhouse {
            vec!["g"]
        } else {
            vec![]
        };
        let table = TransferTable {
            source_schema: schema.clone(),
            source_name: "l8db_keyless".into(),
            ..source_table(&[("g", "Int64"), ("s", text)], &key)
        };
        let (mut reader, _) = Reader::open(&endpoint(kind, &url), &create_pool_state())
            .await
            .unwrap();
        reader.start(&table).await.unwrap();
        let started = std::time::Instant::now();
        let mut seen = std::collections::BTreeMap::<String, usize>::new();
        let mut requests = 0;
        loop {
            let rows = reader.next(&table).await.unwrap();
            if rows.is_empty() {
                break;
            }
            requests += 1;
            for row in rows {
                *seen.entry(row[1].clone().unwrap()).or_default() += 1;
            }
        }
        reader
            .verify(&table, seen.values().sum::<usize>() as u64)
            .await
            .unwrap();
        reader.close().await;
        eprintln!(
            "{kind:?}: {total} Zeilen in {requests} Abrufen, {:?}",
            started.elapsed()
        );
        let expected: std::collections::BTreeMap<String, usize> =
            (0..total).map(|n| (label(n), 1)).collect();
        assert_eq!(seen, expected, "{kind:?}");
        assert!(requests <= 5, "{kind:?}: {requests} Abrufe");
        adapter
            .execute_query("DROP TABLE l8db_keyless")
            .await
            .unwrap();
    }
}

#[test]
fn single_reads_stop_one_row_past_the_limit() {
    let n = SINGLE_READ_LIMIT + 1;
    assert_eq!(
        single_sql(Dialect::Mysql, "a", "t"),
        format!("SELECT a FROM t LIMIT {n}")
    );
    assert_eq!(
        single_sql(Dialect::Mssql, "a", "t"),
        format!("SELECT TOP {n} a FROM t")
    );
}

struct Script {
    log: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
    pages: std::collections::VecDeque<crate::db::QueryResult>,
    delay: std::time::Duration,
    count: u64,
}

#[async_trait::async_trait]
impl TxSession for Script {
    async fn execute(&mut self, sql: &str) -> Result<crate::db::QueryResult, String> {
        self.log.lock().unwrap().push(sql.to_string());
        if sql.starts_with("SELECT COUNT(*)") {
            return Ok(result(&["n"], vec![vec![serde_json::json!(self.count)]]));
        }
        tokio::time::sleep(self.delay).await;
        Ok(self
            .pages
            .pop_front()
            .unwrap_or_else(|| result(&["l8db_c0"], Vec::new())))
    }
    async fn commit(&mut self) -> Result<(), String> {
        Ok(())
    }
    async fn rollback(&mut self) -> Result<(), String> {
        Ok(())
    }
}

fn result(columns: &[&str], rows: Vec<Vec<serde_json::Value>>) -> crate::db::QueryResult {
    crate::db::QueryResult {
        columns: columns.iter().map(|c| c.to_string()).collect(),
        rows: rows
            .into_iter()
            .map(|row| {
                serde_json::Value::Object(columns.iter().map(|c| c.to_string()).zip(row).collect())
            })
            .collect(),
        rows_affected: None,
        execution_time_ms: 0,
        truncated: false,
    }
}

fn script_reader(
    dialect: Dialect,
    pages: Vec<crate::db::QueryResult>,
    delay: std::time::Duration,
    count: u64,
) -> (Reader, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
    let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let reader = Reader {
        dialect,
        session: Box::new(Script {
            log: log.clone(),
            pages: pages.into(),
            delay,
            count,
        }),
        page: Page::Single,
        done: true,
        isolated: true,
    };
    (reader, log)
}

async fn drain(reader: &mut Reader, table: &TransferTable) -> Vec<Vec<Option<String>>> {
    let mut rows = Vec::new();
    loop {
        let page = reader.next(table).await.unwrap();
        if page.is_empty() {
            return rows;
        }
        rows.extend(page);
    }
}

#[test]
fn keyset_filters_bound_every_leading_column() {
    let terms = |pairs: &[(&str, &str)]| -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    };
    assert_eq!(keyset_filter(&terms(&[("a", "1")])), "a > 1");
    assert_eq!(
        keyset_filter(&terms(&[("a", "1"), ("b", "2")])),
        "a >= 1 AND (a > 1 OR b > 2)"
    );
    assert_eq!(
        keyset_filter(&terms(&[("a", "1"), ("b", "2"), ("c", "3")])),
        "a >= 1 AND (a > 1 OR (b >= 2 AND (b > 2 OR c > 3)))"
    );
}

#[tokio::test]
async fn composite_keys_page_by_keyset_without_offset() {
    let table = source_table(
        &[("a", "int"), ("b", "varchar(20)"), ("note", "text")],
        &["a", "b"],
    );
    let page = |from: i64, n: i64| {
        result(
            &["l8db_c0", "l8db_c1", "l8db_c2"],
            (from..from + n)
                .map(|i| {
                    vec![
                        serde_json::json!(i / 2),
                        serde_json::json!(format!("k'{}", i % 2)),
                        serde_json::json!("x"),
                    ]
                })
                .collect(),
        )
    };
    for (dialect, first, second) in [
        (
            Dialect::Mysql,
            " ORDER BY `a`, `b` LIMIT 5000",
            " WHERE `a` >= 2499 AND (`a` > 2499 OR `b` > 'k''1') ORDER BY `a`, `b` LIMIT 5000",
        ),
        (
            Dialect::Sqlite,
            " ORDER BY \"a\", \"b\" LIMIT 5000",
            " WHERE \"a\" >= 2499 AND (\"a\" > 2499 OR \"b\" > 'k''1') ORDER BY \"a\", \"b\" LIMIT 5000",
        ),
        (
            Dialect::Mssql,
            " ORDER BY [a], [b] OFFSET 0 ROWS FETCH NEXT 5000 ROWS ONLY",
            " WHERE [a] >= 2499 AND ([a] > 2499 OR [b] > N'k''1') ORDER BY [a], [b] OFFSET 0 ROWS FETCH NEXT 5000 ROWS ONLY",
        ),
    ] {
        let (mut reader, log) = script_reader(
            dialect,
            vec![page(0, 5000), page(5000, 7)],
            std::time::Duration::ZERO,
            0,
        );
        reader.start(&table).await.unwrap();
        let rows = drain(&mut reader, &table).await;
        assert_eq!(rows.len(), 5007);
        assert_eq!(rows[5006][0].as_deref(), Some("2503"));
        let log = log.lock().unwrap();
        assert_eq!(log.len(), 2, "{dialect:?}");
        assert!(log[0].ends_with(first), "{}", log[0]);
        assert!(log[1].ends_with(second), "{}", log[1]);
        if dialect != Dialect::Mssql {
            assert!(log.iter().all(|sql| !sql.contains("OFFSET")), "{log:?}");
        }
    }
}

#[tokio::test]
async fn null_key_values_fall_back_to_offset_paging() {
    let table = source_table(&[("a", "int"), ("b", "int")], &["a", "b"]);
    let mut rows: Vec<Vec<serde_json::Value>> = (0..4999)
        .map(|i| vec![serde_json::json!(i), serde_json::json!(i)])
        .collect();
    rows.push(vec![serde_json::json!(5000), serde_json::Value::Null]);
    let (mut reader, log) = script_reader(
        Dialect::Sqlite,
        vec![
            result(&["l8db_c0", "l8db_c1"], rows),
            result(
                &["l8db_c0", "l8db_c1"],
                vec![vec![serde_json::json!(5000), serde_json::json!(1)]],
            ),
        ],
        std::time::Duration::ZERO,
        0,
    );
    reader.start(&table).await.unwrap();
    assert_eq!(drain(&mut reader, &table).await.len(), 5001);
    let log = log.lock().unwrap();
    assert!(
        log[1].ends_with(" ORDER BY \"a\", \"b\" LIMIT 5000 OFFSET 5000"),
        "{}",
        log[1]
    );
}

#[tokio::test]
async fn keyless_embedded_tables_page_by_rowid() {
    let table = source_table(&[("g", "INTEGER"), ("note", "TEXT")], &[]);
    let page = |from: i64, n: i64| {
        result(
            &["l8db_c0", "l8db_c1", "l8db_rid"],
            (from..from + n)
                .map(|i| {
                    vec![
                        serde_json::json!(7),
                        serde_json::json!(format!("n{i}")),
                        serde_json::json!(i * 2 + 1),
                    ]
                })
                .collect(),
        )
    };
    for dialect in [Dialect::Sqlite, Dialect::Duckdb] {
        let (mut reader, log) = script_reader(
            dialect,
            vec![page(0, 5000), page(5000, 3)],
            std::time::Duration::ZERO,
            0,
        );
        reader.start(&table).await.unwrap();
        let rows = drain(&mut reader, &table).await;
        assert_eq!(rows.len(), 5003);
        assert!(rows.iter().all(|row| row.len() == 2));
        assert_eq!(rows[5002][1].as_deref(), Some("n5002"));
        let log = log.lock().unwrap();
        assert!(
            log[1].ends_with(" WHERE rowid > 9999 ORDER BY rowid LIMIT 5000"),
            "{}",
            log[1]
        );
        assert!(log.iter().all(|sql| !sql.contains("OFFSET")), "{log:?}");
    }
    let unique_blob = source_table(&[("k", "BLOB"), ("note", "TEXT")], &["k"]);
    assert!(first_page(Dialect::Sqlite, &unique_blob)
        .await
        .ends_with(" ORDER BY \"k\" LIMIT 5000 OFFSET 0"));
    assert!(first_page(Dialect::Duckdb, &unique_blob)
        .await
        .ends_with(" ORDER BY rowid LIMIT 5000"));
}

struct Sink {
    log: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
    keys: std::sync::Arc<std::sync::Mutex<Vec<i64>>>,
    delay: std::time::Duration,
}

#[async_trait::async_trait]
impl TxSession for Sink {
    async fn execute(&mut self, sql: &str) -> Result<crate::db::QueryResult, String> {
        self.log
            .lock()
            .unwrap()
            .push(sql.chars().take(40).collect());
        if sql.starts_with("SELECT COUNT(*)") {
            let n = self.keys.lock().unwrap().len();
            return Ok(result(&["n"], vec![vec![serde_json::json!(n)]]));
        }
        if let Some((_, values)) = sql.split_once(" VALUES ") {
            let keys: Vec<i64> = values
                .split("), (")
                .map(|tuple| {
                    tuple
                        .trim_start_matches('(')
                        .split(',')
                        .next()
                        .unwrap()
                        .trim()
                        .parse::<i64>()
                        .unwrap()
                })
                .collect();
            if keys.first().is_some_and(|key| key % READ_PAGE as i64 == 0) {
                tokio::time::sleep(self.delay).await;
            }
            self.keys.lock().unwrap().extend(keys);
        }
        Ok(result(&["n"], Vec::new()))
    }
    async fn commit(&mut self) -> Result<(), String> {
        self.log.lock().unwrap().push("COMMIT".into());
        Ok(())
    }
    async fn rollback(&mut self) -> Result<(), String> {
        self.log.lock().unwrap().push("ROLLBACK".into());
        Ok(())
    }
}

type Shared<T> = std::sync::Arc<std::sync::Mutex<T>>;

fn overlapped_load(
    pages: usize,
    delay: std::time::Duration,
) -> (
    Reader,
    Box<dyn TxSession>,
    TransferTable,
    Shared<Vec<String>>,
    Shared<Vec<i64>>,
) {
    let table = source_table(&[("a", "int"), ("b", "varchar(20)")], &["a"]);
    let source: Vec<crate::db::QueryResult> = (0..pages)
        .map(|page| {
            let from = (page * READ_PAGE) as i64;
            result(
                &["l8db_c0", "l8db_c1"],
                (from..from + READ_PAGE as i64)
                    .map(|i| vec![serde_json::json!(i), serde_json::json!(format!("v{i}"))])
                    .collect(),
            )
        })
        .collect();
    let total = (pages * READ_PAGE) as u64;
    let (reader, _) = script_reader(Dialect::Mysql, source, delay, total);
    let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let keys = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink = Box::new(Sink {
        log: log.clone(),
        keys: keys.clone(),
        delay,
    });
    (reader, sink, table, log, keys)
}

#[tokio::test]
async fn table_load_reads_the_next_page_while_writing() {
    let pages = 20;
    let target = endpoint(DatabaseKind::Mysql, "mysql://app@db.example.com/shop");
    let mut elapsed = Vec::new();
    for delay in [0, 50] {
        let (mut reader, sink, table, log, keys) =
            overlapped_load(pages, std::time::Duration::from_millis(delay));
        let pool = create_pool_state();
        let mut runner = Runner {
            target: &target,
            dialect: Dialect::Mysql,
            pool: pool.clone(),
            adapter: create_adapter_from_string(DatabaseKind::Sqlite, ":memory:", None, pool)
                .unwrap(),
            session: Some(sink),
            journal: Vec::new(),
            loaded: Vec::new(),
        };
        let mut reports = Vec::new();
        let started = std::time::Instant::now();
        let read = runner
            .load_table(&mut reader, &table, &mut |n| reports.push(n))
            .await
            .unwrap();
        elapsed.push(started.elapsed());
        assert_eq!(read, (pages * READ_PAGE) as u64);
        assert_eq!(
            *keys.lock().unwrap(),
            (0..(pages * READ_PAGE) as i64).collect::<Vec<_>>()
        );
        assert_eq!(reports.len(), pages);
        assert_eq!(
            log.lock().unwrap().last().map(String::as_str),
            Some("COMMIT")
        );
    }
    let waited = elapsed[1].saturating_sub(elapsed[0]);
    eprintln!(
        "Transfer {pages} x {READ_PAGE} Zeilen: ohne Wartezeit {:?}, Quelle und Ziel je 50 ms pro Seite {:?}, Wartezeit {waited:?} (sequenziell mindestens 2,05 s)",
        elapsed[0], elapsed[1]
    );
    assert!(
        waited < std::time::Duration::from_millis(1550),
        "{waited:?}"
    );

    let (mut reader, sink, table, log, keys) =
        overlapped_load(pages, std::time::Duration::from_millis(50));
    let pool = create_pool_state();
    let mut runner = Runner {
        target: &target,
        dialect: Dialect::Mysql,
        pool: pool.clone(),
        adapter: create_adapter_from_string(DatabaseKind::Sqlite, ":memory:", None, pool).unwrap(),
        session: Some(sink),
        journal: Vec::new(),
        loaded: Vec::new(),
    };
    let mut ignore = |_: u64| {};
    let started = std::time::Instant::now();
    let load = crate::db::execution::run(
        Some(crate::db::execution::ExecutionOptions {
            job_id: Some("transfer-overlap-cancel".into()),
            ..Default::default()
        }),
        true,
        runner.load_table(&mut reader, &table, &mut ignore),
    );
    let cancel = async {
        tokio::time::sleep(std::time::Duration::from_millis(275)).await;
        assert!(crate::db::execution::cancel("transfer-overlap-cancel").unwrap());
    };
    let (outcome, _) = tokio::join!(load, cancel);
    let error = outcome.unwrap_err();
    assert!(error.contains("abgebrochen"), "{error}");
    assert!(
        std::env::var_os("CI").is_some()
            || started.elapsed() < std::time::Duration::from_millis(600)
    );
    let log = log.lock().unwrap();
    assert_eq!(log.last().map(String::as_str), Some("ROLLBACK"));
    assert!(!log.iter().any(|sql| sql == "COMMIT"));
    let keys = keys.lock().unwrap();
    assert!(keys.len() < pages * READ_PAGE);
    assert_eq!(*keys, (0..keys.len() as i64).collect::<Vec<_>>());
}

async fn pair_source(url: &str, rows: usize) {
    let adapter =
        create_adapter_from_string(DatabaseKind::Sqlite, url, None, create_pool_state()).unwrap();
    exec_all(
        adapter.as_ref(),
        &[
            "CREATE TABLE pair (a INTEGER NOT NULL, b VARCHAR(10) NOT NULL, v TEXT, PRIMARY KEY (a, b))",
            &format!(
                "WITH RECURSIVE s(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM s WHERE n < {}) INSERT INTO pair SELECT n / 3, 'k' || (n % 3), CASE WHEN n % 7 = 0 THEN NULL ELSE 'v' || n END FROM s",
                rows - 1
            ),
        ],
    )
    .await;
}

async fn pair_rows(url: &str) -> Vec<serde_json::Value> {
    create_adapter_from_string(DatabaseKind::Sqlite, url, None, create_pool_state())
        .unwrap()
        .execute_query("SELECT a, b, v FROM pair ORDER BY a, b")
        .await
        .unwrap()
        .rows
}

#[tokio::test]
async fn sqlite_composite_keys_transfer_exactly_and_page_linearly() {
    let lab = Lab::new("composite");
    let source_url = lab.url("sqlite", "source.sqlite");
    let target_url = lab.url("sqlite", "target.sqlite");
    pair_source(&source_url, 12_345).await;
    let pool = create_pool_state();
    let target = endpoint(DatabaseKind::Sqlite, &target_url);
    let source = endpoint(DatabaseKind::Sqlite, &source_url);
    let request = PlanRequest {
        source: source.clone(),
        schemas: vec![SchemaPair {
            source: "main".into(),
            target: "main".into(),
            tables: None,
        }],
        fold_names: true,
        replace: false,
        mirror: false,
        content: Content::All,
    };
    let mut plan = plan(&target, &request, pool.clone()).await.unwrap();
    assert_eq!(plan.tables[0].key, ["a", "b"]);
    plan.pre_data = vec![Statement::object(
        "CREATE TABLE pair (a INTEGER NOT NULL, b VARCHAR(10) NOT NULL, v TEXT, PRIMARY KEY (a, b))",
        "table",
        "main",
        "pair",
    )];
    let done = run(&target, &RunRequest { source, plan }, pool, &no_progress)
        .await
        .unwrap();
    assert_eq!(done.error, None);
    let expected = pair_rows(&source_url).await;
    assert_eq!(expected.len(), 12_345);
    assert_eq!(pair_rows(&target_url).await, expected);

    let mut timings = Vec::new();
    for rows in [20_000usize, 80_000] {
        let url = lab.url("sqlite", &format!("scale{rows}.sqlite"));
        pair_source(&url, rows).await;
        let table = TransferTable {
            source_schema: "main".into(),
            source_name: "pair".into(),
            ..source_table(
                &[("a", "INTEGER"), ("b", "VARCHAR(10)"), ("v", "TEXT")],
                &["a", "b"],
            )
        };
        let mut best = std::time::Duration::MAX;
        for _ in 0..3 {
            let (mut reader, _) =
                Reader::open(&endpoint(DatabaseKind::Sqlite, &url), &create_pool_state())
                    .await
                    .unwrap();
            reader.start(&table).await.unwrap();
            let started = std::time::Instant::now();
            let read = drain(&mut reader, &table).await.len();
            best = best.min(started.elapsed());
            assert_eq!(read, rows);
            reader.close().await;
        }
        timings.push(best);
    }
    let ratio = timings[1].as_secs_f64() / timings[0].as_secs_f64();
    eprintln!(
        "Keyset-Lesen SQLite: 20000 Zeilen {:?}, 80000 Zeilen {:?}, Faktor {ratio:.2}",
        timings[0], timings[1]
    );
    assert!(
        std::env::var_os("CI").is_some() || ratio < 6.0,
        "{ratio:.2}"
    );
}

struct Prepared(std::collections::VecDeque<crate::db::QueryResult>);

#[async_trait::async_trait]
impl TxSession for Prepared {
    async fn execute(&mut self, _sql: &str) -> Result<crate::db::QueryResult, String> {
        Ok(self
            .0
            .pop_front()
            .unwrap_or_else(|| result(&["l8db_c0"], Vec::new())))
    }
    async fn commit(&mut self) -> Result<(), String> {
        Ok(())
    }
    async fn rollback(&mut self) -> Result<(), String> {
        Ok(())
    }
}

fn percentile(samples: &mut [std::time::Duration], share: f64) -> std::time::Duration {
    samples.sort();
    samples[((samples.len() - 1) as f64 * share).round() as usize]
}

#[tokio::test]
async fn reader_moves_cells_out_of_query_results() {
    let allocations = crate::db::row_path_perf_tests::thread_allocations;
    let (rows, width, runs) = (5000usize, 20usize, 15usize);
    let names: Vec<String> = (0..width).map(|c| format!("c{c}")).collect();
    let columns: Vec<(&str, &str)> = names.iter().map(|n| (n.as_str(), "varchar(40)")).collect();
    let table = source_table(&columns, &[]);
    let aliases: Vec<String> = (0..width).map(|c| format!("l8db_c{c}")).collect();
    let cell = |r: usize, c: usize| format!("row {r} cell {c}");
    let page = crate::db::QueryResult {
        columns: aliases.clone(),
        rows: (0..rows)
            .map(|r| {
                serde_json::Value::Object(
                    aliases
                        .iter()
                        .enumerate()
                        .map(|(c, alias)| (alias.clone(), serde_json::json!(cell(r, c))))
                        .collect(),
                )
            })
            .collect(),
        rows_affected: None,
        execution_time_ms: 0,
        truncated: false,
    };
    let cells = (rows * width) as f64;

    let mut cloned_allocations = u64::MAX;
    let mut cloned_times = Vec::new();
    for _ in 0..runs {
        let input = page.clone();
        let before = allocations();
        let started = std::time::Instant::now();
        let copied: Vec<Vec<Option<String>>> = input
            .rows
            .iter()
            .map(|row| {
                aliases
                    .iter()
                    .map(|alias| row.get(alias).and_then(crate::db::export::value_text))
                    .collect()
            })
            .collect();
        drop(input);
        cloned_times.push(started.elapsed());
        cloned_allocations = cloned_allocations.min(allocations() - before);
        assert_eq!(copied.len(), rows);
    }

    let mut reader = Reader {
        dialect: Dialect::Mysql,
        session: Box::new(Prepared((0..runs).map(|_| page.clone()).collect())),
        page: Page::Single,
        done: false,
        isolated: false,
    };
    let mut moved_allocations = u64::MAX;
    let mut moved_times = Vec::new();
    for run in 0..runs {
        let before = allocations();
        let started = std::time::Instant::now();
        let read = reader.read(&table, "SELECT").await.unwrap();
        moved_times.push(started.elapsed());
        moved_allocations = moved_allocations.min(allocations() - before);
        if run == 0 {
            assert_eq!(read.len(), rows);
            for (r, row) in read.iter().enumerate() {
                assert_eq!(row.len(), width);
                for (c, value) in row.iter().enumerate() {
                    assert_eq!(value.as_deref(), Some(cell(r, c).as_str()));
                }
            }
        }
    }
    let (cloned_median, cloned_p95) = (
        percentile(&mut cloned_times, 0.5),
        percentile(&mut cloned_times, 0.95),
    );
    let (moved_median, moved_p95) = (
        percentile(&mut moved_times, 0.5),
        percentile(&mut moved_times, 0.95),
    );
    eprintln!(
        "Reader::read {rows} x {width}: kopiert {cloned_allocations} Allokationen ({:.3}/Zelle), median {cloned_median:?}, p95 {cloned_p95:?}; verschoben {moved_allocations} Allokationen ({:.3}/Zelle), median {moved_median:?}, p95 {moved_p95:?}",
        cloned_allocations as f64 / cells,
        moved_allocations as f64 / cells
    );
    assert!(
        moved_allocations as f64 / cells <= 0.1,
        "{moved_allocations}"
    );
    assert!(moved_allocations * 10 <= cloned_allocations);
    assert!(
        std::env::var_os("CI").is_some()
            || moved_median.as_secs_f64() <= cloned_median.as_secs_f64() * 1.2
    );
    assert!(
        std::env::var_os("CI").is_some() || moved_p95 < std::time::Duration::from_millis(40),
        "{moved_p95:?}"
    );
}
