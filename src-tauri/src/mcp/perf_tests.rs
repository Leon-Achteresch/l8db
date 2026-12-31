use std::time::Instant;

use serde_json::{json, Map, Value};

use super::catalog::Catalog;
use super::code::rows_json;
use super::config::McpConfig;
use super::redact::{Redactor, COLUMN_CHECKS};
use super::server::{format_result, tool_definitions, Server};
use crate::db::{ColumnInfo, QueryResult};

fn sample<T>(runs: usize, mut run: impl FnMut() -> T) -> (f64, f64) {
    let mut times: Vec<f64> = (0..runs)
        .map(|_| {
            let started = Instant::now();
            std::hint::black_box(run());
            started.elapsed().as_secs_f64() * 1000.0
        })
        .collect();
    times.sort_by(f64::total_cmp);
    (times[runs / 2], times[runs * 95 / 100])
}

fn wide_result(rows: usize) -> QueryResult {
    QueryResult {
        columns: [
            "id",
            "order_number",
            "status",
            "created_at",
            "amount",
            "notes",
            "password",
            "email",
            "region",
            "details",
        ]
        .map(String::from)
        .to_vec(),
        rows: (0..rows)
            .map(|i| {
                json!([
                    i,
                    format!("ORD-2024-{i:06}"),
                    "shipped",
                    "2024-05-12T10:20:30Z",
                    199.95 + i as f64,
                    "Standard \"delivery\"\twithout secrets",
                    "s3cr3t",
                    "user@example.com",
                    Value::Null,
                    i % 7 == 0
                ])
            })
            .collect(),
        rows_affected: None,
        execution_time_ms: 1,
        truncated: false,
    }
}

fn odd_result() -> QueryResult {
    QueryResult {
        columns: ["id", "note", "note", "email"].map(String::from).to_vec(),
        rows: vec![
            json!({"id": 1, "note": "call +49 170 1234567 now", "email": "a@example.com"}),
            json!([4111111111111111u64, "a\r\n\tb", {"password": "x", "n": 1}, "[redacted]"]),
            json!([true, "🦆".repeat(300), ["user@example.com"], null]),
            json!([1.5]),
            json!("plain"),
        ],
        rows_affected: None,
        execution_time_ms: 1,
        truncated: true,
    }
}

fn value_of(row: &Value, column: &str, index: usize) -> Value {
    match row {
        Value::Object(map) => map.get(column).cloned().unwrap_or(Value::Null),
        Value::Array(list) => list.get(index).cloned().unwrap_or(Value::Null),
        other => other.clone(),
    }
}

fn expected_line(result: &QueryResult, row: &Value, redactor: &Redactor, max: usize) -> String {
    let cells: Vec<String> = result
        .columns
        .iter()
        .enumerate()
        .map(|(index, column)| {
            let text = match redactor.redact_cell(column, &value_of(row, column, index)) {
                Value::Null => return "NULL".into(),
                Value::String(text) => text,
                other => other.to_string(),
            };
            let flat = text.replace(['\t', '\n', '\r'], " ");
            if flat.chars().count() > max {
                format!("{}…", flat.chars().take(max).collect::<String>())
            } else {
                flat
            }
        })
        .collect();
    cells.join("\t")
}

fn expected_json(result: &QueryResult, names: &[&str], redactor: &Redactor) -> String {
    let rows: Vec<Value> = result
        .rows
        .iter()
        .map(|row| {
            let cells = result
                .columns
                .iter()
                .enumerate()
                .map(|(index, column)| {
                    let value = redactor.redact_cell(column, &value_of(row, column, index));
                    (names[index].to_string(), value)
                })
                .collect::<Map<String, Value>>();
            Value::Object(cells)
        })
        .collect();
    Value::Array(rows).to_string()
}

#[test]
fn result_text_and_code_rows_keep_every_cell_rule() {
    let config = McpConfig::default();
    let redactor = Redactor::new(&config.redaction, &["note".into()]);
    let open = Redactor::new(&config.redaction, &[]);
    for redactor in [&redactor, &open] {
        let result = odd_result();
        let text = format_result(&result, &config, redactor, 10);
        let lines: Vec<&str> = text.split('\n').collect();
        assert_eq!(lines[0], "id\tnote\tnote\temail");
        assert_eq!(lines.len(), result.rows.len() + 2);
        for (line, row) in lines[1..].iter().zip(&result.rows) {
            assert_eq!(
                *line,
                expected_line(&result, row, redactor, config.max_cell_chars)
            );
        }
        let (json, shown) = rows_json(&result, redactor, 10);
        assert_eq!(shown, result.rows.len());
        assert_eq!(
            json,
            expected_json(&result, &["id", "note", "note_2", "email"], redactor)
        );
    }
    let empty = QueryResult {
        columns: Vec::new(),
        rows: vec![json!([]), json!([])],
        ..odd_result()
    };
    assert_eq!(rows_json(&empty, &open, 10).0, "[{},{}]");
    assert_eq!(
        format_result(&empty, &config, &open, 10),
        "\n\n\n(2 rows, result capped by server; add WHERE)"
    );
}

#[test]
fn results_check_each_column_once_and_borrow_plain_cells() {
    let config = McpConfig {
        max_chars: 2_000_000,
        ..McpConfig::default()
    };
    let redactor = Redactor::new(&config.redaction, &[]);
    let result = wide_result(5_000);
    let checks = || COLUMN_CHECKS.with(std::cell::Cell::get);
    let before = checks();
    let text = format_result(&result, &config, &redactor, 5_000);
    assert_eq!(checks() - before, result.columns.len());
    assert_eq!(text.lines().count(), 5_002);
    let before = checks();
    let (json, shown) = rows_json(&result, &redactor, 5_000);
    assert_eq!(checks() - before, result.columns.len());
    assert_eq!(shown, 5_000);
    assert_eq!(
        serde_json::from_str::<Vec<Value>>(&json).unwrap().len(),
        5_000
    );
    for value in [json!("shipped"), json!(42), json!(true), Value::Null] {
        assert!(matches!(
            redactor.masked(false, &value),
            std::borrow::Cow::Borrowed(kept) if std::ptr::eq(kept, &value)
        ));
    }
    let format = sample(20, || format_result(&result, &config, &redactor, 5_000));
    let rows = sample(20, || rows_json(&result, &redactor, 5_000));
    eprintln!(
        "perf mcp results: 5000x10 cells, 20 runs; text median {:.2} ms p95 {:.2} ms, code rows median {:.2} ms p95 {:.2} ms",
        format.0, format.1, rows.0, rows.1
    );
    assert!(format.1 < 2_000.0 && rows.1 < 2_000.0);
}

#[test]
fn column_hints_stay_short_in_large_schemas() {
    let columns: Vec<ColumnInfo> = (0..3_000)
        .flat_map(|table| {
            (0..80).map(move |index| ColumnInfo {
                schema: "app".into(),
                table: format!("table_{table}"),
                name: format!("column_{index}"),
                data_type: "int".into(),
            })
        })
        .collect();
    let catalog = Catalog::new(std::sync::Arc::new(columns));
    let sql = "SELECT nope FROM app.table_7 JOIN table_8 USING (id) JOIN table_9 USING (id) JOIN table_10 USING (id)";
    assert!(catalog.columns_in(sql, &["other".to_string()]).is_none());
    let hint = catalog.columns_in(sql, &[]).unwrap();
    assert_eq!(hint.matches("app.table_").count(), 3);
    assert_eq!(hint.matches("column_").count(), 180);
    let (median, p95) = sample(100, || catalog.columns_in(sql, &[]));
    eprintln!(
        "perf mcp column hint: 3000 tables with 240000 columns, {} bytes, median {median:.3} ms, p95 {p95:.3} ms",
        hint.len()
    );
    assert!(hint.len() < 4_000);
    assert!(p95 < 100.0, "{p95:.3} ms");
}

#[test]
fn tool_calls_reuse_the_tool_definitions() {
    assert!(std::ptr::eq(tool_definitions(), tool_definitions()));
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let mut server = Server {
        pool: crate::db::pool::create_pool_state(),
        columns: Default::default(),
    };
    let config = McpConfig {
        enabled: true,
        ..McpConfig::default()
    };
    let call = json!({"name": "connections"});
    let (median, p95) = sample(200, || {
        let reply = runtime.block_on(server.call_with_config(&call, &config));
        assert_ne!(reply["isError"], true);
    });
    let bytes = tool_definitions().to_string().len();
    eprintln!(
        "perf mcp tool call: 200 calls with {bytes} bytes of tool definitions, median {median:.3} ms, p95 {p95:.3} ms"
    );
    assert!(bytes < 64 << 10);
}
