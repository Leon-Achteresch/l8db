use std::time::{Duration, Instant};

use mongodb::bson::{oid::ObjectId, DateTime, Decimal128, RawDocumentBuf};

use super::*;
use crate::db::row_path_perf_tests::thread_allocations;

fn percentiles(mut samples: Vec<Duration>) -> (Duration, Duration) {
    samples.sort();
    (
        samples[samples.len() / 2],
        samples[samples.len() * 95 / 100],
    )
}

fn documents(rows: usize) -> Vec<Document> {
    (0..rows as i64)
        .map(|i| {
            doc! {
                "_id": ObjectId::from_bytes([(i % 251) as u8; 12]),
                "n": i as i32,
                "long": i * 3,
                "big": 9_007_199_254_740_993_i64 + i,
                "ratio": i as f64 / 7.0,
                "price": "12.50".parse::<Decimal128>().unwrap(),
                "name": format!("name_{i}"),
                "email": format!("user{i}@example.com"),
                "at": DateTime::from_millis(1_700_000_000_000 + i),
                "missing": Bson::Null,
                "ok": i % 2 == 0,
                "tags": ["a", "b"],
                "address": { "city": "Berlin", "zip": i as i32 },
            }
        })
        .collect()
}

#[test]
fn directly_written_documents_match_the_value_tree() {
    use mongodb::bson::{spec::BinarySubtype, Binary, JavaScriptCodeWithScope, Regex, Timestamp};
    let document = doc! {
        "_id": ObjectId::from_bytes([7; 12]),
        "quote\"key": "a\"b\\c\n\u{1}ü",
        "int": -5,
        "safe": 9_007_199_254_740_991_i64,
        "min_safe": -9_007_199_254_740_991_i64,
        "big": 9_007_199_254_740_992_i64,
        "negative": i64::MIN,
        "double": 1.5,
        "whole": 3.0,
        "tiny": 1e-300,
        "nan": f64::NAN,
        "inf": f64::NEG_INFINITY,
        "decimal": "-0.0012300".parse::<Decimal128>().unwrap(),
        "decimal_nan": "NaN".parse::<Decimal128>().unwrap(),
        "null": Bson::Null,
        "bool": false,
        "date": DateTime::from_millis(1_700_000_000_123),
        "old_date": DateTime::from_millis(-62_000_000_000_000),
        "far_date": DateTime::MAX,
        "nested": { "list": [1_i64, 9_007_199_254_740_993_i64, { "at": DateTime::from_millis(0) }, []], "empty": {} },
        "binary": Binary { subtype: BinarySubtype::Generic, bytes: vec![0, 255, 7] },
        "uuid": Binary { subtype: BinarySubtype::Uuid, bytes: vec![1; 16] },
        "regex": Regex { pattern: "^a".into(), options: "i".into() },
        "code": Bson::JavaScriptCode("return 1".into()),
        "scoped": JavaScriptCodeWithScope { code: "return x".into(), scope: doc! { "x": 1 } },
        "timestamp": Timestamp { time: 5, increment: 6 },
        "symbol": Bson::Symbol("s".into()),
        "undefined": Bson::Undefined,
        "min": Bson::MinKey,
        "max": Bson::MaxKey,
    };
    let mut rows = JsonRows::default();
    rows.push(&RawDocumentBuf::from_document(&document).unwrap())
        .unwrap();
    rows.push(&RawDocumentBuf::from_document(&doc! {}).unwrap())
        .unwrap();
    rows.push_reply(Bson::Document(doc! { "late": 1, "_id": 2 }));
    let mut names: Vec<String> = document.keys().cloned().collect();
    names.push("late".into());
    assert_eq!((rows.columns, rows.count), (names, 3));
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&format!("[{}]", rows.json)).unwrap(),
        serde_json::json!([to_json(Bson::Document(document)), {}, { "late": 1, "_id": 2 }])
    );
}

#[test]
fn command_results_report_the_affected_count_as_before() {
    let result = |n: Bson| [Bson::Document(doc! { "n": n, "ok": 1.0 })];
    assert_eq!(affected(&result(Bson::Int32(3))), Some(3));
    assert_eq!(affected(&result(Bson::Int64(4))), Some(4));
    assert_eq!(affected(&result(Bson::Int32(-1))), None);
    assert_eq!(affected(&result(Bson::Double(2.0))), None);
    assert_eq!(affected(&[]), None);
}

fn encoded(rows: usize) -> Vec<RawDocumentBuf> {
    documents(rows)
        .iter()
        .map(|document| RawDocumentBuf::from_document(document).unwrap())
        .collect()
}

fn raw_json(documents: &[RawDocumentBuf]) -> usize {
    let mut rows = JsonRows::default();
    for document in documents {
        rows.push(document).unwrap();
    }
    with_columns_header(&rows.columns, &rows.json).len()
}

fn tree_json(documents: &[RawDocumentBuf]) -> usize {
    let mut columns = Vec::new();
    let rows = documents
        .iter()
        .map(|document| {
            let document = Document::from_reader(document.as_bytes()).unwrap();
            add_columns(&mut columns, &document);
            to_json(Bson::Document(document))
        })
        .collect();
    serde_json::to_string(&TableData { columns, rows })
        .unwrap()
        .len()
}

#[test]
fn documents_are_written_without_decoding_or_a_value_tree() {
    let documents = encoded(5000);
    let before = thread_allocations();
    assert!(raw_json(&documents) > 5000 * 100);
    let allocations = thread_allocations() - before;
    println!("mongodb rows json: allocations 5000 docs {allocations}");
    assert!(allocations <= 5000 * 8, "{allocations}");
}

#[test]
#[ignore]
fn perf_mongodb_rows() {
    for rows in [100, 1000, 5000] {
        let documents = encoded(rows);
        for (name, candidate) in [
            ("value tree", tree_json as fn(&[RawDocumentBuf]) -> usize),
            ("raw writer", raw_json),
        ] {
            let mut samples = Vec::new();
            let mut allocations = u64::MAX;
            for _ in 0..21 {
                let before = thread_allocations();
                let start = Instant::now();
                assert!(candidate(&documents) > rows * 100);
                samples.push(start.elapsed());
                allocations = allocations.min(thread_allocations() - before);
            }
            println!(
                "mongodb rows={rows} {name} median/p95 {:?} allocations {allocations}",
                percentiles(samples)
            );
        }
    }
}
