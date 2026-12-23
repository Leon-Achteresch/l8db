use std::time::{Duration, Instant};

use super::*;
use crate::db::row_path_perf_tests::thread_allocations;

fn percentiles(mut samples: Vec<Duration>) -> (Duration, Duration) {
    samples.sort();
    (
        samples[samples.len() / 2],
        samples[samples.len() * 95 / 100],
    )
}

fn wide_body(rows: usize) -> String {
    let mut body = String::from(
        "[\"id\",\"i1\",\"i2\",\"big\",\"f1\",\"price\",\"t1\",\"t2\",\"t3\",\"n1\",\"day\",\"ts\",\"tags\",\"flag\"]\n[\"UInt64\",\"Int32\",\"Nullable(Int64)\",\"UInt64\",\"Float64\",\"Decimal(18, 2)\",\"String\",\"LowCardinality(String)\",\"String\",\"Nullable(String)\",\"Date\",\"DateTime\",\"Array(String)\",\"Bool\"]\n",
    );
    for i in 0..rows {
        body.push_str(&format!(
            "[{i},{},{},{},{},\"{}.25\",\"name_{i}\",\"user{i}@example.com\",\"lorem \\\"ipsum\\\" dolor \\/ sit\",null,\"2024-01-01\",\"2024-01-01 00:00:{:02}\",[\"a\",\"b\"],true]\n",
            i * 3,
            if i % 2 == 0 { "null".into() } else { i.to_string() },
            9_007_199_254_740_993_u64 + i as u64,
            i as f64 / 7.0,
            i,
            i % 60
        ));
    }
    body
}

fn old_json(body: &str, cap: usize) -> crate::db::RawQueryResult {
    let (columns, rows) = parse_body(body).unwrap();
    crate::db::json_stream::serialize_grid_query_json(&columns, &rows, None, 0, Some(cap), false)
}

fn new_json(body: &str, cap: usize) -> GridRows {
    let mut grid = body_rows_json(body, &[], cap).unwrap().unwrap();
    crate::db::json_stream::write_query_result_footer(&mut grid.json, None, 0, grid.truncated);
    grid
}

#[test]
fn streamed_rows_match_the_parsed_grid() {
    let types = "[\"id\",\"id\",\"price\",\"prices\",\"state\",\"nested\",\"text\",\"float\"]\n[\"Int64\",\"UInt64\",\"Nullable(Decimal(38, 4))\",\"Array(Decimal(18, 0))\",\"AggregateFunction(sum, UInt64)\",\"Tuple(a UInt64, b Array(Int64))\",\"String\",\"Float64\"]\n";
    let rows = [
        "[1,2,\"12.5000\",[\"1\",\"9007199254740993\"],\"\\u0001\",{\"a\":18446744073709551615,\"b\":[1,-9007199254740993]},\"a\\/b \\\"c\\\" \\u0000 ü\",1.5]",
        "[-9223372036854775808,18446744073709551615,\"12\",[],null,{\"a\":0,\"b\":[]},\"[1,2] {\\\"x\\\":9007199254740993}\",\"nan\"]",
        "[9007199254740991,9007199254740992,null,[\"-5\"],\"x\",{\"b\":[7],\"a\":1},\"\",-0.25]",
        "[0,0,\"-99999999999999999999999999999999\",[\"0\"],\"\",{},\"9007199254740993\",1e300]",
    ];
    let body = format!("{types}{}\n", rows.join("\n"));
    for cap in [1, 3, 4, 10] {
        let (old, new) = (old_json(&body, cap), new_json(&body, cap));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&new.json).unwrap(),
            serde_json::from_str::<serde_json::Value>(&old.json).unwrap(),
            "cap {cap}"
        );
        assert_eq!(
            (new.row_count, new.truncated),
            (old.row_count, old.truncated)
        );
    }
    let binary = lossless_text(
        b"[\"s\",\"list\"]\n[\"String\",\"Array(String)\"]\n[\"Hallo \\u0000\xFF\",[\"\xFE\",\"ok\"]]\n"
            .to_vec(),
    );
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&new_json(&binary, 5).json).unwrap(),
        serde_json::from_str::<serde_json::Value>(&old_json(&binary, 5).json).unwrap()
    );
    let broken = format!(
        "{types}{}\n[1,2,\n__exception__\nCode: 395. DB::Exception: boom. (X) (version 25.8)\n",
        rows[0]
    );
    assert_eq!(
        body_rows_json(&broken, &[], 10).err(),
        parse_body(&broken).err()
    );
    assert!(body_rows_json("", &[], 10).unwrap().is_none());
    assert!(body_rows_json("plain text\n", &[], 10).unwrap().is_none());
}

#[test]
fn streamed_rows_allocate_per_result_and_not_per_cell() {
    let allocations = |rows: usize| {
        let body = wide_body(rows);
        let before = thread_allocations();
        let grid = new_json(&body, rows);
        let count = thread_allocations() - before;
        assert_eq!(grid.row_count, rows as u64);
        count
    };
    let (small, large) = (allocations(100), allocations(5000));
    println!("clickhouse rows json: allocations 100 rows {small}, 5000 rows {large}");
    assert!(large <= 80, "{large}");
    assert!(large <= small + 4, "{small} -> {large}");
}

fn raw_vec_json(body: &str) -> String {
    let mut lines = body.lines();
    let names: Vec<String> = serde_json::from_str(lines.next().unwrap()).unwrap();
    let types: Vec<String> = serde_json::from_str(lines.next().unwrap()).unwrap();
    let kinds: Vec<CellKind> = types.iter().map(|t| cell_kind(t)).collect();
    let keys = crate::db::json_stream::preencode_keys(&names);
    let mut out = String::new();
    for line in lines {
        let cells: Vec<&serde_json::value::RawValue> = serde_json::from_str(line).unwrap();
        out.push('{');
        for ((key, kind), cell) in keys.iter().zip(&kinds).zip(cells) {
            out.push_str(key);
            push_cell(&mut out, cell.get(), *kind, false);
        }
        out.push('}');
    }
    out
}

#[test]
#[ignore]
fn perf_clickhouse_rows() {
    for rows in [100, 1001, 5000] {
        let body = wide_body(rows);
        for candidate in ["value tree", "raw vec per row", "raw visitor"] {
            let mut samples = Vec::new();
            let mut allocations = u64::MAX;
            for _ in 0..31 {
                let before = thread_allocations();
                let start = Instant::now();
                let bytes = match candidate {
                    "value tree" => old_json(&body, 5000).json.len(),
                    "raw vec per row" => raw_vec_json(&body).len(),
                    _ => new_json(&body, 5000).json.len(),
                };
                samples.push(start.elapsed());
                allocations = allocations.min(thread_allocations() - before);
                assert!(bytes > body.len());
            }
            println!(
                "clickhouse rows={rows} {candidate} median/p95 {:?} allocations {allocations}",
                percentiles(samples)
            );
        }
    }
}
