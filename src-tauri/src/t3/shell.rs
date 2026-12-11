use serde_json::{json, Map, Value};
use std::collections::HashMap;

pub const MAX_THREADS: usize = 2000;

pub fn project(raw: &Value) -> Option<Value> {
    let id = raw["id"].as_str()?;
    if !raw["deletedAt"].is_null() || !raw["archivedAt"].is_null() {
        return None;
    }
    Some(json!({
        "id": id,
        "title": text(&raw["title"], 200),
        "root": raw["workspaceRoot"].as_str().unwrap_or_default(),
    }))
}

pub fn thread(raw: &Value) -> Option<Value> {
    let id = raw["id"].as_str()?;
    if !raw["lineage"]["parentThreadId"].is_null()
        || !raw["deletedAt"].is_null()
        || !raw["archivedAt"].is_null()
        || id.starts_with("thread:subagent:")
    {
        return None;
    }
    let status = raw["status"].as_str().unwrap_or("idle");
    Some(json!({
        "id": id,
        "projectId": raw["projectId"].as_str().unwrap_or_default(),
        "title": text(&raw["title"], 300),
        "status": status,
        "running": !raw["activeRunId"].is_null() || status == "running",
        "waiting": !raw["pendingRuntimeRequest"].is_null(),
        "model": raw["modelSelection"]["model"].as_str().unwrap_or_default(),
        "provider": raw["providerInstanceId"].as_str().unwrap_or_default(),
        "updatedAt": raw["updatedAt"].as_str().unwrap_or_default(),
        "settledAt": raw["settledAt"].as_str(),
        "pinned": !raw["pinnedAt"].is_null(),
        "error": raw["lastError"].as_str().map(|error| error.chars().take(300).collect::<String>()),
    }))
}

fn text(value: &Value, limit: usize) -> String {
    value
        .as_str()
        .unwrap_or_default()
        .chars()
        .take(limit)
        .collect()
}

#[derive(Default)]
pub struct Shell {
    threads: HashMap<String, Value>,
}

impl Shell {
    pub fn apply(&mut self, value: &Value) -> Vec<Value> {
        match value["kind"].as_str().unwrap_or("") {
            "snapshot" => {
                let snapshot = &value["snapshot"];
                let projects: Vec<Value> = snapshot["projects"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(project)
                    .collect();
                if value.get("resolvedRepositoryIdentityRoots").is_some() {
                    return if projects.is_empty() {
                        Vec::new()
                    } else {
                        vec![json!({"kind": "projects", "projects": projects})]
                    };
                }
                self.threads.clear();
                for raw in snapshot["threads"].as_array().into_iter().flatten() {
                    if let Some(id) = raw["id"].as_str() {
                        self.threads.insert(id.to_string(), raw.clone());
                    }
                }
                let mut threads: Vec<Value> = self.threads.values().filter_map(thread).collect();
                threads.sort_by(|a, b| {
                    b["updatedAt"]
                        .as_str()
                        .unwrap_or_default()
                        .cmp(a["updatedAt"].as_str().unwrap_or_default())
                });
                threads.truncate(MAX_THREADS);
                vec![json!({
                    "kind": "snapshot",
                    "projects": projects,
                    "threads": threads,
                    "older": snapshot["olderSettled"]["before"].as_str(),
                })]
            }
            "project.updated" => project(&value["project"])
                .map(|project| vec![json!({"kind": "projects", "projects": [project]})])
                .unwrap_or_else(|| {
                    value["project"]["id"]
                        .as_str()
                        .map(|id| vec![json!({"kind": "projectRemoved", "id": id})])
                        .unwrap_or_default()
                }),
            "project.removed" => value["projectId"]
                .as_str()
                .map(|id| vec![json!({"kind": "projectRemoved", "id": id})])
                .unwrap_or_default(),
            "thread.updated" => {
                let raw = &value["thread"];
                let Some(id) = raw["id"].as_str() else {
                    return Vec::new();
                };
                if value["location"] == "archive" {
                    self.threads.remove(id);
                    return vec![json!({"kind": "removed", "id": id})];
                }
                self.threads.insert(id.to_string(), raw.clone());
                self.emit(id)
            }
            "thread.patched" => {
                let Some(id) = value["threadId"].as_str() else {
                    return Vec::new();
                };
                if value["location"] == "archive" {
                    self.threads.remove(id);
                    return vec![json!({"kind": "removed", "id": id})];
                }
                let Some(raw) = self.threads.get_mut(id) else {
                    return Vec::new();
                };
                if let (Value::Object(target), Value::Object(patch)) = (raw, &value["patch"]) {
                    merge(target, patch);
                }
                self.emit(id)
            }
            "thread.removed" => value["threadId"]
                .as_str()
                .map(|id| {
                    self.threads.remove(id);
                    vec![json!({"kind": "removed", "id": id})]
                })
                .unwrap_or_default(),
            "snapshot-required" => vec![json!({"kind": "resync"})],
            _ => Vec::new(),
        }
    }

    fn emit(&self, id: &str) -> Vec<Value> {
        match self.threads.get(id).and_then(thread) {
            Some(thread) => vec![json!({"kind": "thread", "thread": thread})],
            None => vec![json!({"kind": "removed", "id": id})],
        }
    }
}

fn merge(target: &mut Map<String, Value>, patch: &Map<String, Value>) {
    for (key, value) in patch {
        target.insert(key.clone(), value.clone());
    }
}

pub fn older(value: &Value) -> Value {
    let threads: Vec<Value> = value["threads"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(thread)
        .collect();
    let last = value["threads"]
        .as_array()
        .and_then(|threads| threads.last())
        .map(|raw| json!({"settledAt": raw["settledAt"], "threadId": raw["id"]}));
    json!({"threads": threads, "next": last})
}
