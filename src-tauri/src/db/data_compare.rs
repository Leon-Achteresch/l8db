use super::json_stream::json_len;
use super::pool::PoolState;
use super::provider::DatabaseKind;
use super::{create_adapter_from_string, execution, snapshot, TableData};
use serde::de::{DeserializeSeed, IgnoredAny, MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareSide {
    pub connection_string: String,
    pub database: Option<String>,
    #[serde(default)]
    pub kind: Option<DatabaseKind>,
    pub source: snapshot::SnapshotRequest,
}

type Keyed = (Result<String, String>, Box<str>);

struct Side {
    columns: Vec<String>,
    rows: Vec<Keyed>,
}

fn row_key(value: &Value, keys: &[String]) -> Result<Result<String, String>, String> {
    let mut parts = Vec::new();
    for key in keys {
        if value[key].is_null() {
            return Ok(Err(key.clone()));
        }
        parts.push(canonical(&value[key]));
    }
    serde_json::to_string(&parts)
        .map(Ok)
        .map_err(|error| error.to_string())
}

fn keyed(value: Value, keys: &[String]) -> Result<Keyed, String> {
    let text = serde_json::to_string(&value).map_err(|error| error.to_string())?;
    Ok((row_key(&value, keys)?, text.into_boxed_str()))
}

struct KeyName<'a>(&'a [String]);

impl<'de, 'a> DeserializeSeed<'de> for KeyName<'a> {
    type Value = Option<&'a String>;

    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<Self::Value, D::Error> {
        deserializer.deserialize_str(self)
    }
}

impl<'a> Visitor<'_> for KeyName<'a> {
    type Value = Option<&'a String>;

    fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
        formatter.write_str("Spaltenname")
    }

    fn visit_str<E>(self, name: &str) -> Result<Self::Value, E> {
        Ok(self.0.iter().find(|key| *key == name))
    }
}

struct KeyColumns<'a>(&'a [String]);

impl<'de> Visitor<'de> for KeyColumns<'_> {
    type Value = Value;

    fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
        formatter.write_str("Zeile")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut row: A) -> Result<Value, A::Error> {
        let mut found = serde_json::Map::new();
        while let Some(name) = row.next_key_seed(KeyName(self.0))? {
            if let Some(name) = name {
                found.insert(name.clone(), row.next_value()?);
            } else {
                row.next_value::<IgnoredAny>()?;
            }
        }
        Ok(Value::Object(found))
    }
}

fn keyed_text(text: String, keys: &[String]) -> Result<Keyed, String> {
    let row = serde_json::Deserializer::from_str(&text)
        .deserialize_map(KeyColumns(keys))
        .map_err(|error| error.to_string())?;
    Ok((row_key(&row, keys)?, text.into_boxed_str()))
}

fn compact_len(json: &str) -> usize {
    let (mut quoted, mut escaped, mut blanks) = (false, false, 0);
    for byte in json.bytes() {
        match byte {
            _ if escaped => escaped = false,
            b'\\' => escaped = true,
            b'"' => quoted = !quoted,
            b' ' if !quoted => blanks += 1,
            _ => {}
        }
    }
    json.len() - blanks
}

async fn read_postgres(side: &CompareSide, keys: &[String], raw: bool) -> Result<Side, String> {
    let request = &side.source;
    let (config, ssl) =
        super::connection::parse_connection(&side.connection_string, side.database.as_deref())?;
    let client = execution::connect_postgres(&config, &ssl).await?;
    let result = execution::postgres(&client, &ssl, None, async {
        client.batch_execute("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY").await.map_err(super::map_pg_err)?;
        let columns = client.query("SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position", &[&request.schema, &request.table]).await.map_err(super::map_pg_err)?.iter().map(|row| row.get::<_, String>(0)).collect::<Vec<_>>();
        if columns.is_empty() { return Err("Keine Exportspalten gefunden.".into()); }
        let where_sql = super::where_clause_in(request.filter.as_deref(), request.allow_raw_filter, false)?;
        let mut order = Vec::new();
        if let Some(column) = &request.order_by {
            if !columns.contains(column) { return Err("Unbekannte Sortierspalte.".into()); }
            order.push(format!("{} {}", super::quote_ident(column), if request.order_desc { "DESC" } else { "ASC" }));
        }
        if !request.is_view { order.push("t.ctid".into()); }
        let sql = format!("DECLARE l8db_snapshot NO SCROLL CURSOR FOR SELECT to_jsonb(t) FROM {}.{} t{}{}", super::quote_ident(&request.schema), super::quote_ident(&request.table), where_sql, if order.is_empty() { String::new() } else { format!(" ORDER BY {}", order.join(", ")) });
        client.query(&sql, &[]).await.map_err(super::map_pg_err)?;
        let mut rows = Vec::new();
        let mut bytes = 0;
        loop {
            let page = client.query("FETCH FORWARD 1000 FROM l8db_snapshot", &[]).await.map_err(super::map_pg_err)?;
            if page.is_empty() { break; }
            for row in page {
                let row = if raw {
                    keyed_text(row.get::<_, super::exact_number::ExactJsonRaw>(0).0, keys)?
                } else {
                    keyed(row.get::<_, super::exact_number::ExactJson>(0).0, keys)?
                };
                bytes += if raw { compact_len(&row.1) } else { row.1.len() };
                if bytes > 64 * 1024 * 1024 { return Err("Der Lesevorgang überschreitet 64 MiB Rohdaten je Seite. Filter einschränken oder CSV verwenden.".into()); }
                if rows.len() >= request.max_rows.min(1_048_576) { return Err("Die Daten überschreiten das gewählte Zeilenlimit.".into()); }
                rows.push(row);
            }
            execution::progress(rows.len() as u64);
        }
        Ok(Side { columns, rows })
    }).await;
    let cleanup = client
        .batch_execute("ROLLBACK")
        .await
        .map_err(super::map_pg_err);
    cleanup?;
    result
}

async fn read(
    side: &CompareSide,
    pool_state: &PoolState,
    keys: &[String],
    raw: bool,
) -> Result<Side, String> {
    match side.kind {
        None | Some(DatabaseKind::Postgres) => read_postgres(side, keys, raw).await,
        Some(kind) => {
            let data: TableData = create_adapter_from_string(
                kind,
                &side.connection_string,
                side.database.as_deref(),
                pool_state.clone(),
            )?
            .snapshot_rows(&side.source)
            .await?;
            Ok(Side {
                columns: data.columns,
                rows: data
                    .rows
                    .into_iter()
                    .map(|row| keyed(row, keys))
                    .collect::<Result<_, _>>()?,
            })
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareRequest {
    pub left: CompareSide,
    pub right: CompareSide,
    pub key_columns: Vec<String>,
    pub compare_columns: Vec<String>,
    #[serde(default)]
    pub compare_all: bool,
}

#[derive(Default, Serialize)]
pub struct Counts {
    pub only_left: usize,
    pub only_right: usize,
    pub changed: usize,
    pub equal: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareResult {
    pub rows: Vec<Value>,
    pub counts: Counts,
    pub details_truncated: bool,
}

fn decimal(text: &str) -> Option<String> {
    let (negative, body) = match text.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, text),
    };
    let (whole, fraction) = body.split_once('.').unwrap_or((body, ""));
    let digits = |part: &str| part.bytes().all(|b| b.is_ascii_digit());
    if whole.is_empty()
        || !digits(whole)
        || !digits(fraction)
        || (body.contains('.') && fraction.is_empty())
    {
        return None;
    }
    let fraction = fraction.trim_end_matches('0');
    let number = if fraction.is_empty() {
        whole.to_string()
    } else {
        format!("{whole}.{fraction}")
    };
    if number.bytes().all(|b| b == b'0' || b == b'.') {
        return Some("0".into());
    }
    Some(if negative {
        format!("-{number}")
    } else {
        number
    })
}

fn canonical(value: &Value) -> String {
    match value {
        Value::Null => "\0null".into(),
        Value::Bool(value) => format!("s:{}", u8::from(*value)),
        Value::String(value) => format!("s:{}", decimal(value).unwrap_or_else(|| value.clone())),
        Value::Number(value) => {
            let text = value.to_string();
            format!("s:{}", decimal(&text).unwrap_or(text))
        }
        Value::Array(values) => format!(
            "a:{}",
            serde_json::to_string(&values.iter().map(canonical).collect::<Vec<_>>())
                .unwrap_or_default()
        ),
        Value::Object(values) => {
            let mut entries = values
                .iter()
                .map(|(key, value)| (key, canonical(value)))
                .collect::<Vec<_>>();
            entries.sort_by(|left, right| left.0.cmp(right.0));
            format!("o:{}", serde_json::to_string(&entries).unwrap_or_default())
        }
    }
}

fn index(
    rows: Vec<Keyed>,
    keys: &[String],
    side: &str,
) -> Result<BTreeMap<String, Box<str>>, String> {
    let mut result = BTreeMap::new();
    for (key, text) in rows {
        let key = key.map_err(|column| {
            format!("Seite {side}: Schlüsselspalte {column} enthält NULL oder fehlt.")
        })?;
        if result.insert(key, text).is_some() {
            return Err(format!(
                "Seite {side}: Schlüssel ({}) kommt mehrfach vor.",
                keys.join(", ")
            ));
        }
    }
    Ok(result)
}

fn index_right(
    rows: Vec<Keyed>,
    keys: &[String],
    side: &str,
) -> Result<HashMap<String, Box<str>>, String> {
    let mut result = HashMap::with_capacity(rows.len());
    for (key, text) in rows {
        let key = key.map_err(|column| {
            format!("Seite {side}: Schlüsselspalte {column} enthält NULL oder fehlt.")
        })?;
        if result.insert(key, text).is_some() {
            return Err(format!(
                "Seite {side}: Schlüssel ({}) kommt mehrfach vor.",
                keys.join(", ")
            ));
        }
    }
    Ok(result)
}

fn parse(text: &str) -> Result<Value, String> {
    serde_json::from_str(text).map_err(|error| error.to_string())
}

pub async fn compare(
    request: &CompareRequest,
    pool_state: &PoolState,
) -> Result<CompareResult, String> {
    if request.key_columns.is_empty() {
        return Err("Vergleich benötigt eindeutige Schlüssel.".into());
    }
    let raw = [&request.left, &request.right]
        .iter()
        .all(|side| matches!(side.kind, None | Some(DatabaseKind::Postgres)));
    let (left, right) = tokio::try_join!(
        read(&request.left, pool_state, &request.key_columns, raw),
        read(&request.right, pool_state, &request.key_columns, raw)
    )?;
    let compare_columns = if request.compare_all && request.compare_columns.is_empty() {
        left.columns
            .iter()
            .filter(|name| !request.key_columns.contains(name))
            .cloned()
            .collect()
    } else {
        request.compare_columns.clone()
    };
    for name in request.key_columns.iter().chain(&compare_columns) {
        if !left.columns.contains(name) || !right.columns.contains(name) {
            return Err(format!("Spalte {name} fehlt auf einer Seite."));
        }
    }
    let keys = &request.key_columns;
    let left = index(left.rows, keys, "links")?;
    let mut right = index_right(right.rows, keys, "rechts")?;
    let mut result = CompareResult {
        rows: vec![],
        counts: Counts::default(),
        details_truncated: false,
    };
    let mut detail_bytes = 0;
    let cancel = execution::cancellation_token();
    for (key, text) in left {
        if cancel.is_cancelled() {
            return Err("Vergleich abgebrochen; kein vollständiges Ergebnis.".into());
        }
        let Some(other) = right.remove(&key) else {
            result.counts.only_left += 1;
            if !result.details_truncated {
                let row = parse(&text)?;
                let detail = detail(key, keys, "only_left", row, Value::Null, Vec::new());
                append_detail(&mut result, detail, &mut detail_bytes)?;
            }
            continue;
        };
        if other == text {
            result.counts.equal += 1;
            continue;
        }
        let (row, other) = (parse(&text)?, parse(&other)?);
        let mut changed = compare_columns.iter().filter(|column| {
            let (left, right) = (&row[*column], &other[*column]);
            left != right && canonical(left) != canonical(right)
        });
        let Some(first) = changed.next() else {
            result.counts.equal += 1;
            continue;
        };
        result.counts.changed += 1;
        if result.details_truncated {
            continue;
        }
        let differences = std::iter::once(first)
            .chain(changed)
            .map(|column| json!({ "column": column, "left": row[column], "right": other[column] }))
            .collect();
        let detail = detail(key, keys, "changed", row, other, differences);
        append_detail(&mut result, detail, &mut detail_bytes)?;
    }
    if !right.is_empty() {
        result.counts.only_right += right.len();
        if !result.details_truncated {
            let mut remaining: Vec<(String, Box<str>)> = right.into_iter().collect();
            remaining.sort_by(|a, b| a.0.cmp(&b.0));
            for (key, text) in remaining {
                if result.details_truncated {
                    break;
                }
                let row = parse(&text)?;
                let detail = detail(key, keys, "only_right", Value::Null, row, Vec::new());
                append_detail(&mut result, detail, &mut detail_bytes)?;
            }
        }
    }
    if cancel.is_cancelled() {
        return Err("Vergleich abgebrochen; kein vollständiges Ergebnis.".into());
    }
    Ok(result)
}

fn detail(
    key: String,
    keys: &[String],
    category: &str,
    left: Value,
    right: Value,
    differences: Vec<Value>,
) -> Value {
    let row = if left.is_null() { &right } else { &left };
    let key_values = keys
        .iter()
        .map(|name| (name.clone(), row[name].clone()))
        .collect();
    [
        ("keyText", Value::String(key)),
        ("keyValues", Value::Object(key_values)),
        ("category", category.into()),
        ("left", left),
        ("right", right),
        ("differences", Value::Array(differences)),
    ]
    .into_iter()
    .map(|(name, value)| (name.to_string(), value))
    .collect::<serde_json::Map<_, _>>()
    .into()
}

fn append_detail(
    result: &mut CompareResult,
    detail: Value,
    bytes: &mut usize,
) -> Result<(), String> {
    let size = json_len(&detail)?;
    if result.rows.len() >= 10_000 || *bytes + size > 16 * 1024 * 1024 {
        result.details_truncated = true;
        return Ok(());
    }
    *bytes += size;
    result.rows.push(detail);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn idx(
        values: Vec<Value>,
        keys: &[String],
        side: &str,
    ) -> Result<BTreeMap<String, Box<str>>, String> {
        let rows = values
            .into_iter()
            .map(|value| keyed(value, keys))
            .collect::<Result<_, _>>()?;
        index(rows, keys, side)
    }

    #[test]
    fn codec_is_framed_and_keys_are_unique() {
        assert_ne!(canonical(&json!(["a,s:b"])), canonical(&json!(["a", "b"])));
        assert_eq!(canonical(&json!(true)), canonical(&json!(1)));
        assert_eq!(canonical(&json!("1.50")), canonical(&json!(1.5)));
        assert_eq!(canonical(&json!("-0.00")), canonical(&json!(0)));
        assert_eq!(canonical(&json!("2.0")), canonical(&json!("2")));
        assert_ne!(canonical(&json!("007")), canonical(&json!("7")));
        assert_ne!(canonical(&json!("1.5x")), canonical(&json!(1.5)));
        assert_eq!(canonical(&json!("1e5")), "s:1e5");
        assert_eq!(canonical(&json!(false)), canonical(&json!(0)));
        assert_ne!(canonical(&json!(true)), canonical(&json!(0)));
        assert_ne!(
            canonical(&json!({"a":"x,b=s:y"})),
            canonical(&json!({"a":"x", "b":"y"}))
        );
        assert_eq!(
            canonical(&json!({"a":1,"b":2})),
            canonical(&json!({"b":2,"a":1}))
        );
        assert!(idx(vec![json!({"a": null})], &["a".into()], "links").is_err());
        assert!(idx(
            vec![json!({"a":1}), json!({"a":"1"})],
            &["a".into()],
            "rechts"
        )
        .is_err());
        assert_eq!(
            idx(
                vec![
                    json!({"a":"x\u{0001}s:y","b":"z"}),
                    json!({"a":"x","b":"y\u{0001}s:z"})
                ],
                &["a".into(), "b".into()],
                "links"
            )
            .unwrap()
            .len(),
            2
        );
    }

    #[test]
    fn raw_rows_give_the_same_keys_and_sizes_as_parsed_rows() {
        use crate::db::row_path_perf_tests::thread_allocations;
        let keys = ["id".to_string(), "k\"2".to_string()];
        for text in [
            r#"{"id": 1, "k\"2": "a b", "note": "x, \\\": y", "deep": {"id": [1, 2]}}"#,
            r#"{"id": "1.50", "k\"2": {"a": 1, "b": [true, null]}, "note": null}"#,
            r#"{"id": null, "k\"2": 1}"#,
            r#"{"id": 1}"#,
        ] {
            let value = parse(text).unwrap();
            let (parsed, compact) = keyed(value.clone(), &keys).unwrap();
            let (raw, stored) = keyed_text(text.into(), &keys).unwrap();
            assert_eq!(raw, parsed);
            assert_eq!(compact_len(text), compact.len());
            assert_eq!(parse(&stored).unwrap(), value);
        }
        assert!(keyed_text("{\"id\": 1".into(), &keys).is_err());
        let text = format!(
            "{{\"id\": 1, \"k\\\"2\": 2{}}}",
            (0..30)
                .map(|n| format!(", \"column_{n}\": \"value {n}\""))
                .collect::<String>()
        );
        let count = |run: &dyn Fn()| {
            let before = thread_allocations();
            run();
            thread_allocations() - before
        };
        let parsed = count(&|| drop(keyed(parse(&text).unwrap(), &keys)));
        let raw = count(&|| drop(keyed_text(text.clone(), &keys)));
        println!("Zeile mit 32 Spalten: {parsed} Allokationen geparst, {raw} roh");
        assert!(raw <= 25, "{raw}");
    }

    #[tokio::test]
    #[ignore]
    async fn compare_large_filtered_and_cancelled() {
        let url = std::env::var("L8DB_E2E_PG_URL").expect("PostgreSQL lab required");
        let (config, ssl) = crate::db::connection::parse_connection(&url, None).unwrap();
        let client = execution::connect_postgres(&config, &ssl).await.unwrap();
        client.batch_execute("DROP TABLE IF EXISTS compare_left, compare_right; CREATE TABLE compare_left AS SELECT n AS a, 'key'::text AS b, 'same'::text AS value FROM generate_series(1,100000) n; CREATE TABLE compare_right AS TABLE compare_left; UPDATE compare_right SET value = 'changed' WHERE a = 50000").await.unwrap();
        let side = |table: &str| CompareSide {
            connection_string: url.clone(),
            database: None,
            kind: None,
            source: snapshot::SnapshotRequest {
                schema: "public".into(),
                table: table.into(),
                filter: None,
                allow_raw_filter: false,
                order_by: None,
                order_desc: false,
                is_view: false,
                max_rows: 1_000_000,
            },
        };
        let mut request = CompareRequest {
            left: side("compare_left"),
            right: side("compare_right"),
            key_columns: vec!["a".into(), "b".into()],
            compare_columns: vec!["value".into()],
            compare_all: false,
        };
        let pool = crate::db::pool::create_pool_state();
        let start = std::time::Instant::now();
        let result = compare(&request, &pool).await.unwrap();
        println!("100000 rows per side compared in {:?}", start.elapsed());
        assert_eq!(result.counts.equal, 99999);
        assert_eq!(result.counts.changed, 1);
        assert_eq!(result.rows.len(), 1);
        request.left.source.filter = Some("a < 100".into());
        request.right.source.filter = Some("a < 100".into());
        assert_eq!(compare(&request, &pool).await.unwrap().counts.equal, 99);
        let result = execution::with_progress(
            |_| {
                execution::cancel("compare-cancel").unwrap();
            },
            execution::run(
                Some(execution::ExecutionOptions {
                    job_id: Some("compare-cancel".into()),
                    ..Default::default()
                }),
                true,
                compare(&request, &pool),
            ),
        )
        .await;
        assert!(result.is_err());
        client
            .batch_execute("DROP TABLE compare_left, compare_right")
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn many_changed_rows_only_build_details_up_to_the_limit() {
        use crate::db::row_path_perf_tests::thread_allocations;
        const ROWS: usize = 40_000;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("compare.sqlite");
        let url = path.to_str().unwrap().to_string();
        let pool = crate::db::pool::create_pool_state();
        rusqlite::Connection::open(&path)
            .unwrap()
            .execute_batch(&format!(
                "CREATE TABLE a AS WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < {ROWS}) SELECT i AS id, 'name ' || i AS n1, 'lorem ipsum dolor sit amet' AS n2, i * 7 AS n3, i / 8.0 AS n4, NULL AS n5, 'alt' AS n6, 'x' AS n7 FROM s;
                 CREATE TABLE b AS SELECT * FROM a;
                 CREATE TABLE c AS SELECT id, n1 || '!' AS n1, n2 || '!' AS n2, n3 + 1 AS n3, n4 + 0.5 AS n4, n5, 'neu' AS n6, n7 FROM a;"
            ))
            .unwrap();
        let side = |table: &str| CompareSide {
            connection_string: url.clone(),
            database: None,
            kind: Some(DatabaseKind::Sqlite),
            source: snapshot::SnapshotRequest {
                schema: "main".into(),
                table: table.into(),
                filter: None,
                allow_raw_filter: false,
                order_by: None,
                order_desc: false,
                is_view: false,
                max_rows: 1_000_000,
            },
        };
        for (other, changed, limit) in [("b", 0, 18), ("c", ROWS, 90)] {
            let request = CompareRequest {
                left: side("a"),
                right: side(other),
                key_columns: vec!["id".into()],
                compare_columns: Vec::new(),
                compare_all: true,
            };
            let mut allocations = u64::MAX;
            let mut times = Vec::new();
            for _ in 0..5 {
                let before = thread_allocations();
                let start = std::time::Instant::now();
                let result = compare(&request, &pool).await.unwrap();
                times.push(start.elapsed());
                allocations = allocations.min(thread_allocations() - before);
                assert_eq!(result.counts.changed, changed);
                assert_eq!(result.counts.equal, ROWS - changed);
                assert_eq!(result.rows.len(), changed.min(10_000));
                assert_eq!(result.details_truncated, changed > 10_000);
            }
            times.sort();
            println!(
                "Datenvergleich {ROWS} x 8, {changed} geändert: median {:?}, p95 {:?}, {allocations} Allokationen",
                times[2], times[4]
            );
            assert!(allocations < ROWS as u64 * limit, "{allocations}");
        }
    }
}
