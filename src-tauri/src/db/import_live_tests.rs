use std::io::Write;

use super::csv_stream::CsvFileSource;
use super::import_source::ImportFormat;
use super::pool::create_pool_state;
use super::provider::DatabaseKind;
use super::table_copy::{copy_table, CopyMode, CopySource, TableCopyRequest};
use super::{create_adapter_from_string, CsvConflict, CsvImportRequest};

struct Target {
    kind: DatabaseKind,
    url: String,
    schema: &'static str,
    ddl: &'static str,
}

fn targets(sqlite: &str) -> Vec<Target> {
    let mut targets = vec![Target {
        kind: DatabaseKind::Sqlite,
        url: format!("{sqlite}?mode=rwc"),
        schema: "main",
        ddl: "CREATE TABLE ie_items (id INTEGER PRIMARY KEY, name VARCHAR(50) NOT NULL, amount DECIMAL(10,2), flag BOOLEAN, created TIMESTAMP)",
    }];
    if let Ok(url) = std::env::var("L8DB_IE_PG_URL") {
        targets.push(Target {
            kind: DatabaseKind::Postgres,
            url,
            schema: "public",
            ddl: "CREATE TABLE ie_items (id int PRIMARY KEY, name varchar(50) NOT NULL, amount numeric(10,2), flag boolean, created timestamp)",
        });
    }
    if let Ok(url) = std::env::var("L8DB_IE_MYSQL_URL") {
        targets.push(Target {
            kind: DatabaseKind::Mysql,
            url,
            schema: "testdb",
            ddl: "CREATE TABLE ie_items (id int PRIMARY KEY, name varchar(50) NOT NULL, amount decimal(10,2), flag tinyint(1), created datetime)",
        });
    }
    if let Ok(url) = std::env::var("L8DB_IE_MSSQL_URL") {
        targets.push(Target {
            kind: DatabaseKind::Mssql,
            url,
            schema: "dbo",
            ddl: "CREATE TABLE ie_items (id int PRIMARY KEY, name nvarchar(50) NOT NULL, amount decimal(10,2), flag bit, created datetime2)",
        });
    }
    targets
}

async fn import(target: &Target, request: &CsvImportRequest) -> super::CsvImportOutcome {
    let pool = create_pool_state();
    if target.kind == DatabaseKind::Postgres {
        return create_adapter_from_string(target.kind, &target.url, None, pool)
            .unwrap()
            .csv_import(request)
            .await
            .unwrap();
    }
    super::import::import(target.kind, &target.url, None, pool, request)
        .await
        .unwrap()
}

async fn scalar(target: &Target, sql: &str) -> String {
    let result = create_adapter_from_string(target.kind, &target.url, None, create_pool_state())
        .unwrap()
        .execute_query(sql)
        .await
        .unwrap();
    let column = &result.columns[0];
    super::export::value_text(&result.rows[0][column]).unwrap_or_default()
}

async fn exec(target: &Target, sql: &str) {
    let _ = create_adapter_from_string(target.kind, &target.url, None, create_pool_state())
        .unwrap()
        .execute_query(sql)
        .await;
}

fn csv_file(rows: usize, bad_at: Option<usize>, suffix: &str) -> tempfile::NamedTempFile {
    let mut file = tempfile::NamedTempFile::new().unwrap();
    writeln!(file, "id;name;amount;flag;created").unwrap();
    for n in 1..=rows {
        let amount = if Some(n) == bad_at {
            "kaputt".to_string()
        } else {
            format!("{}.25", n)
        };
        writeln!(
            file,
            "{n};\"name {n}{suffix}; \"\"q\"\"\";{amount};{};2024-01-02 03:04:05",
            if n % 2 == 0 { "true" } else { "false" }
        )
        .unwrap();
    }
    file
}

fn request(target: &Target, path: &str, conflict: Option<CsvConflict>) -> CsvImportRequest {
    CsvImportRequest {
        decimal_comma: None,
        file: Some(CsvFileSource {
            path: path.into(),
            delimiter: ";".into(),
            quote: "\"".into(),
            has_header: true,
            empty_as_null: true,
            indices: vec![0, 1, 2, 3, 4],
            ..Default::default()
        }),
        conflict,
        schema: target.schema.into(),
        table: "ie_items".into(),
        columns: ["id", "name", "amount", "flag", "created"]
            .map(String::from)
            .to_vec(),
        rows: vec![],
    }
}

async fn primary_key(target: &Target) -> String {
    create_adapter_from_string(target.kind, &target.url, None, create_pool_state())
        .unwrap()
        .list_constraints(target.schema, "ie_items")
        .await
        .unwrap()
        .into_iter()
        .find(|c| c.constraint_type == "PRIMARY KEY")
        .unwrap()
        .name
}

#[tokio::test]
#[ignore]
async fn file_import_batches_conflicts_and_failures_across_families() {
    let directory = tempfile::tempdir().unwrap();
    let sqlite = directory.path().join("ie.db");
    for target in targets(sqlite.to_str().unwrap()) {
        exec(&target, "DROP TABLE ie_items").await;
        exec(&target, target.ddl).await;
        let file = csv_file(2500, None, "");
        let outcome = import(
            &target,
            &request(&target, file.path().to_str().unwrap(), None),
        )
        .await;
        assert_eq!(outcome.error, None, "{:?}", target.kind);
        assert_eq!(outcome.inserted_rows, 2500);
        assert_eq!(
            scalar(&target, "SELECT COUNT(*) FROM ie_items").await,
            "2500"
        );
        let name = scalar(&target, "SELECT name FROM ie_items WHERE id = 7").await;
        assert_eq!(name, "name 7; \"q\"");
        let pk = primary_key(&target).await;
        let skip = import(
            &target,
            &request(
                &target,
                file.path().to_str().unwrap(),
                Some(CsvConflict {
                    constraint: pk.clone(),
                    update_columns: vec![],
                }),
            ),
        )
        .await;
        assert_eq!(
            (skip.inserted_rows, skip.skipped_rows, skip.error.clone()),
            (0, 2500, None),
            "{:?}",
            target.kind
        );
        let changed = csv_file(2600, None, "x");
        let upsert = import(
            &target,
            &request(
                &target,
                changed.path().to_str().unwrap(),
                Some(CsvConflict {
                    constraint: pk,
                    update_columns: vec!["name".into()],
                }),
            ),
        )
        .await;
        assert_eq!(
            (
                upsert.inserted_rows,
                upsert.updated_rows,
                upsert.error.clone()
            ),
            (100, 2500, None),
            "{:?}",
            target.kind
        );
        assert_eq!(
            scalar(&target, "SELECT name FROM ie_items WHERE id = 7").await,
            "name 7x; \"q\""
        );
        exec(&target, "DELETE FROM ie_items").await;
        let broken = csv_file(2500, Some(1700), "");
        let failed = import(
            &target,
            &request(&target, broken.path().to_str().unwrap(), None),
        )
        .await;
        if target.kind != DatabaseKind::Sqlite {
            assert_eq!(failed.failed_row, Some(1700), "{:?}", target.kind);
            assert!(failed.error.unwrap().contains("zurückgerollt"));
            assert_eq!(scalar(&target, "SELECT COUNT(*) FROM ie_items").await, "0");
        }
        exec(&target, "DELETE FROM ie_items").await;
        let mut json = tempfile::NamedTempFile::new().unwrap();
        write!(
            json,
            "[{{\"id\": 1, \"name\": \"j\", \"flag\": true, \"amount\": 2.5}}, {{\"id\": 2, \"name\": \"k\", \"created\": \"2024-05-06T07:08:09\"}}]"
        )
        .unwrap();
        let json_request = CsvImportRequest {
            decimal_comma: None,
            file: Some(CsvFileSource {
                path: json.path().to_str().unwrap().into(),
                format: ImportFormat::Json,
                keys: ["id", "name", "flag", "amount", "created"]
                    .map(String::from)
                    .to_vec(),
                indices: vec![0, 1, 2, 3, 4],
                ..Default::default()
            }),
            conflict: None,
            schema: target.schema.into(),
            table: "ie_items".into(),
            columns: ["id", "name", "flag", "amount", "created"]
                .map(String::from)
                .to_vec(),
            rows: vec![],
        };
        let outcome = import(&target, &json_request).await;
        assert_eq!(
            (outcome.inserted_rows, outcome.error),
            (2, None),
            "{:?}",
            target.kind
        );
    }
}

#[tokio::test]
#[ignore]
async fn copy_table_between_families() {
    let directory = tempfile::tempdir().unwrap();
    let sqlite = directory.path().join("copy.db");
    let all: Vec<Target> = targets(sqlite.to_str().unwrap())
        .into_iter()
        .filter(|target| target.kind != DatabaseKind::Mssql)
        .collect();
    assert!(
        all.len() >= 3,
        "L8DB_IE_PG_URL und L8DB_IE_MYSQL_URL setzen, um diesen ignorierten Test auszuführen"
    );
    let (sqlite, pg, mysql) = (&all[0], &all[1], &all[2]);
    exec(pg, "DROP TABLE IF EXISTS ie_source").await;
    exec(pg, "CREATE TABLE ie_source (id bigint PRIMARY KEY, title varchar(80) NOT NULL, price numeric(12,3), active boolean, born date, at timestamptz, payload jsonb, raw bytea, note text)").await;
    exec(pg, "CREATE INDEX ie_source_title ON ie_source (title)").await;
    exec(pg, "INSERT INTO ie_source SELECT g, 'Titel ' || g || ' ''x''', g * 1.5, g % 2 = 0, DATE '2024-01-01' + g, TIMESTAMPTZ '2024-01-01 10:00:00+00' + g * interval '1 hour', jsonb_build_object('n', g), decode('deadbeef', 'hex'), CASE WHEN g % 3 = 0 THEN NULL ELSE repeat('ä', 10) END FROM generate_series(1, 2345) g").await;
    for (source, target, schema, table) in [
        (pg, mysql, "testdb", "ie_copy"),
        (mysql, sqlite, "main", "ie_copy"),
        (sqlite, pg, "public", "ie_copy_back"),
    ] {
        exec(target, &format!("DROP TABLE {table}")).await;
        let source_table = if source.kind == DatabaseKind::Postgres {
            "ie_source"
        } else {
            "ie_copy"
        };
        let outcome = copy_table(
            target.kind,
            &target.url,
            None,
            create_pool_state(),
            &TableCopyRequest {
                source: CopySource {
                    kind: source.kind,
                    connection_string: source.url.clone(),
                    database: None,
                    schema: source.schema.into(),
                    table: source_table.into(),
                },
                target_schema: schema.into(),
                target_table: table.into(),
                mode: CopyMode::Create,
                include_primary_key: true,
                include_indexes: true,
                dry_run: false,
            },
        )
        .await
        .unwrap();
        assert_eq!(
            outcome.error, None,
            "{:?} -> {:?}: {outcome:?}",
            source.kind, target.kind
        );
        assert_eq!(outcome.rows, 2345);
        assert_eq!(
            scalar(target, &format!("SELECT COUNT(*) FROM {table}")).await,
            "2345"
        );
        let title = scalar(target, &format!("SELECT title FROM {table} WHERE id = 5")).await;
        assert_eq!(title, "Titel 5 'x'");
        println!(
            "{:?} -> {:?}: {:?} {:?}",
            source.kind, target.kind, outcome.statements, outcome.warnings
        );
    }
    let back = scalar(pg, "SELECT count(*) FROM ie_copy_back b JOIN ie_source s USING (id) WHERE b.price = s.price AND b.active = s.active AND b.born = s.born").await;
    assert_eq!(back, "2345");
    let append = copy_table(
        pg.kind,
        &pg.url,
        None,
        create_pool_state(),
        &TableCopyRequest {
            source: CopySource {
                kind: mysql.kind,
                connection_string: mysql.url.clone(),
                database: None,
                schema: mysql.schema.into(),
                table: "ie_copy".into(),
            },
            target_schema: "public".into(),
            target_table: "ie_copy_back".into(),
            mode: CopyMode::Truncate,
            include_primary_key: true,
            include_indexes: false,
            dry_run: false,
        },
    )
    .await
    .unwrap();
    assert_eq!((append.rows, append.error), (2345, None));
    let failing = copy_table(
        pg.kind,
        &pg.url,
        None,
        create_pool_state(),
        &TableCopyRequest {
            source: CopySource {
                kind: mysql.kind,
                connection_string: mysql.url.clone(),
                database: None,
                schema: mysql.schema.into(),
                table: "ie_copy".into(),
            },
            target_schema: "public".into(),
            target_table: "ie_copy_back".into(),
            mode: CopyMode::Append,
            include_primary_key: true,
            include_indexes: false,
            dry_run: false,
        },
    )
    .await
    .unwrap();
    assert!(failing.error.is_some());
    assert_eq!(
        scalar(pg, "SELECT count(*) FROM ie_copy_back").await,
        "2345"
    );
    exec(pg, "DROP TABLE ie_source").await;
    exec(pg, "DROP TABLE ie_copy_back").await;
    exec(mysql, "DROP TABLE ie_copy").await;
}

struct Counted {
    inner: Box<dyn super::TxSession>,
    statements: std::sync::Arc<std::sync::atomic::AtomicUsize>,
}

#[async_trait::async_trait]
impl super::TxSession for Counted {
    async fn execute(&mut self, sql: &str) -> Result<super::QueryResult, String> {
        self.statements
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.inner.execute(sql).await
    }
    async fn commit(&mut self) -> Result<(), String> {
        self.inner.commit().await
    }
    async fn rollback(&mut self) -> Result<(), String> {
        self.inner.rollback().await
    }
    fn bulk_binds(&self) -> bool {
        self.inner.bulk_binds()
    }
    async fn execute_many(
        &mut self,
        sql: &str,
        numeric: &[bool],
        rows: Vec<Vec<Option<String>>>,
    ) -> Result<u64, String> {
        self.statements
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        self.inner.execute_many(sql, numeric, rows).await
    }
}

struct PerfTarget {
    kind: DatabaseKind,
    url: String,
    schema: String,
    table: String,
    columns: Vec<String>,
}

impl PerfTarget {
    fn from_env() -> Option<Self> {
        let kind: DatabaseKind =
            serde_json::from_value(serde_json::json!(std::env::var("L8DB_PERF_KIND").ok()?))
                .ok()?;
        let upper = kind == DatabaseKind::Oracle;
        let name = |text: &str| {
            if upper {
                text.to_ascii_uppercase()
            } else {
                text.to_string()
            }
        };
        Some(Self {
            kind,
            url: std::env::var("L8DB_PERF_URL").ok()?,
            schema: std::env::var("L8DB_PERF_SCHEMA").unwrap_or_default(),
            table: name("l8db_io_import"),
            columns: IO_COLUMNS.iter().map(|column| name(column)).collect(),
        })
    }

    fn target(&self) -> String {
        let dialect = super::import::Dialect::from_kind(self.kind).unwrap();
        dialect.target(&self.schema, &self.table)
    }

    fn ddl(&self) -> String {
        let types = match self.kind {
            DatabaseKind::Oracle => [
                "NUMBER(12) PRIMARY KEY",
                "VARCHAR2(100)",
                "VARCHAR2(400)",
                "NUMBER(12,2)",
                "NUMBER(10)",
                "DATE",
                "TIMESTAMP(6)",
                "NUMBER(1)",
                "VARCHAR2(50)",
                "VARCHAR2(50)",
            ],
            DatabaseKind::Mssql => [
                "bigint PRIMARY KEY",
                "nvarchar(100)",
                "nvarchar(400)",
                "decimal(12,2)",
                "int",
                "date",
                "datetime2(6)",
                "smallint",
                "nvarchar(50)",
                "nvarchar(50)",
            ],
            DatabaseKind::Mysql => [
                "bigint PRIMARY KEY",
                "varchar(100)",
                "varchar(400)",
                "decimal(12,2)",
                "int",
                "date",
                "datetime(6)",
                "smallint",
                "varchar(50)",
                "varchar(50)",
            ],
            _ => [
                "bigint PRIMARY KEY",
                "varchar(100)",
                "varchar(400)",
                "decimal(12,2)",
                "int",
                "date",
                "timestamp",
                "smallint",
                "varchar(50)",
                "varchar(50)",
            ],
        };
        let dialect = super::import::Dialect::from_kind(self.kind).unwrap();
        let columns = self
            .columns
            .iter()
            .zip(types)
            .map(|(column, data_type)| format!("{} {data_type}", dialect.quote(column)))
            .collect::<Vec<_>>()
            .join(", ");
        format!("CREATE TABLE {} ({columns})", self.target())
    }

    fn fingerprint_sql(&self) -> String {
        let target = self.target();
        match self.kind {
            DatabaseKind::Oracle => format!("SELECT COUNT(*)||':'||SUM(ID)||':'||COUNT(NOTE)||':'||SUM(LENGTH(NAME))||':'||SUM(LENGTH(NOTE))||':'||SUM(AMOUNT)||':'||SUM(QTY)||':'||SUM(FLAG)||':'||SUM(ORA_HASH(NAME||'|'||NOTE||'|'||TO_CHAR(CREATED,'YYYY-MM-DD HH24:MI:SS')||'|'||TO_CHAR(UPDATED,'YYYY-MM-DD HH24:MI:SS.FF6')||'|'||CITY||'|'||CODE||'|'||TO_CHAR(AMOUNT))) FROM {target}"),
            DatabaseKind::Mssql => format!("SELECT CONCAT(COUNT_BIG(*),':',SUM(id),':',COUNT(note),':',SUM(CAST(LEN(name) AS bigint)),':',SUM(CAST(LEN(note) AS bigint)),':',SUM(amount),':',SUM(CAST(qty AS bigint)),':',SUM(CAST(flag AS int)),':',SUM(CAST(CHECKSUM(name,note,created,updated,city,code,amount) AS bigint))) FROM {target}"),
            DatabaseKind::Mysql => format!("SELECT CONCAT_WS(':',COUNT(*),SUM(id),COUNT(note),SUM(CHAR_LENGTH(name)),SUM(CHAR_LENGTH(note)),SUM(amount),SUM(qty),SUM(flag),SUM(CRC32(CONCAT_WS('|',name,note,created,updated,city,code,amount)))) FROM {target}"),
            DatabaseKind::Postgres => format!("SELECT concat_ws(':',count(*),sum(id),count(note),sum(length(name)),sum(length(note)),sum(amount),sum(qty),sum(flag),sum(hashtext(concat_ws('|',name,note,created,updated,city,code,amount))::bigint)) FROM {target}"),
            _ => format!("SELECT count(*)||':'||sum(id)||':'||count(note)||':'||sum(length(name))||':'||sum(length(note))||':'||total(amount)||':'||sum(qty)||':'||sum(flag)||':'||sum(length(created||updated||city||code)) FROM {target}"),
        }
    }

    async fn scalar(&self, sql: &str) -> String {
        let result = create_adapter_from_string(self.kind, &self.url, None, create_pool_state())
            .unwrap()
            .execute_query(sql)
            .await
            .unwrap();
        let column = &result.columns[0];
        super::export::value_text(&result.rows[0][column]).unwrap_or_default()
    }

    async fn exec(&self, sql: &str) {
        let _ = create_adapter_from_string(self.kind, &self.url, None, create_pool_state())
            .unwrap()
            .execute_query(sql)
            .await;
    }

    fn request(&self, path: &str) -> CsvImportRequest {
        CsvImportRequest {
            decimal_comma: None,
            file: Some(CsvFileSource {
                path: path.into(),
                delimiter: ";".into(),
                quote: "\"".into(),
                has_header: true,
                empty_as_null: true,
                indices: (0..IO_COLUMNS.len()).collect(),
                ..Default::default()
            }),
            conflict: None,
            schema: self.schema.clone(),
            table: self.table.clone(),
            columns: self.columns.clone(),
            rows: vec![],
        }
    }

    async fn run(&self, path: &str) -> (super::CsvImportOutcome, usize, f64) {
        let pool = create_pool_state();
        let dialect = super::import::Dialect::from_kind(self.kind).unwrap();
        let adapter = create_adapter_from_string(self.kind, &self.url, None, pool.clone()).unwrap();
        let request = self.request(path);
        let plan = super::import::prepare_plan(
            dialect,
            adapter.as_ref(),
            &request.schema,
            &request.table,
            &request.columns,
            None,
        )
        .await
        .unwrap();
        let statements = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let session = Counted {
            inner: super::import::open_session(self.kind, &self.url, None, pool)
                .await
                .unwrap(),
            statements: statements.clone(),
        };
        let start = std::time::Instant::now();
        let outcome = super::import::run_import(plan, Box::new(session), &request)
            .await
            .unwrap();
        (
            outcome,
            statements.load(std::sync::atomic::Ordering::Relaxed),
            start.elapsed().as_secs_f64(),
        )
    }
}

const IO_COLUMNS: [&str; 10] = [
    "id", "name", "note", "amount", "qty", "created", "updated", "flag", "city", "code",
];

fn io_csv(rows: usize, bad_at: Option<usize>) -> std::path::PathBuf {
    let directory = std::env::var("L8DB_IO_DIR")
        .unwrap_or_else(|_| "/private/tmp/claude-501/l8db-io-perf".into());
    std::fs::create_dir_all(&directory).unwrap();
    let path = std::path::Path::new(&directory)
        .join(format!("import-{rows}-dup{}.csv", bad_at.unwrap_or(0)));
    if path.exists() {
        return path;
    }
    let mut file = std::io::BufWriter::new(std::fs::File::create(&path).unwrap());
    writeln!(file, "{}", IO_COLUMNS.join(";")).unwrap();
    let cities = ["Köln", "München", "Düsseldorf", "Zürich"];
    for n in 1..=rows {
        let note = if n % 10 == 0 {
            String::new()
        } else {
            format!("\"Zeile {n}\nzweite; Zeile äöüß 'x' \"\"z\"\"\"")
        };
        let amount = format!("{}.{:02}", n % 100_000, n % 100);
        let id = if Some(n) == bad_at { 1 } else { n };
        writeln!(
            file,
            "{id};\"Müller \"\"Q\"\" Ä{n}\";{note};{amount};{};{};2024-03-04 05:06:{:02}.{:06};{};{};O'B-{n:08}",
            n % 1000,
            chrono::NaiveDate::from_ymd_opt(2020, 1, 1).unwrap()
                + chrono::Duration::days((n % 3000) as i64),
            n % 60,
            n % 1_000_000,
            n % 2,
            cities[n % 4],
        )
        .unwrap();
    }
    file.flush().unwrap();
    path
}

#[tokio::test]
#[ignore]
async fn perf_file_import_large() {
    let Some(target) = PerfTarget::from_env() else {
        return;
    };
    let rows: usize = std::env::var("L8DB_IO_ROWS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(1_000_000);
    let (default_rate, default_statements) = match target.kind {
        DatabaseKind::Oracle => (20_000.0, rows / 1000 + 10),
        DatabaseKind::Postgres => (0.0, rows / 5000 + 10),
        DatabaseKind::Sqlite => (0.0, rows / 1000 + 10),
        _ => (0.0, usize::MAX),
    };
    let min_rate: f64 = std::env::var("L8DB_IO_MIN_RPS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(default_rate);
    let max_statements: usize = std::env::var("L8DB_IO_MAX_STATEMENTS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(default_statements);
    let path = io_csv(rows, None);
    target
        .exec(&format!("DROP TABLE {}", target.target()))
        .await;
    target.exec(&target.ddl()).await;
    let (outcome, statements, seconds) = target.run(path.to_str().unwrap()).await;
    assert_eq!(outcome.error, None);
    assert_eq!(outcome.inserted_rows, rows as u64);
    let rate = rows as f64 / seconds;
    let fingerprint = target.scalar(&target.fingerprint_sql()).await;
    let id = target.columns[0].clone();
    let sample = target
        .scalar(&format!(
            "SELECT {} FROM {} WHERE {} = 7",
            target.columns[2],
            target.target(),
            id
        ))
        .await;
    assert_eq!(sample, "Zeile 7\nzweite; Zeile äöüß 'x' \"z\"");
    let name = target
        .scalar(&format!(
            "SELECT {} FROM {} WHERE {} = 7",
            target.columns[1],
            target.target(),
            id
        ))
        .await;
    assert_eq!(name, "Müller \"Q\" Ä7");
    println!(
        "io-import kind={:?} rows={rows} seconds={seconds:.2} rows_per_s={rate:.0} statements={statements} peak_rss_mb={:.0} fingerprint={fingerprint}",
        target.kind,
        io_peak_rss_mb()
    );
    let broken = io_csv(25_000, Some(17_321));
    target
        .exec(&format!("DELETE FROM {}", target.target()))
        .await;
    let (failed, _, _) = target.run(broken.to_str().unwrap()).await;
    println!(
        "io-import-failure row={:?} column={:?}",
        failed.failed_row, failed.failed_column
    );
    assert_eq!(failed.failed_row, Some(17_321));
    assert_eq!(
        target
            .scalar(&format!("SELECT COUNT(*) FROM {}", target.target()))
            .await,
        "0"
    );
    target
        .exec(&format!("DROP TABLE {}", target.target()))
        .await;
    assert!(rate >= min_rate, "{rate:.0} rows/s < {min_rate}");
    assert!(statements <= max_statements, "{statements} statements");
    assert!(io_peak_rss_mb() < 256.0, "{:.0} MB", io_peak_rss_mb());
}

fn io_file_hash(path: &std::path::Path) -> (usize, u64) {
    use std::hash::Hasher;
    use std::io::Read;
    let mut file = std::fs::File::open(path).unwrap();
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    let mut buffer = vec![0u8; 1 << 16];
    let mut size = 0;
    loop {
        let read = file.read(&mut buffer).unwrap();
        if read == 0 {
            return (size, hasher.finish());
        }
        size += read;
        hasher.write(&buffer[..read]);
    }
}

fn io_peak_rss_mb() -> f64 {
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::zeroed();
    // SAFETY: usage points to writable rusage storage owned by this frame for the whole call
    unsafe { libc::getrusage(libc::RUSAGE_SELF, usage.as_mut_ptr()) };
    // SAFETY: rusage is plain integers, so the zeroed or getrusage-filled value is initialized
    let peak = unsafe { usage.assume_init() }.ru_maxrss as f64;
    if cfg!(target_os = "macos") {
        peak / 1_048_576.0
    } else {
        peak / 1024.0
    }
}

#[tokio::test]
#[ignore]
async fn perf_table_export_large() {
    let Some(target) = PerfTarget::from_env() else {
        return;
    };
    let rows: usize = std::env::var("L8DB_IO_ROWS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(1_000_000);
    let formats =
        std::env::var("L8DB_IO_FORMATS").unwrap_or_else(|_| "csv,xml,html,parquet".into());
    let min_rate: f64 = std::env::var("L8DB_IO_MIN_RPS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(0.0);
    let path = io_csv(rows, None);
    target
        .exec(&format!("DROP TABLE {}", target.target()))
        .await;
    target.exec(&target.ddl()).await;
    let (outcome, _, _) = target.run(path.to_str().unwrap()).await;
    assert_eq!(outcome.error, None);
    let adapter =
        create_adapter_from_string(target.kind, &target.url, None, create_pool_state()).unwrap();
    let directory = path.parent().unwrap().to_path_buf();
    for format in formats.split(',') {
        let file = directory.join(format!("export.{format}"));
        let request: super::export::TableExportRequest = serde_json::from_value(serde_json::json!({
            "jobId": format!("io-{format}"),
            "schema": target.schema,
            "table": target.table,
            "filter": null,
            "allowRawFilter": false,
            "orderBy": target.columns[0],
            "orderDesc": false,
            "path": file.to_str().unwrap(),
            "options": {"delimiter": ";", "quote": "\"", "header": true, "nullText": "", "lineEnding": "\n", "bom": false},
            "masks": [],
            "maxRows": null,
            "format": format,
        }))
        .unwrap();
        let start = std::time::Instant::now();
        let exported = adapter.export_table_csv(&request, &|_| {}).await.unwrap();
        let seconds = start.elapsed().as_secs_f64();
        assert_eq!(exported.rows, rows as i64);
        let (size, hash) = io_file_hash(&file);
        let rate = rows as f64 / seconds;
        println!(
            "io-export kind={:?} format={format} rows={rows} seconds={seconds:.2} rows_per_s={rate:.0} bytes={size} peak_rss_mb={:.0} hash={hash:x}",
            target.kind,
            io_peak_rss_mb()
        );
        let _ = std::fs::remove_file(&file);
        assert!(rate >= min_rate, "{format}: {rate:.0} rows/s < {min_rate}");
    }
    target
        .exec(&format!("DROP TABLE {}", target.target()))
        .await;
    assert!(io_peak_rss_mb() < 512.0, "{:.0} MB", io_peak_rss_mb());
}

#[tokio::test]
#[ignore]
async fn perf_data_compare_large() {
    let Ok(url) = std::env::var("L8DB_IO_PG_URL") else {
        return;
    };
    let rows: usize = std::env::var("L8DB_IO_ROWS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(800_000);
    let (config, ssl) = super::connection::parse_connection(&url, None).unwrap();
    let client = super::execution::connect_postgres(&config, &ssl)
        .await
        .unwrap();
    client
        .batch_execute(&format!(
            "DROP TABLE IF EXISTS l8db_io_left, l8db_io_right; CREATE TABLE l8db_io_left AS SELECT n AS a, 'n' || n AS b, (n % 100000)::numeric(12,2) / 7 AS c, DATE '2020-01-01' + n % 3000 AS d FROM generate_series(1, {rows}) n; CREATE TABLE l8db_io_right AS TABLE l8db_io_left; UPDATE l8db_io_right SET b = b || 'x' WHERE a % 1000 = 0; DELETE FROM l8db_io_right WHERE a % 5000 = 1; INSERT INTO l8db_io_right VALUES ({rows} + 1, 'neu', 1, DATE '2024-01-01')"
        ))
        .await
        .unwrap();
    let side = |table: &str| super::data_compare::CompareSide {
        connection_string: url.clone(),
        database: None,
        kind: None,
        source: super::snapshot::SnapshotRequest {
            schema: "public".into(),
            table: table.into(),
            filter: None,
            allow_raw_filter: false,
            order_by: None,
            order_desc: false,
            is_view: false,
            max_rows: 1_048_576,
        },
    };
    let request = super::data_compare::CompareRequest {
        left: side("l8db_io_left"),
        right: side("l8db_io_right"),
        key_columns: vec!["a".into()],
        compare_columns: vec![],
        compare_all: true,
    };
    let pool = create_pool_state();
    let start = std::time::Instant::now();
    let result = super::data_compare::compare(&request, &pool).await.unwrap();
    let seconds = start.elapsed().as_secs_f64();
    let counts = &result.counts;
    let details = std::hash::BuildHasher::hash_one(
        &std::hash::BuildHasherDefault::<std::collections::hash_map::DefaultHasher>::default(),
        serde_json::to_string(&result.rows).unwrap(),
    );
    println!(
        "io-compare rows={rows} seconds={seconds:.2} rows_per_s={:.0} peak_rss_mb={:.0} equal={} changed={} only_left={} only_right={} details={} truncated={} details_hash={details:x}",
        rows as f64 / seconds,
        io_peak_rss_mb(),
        counts.equal,
        counts.changed,
        counts.only_left,
        counts.only_right,
        result.rows.len(),
        result.details_truncated
    );
    assert_eq!(counts.only_left, rows / 5000);
    assert_eq!(counts.only_right, 1);
    assert_eq!(counts.changed + counts.equal + counts.only_left, rows);
    assert!(io_peak_rss_mb() < 1024.0, "{:.0} MB", io_peak_rss_mb());
    client
        .batch_execute("DROP TABLE l8db_io_left, l8db_io_right")
        .await
        .unwrap();
}
