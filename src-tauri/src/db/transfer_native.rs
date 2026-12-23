use std::collections::HashMap;

use rquickjs::{CatchResultExt, Context, Function, Runtime};
use serde::{Deserialize, Serialize};

use super::{Statement, TransferPlan};
use crate::db::schema_catalog::CatalogObject;
use crate::db::{DatabaseAdapter, DatabaseKind};

const BUNDLE: &str = include_str!("transfer_native.js");
const MEMORY: usize = 512 * 1024 * 1024;
const STACK: usize = 4 * 1024 * 1024;
const THREAD_STACK: usize = 16 * 1024 * 1024;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Script {
    pub pre_data: Vec<Statement>,
    pub post_data: Vec<Statement>,
    pub warnings: Vec<String>,
}

fn evaluate_batch(calls: Vec<(&'static str, String)>) -> Result<Vec<String>, String> {
    let failed = |error: rquickjs::Error| format!("Strukturskript: {error}");
    let runtime = Runtime::new().map_err(failed)?;
    runtime.set_memory_limit(MEMORY);
    runtime.set_max_stack_size(STACK);
    let context = Context::full(&runtime).map_err(failed)?;
    context.with(|ctx| {
        ctx.eval::<(), _>(BUNDLE)
            .catch(&ctx)
            .map_err(|error| format!("Strukturskript: {error}"))?;
        let mut results = Vec::with_capacity(calls.len());
        for (name, argument) in calls {
            let output = ctx
                .globals()
                .get::<_, Function>(name)
                .and_then(|function| function.call::<_, String>((argument,)))
                .catch(&ctx)
                .map_err(|error| format!("Strukturskript: {error}"))?;
            results.push(output);
        }
        Ok(results)
    })
}

async fn call_batch(calls: Vec<(&'static str, String)>) -> Result<Vec<String>, String> {
    if calls.is_empty() {
        return Ok(Vec::new());
    }
    let (send, receive) = tokio::sync::oneshot::channel();
    std::thread::Builder::new()
        .stack_size(THREAD_STACK)
        .spawn(move || {
            let _ = send.send(evaluate_batch(calls));
        })
        .map_err(|error| format!("Strukturskript: {error}"))?;
    receive
        .await
        .map_err(|_| "Strukturskript abgebrochen.".to_string())?
}

async fn call(function: &'static str, argument: String) -> Result<String, String> {
    let mut results = call_batch(vec![(function, argument)]).await?;
    results
        .pop()
        .ok_or_else(|| "Strukturskript lieferte kein Ergebnis.".to_string())
}

fn kind_name(kind: DatabaseKind) -> String {
    serde_json::to_value(kind)
        .ok()
        .and_then(|value| value.as_str().map(str::to_string))
        .unwrap_or_default()
}

pub(super) async fn types(kind: DatabaseKind) -> Result<Vec<String>, String> {
    serde_json::from_str(&call("nativeTypes", kind_name(kind)).await?).map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ScriptInput<'a> {
    kind: DatabaseKind,
    source_schema: &'a str,
    target_schema: &'a str,
    objects: &'a [CatalogObject],
    tables: Option<&'a [String]>,
    picked: &'a [String],
}

pub(super) async fn structure(
    plan: &mut TransferPlan,
    source: &dyn DatabaseAdapter,
    kind: DatabaseKind,
    picked: &HashMap<String, Vec<String>>,
) -> Result<(), String> {
    let types = types(kind).await?;
    plan.pre_data.clear();
    plan.post_data.clear();
    let mut inputs: Vec<(&'static str, String)> = Vec::with_capacity(plan.schemas.len());
    for pair in plan.schemas.clone() {
        let mut objects = source.schema_catalog(&pair.source, &types).await?;
        let tables: Option<Vec<String>> = pair.tables.as_ref().map(|_| {
            plan.tables
                .iter()
                .filter(|table| table.source_schema == pair.source)
                .map(|table| table.source_name.clone())
                .collect()
        });
        let partitioned: Vec<String> = objects
            .iter()
            .filter(|object| {
                object.object_type == "table"
                    && object.attributes.get("partitioned").map(String::as_str) == Some("YES")
                    && !object.ddl.to_ascii_uppercase().contains("PARTITION BY")
                    && tables
                        .as_ref()
                        .is_none_or(|chosen| chosen.contains(&object.name))
            })
            .map(|object| object.name.clone())
            .collect();
        if !partitioned.is_empty() {
            let clauses = source
                .schema_partition_ddl(&pair.source, &partitioned)
                .await
                .unwrap_or_default();
            for object in objects.iter_mut().filter(|o| o.object_type == "table") {
                if let Some(clause) = clauses.get(&object.name) {
                    object.ddl = format!("{}\n{clause}", object.ddl);
                }
            }
        }
        let extra = picked
            .get(&pair.source)
            .map(Vec::as_slice)
            .unwrap_or_default();
        inputs.push((
            "nativeStructure",
            serde_json::to_string(&ScriptInput {
                kind,
                source_schema: &pair.source,
                target_schema: &pair.target,
                objects: &objects,
                tables: tables.as_deref(),
                picked: extra,
            })
            .map_err(|error| error.to_string())?,
        ));
    }
    for raw in call_batch(inputs).await? {
        let script: Script = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        plan.pre_data.extend(script.pre_data);
        plan.post_data.extend(script.post_data);
        plan.warnings.extend(script.warnings);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalogs_are_serialized_without_a_value_tree() {
        use crate::db::row_path_perf_tests::thread_allocations;
        let objects: Vec<CatalogObject> = (0..5_000)
            .map(|n| {
                CatalogObject::new(
                    "index",
                    format!("ix_{n}"),
                    Some("orders".into()),
                    "x".repeat(400),
                )
                .attr("columns", "id, note")
                .attr("unique", "YES")
            })
            .collect();
        let input = ScriptInput {
            kind: DatabaseKind::Postgres,
            source_schema: "a",
            target_schema: "b",
            objects: &objects,
            tables: Some(&[]),
            picked: &[],
        };
        let before = thread_allocations();
        let start = std::time::Instant::now();
        let tree = serde_json::json!({
            "kind": "postgres",
            "sourceSchema": "a",
            "targetSchema": "b",
            "objects": objects,
            "tables": [],
            "picked": [],
        });
        let expected = tree.to_string();
        let (tree_time, tree_allocations) = (start.elapsed(), thread_allocations() - before);
        let before = thread_allocations();
        let start = std::time::Instant::now();
        let json = serde_json::to_string(&input).unwrap();
        let (time, allocations) = (start.elapsed(), thread_allocations() - before);
        println!(
            "Katalog mit 5000 Objekten: Wertebaum {tree_time:?}, {tree_allocations} Allokationen; direkt {time:?}, {allocations} Allokationen"
        );
        assert_eq!(expected.len(), json.len());
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&json).unwrap(),
            tree
        );
        assert!(allocations < 40, "{allocations}");
    }
}
