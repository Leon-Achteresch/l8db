use super::diff::*;
use super::store::*;
use super::*;
use tokio_util::sync::CancellationToken;

fn column(name: &str, data_type: &str) -> SnapshotColumn {
    SnapshotColumn {
        name: name.into(),
        data_type: data_type.into(),
        generated: false,
        identity_always: false,
    }
}

fn store(
    root: &Path,
    id: char,
    columns: Vec<SnapshotColumn>,
    rows: &[Vec<Option<&str>>],
) -> String {
    let id = id.to_string().repeat(32);
    let mut body = Vec::new();
    for row in rows {
        serde_json::to_writer(&mut body, row).unwrap();
        body.push(b'\n');
    }
    std::fs::write(rows_path(root, &id), &body).unwrap();
    let meta = SnapshotMeta {
        format: FORMAT,
        id: id.clone(),
        name: "Stand".into(),
        connection_id: "c".into(),
        database: None,
        schema: "public".into(),
        table: "orders".into(),
        partitioned: false,
        key_columns: vec![columns[0].name.clone()],
        columns,
        created_at: format!("2026-01-0{}T00:00:00.000Z", id.len() % 9 + 1),
        rows: rows.len() as u64,
        bytes: body.len() as u64,
        temporary: false,
        server: "db|1".into(),
        has_triggers: false,
        cascades: false,
    };
    std::fs::write(meta_path(root, &id), serde_json::to_vec(&meta).unwrap()).unwrap();
    id
}

fn two() -> Vec<SnapshotColumn> {
    vec![column("id", "integer"), column("note", "text")]
}

#[test]
fn compares_by_key_and_keeps_exact_text() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let a = store(
        root,
        'a',
        two(),
        &[
            vec![Some("1"), Some("1.50")],
            vec![Some("10"), None],
            vec![Some("2"), Some("weg")],
            vec![Some("3"), Some("gleich")],
        ],
    );
    let b = store(
        root,
        'b',
        two(),
        &[
            vec![Some("1"), Some("1.5")],
            vec![Some("10"), Some("")],
            vec![Some("3"), Some("gleich")],
            vec![Some("4"), Some("neu")],
        ],
    );
    let diff = compare(root, &a, &b, &CancellationToken::new()).unwrap();
    assert_eq!(
        (
            diff.counts.changed,
            diff.counts.removed,
            diff.counts.added,
            diff.counts.equal
        ),
        (2, 1, 1, 1)
    );
    assert_eq!(diff.rows[0].before, vec![(1, Some("1.50".into()))]);
    assert_eq!(diff.rows[1].before, vec![(1, None)]);
    let sql = restore_script(root, &a, &b).unwrap().sql;
    assert!(sql.contains("SET \"note\" = NULL"));
    assert!(
        sql.contains("INSERT INTO \"public\".\"orders\" (\"id\", \"note\") VALUES ('2', 'weg');")
    );
    assert!(sql.contains("DELETE FROM ONLY \"public\".\"orders\"\n   WHERE \"id\" = '4'"));
    assert!(sql.find("DELETE").unwrap() < sql.find("UPDATE").unwrap());
    assert!(sql.find("UPDATE").unwrap() < sql.find("INSERT").unwrap());
}

#[test]
fn incomplete_snapshots_are_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let rows = [vec![Some("1"), Some("a")], vec![Some("2"), Some("b")]];
    let a = store(root, 'a', two(), &rows);
    let b = store(root, 'b', two(), &rows);
    let body = std::fs::read(rows_path(root, &b)).unwrap();
    std::fs::write(rows_path(root, &b), &body[..body.len() / 2]).unwrap();
    let error = compare(root, &a, &b, &CancellationToken::new()).unwrap_err();
    assert!(error.contains("unvollständig"), "{error}");
    assert_eq!(load_all(root).unwrap().len(), 1);
    let mut joined = body.clone();
    joined[body.len() / 2 - 1] = b' ';
    std::fs::write(rows_path(root, &b), &joined).unwrap();
    let error = compare(root, &a, &b, &CancellationToken::new()).unwrap_err();
    assert!(error.contains("beschädigt"), "{error}");
}

#[test]
fn cleanup_removes_leftovers_and_keeps_saved_snapshots() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let kept = store(root, 'a', two(), &[vec![Some("1"), None]]);
    let temporary = store(root, 'b', two(), &[vec![Some("1"), None]]);
    let mut meta = load(root, &temporary).unwrap();
    meta.temporary = true;
    std::fs::write(
        meta_path(root, &temporary),
        serde_json::to_vec(&meta).unwrap(),
    )
    .unwrap();
    std::fs::write(rows_path(root, &"c".repeat(32)), "x").unwrap();
    std::fs::write(root.join("d.part"), "x").unwrap();
    std::fs::write(meta_path(root, &"e".repeat(32)), "{\"format\":99}").unwrap();
    clean(root).unwrap();
    let mut left: Vec<String> = files(root)
        .unwrap()
        .iter()
        .map(|path| path.file_name().unwrap().to_string_lossy().into_owned())
        .collect();
    left.sort();
    assert_eq!(
        left,
        [
            format!("{kept}.json"),
            format!("{kept}.rows"),
            format!("{}.json", "e".repeat(32))
        ]
    );
    assert!(delete(root, "../../etc/passwd").is_err());
    clear(root, Some("other")).unwrap();
    assert_eq!(load_all(root).unwrap().len(), 1);
    std::fs::write(rows_path(root, &kept), "abgeschnitten").unwrap();
    clear(root, Some("c")).unwrap();
    assert!(!rows_path(root, &kept).exists() && !meta_path(root, &kept).exists());
    assert!(load_all(root).unwrap().is_empty());
    clear(root, None).unwrap();
    assert_eq!(usage(root).unwrap().bytes, 0);
}

#[test]
fn scripts_escape_values_and_names() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let columns = || vec![column("id", "text"), column("we\"ird", "text")];
    let evil = "'; DROP TABLE x; -- \\ $l8db_restore$\nzwei";
    let a = store(root, 'a', columns(), &[vec![Some("k'1"), Some(evil)]]);
    let b = store(root, 'b', columns(), &[]);
    let sql = restore_script(root, &a, &b).unwrap().sql;
    assert!(sql.contains("\"we\"\"ird\""));
    assert!(sql.contains("'k''1', E'''; DROP TABLE x; -- \\\\ $l8db_restore$\nzwei'"));
    assert!(sql.contains("DO $l8db_restore_2$"));
}

#[test]
fn long_cells_show_the_first_difference() {
    let left = format!("{}alt", "x".repeat(5000));
    let right = format!("{}neu", "x".repeat(5000));
    let from = difference(Some(&left), Some(&right));
    assert_ne!(clip(&left, from), clip(&right, from));
    assert!(clip(&left, from).contains("(5003 Zeichen)"));
}

#[test]
fn large_comparison_is_bounded_and_cancellable() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let ids: Vec<String> = (0..200_000).map(|n| format!("{n:07}")).collect();
    let old: Vec<_> = ids
        .iter()
        .map(|id| vec![Some(id.as_str()), Some("alt")])
        .collect();
    let new: Vec<_> = ids
        .iter()
        .map(|id| vec![Some(id.as_str()), Some("neu")])
        .collect();
    let a = store(root, 'a', two(), &old);
    let b = store(root, 'b', two(), &new);
    let mut times: Vec<_> = (0..5)
        .map(|_| {
            let start = std::time::Instant::now();
            let diff = compare(root, &a, &b, &CancellationToken::new()).unwrap();
            assert_eq!(diff.counts.changed, 200_000);
            assert_eq!(diff.rows.len(), DETAIL_ROWS);
            assert!(diff.truncated);
            start.elapsed()
        })
        .collect();
    times.sort();
    println!(
        "200000 Zeilen je Seite: median {:?}, max {:?}",
        times[2], times[4]
    );
    assert!(times[2] < std::time::Duration::from_secs(5));
    assert!(restore_script(root, &a, &b).unwrap_err().contains("5 MB"));
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert_eq!(compare(root, &a, &b, &cancel).unwrap_err(), CANCELLED);
}

#[test]
fn unchanged_rows_cost_no_allocations() {
    use crate::db::row_path_perf_tests::thread_allocations;
    const ROWS: usize = 100_000;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let columns = || {
        (0..10)
            .map(|index| column(&format!("c{index}"), "text"))
            .collect::<Vec<_>>()
    };
    let ids: Vec<String> = (0..ROWS).map(|n| format!("{n:07}")).collect();
    let table = |changed: usize| {
        ids.iter()
            .enumerate()
            .map(|(n, id)| {
                let mut row = vec![Some("lorem ipsum dolor sit amet"); 10];
                row[0] = Some(id.as_str());
                row[3] = None;
                row[7] = Some(if n % changed == 0 { "neu" } else { "alt" });
                row
            })
            .collect::<Vec<_>>()
    };
    let a = store(root, 'a', columns(), &table(usize::MAX));
    for (id, changed) in [('b', 100), ('c', 1)] {
        let b = store(root, id, columns(), &table(changed));
        let mut allocations = u64::MAX;
        let mut times: Vec<_> = (0..5)
            .map(|_| {
                let before = thread_allocations();
                let start = std::time::Instant::now();
                let diff = compare(root, &a, &b, &CancellationToken::new()).unwrap();
                let elapsed = start.elapsed();
                allocations = allocations.min(thread_allocations() - before);
                assert_eq!(diff.counts.changed as usize, ROWS.div_ceil(changed) - 1);
                assert_eq!(
                    diff.counts.equal as usize,
                    ROWS - ROWS.div_ceil(changed) + 1
                );
                elapsed
            })
            .collect();
        times.sort();
        println!(
            "Schnappschuss-Vergleich {ROWS} x 10, 1/{changed} geändert: median {:?}, p95 {:?}, {allocations} Allokationen",
            times[2], times[4]
        );
        assert!(allocations < 60_000, "{allocations}");
    }
}

#[test]
fn rows_are_serialized_into_one_reused_buffer() {
    use crate::db::row_path_perf_tests::thread_allocations;
    let cells = [Some("1"), None, Some(""), Some("a\"b\\ä\n\u{1}🐘")];
    let mut buffer = Vec::with_capacity(WRITE_BUFFER + 1024);
    let before = thread_allocations();
    for _ in 0..50_000 {
        if buffer.len() >= WRITE_BUFFER {
            buffer.clear();
        }
        append_row(&mut buffer, cells.len(), |index| Ok(cells[index])).unwrap();
    }
    assert_eq!(thread_allocations() - before, 0);
    buffer.clear();
    append_row(&mut buffer, cells.len(), |index| Ok(cells[index])).unwrap();
    let mut expected = serde_json::to_vec(&cells).unwrap();
    expected.push(b'\n');
    assert_eq!(buffer, expected);
    let error = append_row(&mut buffer, 1, |_| Err("kaputt".into())).unwrap_err();
    assert_eq!(error, "kaputt");
}

#[test]
fn damage_is_found_even_when_both_files_carry_it() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let good: &[u8] = b"[\"1\",\"a\"]\n[\"2\",\"b\"]\n";
    let rows = [vec![Some("1"), Some("a")], vec![Some("2"), Some("b")]];
    let a = store(root, 'a', two(), &rows);
    let b = store(root, 'b', two(), &rows);
    let write = |body: &[u8]| {
        for id in [&a, &b] {
            let mut meta: serde_json::Value =
                serde_json::from_slice(&std::fs::read(meta_path(root, id)).unwrap()).unwrap();
            meta["bytes"] = body.len().into();
            std::fs::write(meta_path(root, id), meta.to_string()).unwrap();
            std::fs::write(rows_path(root, id), body).unwrap();
        }
        compare(root, &a, &b, &CancellationToken::new())
    };
    assert_eq!(write(good).unwrap().counts.equal, 2);
    for bad in [
        &b"[\"1\",\"a\"]\n[\"2\"]\n"[..],
        b"[\"1\",\"a\"]\n[\"2\",\"b\",null]\n",
        b"[\"1\",\"a\"]\n[\"2\",3]\n",
        b"[\"1\",\"a\"]\n[\"2\",\"\xff\"]\n",
        b"[\"1\",\"a\"]\n[\"2\",\"b\"] x\n",
        b"[\"1\",\"a\"]\n[\"2\",\"b\"\n",
        b"[\"1\",\"a\"]\n\n",
        b"[\"1\",\"a\"]\n",
        b"[\"1\",\"a\"]\n[\"2\",\"b\"]\n[\"3\",\"c\"]\n",
    ] {
        let error = write(bad).unwrap_err();
        assert!(
            error.contains("beschädigt"),
            "{error}: {}",
            String::from_utf8_lossy(bad)
        );
    }
}

#[test]
fn startup_cleanup_reads_each_meta_file_once() {
    use crate::db::row_path_perf_tests::thread_allocations;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let columns: Vec<SnapshotColumn> = (0..50)
        .map(|index| column(&format!("column_{index}"), "character varying(120)"))
        .collect();
    let seed = store(root, 'a', columns, &[]);
    let meta = load(root, &seed).unwrap();
    for n in 0..500 {
        let meta = SnapshotMeta {
            id: format!("{n:032x}"),
            ..meta.clone()
        };
        std::fs::write(rows_path(root, &meta.id), "").unwrap();
        std::fs::write(
            meta_path(root, &meta.id),
            serde_json::to_vec(&meta).unwrap(),
        )
        .unwrap();
    }
    let scope = scope_of(&meta);
    let measure = |name: &str, run: &dyn Fn()| {
        let mut allocations = u64::MAX;
        let mut times: Vec<_> = (0..5)
            .map(|_| {
                let before = thread_allocations();
                let start = std::time::Instant::now();
                run();
                allocations = allocations.min(thread_allocations() - before);
                start.elapsed()
            })
            .collect();
        times.sort();
        println!(
            "{name} 501 Schnappschüsse: median {:?}, p95 {:?}, {allocations} Allokationen",
            times[2], times[4]
        );
        allocations
    };
    measure("list", &|| {
        assert_eq!(list(root, &scope).unwrap().len(), 501);
    });
    measure("usage", &|| {
        assert_eq!(usage(root).unwrap().count, 501);
    });
    let allocations = measure("clean", &|| clean(root).unwrap());
    assert_eq!(load_all(root).unwrap().len(), 501);
    assert!(allocations < 20_000, "{allocations}");
}

const LAB: &str = r#"
DROP SCHEMA IF EXISTS "zeit reise" CASCADE;
CREATE SCHEMA "zeit reise";
SET search_path = "zeit reise";
CREATE TYPE mood AS ENUM ('gut', 'schl''echt');
CREATE TYPE pair AS (a int, b text);
CREATE DOMAIN short AS varchar(20);
CREATE TABLE "Alle ""Typen""" (
  id bigint GENERATED ALWAYS AS IDENTITY,
  region text NOT NULL,
  n numeric, f float8, r real, b boolean, c char(6), v varchar(50), t text,
  d date, ts timestamp, tz timestamptz, tm time, ttz timetz, iv interval,
  j json, jb jsonb, raw bytea, u uuid, ip inet, arr int[], txt text[], m mood, p pair, rng int4range,
  cash money, x xml, dom short, rel regclass, bits varbit, pt point,
  twice numeric GENERATED ALWAYS AS (n * 2) STORED,
  PRIMARY KEY (region, id)
);
INSERT INTO "Alle ""Typen""" (region, n, f, r, b, c, v, t, d, ts, tz, tm, ttz, iv, j, jb, raw, u, ip, arr, txt, m, p, rng, cash, x, dom, rel, bits, pt)
SELECT CASE WHEN g % 2 = 0 THEN 'Süd''e' ELSE 'nord\ost' END,
  12345678901234567890.123456789012345678900 + g, 0.1::float8 + 0.2::float8, 1.1::real / 3, g % 2 = 0, 'ab', 'x' || g, E'Zeile 1\nZeile ''2'' \\ $l8db_restore$ 🐘',
  '0044-03-15 BC', 'infinity', '2026-03-29 02:30:00.123456+01', '24:00', '12:00:00.5+05:30', '-1 year -2 days +03:04:05.6',
  '{"b":1,  "a":1.10, "b":2}', '{"z":1.10,"a":[1,null,"x"]}', '\x00ff275c', gen_random_uuid(), '192.0.2.10/24', '[0:2]={1,NULL,3}', ARRAY['a,b', 'NULL', NULL, '"q"', ''],
  'schl''echt', ROW(NULL, 'x,"y')::pair, '[1,5)', 1234.56, '<a>&amp;</a>', 'dom', 'pg_class'::regclass, B'10110', '(1.5,-0)'
FROM generate_series(1, 40) g;
INSERT INTO "Alle ""Typen""" (region, p, t) VALUES ('leer', ROW(NULL, NULL)::pair, '');
INSERT INTO "Alle ""Typen""" (region, n, f, r, d) VALUES ('leer', 'NaN', '-0', '-Infinity', '-infinity');
CREATE TABLE no_key (id int);
CREATE TABLE secured (id int PRIMARY KEY);
CREATE TABLE parted (id int, day date, note text, PRIMARY KEY (id, day)) PARTITION BY RANGE (day);
CREATE TABLE parted_1 PARTITION OF parted DEFAULT;
INSERT INTO parted SELECT g, '2026-01-01', 'a' FROM generate_series(1, 5) g;
"#;

struct Lab {
    url: String,
    client: tokio_postgres::Client,
    dir: tempfile::TempDir,
}

impl Lab {
    async fn new() -> Self {
        let url = std::env::var("L8DB_E2E_PG_URL").expect("PostgreSQL lab required");
        let (config, ssl) = crate::db::connection::parse_connection(&url, None).unwrap();
        let client = execution::connect_postgres(&config, &ssl).await.unwrap();
        Self {
            url,
            client,
            dir: tempfile::tempdir().unwrap(),
        }
    }

    async fn run(&self, sql: &str) {
        self.client.batch_execute(sql).await.unwrap();
    }

    async fn take(&self, schema: &str, table: &str, rows: u64) -> Result<SnapshotMeta, String> {
        let request = CaptureRequest {
            scope: SnapshotScope {
                connection_id: "lab".into(),
                database: None,
                schema: schema.into(),
                table: table.into(),
            },
            name: "Stand".into(),
            temporary: false,
            server: "lab".into(),
        };
        capture(
            self.dir.path(),
            &self.url,
            request,
            Limits {
                rows,
                bytes: MAX_BYTES,
            },
        )
        .await
    }
}

#[tokio::test]
#[ignore]
async fn live_restore_is_exact_for_every_type() {
    let lab = Lab::new().await;
    let root = lab.dir.path();
    lab.run(LAB).await;
    let (schema, table) = ("zeit reise", "Alle \"Typen\"");
    let before = lab.take(schema, table, 1000).await.unwrap();
    assert_eq!(before.rows, 42);
    assert_eq!(before.key_columns, ["region", "id"]);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(root), 0o700);
        assert_eq!(mode(&rows_path(root, &before.id)), 0o600);
        assert_eq!(mode(&meta_path(root, &before.id)), 0o600);
    }
    lab.run(r#"
        SET TimeZone = 'Asia/Tokyo'; SET DateStyle = 'German'; SET IntervalStyle = 'sql_standard'; SET bytea_output = 'escape'; SET extra_float_digits = -3; SET array_nulls = off;
        UPDATE "zeit reise"."Alle ""Typen""" SET n = n + 0.000000000000000000001, f = 0.3, r = 7, b = NOT b, c = 'zz', v = NULL, t = 'neu \ ''x''', d = '2026-01-01', ts = now(), tz = tz + interval '1 microsecond',
          tm = '01:00', ttz = '01:00+01', iv = '1 mon -1 day', j = '{"b":2}', jb = '{"z":1.1}', raw = '\x5c27', u = gen_random_uuid(), ip = '::1', arr = '{}', txt = NULL, m = 'gut', p = NULL, rng = 'empty', cash = -1, x = '<b/>', dom = '', rel = 'pg_type', bits = B'', pt = '(0,0)'
        WHERE id <= 20;
        UPDATE "zeit reise"."Alle ""Typen""" SET p = NULL, t = NULL WHERE region = 'leer';
        DELETE FROM "zeit reise"."Alle ""Typen""" WHERE id BETWEEN 21 AND 30;
        INSERT INTO "zeit reise"."Alle ""Typen""" (region, t, j, cash, tz, rel) SELECT 'neu', 'n' || g, '{"a" : 1}', g, now(), 'pg_proc'::regclass FROM generate_series(1, 7) g;
    "#).await;
    let after = lab.take(schema, table, 1000).await.unwrap();
    let diff = compare(root, &before.id, &after.id, &CancellationToken::new()).unwrap();
    assert_eq!(
        (diff.counts.changed, diff.counts.removed, diff.counts.added),
        (21, 10, 7)
    );
    let script = restore_script(root, &before.id, &after.id).unwrap();
    lab.run(&script.sql).await;
    let restored = lab.take(schema, table, 1000).await.unwrap();
    let diff = compare(root, &before.id, &restored.id, &CancellationToken::new()).unwrap();
    assert_eq!(diff.counts.equal, 42, "{:?}", diff.rows);
    assert!(diff.rows.is_empty(), "{:?}", diff.rows);
    let zone: String = lab
        .client
        .query_one("SELECT current_setting('TimeZone')", &[])
        .await
        .unwrap()
        .get(0);
    assert_eq!(zone, "Asia/Tokyo");
    let again = lab.client.batch_execute(&script.sql).await.unwrap_err();
    assert!(map_pg_err(again).contains("seit dem Vergleich geändert"));
    lab.run("DROP SCHEMA \"zeit reise\" CASCADE").await;
}

#[tokio::test]
#[ignore]
async fn live_rejects_what_would_be_incomplete() {
    let lab = Lab::new().await;
    let root = lab.dir.path();
    let schema = "zeit_grenzen";
    lab.run(&LAB.replace("\"zeit reise\"", schema)).await;
    let error = lab.take(schema, "no_key", 10).await.unwrap_err();
    assert!(error.contains("Primärschlüssel"), "{error}");
    let error = lab.take(schema, "parted", 4).await.unwrap_err();
    assert!(error.contains("mehr als 4 Zeilen"), "{error}");
    assert!(files(root).unwrap().is_empty());
    let before = lab.take(schema, "parted", 5).await.unwrap();
    assert!(before.partitioned && before.rows == 5);
    lab.run("UPDATE zeit_grenzen.parted SET note = 'b' WHERE id = 1; DELETE FROM zeit_grenzen.parted WHERE id = 2; ALTER TABLE zeit_grenzen.parted ADD extra int").await;
    let after = lab.take(schema, "parted", 5).await.unwrap();
    let script = restore_script(root, &before.id, &after.id).unwrap();
    assert_eq!(script.notes, ["Spalte extra gibt es nur im neueren Stand."]);
    lab.run("UPDATE zeit_grenzen.parted SET note = 'c' WHERE id = 1")
        .await;
    let conflict = lab.client.batch_execute(&script.sql).await.unwrap_err();
    assert!(map_pg_err(conflict).contains("id=1"));
    let count: i64 = lab
        .client
        .query_one("SELECT count(*) FROM zeit_grenzen.parted", &[])
        .await
        .unwrap()
        .get(0);
    assert_eq!(count, 4);
    lab.run("UPDATE zeit_grenzen.parted SET note = 'b' WHERE id = 1")
        .await;
    lab.run(&script.sql).await;
    let restored = lab.take(schema, "parted", 5).await.unwrap();
    assert_eq!(
        compare(root, &before.id, &restored.id, &CancellationToken::new())
            .unwrap()
            .counts
            .equal,
        5
    );

    lab.run("DROP ROLE IF EXISTS zeit_leser; CREATE ROLE zeit_leser LOGIN PASSWORD 'x'; GRANT USAGE ON SCHEMA zeit_grenzen TO zeit_leser; GRANT SELECT ON zeit_grenzen.secured TO zeit_leser; ALTER TABLE zeit_grenzen.secured ENABLE ROW LEVEL SECURITY").await;
    let (config, _) = crate::db::connection::parse_connection(&lab.url, None).unwrap();
    let port = config.get_ports()[0];
    let reader = Lab {
        url: format!(
            "postgresql://zeit_leser:x@127.0.0.1:{port}/{}",
            config.get_dbname().unwrap()
        ),
        client: Lab::new().await.client,
        dir: tempfile::tempdir().unwrap(),
    };
    let error = reader.take(schema, "secured", 10).await.unwrap_err();
    assert!(error.contains("Row-Level Security"), "{error}");
    assert!(files(reader.dir.path()).unwrap().is_empty());
    lab.run("DROP SCHEMA zeit_grenzen CASCADE; DROP ROLE zeit_leser")
        .await;
}

#[test]
fn different_servers_are_never_compared() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let a = store(root, 'a', two(), &[vec![Some("1"), None]]);
    let b = store(root, 'b', two(), &[]);
    let mut meta = load(root, &b).unwrap();
    meta.server = "prod|2".into();
    std::fs::write(meta_path(root, &b), serde_json::to_vec(&meta).unwrap()).unwrap();
    assert!(restore_script(root, &a, &b)
        .unwrap_err()
        .contains("verschiedenen Servern"));
}

#[tokio::test]
#[ignore]
async fn live_side_effects_and_concurrent_rewrites() {
    let lab = Lab::new().await;
    let root = lab.dir.path();
    lab.run("DROP TABLE IF EXISTS zeit_kind, zeit_umbau, zeit_erbe CASCADE; CREATE TABLE zeit_umbau (id int PRIMARY KEY, found int, note varchar(9)); INSERT INTO zeit_umbau SELECT g, g, 'a' FROM generate_series(1, 1000) g; CREATE TABLE zeit_kind (id int REFERENCES zeit_umbau ON DELETE CASCADE)").await;
    let other = Lab::new().await;
    other
        .run("BEGIN; ALTER TABLE zeit_umbau ALTER COLUMN note TYPE int USING 7")
        .await;
    let release = async {
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
        other.run("COMMIT").await;
    };
    let (before, ()) = tokio::join!(lab.take("public", "zeit_umbau", 5000), release);
    let before = before.unwrap();
    assert_eq!(before.rows, 1000);
    lab.run(
        "UPDATE zeit_umbau SET found = 0 WHERE id = 1; INSERT INTO zeit_umbau VALUES (2000, 5, 5)",
    )
    .await;
    let after = lab.take("public", "zeit_umbau", 5000).await.unwrap();
    let script = restore_script(root, &before.id, &after.id).unwrap();
    assert!(script.notes.iter().any(|note| note.contains("CASCADE")));
    lab.run("SET TimeZone = 'Asia/Tokyo'").await;
    lab.run("BEGIN").await;
    lab.run(&script.sql).await;
    let zone: String = lab
        .client
        .query_one("SELECT current_setting('TimeZone')", &[])
        .await
        .unwrap()
        .get(0);
    assert_eq!(zone, "Asia/Tokyo");
    lab.run("COMMIT").await;
    let restored = lab.take("public", "zeit_umbau", 5000).await.unwrap();
    let diff = compare(root, &before.id, &restored.id, &CancellationToken::new()).unwrap();
    assert_eq!(
        (diff.counts.equal, diff.rows.len(), diff.notes.len()),
        (1000, 0, 0)
    );
    lab.run("CREATE TABLE zeit_erbe () INHERITS (zeit_umbau)")
        .await;
    let error = lab.take("public", "zeit_umbau", 5000).await.unwrap_err();
    assert!(error.contains("erben"), "{error}");
    lab.run("DROP TABLE zeit_kind, zeit_erbe, zeit_umbau").await;
}

#[tokio::test]
#[ignore]
async fn live_large_capture_is_cancellable_and_bounded() {
    let lab = Lab::new().await;
    lab.run("DROP TABLE IF EXISTS zeit_gross; CREATE TABLE zeit_gross AS SELECT g AS id, repeat('x', 80) AS note, now() AS at FROM generate_series(1, 300000) g; ALTER TABLE zeit_gross ADD PRIMARY KEY (id)").await;
    let start = std::time::Instant::now();
    let meta = lab.take("public", "zeit_gross", MAX_ROWS).await.unwrap();
    println!(
        "300000 Zeilen, {} MB in {:?}",
        meta.bytes / 1_048_576,
        start.elapsed()
    );
    assert_eq!(meta.rows, 300_000);
    delete(lab.dir.path(), &meta.id).unwrap();
    let result = execution::with_progress(
        |_| {
            execution::cancel("zeit-abbruch").unwrap();
        },
        execution::run(
            Some(execution::ExecutionOptions {
                job_id: Some("zeit-abbruch".into()),
                no_time_limit: true,
                ..Default::default()
            }),
            true,
            lab.take("public", "zeit_gross", MAX_ROWS),
        ),
    )
    .await;
    assert_eq!(result.unwrap_err(), "Schnappschuss abgebrochen.");
    assert!(files(lab.dir.path()).unwrap().is_empty());
    lab.run("DROP TABLE zeit_gross").await;
}

async fn bridge_command(
    root: &Path,
    url: &str,
    command: &str,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    fn read<T: serde::de::DeserializeOwned>(value: &serde_json::Value) -> T {
        serde_json::from_value(value.clone()).unwrap()
    }
    let json = |value| serde_json::to_value::<serde_json::Value>(value).unwrap();
    let text = |key: &str| args[key].as_str().unwrap_or_default().to_string();
    match command {
        "table_snapshot_list" => Ok(json(serde_json::json!(SnapshotList {
            snapshots: list(root, &read(&args["scope"]))?,
            max_rows: MAX_ROWS,
            max_bytes: MAX_BYTES,
        }))),
        "table_snapshot_create" => {
            let limits = Limits {
                rows: MAX_ROWS,
                bytes: MAX_BYTES,
            };
            let options: Option<execution::ExecutionOptions> = read(&args["options"]);
            execution::run(
                options,
                true,
                capture(root, url, read(&args["request"]), limits),
            )
            .await
            .map(|meta| serde_json::json!(meta))
        }
        "table_snapshot_compare" => compare(
            root,
            &text("older"),
            &text("newer"),
            &CancellationToken::new(),
        )
        .map(|diff| serde_json::json!(diff)),
        "table_snapshot_restore_sql" => restore_script(root, &text("older"), &text("newer"))
            .map(|script| serde_json::json!(script)),
        "table_snapshot_delete" => delete(root, &text("id")).map(|_| serde_json::Value::Null),
        "cancel_execution" => execution::cancel(&text("jobId")).map(|done| done.into()),
        _ => Err(format!("unbekannt: {command}")),
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn live_browser_bridge() {
    use tokio::io::AsyncReadExt;
    let url = std::env::var("L8DB_E2E_PG_URL").expect("PostgreSQL lab required");
    let port = std::env::var("L8DB_HISTORY_BRIDGE_PORT").expect("bridge port required");
    let dir = tempfile::tempdir().unwrap();
    let listener = tokio::net::TcpListener::bind(format!("127.0.0.1:{port}"))
        .await
        .unwrap();
    loop {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut request = Vec::new();
        let body = loop {
            let mut chunk = [0u8; 8192];
            let read = socket.read(&mut chunk).await.unwrap();
            request.extend_from_slice(&chunk[..read]);
            if let Some(end) = request.windows(4).position(|part| part == b"\r\n\r\n") {
                let head = String::from_utf8_lossy(&request[..end]).to_lowercase();
                let length: usize = head
                    .lines()
                    .find_map(|line| line.strip_prefix("content-length: ")?.trim().parse().ok())
                    .unwrap_or(0);
                if request.len() >= end + 4 + length {
                    break request[end + 4..].to_vec();
                }
            }
            if read == 0 {
                break Vec::new();
            }
        };
        let Ok(call) = serde_json::from_slice::<serde_json::Value>(&body) else {
            return;
        };
        let (root, url) = (dir.path().to_path_buf(), url.clone());
        tokio::spawn(async move {
            let command = call["command"].as_str().unwrap_or_default();
            let answer = match bridge_command(&root, &url, command, &call["args"]).await {
                Ok(value) => serde_json::json!({ "value": value }),
                Err(error) => serde_json::json!({ "error": error }),
            }
            .to_string();
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                answer.len()
            );
            socket
                .write_all(format!("{head}{answer}").as_bytes())
                .await
                .unwrap();
        });
    }
}
