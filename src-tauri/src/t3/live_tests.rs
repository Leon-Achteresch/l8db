use super::assistant;
use super::client::{self, Endpoint};
use crate::ai::runtime::{AiState, Run};
use crate::ai::types::{Message, Profile, RunRequest};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::sync::watch;

fn model() -> String {
    std::env::var("L8DB_E2E_T3_MODEL").unwrap_or_else(|_| "claudeAgent/claude-haiku-5-5".into())
}

fn fixture() -> (Arc<Run>, Arc<Mutex<Vec<Value>>>) {
    let state = Arc::new(AiState::default());
    let events = Arc::new(Mutex::new(vec![]));
    let captured = events.clone();
    let approvals = state.clone();
    let channel = Channel::new(move |body| {
        let InvokeResponseBody::Json(body) = body else {
            return Ok(());
        };
        let event: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
        if event["kind"] == "approval" || event["kind"] == "input" {
            let key = format!(
                "live:live-run:{}",
                event["data"]["id"].as_str().unwrap_or_default()
            );
            let answer = if event["kind"] == "approval" {
                json!(true)
            } else {
                json!({"answers": {}})
            };
            if let Some(sender) = approvals.approvals.lock().unwrap().remove(&key) {
                let _ = sender.send(answer);
            }
        }
        eprintln!(
            "event {}",
            event.to_string().chars().take(160).collect::<String>()
        );
        captured.lock().unwrap().push(event);
        Ok(())
    });
    (
        Arc::new(Run {
            scope: Default::default(),
            id: "live-run".into(),
            owner: "live".into(),
            plan_only: false,
            approval: String::new(),
            state,
            channel,
        }),
        events,
    )
}

fn request(
    cwd: &str,
    session: Option<&str>,
    messages: &[(&str, &str)],
    approval: &str,
) -> RunRequest {
    RunRequest {
        run_id: "live-run".into(),
        profile: Profile {
            id: "t3".into(),
            provider: "t3".into(),
            binary: String::new(),
            home: String::new(),
            endpoint: String::new(),
            model: model(),
            effort: String::new(),
            fast: false,
            mode: String::new(),
            approval: approval.into(),
            config: Default::default(),
            pricing: None,
        },
        cwd: cwd.into(),
        session_id: session.map(str::to_string),
        messages: messages
            .iter()
            .map(|(role, text)| Message {
                role: role.to_string(),
                text: text.to_string(),
                ..Message::default()
            })
            .collect(),
        connections: vec![],
        active_id: None,
        skills: vec![],
        servers: vec![],
        allow_writes: false,
        allow_ddl: false,
        attachments: vec![],
    }
}

fn text(events: &Arc<Mutex<Vec<Value>>>) -> String {
    events
        .lock()
        .unwrap()
        .iter()
        .filter(|event| event["kind"] == "text")
        .filter_map(|event| event["data"]["delta"].as_str().map(str::to_string))
        .collect()
}

fn session(events: &Arc<Mutex<Vec<Value>>>) -> Option<String> {
    events
        .lock()
        .unwrap()
        .iter()
        .find(|event| event["kind"] == "session")
        .and_then(|event| event["data"]["sessionId"].as_str().map(str::to_string))
}

async fn cleanup(endpoint: &Endpoint, threads: &[String], project: Option<&str>) {
    for thread in threads {
        let _ = super::stop(endpoint, thread).await;
        let result = client::dispatch(
            endpoint,
            json!({"type": "thread.delete", "threadId": thread}),
        )
        .await;
        eprintln!("delete thread {thread}: {:?}", result.map(|_| ()));
    }
    if let Some(project) = project {
        let result = client::call(
            endpoint,
            "projects.mutate",
            json!({"type": "project.delete", "commandId": client::uuid(), "projectId": project, "force": true}),
        )
        .await;
        eprintln!("delete project {project}: {:?}", result.map(|_| ()));
    }
}

#[tokio::test]
#[ignore = "needs a running T3 Code desktop app and spends model tokens"]
async fn live_t3_end_to_end() {
    let home = client::home();
    let status = super::status_at(&home).await;
    assert!(
        status.installed && status.running,
        "T3 Code muss laufen: {:?}",
        status.error
    );
    let port = client::port(&home).await.unwrap();
    let access = client::issue_session(&home, "20m").await.unwrap();
    let endpoint = Endpoint {
        port,
        token: access.token.clone(),
    };
    let workspace = std::env::temp_dir().join(format!("l8db-t3-e2e-{}", std::process::id()));
    tokio::fs::create_dir_all(&workspace).await.unwrap();
    let cwd = workspace.canonicalize().unwrap();
    let cwd_text = cwd.to_string_lossy().to_string();
    let mut threads: Vec<String> = vec![];
    let mut project: Option<String> = None;
    let outcome = async {
        let started = Instant::now();
        let projects = super::projects(&endpoint).await.map_err(|error| error.message())?;
        eprintln!("projects {} in {:?}", projects.len(), started.elapsed());
        assert!(!projects.is_empty());

        let (cancel, cancelled) = watch::channel(false);
        let mut first: Option<Value> = None;
        let mut shell = super::shell::Shell::default();
        let started = Instant::now();
        super::pump(endpoint.clone(), "orchestration.subscribeShell", json!({"omitOlderSettled": true, "omitIdleSubagents": true}), cancelled, |value| {
            for update in shell.apply(&value) {
                if update["kind"] == "snapshot" {
                    first = Some(update);
                    return false;
                }
            }
            true
        })
        .await
        .map_err(|error| error.message())?;
        drop(cancel);
        let snapshot = first.ok_or("kein Shell-Snapshot")?;
        eprintln!("shell snapshot: {} threads, {} projects in {:?}", snapshot["threads"].as_array().map(Vec::len).unwrap_or(0), snapshot["projects"].as_array().map(Vec::len).unwrap_or(0), started.elapsed());

        let (run, events) = fixture();
        let started = Instant::now();
        assistant::run_with(&endpoint, &request(&cwd_text, None, &[("user", "Antworte exakt mit dem Wort PONG und sonst nichts.")], "all"), "", &run).await?;
        let thread_id = session(&events).ok_or("keine Thread-ID")?;
        threads.push(thread_id.clone());
        project = super::projects(&endpoint).await.ok().and_then(|list| super::project_for(&list, &cwd).and_then(|entry| entry["id"].as_str().map(str::to_string)));
        let answer = text(&events);
        eprintln!("turn 1 in {:?}: {answer:?}", started.elapsed());
        assert!(answer.contains("PONG"), "Antwort: {answer}");

        let (run, events) = fixture();
        let started = Instant::now();
        assistant::run_with(&endpoint, &request(&cwd_text, Some(&thread_id), &[("user", "Antworte exakt mit dem Wort PONG und sonst nichts."), ("assistant", &answer), ("user", "Antworte jetzt exakt mit dem Wort PING und sonst nichts.")], ""), "", &run).await?;
        let second = text(&events);
        eprintln!("turn 2 in {:?}: {second:?}", started.elapsed());
        assert!(second.contains("PING"), "Antwort: {second}");
        assert!(!second.contains("PONG"));
        assert!(session(&events).is_none());
        let listing = super::client::get(&endpoint, "/api/orchestration/shell?omitOlderSettled=1&omitIdleSubagents=1").await.map_err(|error| error.message())?;
        let mode = listing["threads"].as_array().into_iter().flatten().find(|thread| thread["id"] == thread_id.as_str()).map(|thread| thread["runtimeMode"].clone()).unwrap_or_default();
        eprintln!("turn 2 runtime mode: {mode}");
        assert_eq!(mode, "approval-required");

        let (run, events) = fixture();
        let started = Instant::now();
        assistant::run_with(&endpoint, &request(&cwd_text, None, &[("user", "Führe im Terminal genau den Befehl `echo l8db-e2e-ok` aus und antworte danach nur mit seiner Ausgabe.")], ""), "", &run).await?;
        let approval_thread = session(&events).ok_or("keine Thread-ID")?;
        threads.push(approval_thread.clone());
        let kinds: Vec<String> = events.lock().unwrap().iter().map(|event| event["kind"].as_str().unwrap_or_default().to_string()).collect();
        let third = text(&events);
        eprintln!("approval turn in {:?}: kinds {kinds:?} answer {third:?}", started.elapsed());
        assert!(kinds.iter().any(|kind| kind == "tool"));
        assert!(third.contains("l8db-e2e-ok"), "Antwort: {third}");

        let (cancel, cancelled) = watch::channel(false);
        let mut condensed: Option<Value> = None;
        let started = Instant::now();
        super::pump(endpoint.clone(), "orchestration.subscribeThread", json!({"threadId": thread_id, "acceptTextDeltas": true}), cancelled, |value| {
            if value["kind"] == "snapshot" {
                condensed = Some(super::thread::Thread::from_snapshot(&value["projection"]).summary());
                return false;
            }
            true
        })
        .await
        .map_err(|error| error.message())?;
        drop(cancel);
        let condensed = condensed.ok_or("kein Thread-Snapshot")?;
        let kinds: Vec<&str> = condensed["items"].as_array().into_iter().flatten().filter_map(|item| item["kind"].as_str()).collect();
        eprintln!("thread items {kinds:?} in {:?}", started.elapsed());
        assert!(started.elapsed() < Duration::from_secs(10), "Abo endet nicht nach dem Snapshot");
        assert!(kinds.iter().filter(|kind| **kind == "user").count() >= 2);
        assert!(kinds.iter().filter(|kind| **kind == "assistant").count() >= 2);
        assert_eq!(condensed["thread"]["running"], false);

        super::send(&endpoint, &thread_id, "Schreibe ohne Werkzeuge direkt als Text die Zahlen von 1 bis 400 aus, jede Zahl in einer eigenen Zeile.", false).await.map_err(|error| error.message())?;
        let (cancel, cancelled) = watch::channel(false);
        let mut state: Option<super::thread::Thread> = None;
        let mut stopped = false;
        let mut stop_sent = false;
        let started = Instant::now();
        let deadline = Instant::now() + Duration::from_secs(120);
        let stopper = endpoint.clone();
        let target = thread_id.clone();
        let (stop_tx, mut stop_rx) = tokio::sync::mpsc::unbounded_channel::<()>();
        let stop_task = tokio::spawn(async move {
            if stop_rx.recv().await.is_some() {
                super::stop(&stopper, &target).await.map_err(|error| error.message())
            } else {
                Ok(())
            }
        });
        let watched = super::pump(endpoint.clone(), "orchestration.subscribeThread", json!({"threadId": thread_id, "acceptTextDeltas": true}), cancelled, |value| {
            if Instant::now() > deadline {
                return false;
            }
            if value["kind"] == "snapshot" {
                state = Some(super::thread::Thread::from_snapshot(&value["projection"]));
                return true;
            }
            let Some(current) = state.as_mut() else { return true };
            current.apply(&value);
            let streaming = current.items.iter().any(|item| item.kind == "assistant" && item.text.contains("\n5"));
            let working = current.meta["running"] == true && started.elapsed() > Duration::from_secs(3);
            if (streaming || working) && !stop_sent {
                stop_sent = true;
                let _ = stop_tx.send(());
            }
            if stop_sent && current.meta["running"] == false {
                stopped = true;
                return false;
            }
            true
        });
        tokio::time::timeout(Duration::from_secs(150), watched)
            .await
            .map_err(|_| "Stopp-Abo hängt".to_string())?
            .map_err(|error| error.message())?;
        drop(cancel);
        stop_task.await.map_err(|error| error.to_string())??;
        eprintln!("stop after {:?}: stopped={stopped}", started.elapsed());
        assert!(stop_sent, "Lauf hat nicht gestreamt");
        assert!(stopped, "Lauf wurde nicht gestoppt");
        Ok::<(), String>(())
    }
    .await;
    cleanup(&endpoint, &threads, project.as_deref()).await;
    let _ = client::revoke(&home, &access).await;
    let _ = tokio::fs::remove_dir_all(&workspace).await;
    outcome.unwrap();
}
