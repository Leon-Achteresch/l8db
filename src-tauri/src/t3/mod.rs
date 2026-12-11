pub mod assistant;
pub mod client;
pub mod shell;
pub mod thread;

#[cfg(test)]
mod live_tests;
#[cfg(test)]
mod tests;

use client::{Endpoint, Error};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;
use tokio::sync::{mpsc, watch};

const MAX_MESSAGE: usize = 200_000;
const DECISIONS: &[&str] = &[
    "accept",
    "acceptForSession",
    "acceptAlways",
    "decline",
    "cancel",
];

const MAX_TOMBSTONES: usize = 256;

#[derive(Default)]
pub struct T3State {
    watches: Mutex<Watches>,
}

#[derive(Default)]
struct Watches {
    next: u64,
    active: HashMap<String, (u64, watch::Sender<bool>)>,
    cancelled: HashSet<String>,
}

impl T3State {
    fn register(&self, key: &str) -> Result<Option<(watch::Receiver<bool>, u64)>, String> {
        let mut watches = self.watches.lock().map_err(|_| "T3-Abo nicht verfügbar")?;
        if watches.cancelled.remove(key) {
            return Ok(None);
        }
        watches.next += 1;
        let generation = watches.next;
        let (sender, receiver) = watch::channel(false);
        if let Some((_, previous)) = watches.active.insert(key.to_string(), (generation, sender)) {
            previous.send_replace(true);
        }
        Ok(Some((receiver, generation)))
    }

    fn release(&self, key: &str, generation: u64) {
        if let Ok(mut watches) = self.watches.lock() {
            if watches
                .active
                .get(key)
                .is_some_and(|(current, _)| *current == generation)
            {
                watches.active.remove(key);
            }
        }
    }

    fn unwatch(&self, key: &str) {
        if let Ok(mut watches) = self.watches.lock() {
            if let Some((_, sender)) = watches.active.get(key) {
                sender.send_replace(true);
                return;
            }
            if watches.cancelled.len() >= MAX_TOMBSTONES {
                watches.cancelled.clear();
            }
            watches.cancelled.insert(key.to_string());
        }
    }

    fn cancel(&self, prefix: &str) {
        let scope = format!("{prefix}:");
        if let Ok(mut watches) = self.watches.lock() {
            for (key, (_, sender)) in watches.active.iter() {
                if key == prefix || key.starts_with(&scope) {
                    sender.send_replace(true);
                }
            }
            watches.cancelled.retain(|key| !key.starts_with(&scope));
        }
    }

    fn cancel_all(&self) {
        if let Ok(watches) = self.watches.lock() {
            for (_, sender) in watches.active.values() {
                sender.send_replace(true);
            }
        }
    }
}

pub fn close_window(window: &tauri::Window) {
    use tauri::Manager;
    if let Some(state) = window.try_state::<Arc<T3State>>() {
        state.cancel(window.label());
    }
}

pub fn valid_id(id: &str, limit: usize) -> Result<(), String> {
    if id.is_empty()
        || id.len() > limit
        || !id.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | ':' | '%' | '.')
        })
    {
        return Err("Ungültige T3-ID".into());
    }
    Ok(())
}

fn valid_text(text: &str) -> Result<(), String> {
    if text.trim().is_empty() {
        return Err("Die Nachricht ist leer.".into());
    }
    if text.chars().count() > MAX_MESSAGE {
        return Err("Die Nachricht ist zu lang.".into());
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub installed: bool,
    pub running: bool,
    pub connected: bool,
    pub version: Option<String>,
    pub environment_id: Option<String>,
    pub error: Option<String>,
}

pub async fn status_at(home: &Path) -> Status {
    let installed = client::cli(home).is_some();
    let connected = client::stored().await.is_some();
    let mut status = Status {
        installed,
        running: false,
        connected,
        version: None,
        environment_id: None,
        error: None,
    };
    let port = match client::port(home).await {
        Ok(port) => port,
        Err(Error::NotRunning) => return status,
        Err(error) => {
            status.error = Some(error.message());
            return status;
        }
    };
    match client::descriptor(port).await {
        Ok(descriptor) => {
            status.running = true;
            status.version = descriptor["serverVersion"].as_str().map(str::to_string);
            status.environment_id = descriptor["environmentId"].as_str().map(str::to_string);
        }
        Err(Error::NotRunning) => {}
        Err(error) => status.error = Some(error.message()),
    }
    status
}

#[tauri::command]
pub async fn t3_status() -> Status {
    status_at(&client::home()).await
}

#[tauri::command]
pub async fn t3_connect() -> Result<Status, String> {
    let home = client::home();
    let current = status_at(&home).await;
    if !current.installed {
        return Err(Error::NotInstalled.message());
    }
    if !current.running {
        return Err(current.error.unwrap_or_else(|| Error::NotRunning.message()));
    }
    let previous = client::stored().await;
    client::issue(&home).await?;
    if let Some(previous) = previous {
        if let Err(error) = client::revoke(&home, &previous).await {
            log::warn!("alter T3-Zugang nicht widerrufen: {}", error.message());
        }
    }
    Ok(status_at(&home).await)
}

#[tauri::command]
pub async fn t3_disconnect(state: tauri::State<'_, Arc<T3State>>) -> Result<Status, String> {
    let home = client::home();
    state.cancel_all();
    if let Some(session) = client::stored().await {
        if let Err(error) = client::revoke(&home, &session).await {
            log::warn!("T3-Zugang nicht widerrufen: {}", error.message());
        }
    }
    client::forget().await?;
    Ok(status_at(&home).await)
}

pub async fn projects(endpoint: &Endpoint) -> Result<Vec<Value>, Error> {
    let value = client::get(endpoint, "/api/projects").await?;
    Ok(value["projects"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(shell::project)
        .collect())
}

#[tauri::command]
pub async fn t3_projects() -> Result<Vec<Value>, String> {
    Ok(client::with_endpoint(|endpoint| async move { projects(&endpoint).await }).await?)
}

async fn pump<F>(
    endpoint: Endpoint,
    tag: &'static str,
    payload: Value,
    mut cancel: watch::Receiver<bool>,
    mut consume: F,
) -> Result<(), Error>
where
    F: FnMut(Value) -> bool,
{
    let (sender, mut receiver) = mpsc::channel(client::STREAM_BUFFER);
    let stop = cancel.clone();
    let producer = async move {
        let result = client::stream(&endpoint, tag, payload, &mut cancel, &sender).await;
        drop(sender);
        result
    };
    let consumer = async move {
        while let Some(value) = receiver.recv().await {
            if *stop.borrow() || !consume(value) {
                return false;
            }
        }
        true
    };
    let (result, finished) = tokio::join!(producer, consumer);
    if finished {
        result
    } else {
        Ok(())
    }
}

async fn subscribe<F>(
    tag: &'static str,
    payload: Value,
    cancel: watch::Receiver<bool>,
    consume: F,
) -> Result<(), Error>
where
    F: FnMut(Value) -> bool,
{
    let endpoint = client::endpoint().await?;
    let probe = client::call(&endpoint, "server.probe", json!({})).await;
    let endpoint = match probe {
        Err(Error::Unauthorized) => client::renew(&endpoint.token).await?,
        Err(error) => return Err(error),
        Ok(_) => endpoint,
    };
    pump(endpoint, tag, payload, cancel, consume).await
}

#[tauri::command]
pub async fn t3_watch_shell(
    window: tauri::Window,
    state: tauri::State<'_, Arc<T3State>>,
    watch_id: String,
    events: Channel<Value>,
) -> Result<(), String> {
    valid_id(&watch_id, 100)?;
    let key = format!("{}:{watch_id}", window.label());
    let Some((cancel, generation)) = state.register(&key)? else {
        return Ok(());
    };
    let stopper = state.inner().clone();
    let mut shell = shell::Shell::default();
    let result = subscribe(
        "orchestration.subscribeShell",
        json!({"omitOlderSettled": true, "omitIdleSubagents": true}),
        cancel,
        move |value| {
            shell
                .apply(&value)
                .into_iter()
                .all(|update| events.send(update).is_ok())
        },
    )
    .await;
    stopper.release(&key, generation);
    Ok(result?)
}

#[tauri::command]
pub async fn t3_watch_thread(
    window: tauri::Window,
    state: tauri::State<'_, Arc<T3State>>,
    watch_id: String,
    thread_id: String,
    events: Channel<Value>,
) -> Result<(), String> {
    valid_id(&watch_id, 100)?;
    valid_id(&thread_id, 200)?;
    let key = format!("{}:{watch_id}", window.label());
    let Some((cancel, generation)) = state.register(&key)? else {
        return Ok(());
    };
    let stopper = state.inner().clone();
    let mut current: Option<thread::Thread> = None;
    let result = subscribe(
        "orchestration.subscribeThread",
        json!({"threadId": thread_id, "acceptTextDeltas": true}),
        cancel,
        move |value| {
            if value["kind"] == "snapshot" {
                let next = thread::Thread::from_snapshot(&value["projection"]);
                let mut summary = next.summary();
                summary["kind"] = json!("snapshot");
                current = Some(next);
                return events.send(summary).is_ok();
            }
            let Some(state) = current.as_mut() else {
                return true;
            };
            state
                .apply(&value)
                .iter()
                .all(|update| events.send(thread::encode(state, update)).is_ok())
        },
    )
    .await;
    stopper.release(&key, generation);
    Ok(result?)
}

#[tauri::command]
pub fn t3_unwatch(window: tauri::Window, state: tauri::State<'_, Arc<T3State>>, watch_id: String) {
    state.unwatch(&format!("{}:{watch_id}", window.label()));
}

#[tauri::command]
pub async fn t3_older_threads(
    settled_at: String,
    thread_id: Option<String>,
    limit: Option<u32>,
) -> Result<Value, String> {
    if settled_at.len() > 64 {
        return Err("Ungültiger Zeitpunkt".into());
    }
    if let Some(id) = &thread_id {
        valid_id(id, 200)?;
    }
    let limit = limit.unwrap_or(50).clamp(1, 50);
    let mut before = json!({"settledAt": settled_at});
    if let Some(id) = thread_id {
        before["threadId"] = json!(id);
    }
    let payload = json!({"before": before, "limit": limit});
    let value = client::with_endpoint(|endpoint| {
        let payload = payload.clone();
        async move { client::call(&endpoint, "orchestration.getOlderSettledThreads", payload).await }
    })
    .await?;
    let mut result = shell::older(&value);
    result["more"] = json!(value["threads"].as_array().map(Vec::len).unwrap_or(0) as u32 >= limit);
    Ok(result)
}

pub async fn defaults(
    endpoint: &Endpoint,
    project_id: &str,
) -> Result<(Value, String, Vec<String>), Error> {
    let projects = client::get(endpoint, "/api/projects").await?;
    let mut instances: Vec<String> = projects["projects"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|project| project["defaultModelSelection"]["instanceId"].as_str())
        .map(str::to_string)
        .collect();
    let project_default = projects["projects"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|project| project["id"] == project_id)
        .map(|project| project["defaultModelSelection"].clone())
        .filter(|selection| selection["instanceId"].is_string() && selection["model"].is_string());
    let shell = client::get(
        endpoint,
        "/api/orchestration/shell?omitOlderSettled=1&omitIdleSubagents=1",
    )
    .await?;
    let mut threads: Vec<&Value> = shell["threads"]
        .as_array()
        .or_else(|| shell["snapshot"]["threads"].as_array())
        .into_iter()
        .flatten()
        .filter(|thread| {
            thread["modelSelection"]["instanceId"].is_string()
                && thread["lineage"]["parentThreadId"].is_null()
        })
        .collect();
    threads.sort_by(|a, b| {
        let own = |thread: &Value| thread["projectId"] == project_id;
        own(b).cmp(&own(a)).then_with(|| {
            b["updatedAt"]
                .as_str()
                .unwrap_or_default()
                .cmp(a["updatedAt"].as_str().unwrap_or_default())
        })
    });
    instances.extend(
        threads
            .iter()
            .filter_map(|thread| thread["modelSelection"]["instanceId"].as_str())
            .map(str::to_string),
    );
    instances.sort();
    instances.dedup();
    let latest = threads.first();
    let selection = project_default
        .or_else(|| latest.map(|thread| thread["modelSelection"].clone()))
        .ok_or_else(|| {
            Error::Failed(
                "In T3 Code ist noch kein Modell gewählt. Einmal einen Thread in T3 Code starten."
                    .into(),
            )
        })?;
    let mode = latest
        .filter(|thread| thread["projectId"] == project_id)
        .and_then(|thread| thread["runtimeMode"].as_str())
        .unwrap_or("approval-required")
        .to_string();
    Ok((selection, mode, instances))
}

pub struct Launch<'a> {
    pub project_id: &'a str,
    pub text: &'a str,
    pub title: &'a str,
    pub runtime_mode: Option<&'a str>,
    pub model: &'a str,
    pub plan: bool,
}

pub fn model_override(selection: Value, model: &str, instances: &[String]) -> Value {
    let model = model.trim();
    if model.is_empty() || model.len() > 200 {
        return selection;
    }
    match model.split_once('/') {
        Some((instance, name))
            if !name.is_empty() && instances.iter().any(|known| known == instance) =>
        {
            json!({"instanceId": instance, "model": name})
        }
        _ => json!({"instanceId": selection["instanceId"], "model": model}),
    }
}

pub fn title_of(text: &str) -> String {
    let line = text
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("l8db");
    let title: String = line.chars().take(70).collect();
    if title.is_empty() {
        "l8db".into()
    } else {
        title
    }
}

pub async fn launch(endpoint: &Endpoint, launch: Launch<'_>) -> Result<String, Error> {
    let (selection, mode, instances) = defaults(endpoint, launch.project_id).await?;
    let selection = model_override(selection, launch.model, &instances);
    let runtime_mode = launch.runtime_mode.map(str::to_string).unwrap_or(mode);
    let value = client::call(
        endpoint,
        "orchestration.launchThread",
        json!({
            "commandId": client::uuid(),
            "projectId": launch.project_id,
            "title": if launch.title.trim().is_empty() { title_of(launch.text) } else { launch.title.chars().take(120).collect() },
            "generateTitle": launch.title.trim().is_empty(),
            "modelSelection": selection,
            "runtimeMode": runtime_mode,
            "interactionMode": if launch.plan { "plan" } else { "default" },
            "workspaceStrategy": {"type": "root"},
            "creationSource": "web",
            "initialMessage": {"messageId": client::uuid(), "text": launch.text, "attachments": []},
        }),
    )
    .await?;
    value["threadId"]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| Error::Failed("T3 Code hat keinen Thread angelegt.".into()))
}

pub async fn send(
    endpoint: &Endpoint,
    thread_id: &str,
    text: &str,
    queue: bool,
) -> Result<(), Error> {
    client::dispatch(
        endpoint,
        json!({
            "type": "message.dispatch",
            "threadId": thread_id,
            "messageId": client::uuid(),
            "text": text,
            "attachments": [],
            "createdBy": "user",
            "creationSource": "web",
            "deliveryIntent": "auto",
            "dispatchMode": {"type": if queue { "queue_after_active" } else { "start_immediately" }},
        }),
    )
    .await?;
    Ok(())
}

pub fn answers(raw: &Value) -> Value {
    let mut result = serde_json::Map::new();
    for (key, value) in raw.as_object().into_iter().flatten() {
        let text = match value {
            Value::String(text) => text.clone(),
            Value::Array(items) => items
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", "),
            Value::Object(_) => value["answers"]
                .as_array()
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .or_else(|| value["answer"].as_str().map(str::to_string))
                .unwrap_or_default(),
            other => other.to_string(),
        };
        result.insert(
            key.chars().take(2000).collect(),
            json!(text.chars().take(20_000).collect::<String>()),
        );
    }
    Value::Object(result)
}

pub async fn respond(
    endpoint: &Endpoint,
    thread_id: &str,
    request_id: &str,
    decision: Option<&str>,
    answers: Option<Value>,
) -> Result<(), Error> {
    let mut command = json!({
        "type": "runtime-request.respond",
        "threadId": thread_id,
        "requestId": request_id,
    });
    match (decision, answers) {
        (Some(decision), _) => command["decision"] = json!(decision),
        (None, Some(answers)) => command["answers"] = answers,
        (None, None) => {
            command = json!({"type": "thread.user-input.dismiss", "threadId": thread_id, "requestId": request_id})
        }
    }
    client::dispatch(endpoint, command).await?;
    Ok(())
}

pub async fn stop(endpoint: &Endpoint, thread_id: &str) -> Result<(), Error> {
    client::dispatch(
        endpoint,
        json!({"type": "thread.stop", "threadId": thread_id}),
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub async fn t3_launch(
    project_id: String,
    text: String,
    title: Option<String>,
    plan: Option<bool>,
) -> Result<String, String> {
    valid_id(&project_id, 200)?;
    valid_text(&text)?;
    let title = title.unwrap_or_default();
    Ok(client::with_endpoint(|endpoint| {
        let (project_id, text, title) = (project_id.clone(), text.clone(), title.clone());
        async move {
            launch(
                &endpoint,
                Launch {
                    project_id: &project_id,
                    text: &text,
                    title: &title,
                    runtime_mode: None,
                    model: "",
                    plan: plan.unwrap_or(false),
                },
            )
            .await
        }
    })
    .await?)
}

#[tauri::command]
pub async fn t3_send(thread_id: String, text: String, queue: Option<bool>) -> Result<(), String> {
    valid_id(&thread_id, 200)?;
    valid_text(&text)?;
    let queue = queue.unwrap_or(false);
    Ok(client::with_endpoint(|endpoint| {
        let (thread_id, text) = (thread_id.clone(), text.clone());
        async move { send(&endpoint, &thread_id, &text, queue).await }
    })
    .await?)
}

#[tauri::command]
pub async fn t3_respond(
    thread_id: String,
    request_id: String,
    decision: Option<String>,
    answers: Option<Value>,
) -> Result<(), String> {
    valid_id(&thread_id, 200)?;
    valid_id(&request_id, 2000)?;
    if let Some(decision) = &decision {
        if !DECISIONS.contains(&decision.as_str()) {
            return Err("Ungültige Entscheidung".into());
        }
    }
    let answers = answers.map(|raw| self::answers(&raw));
    Ok(client::with_endpoint(|endpoint| {
        let (thread_id, request_id, decision, answers) = (
            thread_id.clone(),
            request_id.clone(),
            decision.clone(),
            answers.clone(),
        );
        async move {
            respond(
                &endpoint,
                &thread_id,
                &request_id,
                decision.as_deref(),
                answers,
            )
            .await
        }
    })
    .await?)
}

#[tauri::command]
pub async fn t3_stop(thread_id: String) -> Result<(), String> {
    valid_id(&thread_id, 200)?;
    Ok(client::with_endpoint(|endpoint| {
        let thread_id = thread_id.clone();
        async move { stop(&endpoint, &thread_id).await }
    })
    .await?)
}

pub fn deep_link(environment_id: &str, thread_id: Option<&str>) -> Result<String, String> {
    valid_id(environment_id, 200)?;
    match thread_id {
        Some(thread_id) => {
            valid_id(thread_id, 200)?;
            Ok(format!("t3code://threads/{environment_id}/{thread_id}"))
        }
        None => Ok("t3code://new".into()),
    }
}

#[tauri::command]
pub async fn t3_open(app: tauri::AppHandle, thread_id: Option<String>) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let home = client::home();
    let port = client::port(&home).await?;
    let descriptor = client::descriptor(port).await?;
    let environment = descriptor["environmentId"].as_str().unwrap_or_default();
    let url = deep_link(environment, thread_id.as_deref())?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|_| "T3 Code konnte nicht geöffnet werden.".to_string())
}

pub fn project_for<'a>(projects: &'a [Value], cwd: &Path) -> Option<&'a Value> {
    projects
        .iter()
        .filter(|project| {
            let root = project["root"].as_str().unwrap_or_default();
            !root.is_empty() && cwd.starts_with(Path::new(root))
        })
        .max_by_key(|project| project["root"].as_str().unwrap_or_default().len())
}

pub async fn ensure_project(endpoint: &Endpoint, cwd: &Path) -> Result<String, Error> {
    let list = projects(endpoint).await?;
    if let Some(project) = project_for(&list, cwd) {
        return Ok(project["id"].as_str().unwrap_or_default().to_string());
    }
    let id = client::uuid();
    client::call(
        endpoint,
        "projects.mutate",
        json!({
            "type": "project.create",
            "commandId": client::uuid(),
            "projectId": id,
            "title": "l8db KI",
            "workspaceRoot": cwd.to_string_lossy(),
        }),
    )
    .await?;
    Ok(id)
}

#[tauri::command]
pub async fn t3_handoff(cwd: String, text: String, title: String) -> Result<String, String> {
    valid_text(&text)?;
    let cwd = Path::new(&cwd)
        .canonicalize()
        .map_err(|_| "Arbeitsordner nicht verfügbar")?;
    if !cwd.is_dir() {
        return Err("Arbeitsordner ist kein Verzeichnis".into());
    }
    let endpoint = assistant::connect().await?;
    let project_id = ensure_project(&endpoint, &cwd).await?;
    Ok(launch(
        &endpoint,
        Launch {
            project_id: &project_id,
            text: &text,
            title: &title,
            runtime_mode: Some("approval-required"),
            model: "",
            plan: false,
        },
    )
    .await?)
}
