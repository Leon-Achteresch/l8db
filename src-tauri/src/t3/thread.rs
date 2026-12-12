use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;

pub const MAX_ITEMS: usize = 400;
const MAX_TEXT: usize = 200_000;
const MAX_DETAIL: usize = 16_000;
const MAX_PENDING: usize = 1 << 20;
const TERMINAL: &[&str] = &[
    "completed",
    "failed",
    "interrupted",
    "cancelled",
    "canceled",
    "declined",
    "resolved",
    "expired",
    "dismissed",
    "stopped",
    "superseded",
];

pub fn terminal(status: &str) -> bool {
    TERMINAL.contains(&status)
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub id: String,
    pub run_id: String,
    pub ordinal: i64,
    pub kind: String,
    pub status: String,
    pub title: String,
    pub text: String,
    pub detail: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    #[serde(skip_serializing_if = "Value::is_null")]
    pub options: Value,
    #[serde(skip_serializing_if = "Value::is_null")]
    pub questions: Value,
    #[serde(skip_serializing_if = "Value::is_null")]
    pub answer: Value,
    pub open: bool,
    #[serde(skip)]
    pub message_id: Option<String>,
    #[serde(skip)]
    pub units: usize,
}

fn cap(value: &str, limit: usize) -> String {
    if value.len() <= limit {
        return value.to_string();
    }
    let mut end = limit;
    while !value.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &value[..end])
}

fn string(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

fn compact(value: &Value, limit: usize) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(text) => cap(text, limit),
        other => cap(&other.to_string(), limit),
    }
}

pub fn item(raw: &Value) -> Option<Item> {
    let id = raw["id"].as_str()?.to_string();
    let kind = raw["type"].as_str()?;
    let status = string(&raw["status"]).to_string();
    let title = string(&raw["title"]).to_string();
    let mut item = Item {
        id,
        run_id: string(&raw["runId"]).to_string(),
        ordinal: raw["ordinal"].as_i64().unwrap_or(0),
        kind: String::new(),
        open: false,
        status,
        title,
        text: String::new(),
        detail: String::new(),
        request_id: None,
        options: Value::Null,
        questions: Value::Null,
        answer: Value::Null,
        message_id: None,
        units: 0,
    };
    match kind {
        "user_message" => {
            item.kind = "user".into();
            item.text = cap(string(&raw["text"]), MAX_TEXT);
        }
        "assistant_message" => {
            item.kind = "assistant".into();
            item.text = cap(string(&raw["text"]), MAX_TEXT);
            item.message_id = raw["messageId"].as_str().map(str::to_string);
        }
        "reasoning" => {
            item.kind = "reasoning".into();
            item.text = cap(string(&raw["text"]), MAX_DETAIL);
        }
        "command_execution" => {
            item.kind = "command".into();
            if item.title.is_empty() {
                item.title = "Befehl".into();
            }
            item.text = cap(string(&raw["input"]), MAX_DETAIL);
            item.detail = compact(&raw["output"], MAX_DETAIL);
            if let Some(code) = raw["exitCode"].as_i64() {
                if code != 0 && item.status == "completed" {
                    item.status = "failed".into();
                }
            }
        }
        "file_change" => {
            item.kind = "file".into();
            item.title = string(&raw["fileName"]).to_string();
            item.text = format!(
                "+{} −{}",
                raw["additions"].as_i64().unwrap_or(0),
                raw["deletions"].as_i64().unwrap_or(0)
            );
            item.detail = cap(string(&raw["diffStr"]), MAX_DETAIL * 2);
        }
        "dynamic_tool" | "web_search" | "file_search" => {
            item.kind = "tool".into();
            let name = raw["toolName"]
                .as_str()
                .map(str::to_string)
                .unwrap_or_else(|| kind.replace('_', " "));
            if item.title.is_empty() {
                item.title = name;
            }
            item.text = compact(
                if raw["input"].is_null() {
                    &raw["query"]
                } else {
                    &raw["input"]
                },
                2000,
            );
            item.detail = compact(&raw["output"], MAX_DETAIL);
        }
        "subagent" => {
            item.kind = "subagent".into();
            item.text = cap(string(&raw["prompt"]), 2000);
        }
        "approval_request" => {
            item.kind = "approval".into();
            item.request_id = raw["requestId"].as_str().map(str::to_string);
            let prompt = string(&raw["prompt"]);
            let reason = string(&raw["reason"]);
            item.text = cap(if prompt.is_empty() { reason } else { prompt }, MAX_DETAIL);
            if !prompt.is_empty() && !reason.is_empty() {
                item.detail = cap(reason, 4000);
            }
            if item.title.is_empty() {
                item.title = match string(&raw["requestKind"]) {
                    "command" => "Befehl ausführen?",
                    "file-read" => "Datei lesen?",
                    "file-change" => "Datei ändern?",
                    "mcp-elicitation" => "MCP-Rückfrage",
                    _ => "Freigabe",
                }
                .into();
            }
            item.options = raw["options"].clone();
            item.open = !terminal(&item.status);
        }
        "user_input_request" => {
            item.kind = "question".into();
            item.request_id = raw["requestId"].as_str().map(str::to_string);
            item.questions = raw["questions"].clone();
            item.answer = raw["questionAnswer"]["answers"].clone();
            item.open = item.answer.is_null() && !terminal(&item.status);
        }
        "proposed_plan" | "todo_list" => {
            item.kind = "plan".into();
            item.text = cap(
                [&raw["text"], &raw["plan"], &raw["markdown"]]
                    .iter()
                    .find_map(|value| value.as_str())
                    .unwrap_or_default(),
                MAX_DETAIL,
            );
            if item.text.is_empty() {
                item.text = raw["items"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|entry| {
                        let done = terminal(string(&entry["status"]));
                        let label = [
                            &entry["content"],
                            &entry["text"],
                            &entry["title"],
                            &entry["step"],
                        ]
                        .iter()
                        .find_map(|value| value.as_str())
                        .unwrap_or_default();
                        format!("- [{}] {label}", if done { "x" } else { " " })
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
            }
        }
        "error" => {
            item.kind = "error".into();
            item.text = cap(
                raw["failure"]["message"]
                    .as_str()
                    .or_else(|| raw["failure"].as_str())
                    .unwrap_or("Fehler"),
                4000,
            );
        }
        "system_notice" | "run_interrupt_request" | "run_interrupt_result" => {
            item.kind = "notice".into();
            item.text = cap(string(&raw["message"]), 2000);
        }
        "notification" => {
            item.kind = "notice".into();
            item.text = cap(string(&raw["summary"]), 2000);
        }
        _ => return None,
    }
    item.units = utf16_len(&item.text);
    Some(item)
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn utf16_to_byte(text: &str, offset: usize) -> Option<usize> {
    let mut units = 0;
    for (index, character) in text.char_indices() {
        if units == offset {
            return Some(index);
        }
        units += character.len_utf16();
        if units > offset {
            return None;
        }
    }
    (units == offset).then_some(text.len())
}

#[derive(Default)]
pub struct Thread {
    pub meta: Value,
    pub items: Vec<Item>,
    pub hidden: usize,
    runs: HashMap<String, (i64, String)>,
    requests: HashMap<String, String>,
    pending: HashMap<String, Vec<(usize, String)>>,
    pending_bytes: usize,
}

#[derive(Debug, PartialEq)]
pub enum Update {
    Item(Item),
    Text {
        id: String,
        offset: usize,
        chunk: String,
    },
    Meta,
}

impl Thread {
    pub fn from_snapshot(projection: &Value) -> Self {
        let mut thread = Thread::default();
        for run in projection["runs"].as_array().into_iter().flatten() {
            thread.track_run(run);
        }
        for request in projection["runtimeRequests"]
            .as_array()
            .into_iter()
            .flatten()
        {
            if let Some(id) = request["id"].as_str() {
                thread
                    .requests
                    .insert(id.to_string(), string(&request["status"]).to_string());
            }
        }
        let visible = projection["visibleTurnItems"].as_array();
        let raws: Vec<&Value> = match visible {
            Some(entries) if !entries.is_empty() => {
                entries.iter().map(|entry| &entry["item"]).collect()
            }
            _ => projection["turnItems"]
                .as_array()
                .into_iter()
                .flatten()
                .collect(),
        };
        let mut items: Vec<Item> = raws.into_iter().filter_map(item).collect();
        items.sort_by_key(|item| item.ordinal);
        if items.len() > MAX_ITEMS {
            thread.hidden = items.len() - MAX_ITEMS;
            items.drain(..thread.hidden);
        }
        thread.items = items;
        for index in 0..thread.items.len() {
            thread.settle_request(index);
        }
        thread.meta = meta(&projection["thread"]);
        thread.refresh_meta();
        thread
    }

    pub fn summary(&self) -> Value {
        json!({"thread": self.meta, "items": self.items, "hidden": self.hidden})
    }

    pub fn max_run_ordinal(&self) -> i64 {
        self.runs
            .values()
            .map(|(ordinal, _)| *ordinal)
            .max()
            .unwrap_or(0)
    }

    pub fn runs_after(&self, ordinal: i64) -> Vec<(String, String)> {
        let mut runs: Vec<(i64, String, String)> = self
            .runs
            .iter()
            .filter(|(_, (run_ordinal, _))| *run_ordinal > ordinal)
            .map(|(id, (run_ordinal, status))| (*run_ordinal, id.clone(), status.clone()))
            .collect();
        runs.sort();
        runs.into_iter()
            .map(|(_, id, status)| (id, status))
            .collect()
    }

    fn track_run(&mut self, run: &Value) -> bool {
        let Some(id) = run["id"].as_str() else {
            return false;
        };
        let ordinal = run["ordinal"]
            .as_i64()
            .or_else(|| id.rsplit(':').next().and_then(|tail| tail.parse().ok()))
            .unwrap_or(0);
        let status = string(&run["status"]).to_string();
        let previous = self.runs.insert(id.to_string(), (ordinal, status.clone()));
        previous.map(|(_, old)| old) != Some(status)
    }

    fn refresh_meta(&mut self) {
        let running = self
            .runs
            .values()
            .any(|(_, status)| !status.is_empty() && !terminal(status));
        let waiting = self.items.iter().any(|item| item.open);
        if let Value::Object(meta) = &mut self.meta {
            meta.insert("running".into(), json!(running));
            meta.insert("waiting".into(), json!(waiting));
            meta.insert("hidden".into(), json!(self.hidden));
        }
    }

    fn settle_request(&mut self, index: usize) {
        let Some(item) = self.items.get_mut(index) else {
            return;
        };
        if let Some(status) = item
            .request_id
            .as_ref()
            .and_then(|id| self.requests.get(id))
        {
            if terminal(status) {
                item.open = false;
            }
        }
    }

    fn position(&self, id: &str) -> Option<usize> {
        self.items.iter().rposition(|item| item.id == id)
    }

    fn upsert(&mut self, mut next: Item) -> Option<Update> {
        if let Some(index) = self.position(&next.id) {
            let current = &self.items[index];
            if !terminal(&next.status)
                && current.text.len() > next.text.len()
                && current.text.starts_with(&next.text)
            {
                next.text = current.text.clone();
                next.units = current.units;
            }
            if self.items[index] == next {
                return None;
            }
            self.items[index] = next.clone();
            self.settle_request(index);
            return Some(Update::Item(self.items[index].clone()));
        }
        let mut chunks = self.pending.remove(&next.id).unwrap_or_default();
        if let Some(message_id) = &next.message_id {
            chunks.extend(self.pending.remove(message_id).unwrap_or_default());
        }
        if !chunks.is_empty() {
            for (offset, chunk) in chunks {
                self.pending_bytes = self.pending_bytes.saturating_sub(chunk.len());
                if let Some(start) = utf16_to_byte(&next.text, offset) {
                    next.text.truncate(start);
                    next.text.push_str(&chunk);
                }
            }
            next.units = utf16_len(&next.text);
        }
        let index = self
            .items
            .iter()
            .rposition(|item| item.ordinal <= next.ordinal)
            .map(|index| index + 1)
            .unwrap_or(0);
        self.items.insert(index, next);
        self.settle_request(index);
        let inserted = self.items[index].clone();
        if self.items.len() > MAX_ITEMS {
            self.items.remove(0);
            self.hidden += 1;
        }
        Some(Update::Item(inserted))
    }

    fn delta(&mut self, target: &str, id: &str, offset: usize, chunk: &str) -> Vec<Update> {
        let index = if target == "message" {
            self.items
                .iter()
                .rposition(|item| item.message_id.as_deref() == Some(id) || item.id == id)
        } else {
            self.position(id)
        };
        let Some(index) = index else {
            if target != "plan" && self.pending_bytes + chunk.len() <= MAX_PENDING {
                self.pending_bytes += chunk.len();
                self.pending
                    .entry(id.to_string())
                    .or_default()
                    .push((offset, chunk.to_string()));
            }
            return Vec::new();
        };
        let item = &mut self.items[index];
        if item.text.len() + chunk.len() > MAX_TEXT {
            return Vec::new();
        }
        if offset == item.units {
            item.text.push_str(chunk);
            item.units += utf16_len(chunk);
        } else {
            let Some(start) = utf16_to_byte(&item.text, offset) else {
                return Vec::new();
            };
            item.text.truncate(start);
            item.text.push_str(chunk);
            item.units = utf16_len(&item.text);
        }
        vec![Update::Text {
            id: item.id.clone(),
            offset,
            chunk: chunk.to_string(),
        }]
    }

    pub fn apply(&mut self, value: &Value) -> Vec<Update> {
        match value["kind"].as_str().unwrap_or("") {
            "text-delta" => self.delta(
                string(&value["target"]),
                string(&value["id"]),
                value["offset"].as_u64().unwrap_or(0) as usize,
                string(&value["chunk"]),
            ),
            "event" => {
                let event = &value["event"];
                let payload = &event["payload"];
                let mut updates = Vec::new();
                match event["type"].as_str().unwrap_or("") {
                    "turn-item.updated" => {
                        if let Some(update) = item(payload).and_then(|next| self.upsert(next)) {
                            updates.push(update);
                        }
                    }
                    "run.created" | "run.updated" => {
                        let run = if payload["run"].is_object() {
                            &payload["run"]
                        } else {
                            payload
                        };
                        if self.track_run(run) {
                            updates.push(Update::Meta);
                        }
                    }
                    "runtime-request.updated" => {
                        let request = if payload["request"].is_object() {
                            &payload["request"]
                        } else {
                            payload
                        };
                        if let Some(id) = request["id"].as_str() {
                            self.requests
                                .insert(id.to_string(), string(&request["status"]).to_string());
                            for index in 0..self.items.len() {
                                if self.items[index].request_id.as_deref() == Some(id) {
                                    let before = self.items[index].open;
                                    self.settle_request(index);
                                    if before != self.items[index].open {
                                        updates.push(Update::Item(self.items[index].clone()));
                                    }
                                }
                            }
                        }
                    }
                    kind if kind.starts_with("thread.") => {
                        if payload["title"].is_string() {
                            if let Value::Object(meta) = &mut self.meta {
                                meta.insert(
                                    "title".into(),
                                    json!(cap(string(&payload["title"]), 300)),
                                );
                            }
                            updates.push(Update::Meta);
                        }
                    }
                    _ => {}
                }
                if !updates.is_empty() {
                    let before = self.meta.clone();
                    self.refresh_meta();
                    if before != self.meta && !updates.contains(&Update::Meta) {
                        updates.push(Update::Meta);
                    }
                }
                updates
            }
            _ => Vec::new(),
        }
    }
}

pub fn meta(raw: &Value) -> Value {
    json!({
        "id": string(&raw["id"]),
        "projectId": string(&raw["projectId"]),
        "title": cap(string(&raw["title"]), 300),
        "status": string(&raw["status"]),
        "model": string(&raw["modelSelection"]["model"]),
        "provider": string(&raw["providerInstanceId"]),
        "runtimeMode": string(&raw["runtimeMode"]),
        "interactionMode": string(&raw["interactionMode"]),
    })
}

pub fn encode(thread: &Thread, update: &Update) -> Value {
    match update {
        Update::Item(item) => json!({"kind": "item", "item": item}),
        Update::Text { id, offset, chunk } => {
            json!({"kind": "text", "id": id, "offset": offset, "chunk": chunk})
        }
        Update::Meta => json!({"kind": "thread", "thread": thread.meta}),
    }
}
