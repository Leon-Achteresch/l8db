use super::pool::PoolState;
use super::provider::DatabaseKind;
use super::{create_adapter_from_string, execution, snapshot, TableData};
use serde::{Deserialize, Serialize};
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

fn keyed(value: Value, keys: &[String]) -> Result<Keyed, String> {
    let text = serde_json::to_string(&value).map_err(|error| error.to_string())?;
    let mut parts = Vec::new();
    for key in keys {
        if value[key].is_null() {
            return Ok((Err(key.clone()), text.into_boxed_str()));
        }
        parts.push(canonical(&value[key]));
    }
    let key = serde_json::to_string(&parts).map_err(|error| error.to_string())?;
    Ok((Ok(key), text.into_boxed_str()))
}

async fn read_postgres(side: &CompareSide, keys: &[String]) -> Result<Side, String> {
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
                let row = keyed(row.get::<_, super::exact_number::ExactJson>(0).0, keys)?;
                bytes += row.1.len();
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

async fn read(side: &CompareSide, pool_state: &PoolState, keys: &[String]) -> Result<Side, String> {
    match side.kind {
        None | Some(DatabaseKind::Postgres) => read_postgres(side, keys).await,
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
    let (left, right) = tokio::try_join!(
        read(&request.left, pool_state, &request.key_columns),
        read(&request.right, pool_state, &request.key_columns)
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
    let left = index(left.rows, &request.key_columns, "links")?;
    let mut right = index_right(right.rows, &request.key_columns, "rechts")?;
    let mut result = CompareResult {
        rows: vec![],
        counts: Counts::default(),
        details_truncated: false,
    };
    let mut detail_bytes = 0;
    for (key, text) in left {
        if execution::cancellation_token().is_cancelled() {
            return Err("Vergleich abgebrochen; kein vollständiges Ergebnis.".into());
        }
        let other = right.remove(&key);
        if other.as_deref() == Some(&*text) {
            result.counts.equal += 1;
            continue;
        }
        if other.is_none() {
            result.counts.only_left += 1;
            if result.details_truncated {
                continue;
            }
            let row = parse(&text)?;
            let key_values: serde_json::Map<String, Value> = request
                .key_columns
                .iter()
                .map(|name| (name.clone(), row[name].clone()))
                .collect();
            let detail = json!({ "keyText": key, "keyValues": key_values, "category": "only_left", "left": row, "right": null, "differences": [] });
            append_detail(&mut result, detail, &mut detail_bytes);
            continue;
        }
        let row = parse(&text)?;
        let other = other.as_deref().map(parse).transpose()?;
        let differences: Vec<Value> = compare_columns
            .iter()
            .filter_map(|column| {
                other.as_ref().and_then(|other| {
                    let left_val = &row[column];
                    let right_val = &other[column];
                    if left_val == right_val {
                        return None;
                    }
                    (canonical(left_val) != canonical(right_val))
                        .then(|| json!({ "column": column, "left": left_val, "right": right_val }))
                })
            })
            .collect();
        if differences.is_empty() {
            result.counts.equal += 1;
            continue;
        }
        result.counts.changed += 1;
        if result.details_truncated {
            continue;
        }
        let key_values: serde_json::Map<String, Value> = request
            .key_columns
            .iter()
            .map(|name| (name.clone(), row[name].clone()))
            .collect();
        let detail = json!({ "keyText": key, "keyValues": key_values, "category": "changed", "left": row, "right": other, "differences": differences });
        append_detail(&mut result, detail, &mut detail_bytes);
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
                let key_values: serde_json::Map<String, Value> = request
                    .key_columns
                    .iter()
                    .map(|name| (name.clone(), row[name].clone()))
                    .collect();
                append_detail(
                    &mut result,
                    json!({ "keyText": key, "keyValues": key_values, "category": "only_right", "left": null, "right": row, "differences": [] }),
                    &mut detail_bytes,
                );
            }
        }
    }
    if execution::cancellation_token().is_cancelled() {
        return Err("Vergleich abgebrochen; kein vollständiges Ergebnis.".into());
    }
    Ok(result)
}

fn append_detail(result: &mut CompareResult, detail: Value, bytes: &mut usize) {
    let size = detail.to_string().len();
    if result.rows.len() >= 10_000 || *bytes + size > 16 * 1024 * 1024 {
        result.details_truncated = true;
        return;
    }
    *bytes += size;
    result.rows.push(detail);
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
}
