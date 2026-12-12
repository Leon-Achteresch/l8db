use super::client::{self, Endpoint, Error};
use super::thread::{self, Item, Thread, Update};
use crate::ai::runtime::Run;
use crate::ai::types::RunRequest;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Arc;
use tokio::sync::{mpsc, watch};

const MAX_CONTEXT: usize = 40_000;
const MAX_HISTORY: usize = 30_000;

fn cap(text: &str, limit: usize) -> &str {
    if text.len() <= limit {
        return text;
    }
    let mut end = limit;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

pub fn compose(request: &RunRequest, instructions: &str, fresh: bool) -> String {
    let last = request
        .messages
        .last()
        .map(|message| message.text.as_str())
        .unwrap_or_default();
    if !fresh {
        return last.to_string();
    }
    let mut text = String::new();
    if !instructions.trim().is_empty() {
        text.push_str("<l8db-kontext>\n");
        text.push_str(cap(instructions, MAX_CONTEXT));
        text.push_str("\nDatenbankzugriffe laufen über den MCP-Server „l8db“, sofern er in T3 Code eingerichtet ist.\n</l8db-kontext>\n\n");
    }
    let earlier = &request.messages[..request.messages.len().saturating_sub(1)];
    if !earlier.is_empty() {
        let mut history = String::new();
        for message in earlier.iter().rev() {
            let role = if message.role == "user" {
                "Nutzer"
            } else {
                "Assistent"
            };
            let entry = format!("{role}: {}\n\n", message.text.trim());
            if history.len() + entry.len() > MAX_HISTORY {
                break;
            }
            history.insert_str(0, &entry);
        }
        if !history.is_empty() {
            text.push_str("<bisheriger-verlauf>\n");
            text.push_str(&history);
            text.push_str("</bisheriger-verlauf>\n\n");
        }
    }
    text.push_str(last);
    text
}

#[derive(Default)]
pub struct Mapper {
    pub baseline: i64,
    sent: HashMap<String, usize>,
    tools: HashMap<String, String>,
    requests: HashSet<String>,
    last_text: Option<String>,
    pub error: Option<String>,
}

pub enum Action {
    Emit(&'static str, Value),
    Approve(Item),
    Ask(Item),
}

fn tool_status(status: &str) -> &'static str {
    match status {
        "failed" | "declined" | "cancelled" | "canceled" | "interrupted" | "error" => "error",
        status if thread::terminal(status) => "completed",
        _ => "running",
    }
}

impl Mapper {
    pub fn new(baseline: i64) -> Self {
        Mapper {
            baseline,
            ..Mapper::default()
        }
    }

    pub fn ours(&self, item: &Item) -> bool {
        item.run_id
            .rsplit(':')
            .next()
            .and_then(|tail| tail.parse::<i64>().ok())
            .is_some_and(|ordinal| ordinal > self.baseline)
    }

    pub fn map(&mut self, item: &Item) -> Vec<Action> {
        if !self.ours(item) {
            return Vec::new();
        }
        let mut actions = Vec::new();
        match item.kind.as_str() {
            "assistant" | "reasoning" => {
                let sent = self.sent.get(&item.id).copied().unwrap_or(0);
                if item.text.len() > sent && item.text.is_char_boundary(sent) {
                    let mut delta = item.text[sent..].to_string();
                    if item.kind == "assistant" {
                        if sent == 0
                            && self
                                .last_text
                                .as_deref()
                                .is_some_and(|last| last != item.id)
                        {
                            delta.insert_str(0, "\n\n");
                        }
                        self.last_text = Some(item.id.clone());
                    }
                    self.sent.insert(item.id.clone(), item.text.len());
                    actions.push(Action::Emit(
                        if item.kind == "assistant" {
                            "text"
                        } else {
                            "reasoning"
                        },
                        json!({"delta": delta}),
                    ));
                }
            }
            "command" | "file" | "tool" | "subagent" => {
                let status = tool_status(&item.status);
                if self.tools.get(&item.id).map(String::as_str) != Some(status) {
                    self.tools.insert(item.id.clone(), status.to_string());
                    let (name, arguments, result) = match item.kind.as_str() {
                        "command" => (
                            "Befehl".to_string(),
                            json!({"command": item.text}),
                            json!({"output": item.detail}),
                        ),
                        "file" => (
                            "Datei ändern".to_string(),
                            json!({"path": item.title}),
                            json!({"changes": [{"path": item.title, "diff": item.detail}]}),
                        ),
                        "subagent" => (
                            format!("Subagent: {}", item.title),
                            json!({"prompt": item.text}),
                            Value::Null,
                        ),
                        _ => (
                            item.title.clone(),
                            json!({"input": item.text}),
                            json!({"output": item.detail}),
                        ),
                    };
                    actions.push(Action::Emit(
                        "tool",
                        json!({"id": item.id, "name": name, "arguments": arguments, "status": status, "result": result}),
                    ));
                }
            }
            "approval" if item.open => {
                if let Some(id) = &item.request_id {
                    if self.requests.insert(id.clone()) {
                        actions.push(Action::Approve(item.clone()));
                    }
                }
            }
            "question" if item.open => {
                if let Some(id) = &item.request_id {
                    if self.requests.insert(id.clone()) {
                        actions.push(Action::Ask(item.clone()));
                    }
                }
            }
            "error" => self.error = Some(item.text.clone()),
            "plan" if !item.text.is_empty() => {
                let sent = self.sent.get(&item.id).copied().unwrap_or(0);
                if sent != item.text.len() {
                    self.sent.insert(item.id.clone(), item.text.len());
                    actions.push(Action::Emit(
                        "metadata",
                        json!({"plan": plan_entries(&item.text)}),
                    ));
                }
            }
            _ => {}
        }
        actions
    }
}

fn plan_entries(text: &str) -> Vec<Value> {
    text.lines()
        .filter_map(|line| {
            let line = line.trim();
            let (status, title) = if let Some(rest) = line.strip_prefix("- [x] ") {
                ("completed", rest)
            } else if let Some(rest) = line.strip_prefix("- [ ] ") {
                ("pending", rest)
            } else if let Some(rest) = line.strip_prefix("- ") {
                ("pending", rest)
            } else {
                return None;
            };
            Some(json!({"step": title, "status": status}))
        })
        .collect()
}

pub fn finished(thread: &Thread, baseline: i64) -> Option<String> {
    let runs = thread.runs_after(baseline);
    if runs.is_empty() {
        return None;
    }
    if runs.iter().all(|(_, status)| thread::terminal(status)) {
        runs.last().map(|(_, status)| status.clone())
    } else {
        None
    }
}

struct Guard {
    endpoint: Endpoint,
    thread_id: String,
    armed: bool,
}

impl Drop for Guard {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let endpoint = self.endpoint.clone();
        let thread_id = std::mem::take(&mut self.thread_id);
        tauri::async_runtime::spawn(async move {
            if let Err(error) = super::stop(&endpoint, &thread_id).await {
                log::warn!("T3-Thread nicht gestoppt: {}", error.message());
            }
        });
    }
}

pub(crate) async fn connect() -> Result<Endpoint, Error> {
    let endpoint = match client::endpoint().await {
        Err(Error::NotConnected) => {
            let home = client::home();
            let port = client::port(&home).await?;
            let session = client::issue(&home).await?;
            Endpoint {
                port,
                token: session.token,
            }
        }
        other => other?,
    };
    match client::call(&endpoint, "server.probe", json!({})).await {
        Err(Error::Unauthorized) => client::renew(&endpoint.token).await,
        Err(error) => Err(error),
        Ok(_) => Ok(endpoint),
    }
}

fn follow(
    endpoint: &Endpoint,
    thread_id: &str,
) -> (
    mpsc::Receiver<Value>,
    watch::Sender<bool>,
    tauri::async_runtime::JoinHandle<Result<(), Error>>,
) {
    let (sender, receiver) = mpsc::channel(client::STREAM_BUFFER);
    let (cancel, mut cancelled) = watch::channel(false);
    let endpoint = endpoint.clone();
    let payload = json!({"threadId": thread_id, "acceptTextDeltas": true});
    let task = tauri::async_runtime::spawn(async move {
        client::stream(
            &endpoint,
            "orchestration.subscribeThread",
            payload,
            &mut cancelled,
            &sender,
        )
        .await
    });
    (receiver, cancel, task)
}

async fn snapshot(receiver: &mut mpsc::Receiver<Value>) -> Option<Thread> {
    let wait = async {
        while let Some(value) = receiver.recv().await {
            if value["kind"] == "snapshot" {
                return Some(Thread::from_snapshot(&value["projection"]));
            }
        }
        None
    };
    tokio::time::timeout(std::time::Duration::from_secs(30), wait)
        .await
        .ok()
        .flatten()
}

fn runtime_mode(request: &RunRequest) -> &'static str {
    if request.profile.approval == "all" && !crate::ai::context::is_plan(request) {
        "full-access"
    } else {
        "approval-required"
    }
}

pub async fn run(request: &RunRequest, instructions: &str, run: &Arc<Run>) -> Result<(), String> {
    let endpoint = connect().await?;
    run_with(&endpoint, request, instructions, run).await
}

pub async fn run_with(
    endpoint: &Endpoint,
    request: &RunRequest,
    instructions: &str,
    run: &Arc<Run>,
) -> Result<(), String> {
    let endpoint = endpoint.clone();
    let existing = request
        .session_id
        .as_deref()
        .filter(|id| super::valid_id(id, 200).is_ok())
        .map(str::to_string);
    let mut state = None;
    let mut stream = None;
    if let Some(thread_id) = &existing {
        let (mut receiver, cancel, task) = follow(&endpoint, thread_id);
        match snapshot(&mut receiver).await {
            Some(thread) if !thread.meta["id"].as_str().unwrap_or_default().is_empty() => {
                state = Some((thread_id.clone(), thread));
                stream = Some((receiver, cancel, task));
            }
            _ => {
                cancel.send_replace(true);
                task.abort();
            }
        }
    }
    if request
        .messages
        .last()
        .is_some_and(|message| !message.images.is_empty())
    {
        run.emit(
            "notice",
            json!({"message": "Bilder werden nicht an T3 Code übertragen."}),
        );
    }
    let (thread_id, mut thread, baseline, (mut receiver, cancel, task), mut guard) = match (
        state, stream,
    ) {
        (Some((thread_id, thread)), Some(stream)) => {
            let baseline = thread.max_run_ordinal();
            let mode = runtime_mode(request);
            if thread.meta["runtimeMode"] != mode {
                client::dispatch(
                    &endpoint,
                    json!({"type": "thread.runtime-mode.set", "threadId": thread_id, "runtimeMode": mode}),
                )
                .await?;
            }
            let interaction = if crate::ai::context::is_plan(request) {
                "plan"
            } else {
                "default"
            };
            if thread.meta["interactionMode"] != interaction {
                client::dispatch(
                    &endpoint,
                    json!({"type": "thread.interaction-mode.set", "threadId": thread_id, "interactionMode": interaction}),
                )
                .await?;
            }
            super::send(
                &endpoint,
                &thread_id,
                &compose(request, instructions, false),
                true,
            )
            .await?;
            let guard = Guard {
                endpoint: endpoint.clone(),
                thread_id: thread_id.clone(),
                armed: true,
            };
            (thread_id, thread, baseline, stream, guard)
        }
        _ => {
            let cwd = Path::new(&request.cwd)
                .canonicalize()
                .map_err(|_| "Arbeitsordner nicht verfügbar")?;
            let project_id = super::ensure_project(&endpoint, &cwd).await?;
            let text = compose(request, instructions, true);
            let last = request
                .messages
                .last()
                .map(|message| message.text.as_str())
                .unwrap_or_default();
            let thread_id = super::launch(
                &endpoint,
                super::Launch {
                    project_id: &project_id,
                    text: &text,
                    title: &super::title_of(last),
                    runtime_mode: Some(runtime_mode(request)),
                    model: &request.profile.model,
                    plan: crate::ai::context::is_plan(request),
                },
            )
            .await?;
            run.emit("session", json!({"sessionId": thread_id}));
            let guard = Guard {
                endpoint: endpoint.clone(),
                thread_id: thread_id.clone(),
                armed: true,
            };
            let (mut receiver, cancel, task) = follow(&endpoint, &thread_id);
            let thread = snapshot(&mut receiver)
                .await
                .ok_or("T3 Code liefert den neuen Thread nicht.")?;
            (thread_id, thread, 0, (receiver, cancel, task), guard)
        }
    };
    let mut mapper = Mapper::new(baseline);
    let items: Vec<Item> = thread.items.clone();
    for item in &items {
        act(&mut mapper, item, run, &endpoint, &thread_id);
    }
    let result = loop {
        if let Some(status) = finished(&thread, baseline) {
            while let Ok(value) = receiver.try_recv() {
                absorb(&mut thread, &mut mapper, &value, run, &endpoint, &thread_id);
            }
            break Ok(status);
        }
        let Some(value) = receiver.recv().await else {
            break Err(match task.await {
                Ok(Err(error)) => error.message(),
                _ => "Verbindung zu T3 Code unterbrochen.".to_string(),
            });
        };
        absorb(&mut thread, &mut mapper, &value, run, &endpoint, &thread_id);
    };
    cancel.send_replace(true);
    guard.armed = false;
    match result?.as_str() {
        "failed" => Err(mapper
            .error
            .unwrap_or_else(|| "Der T3-Lauf ist fehlgeschlagen.".into())),
        "interrupted" | "cancelled" | "canceled" | "stopped" => {
            run.emit(
                "notice",
                json!({"message": "Der Lauf wurde in T3 Code gestoppt."}),
            );
            Ok(())
        }
        _ => Ok(()),
    }
}

fn absorb(
    thread: &mut Thread,
    mapper: &mut Mapper,
    value: &Value,
    run: &Arc<Run>,
    endpoint: &Endpoint,
    thread_id: &str,
) {
    if value["kind"] == "snapshot" {
        *thread = Thread::from_snapshot(&value["projection"]);
        let items = thread.items.clone();
        for item in &items {
            act(mapper, item, run, endpoint, thread_id);
        }
        return;
    }
    for update in thread.apply(value) {
        let id = match &update {
            Update::Item(item) => item.id.clone(),
            Update::Text { id, .. } => id.clone(),
            Update::Meta => continue,
        };
        if let Some(item) = thread.items.iter().rev().find(|item| item.id == id) {
            act(mapper, item, run, endpoint, thread_id);
        }
    }
}

fn act(mapper: &mut Mapper, item: &Item, run: &Arc<Run>, endpoint: &Endpoint, thread_id: &str) {
    for action in mapper.map(item) {
        match action {
            Action::Emit(kind, data) => run.emit(kind, data),
            Action::Approve(item) => {
                let (run, endpoint, thread_id) =
                    (run.clone(), endpoint.clone(), thread_id.to_string());
                tauri::async_runtime::spawn(async move {
                    let details = json!({"message": item.text, "description": item.detail, "tool": "T3 Code"});
                    let allowed = run
                        .approve_tool(false, &item.title, details)
                        .await
                        .unwrap_or(false);
                    let decision = if allowed { "accept" } else { "decline" };
                    if let Some(request_id) = &item.request_id {
                        if let Err(error) =
                            super::respond(&endpoint, &thread_id, request_id, Some(decision), None)
                                .await
                        {
                            run.emit("notice", json!({"message": error.message()}));
                        }
                    }
                });
            }
            Action::Ask(item) => {
                let (run, endpoint, thread_id) =
                    (run.clone(), endpoint.clone(), thread_id.to_string());
                tauri::async_runtime::spawn(async move {
                    let mut questions = item.questions.clone();
                    for question in questions.as_array_mut().into_iter().flatten() {
                        if question["id"].is_null() {
                            question["id"] = question["question"].clone();
                        }
                    }
                    let answer = run
                        .input("T3-Rückfrage", json!({"questions": questions}))
                        .await
                        .unwrap_or(Value::Null);
                    let answers = answer["answers"]
                        .is_object()
                        .then(|| super::answers(&answer["answers"]));
                    if let Some(request_id) = &item.request_id {
                        if let Err(error) =
                            super::respond(&endpoint, &thread_id, request_id, None, answers).await
                        {
                            run.emit("notice", json!({"message": error.message()}));
                        }
                    }
                });
            }
        }
    }
}
