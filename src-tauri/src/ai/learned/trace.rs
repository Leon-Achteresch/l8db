use super::sql::Table;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::{Duration, Instant};

const MAX_CALLS: usize = 40;
const NEUTRAL: &[&str] = &[
    "search",
    "describe",
    "overview",
    "relations",
    "explain",
    "connections",
    "chat_title",
    "plan",
    "app_search",
    "ToolSearch",
    "TodoWrite",
];
const CATALOGS: &[&str] = &[
    "information_schema",
    "sqlite_master",
    "sqlite_schema",
    "pragma",
    "pg_catalog",
    "pg_class",
    "all_tab",
    "user_tab",
    "sys.tables",
    "sys.columns",
];

#[derive(Clone, Debug)]
pub struct Call {
    pub connection: String,
    pub database: Option<String>,
    pub sql: String,
    pub limit: Option<u64>,
    pub view: Option<Value>,
    pub table: Table,
    pub elapsed: Duration,
}

#[derive(Default)]
pub struct Trace {
    open: HashMap<String, (String, Value, Instant)>,
    calls: Vec<Call>,
    spoiled: bool,
}

impl Trace {
    pub fn observe(&mut self, data: &Value) {
        let id = data["id"].as_str().unwrap_or("");
        let (name, args) = match (data["name"].as_str(), self.open.get(id)) {
            (Some(name), Some((_, args, _))) if data["arguments"].is_null() => {
                (name.to_string(), args.clone())
            }
            (Some(name), _) => (name.to_string(), data["arguments"].clone()),
            (None, Some((name, args, _))) => (name.clone(), args.clone()),
            (None, None) => return,
        };
        let status = data["status"].as_str().unwrap_or("running");
        if !matches!(status, "completed" | "error") {
            if self.open.len() < MAX_CALLS {
                self.open
                    .insert(id.to_string(), (name, args, Instant::now()));
            } else {
                self.spoiled = true;
            }
            return;
        }
        let elapsed = self
            .open
            .remove(id)
            .map(|(_, _, started)| started.elapsed())
            .unwrap_or_default();
        let known = NEUTRAL.contains(&name.as_str())
            || name.contains("l8db_ai")
            || data["result"]["server"] == "l8db_ai";
        if known {
            return;
        }
        if !matches!(name.as_str(), "query" | "visualize") {
            self.spoiled = true;
            return;
        }
        if status == "error" {
            return;
        }
        let table = data["result"]["content"][0]["text"]
            .as_str()
            .and_then(Table::parse);
        match (args["sql"].as_str(), table) {
            (Some(sql), Some(table)) if self.calls.len() < MAX_CALLS => self.calls.push(Call {
                connection: args["connection"].as_str().unwrap_or("").into(),
                database: args["database"].as_str().map(str::to_string),
                sql: sql.into(),
                limit: args["limit"]
                    .as_u64()
                    .or((name == "visualize").then_some(200)),
                view: (name == "visualize")
                    .then(|| json!({"chart": args["chart"], "x": args["x"], "y": args["y"]})),
                table,
                elapsed,
            }),
            _ => self.spoiled = true,
        }
    }

    pub fn take(&mut self) -> Result<Vec<Call>, String> {
        let trace = std::mem::take(self);
        if trace.spoiled {
            return Err("Die KI hat andere Werkzeuge benutzt".into());
        }
        Ok(trace.calls)
    }
}

fn explores(sql: &str) -> bool {
    let sql = sql.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|word| sql.contains(word));
    has(CATALOGS)
        || has(&["limit", "distinct", "top ", "fetch first"])
            && !has(&[
                "where", "group by", "sum(", "count(", "avg(", "min(", "max(",
            ])
}

pub fn relevant(calls: &[Call]) -> Vec<Call> {
    let mut kept: Vec<Call> = Vec::new();
    for call in calls.iter().rev() {
        if call.table.empty() || kept.iter().any(|other| other.sql == call.sql) {
            continue;
        }
        if kept.is_empty() || !explores(&call.sql) {
            kept.push(call.clone());
        }
    }
    kept.reverse();
    kept
}

pub fn seen(calls: &[Call]) -> Vec<String> {
    let earlier = calls.len().saturating_sub(1);
    calls[..earlier]
        .iter()
        .filter(|call| {
            let sql = call.sql.to_lowercase();
            !sql.contains("distinct") && (call.table.rows.len() == 1 || sql.contains("order by"))
        })
        .flat_map(|call| call.table.rows.iter().flatten())
        .map(|cell| cell.to_lowercase())
        .collect()
}
