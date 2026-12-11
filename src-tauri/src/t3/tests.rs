use super::assistant::{self, Action, Mapper};
use super::client::{self, Endpoint, Error};
use super::shell::{self, Shell};
use super::thread::{self, Thread, Update};
use crate::ai::runtime::{AiState, Run};
use crate::ai::types::{Message, Profile, RunRequest};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::net::Ipv4Addr;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::ipc::{Channel, InvokeResponseBody};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, watch, Notify};
use tokio_tungstenite::tungstenite::Message as Frame;

fn raw_item(id: &str, run: i64, ordinal: i64, kind: &str, extra: Value) -> Value {
    let mut item = json!({
        "id": id,
        "threadId": "thread-1",
        "runId": format!("run:thread:thread-1:ordinal:{run}"),
        "ordinal": ordinal,
        "status": "completed",
        "title": null,
        "type": kind,
    });
    for (key, value) in extra.as_object().into_iter().flatten() {
        item[key] = value.clone();
    }
    item
}

fn raw_run(ordinal: i64, status: &str) -> Value {
    json!({"id": format!("run:thread:thread-1:ordinal:{ordinal}"), "ordinal": ordinal, "status": status})
}

fn projection(runs: Vec<Value>, items: Vec<Value>) -> Value {
    json!({
        "thread": {"id": "thread-1", "projectId": "project-1", "title": "Bestellungen prüfen", "status": "completed", "modelSelection": {"instanceId": "claude", "model": "claude-haiku-5-5"}},
        "runs": runs,
        "runtimeRequests": [],
        "turnItems": items.clone(),
        "visibleTurnItems": items.iter().map(|item| json!({"item": item})).collect::<Vec<_>>(),
    })
}

fn event(kind: &str, payload: Value) -> Value {
    json!({"kind": "event", "sequence": 1, "event": {"id": "event-1", "threadId": "thread-1", "type": kind, "payload": payload}})
}

#[test]
fn runtime_port_accepts_only_local_http_servers() {
    assert_eq!(
        client::runtime_port(r#"{"origin":"http://127.0.0.1:3773"}"#),
        Ok(3773)
    );
    assert_eq!(
        client::runtime_port(r#"{"origin":"http://localhost:4000"}"#),
        Ok(4000)
    );
    assert!(client::runtime_port(r#"{"origin":"http://[::1]:4001"}"#).is_err());
    assert!(client::runtime_port(r#"{"origin":"http://127.0.0.2:4001"}"#).is_err());
    assert!(client::runtime_port(r#"{"origin":"http://db.example.com:3773"}"#).is_err());
    assert!(client::runtime_port(r#"{"origin":"https://127.0.0.1:3773"}"#).is_err());
    assert!(client::runtime_port(r#"{"origin":"http://10.0.0.5:3773"}"#).is_err());
    assert!(client::runtime_port("not json").is_err());
    assert!(client::runtime_port("{}").is_err());
}

#[test]
fn session_output_needs_token_and_session_id() {
    let session = client::parse_session(
        "{\"sessionId\":\"s-1\",\"token\":\"abc\",\"expiresAt\":\"2027-01-10T00:00:00Z\"}\n",
    )
    .unwrap();
    assert_eq!(session.token, "abc");
    assert_eq!(session.session_id, "s-1");
    assert!(client::parse_session("{\"sessionId\":\"s-1\"}").is_err());
    assert!(client::parse_session("Token: abc").is_err());
}

#[test]
fn frames_failures_and_ids_are_parsed() {
    assert_eq!(
        client::frames("[{\"_tag\":\"Pong\"},{\"_tag\":\"Ack\"}]").len(),
        2
    );
    assert_eq!(client::frames("{\"_tag\":\"Pong\"}").len(), 1);
    assert!(client::frames("garbage").is_empty());
    let message = client::failure(
        &json!({"_tag": "Failure", "cause": [{"_tag": "Fail", "error": {"_tag": "ThreadNotFound", "message": "Thread fehlt\nDetails"}}]}),
    );
    assert_eq!(message, "T3 Code: Thread fehlt");
    assert_eq!(
        client::failure(&json!({"cause": [{"_tag": "Die", "defect": "Expected object"}]})),
        "T3 Code: Expected object"
    );
    let id = client::uuid();
    assert_eq!(id.len(), 36);
    assert_eq!(&id[14..15], "4");
    assert!(matches!(&id[19..20], "8" | "9" | "a" | "b"));
    assert_ne!(client::uuid(), id);
    assert!(super::valid_id("c8ed1c33-83fc-4f56-9955-9201fa00cb7a", 200).is_ok());
    assert!(super::valid_id("runtime-request:provider:claude:x%3Ay", 2000).is_ok());
    assert!(super::valid_id("a b", 200).is_err());
    assert!(super::valid_id("../etc", 200).is_err());
    assert!(super::valid_id("", 200).is_err());
    assert_eq!(
        super::deep_link("env-1", Some("thread-1")).unwrap(),
        "t3code://threads/env-1/thread-1"
    );
    assert!(super::deep_link("env-1", Some("x?y=1")).is_err());
    assert_eq!(
        super::title_of("\n  Zeig mir die Tabelle ORDERS\nmehr"),
        "Zeig mir die Tabelle ORDERS"
    );
    assert_eq!(super::title_of(&"x".repeat(200)).chars().count(), 70);
}

#[test]
fn answers_are_flattened_to_strings() {
    let answers = super::answers(&json!({
        "Welche Tabelle?": "ORDERS",
        "Welche Spalten?": {"answers": ["ID", "TOTAL"]},
        "Liste": ["A", "B"],
        "Zahl": 3,
    }));
    assert_eq!(answers["Welche Tabelle?"], "ORDERS");
    assert_eq!(answers["Welche Spalten?"], "ID, TOTAL");
    assert_eq!(answers["Liste"], "A, B");
    assert_eq!(answers["Zahl"], "3");
}

#[test]
fn project_for_picks_the_deepest_matching_root() {
    let projects = vec![
        json!({"id": "a", "root": "/work"}),
        json!({"id": "b", "root": "/work/shop"}),
        json!({"id": "c", "root": "/work/shop-old"}),
        json!({"id": "d", "root": ""}),
    ];
    assert_eq!(
        super::project_for(&projects, Path::new("/work/shop/api")).unwrap()["id"],
        "b"
    );
    assert_eq!(
        super::project_for(&projects, Path::new("/work/other")).unwrap()["id"],
        "a"
    );
    assert!(super::project_for(&projects, Path::new("/elsewhere")).is_none());
}

#[test]
fn shell_snapshot_enrichment_patches_and_archive() {
    let mut shell = Shell::default();
    let base = json!({"kind": "snapshot", "snapshot": {
        "projects": [{"id": "p1", "title": "Shop", "workspaceRoot": "/work/shop"}, {"id": "p2", "title": "Alt", "workspaceRoot": "/old", "deletedAt": "2026-01-01"}],
        "threads": [
            {"id": "t1", "projectId": "p1", "title": "Erster", "status": "completed", "updatedAt": "2026-12-01T00:00:00Z", "lineage": {"parentThreadId": null}, "modelSelection": {"model": "m"}},
            {"id": "t2", "projectId": "p1", "title": "Zweiter", "status": "running", "activeRunId": "r", "updatedAt": "2026-12-02T00:00:00Z", "lineage": {"parentThreadId": null}, "pendingRuntimeRequest": {"id": "q"}},
            {"id": "t3", "projectId": "p1", "title": "Kind", "status": "running", "updatedAt": "2026-12-03T00:00:00Z", "lineage": {"parentThreadId": "t2"}}
        ],
        "olderSettled": {"before": "2026-11-01T00:00:00Z"}
    }});
    let out = shell.apply(&base);
    assert_eq!(out.len(), 1);
    let snapshot = &out[0];
    assert_eq!(snapshot["kind"], "snapshot");
    assert_eq!(snapshot["projects"].as_array().unwrap().len(), 1);
    let threads = snapshot["threads"].as_array().unwrap();
    assert_eq!(threads.len(), 2);
    assert_eq!(threads[0]["id"], "t2");
    assert_eq!(threads[0]["running"], true);
    assert_eq!(threads[0]["waiting"], true);
    assert_eq!(threads[1]["model"], "m");
    assert_eq!(snapshot["older"], "2026-11-01T00:00:00Z");

    let enrichment = json!({"kind": "snapshot", "resolvedRepositoryIdentityRoots": {}, "snapshot": {"projects": [{"id": "p1", "title": "Shop neu", "workspaceRoot": "/work/shop"}], "threads": []}});
    let out = shell.apply(&enrichment);
    assert_eq!(
        out,
        vec![
            json!({"kind": "projects", "projects": [{"id": "p1", "title": "Shop neu", "root": "/work/shop"}]})
        ]
    );

    let out = shell.apply(&json!({"kind": "thread.patched", "location": "active", "threadId": "t1", "patch": {"title": "Umbenannt", "status": "running", "activeRunId": "r2"}}));
    assert_eq!(out[0]["thread"]["title"], "Umbenannt");
    assert_eq!(out[0]["thread"]["running"], true);
    assert!(shell
        .apply(&json!({"kind": "thread.patched", "threadId": "unknown", "patch": {}}))
        .is_empty());

    let out = shell
        .apply(&json!({"kind": "thread.updated", "location": "archive", "thread": {"id": "t1"}}));
    assert_eq!(out, vec![json!({"kind": "removed", "id": "t1"})]);
    let out = shell.apply(&json!({"kind": "thread.updated", "location": "active", "thread": {"id": "t4", "projectId": "p1", "title": "Neu", "status": "idle", "lineage": {"parentThreadId": null}}}));
    assert_eq!(out[0]["thread"]["id"], "t4");
    assert_eq!(
        shell.apply(&json!({"kind": "thread.removed", "threadId": "t4"})),
        vec![json!({"kind": "removed", "id": "t4"})]
    );
    assert_eq!(
        shell.apply(&json!({"kind": "project.removed", "projectId": "p1"})),
        vec![json!({"kind": "projectRemoved", "id": "p1"})]
    );
    assert_eq!(
        shell.apply(&json!({"kind": "snapshot-required"})),
        vec![json!({"kind": "resync"})]
    );
    assert!(shell
        .apply(&json!({"kind": "cursor", "sequence": 9}))
        .is_empty());

    let older = shell::older(
        &json!({"threads": [{"id": "o1", "projectId": "p1", "title": "Alt", "status": "completed", "settledAt": "2026-10-01T00:00:00Z", "lineage": {"parentThreadId": null}}]}),
    );
    assert_eq!(older["threads"][0]["id"], "o1");
    assert_eq!(
        older["next"],
        json!({"settledAt": "2026-10-01T00:00:00Z", "threadId": "o1"})
    );
}

#[test]
fn thread_items_cover_every_visible_kind() {
    let items = vec![
        raw_item(
            "u",
            1,
            1,
            "user_message",
            json!({"text": "Wie viele ORDERS?"}),
        ),
        raw_item("r", 1, 2, "reasoning", json!({"text": "Ich zähle."})),
        raw_item(
            "c",
            1,
            3,
            "command_execution",
            json!({"input": "ls", "output": "a\nb", "exitCode": 2}),
        ),
        raw_item(
            "f",
            1,
            4,
            "file_change",
            json!({"fileName": "a.sql", "additions": 3, "deletions": 1, "diffStr": "+x"}),
        ),
        raw_item(
            "d",
            1,
            5,
            "dynamic_tool",
            json!({"toolName": "mcp__l8db__query", "input": {"sql": "select 1"}}),
        ),
        raw_item(
            "ap",
            1,
            6,
            "approval_request",
            json!({"status": "pending", "requestId": "req-1", "requestKind": "command", "prompt": "rm -rf build", "options": [{"decision": "accept", "label": "Ja"}]}),
        ),
        raw_item(
            "q",
            1,
            7,
            "user_input_request",
            json!({"status": "pending", "requestId": "req-2", "questions": [{"id": "q1", "question": "Welche?", "options": [{"label": "A"}]}]}),
        ),
        raw_item(
            "p",
            1,
            8,
            "todo_list",
            json!({"items": [{"content": "Zählen", "status": "completed"}, {"content": "Antworten", "status": "pending"}]}),
        ),
        raw_item(
            "e",
            1,
            9,
            "error",
            json!({"failure": {"message": "Limit erreicht"}}),
        ),
        raw_item(
            "n",
            1,
            10,
            "notification",
            json!({"summary": "Subagent fertig"}),
        ),
        raw_item(
            "a",
            1,
            11,
            "assistant_message",
            json!({"text": "42 Zeilen.", "messageId": "m-1"}),
        ),
        raw_item("x", 1, 12, "checkpoint", json!({})),
    ];
    let thread = Thread::from_snapshot(&projection(vec![raw_run(1, "running")], items));
    let kinds: Vec<&str> = thread.items.iter().map(|item| item.kind.as_str()).collect();
    assert_eq!(
        kinds,
        [
            "user",
            "reasoning",
            "command",
            "file",
            "tool",
            "approval",
            "question",
            "plan",
            "error",
            "notice",
            "assistant"
        ]
    );
    assert_eq!(thread.items[2].status, "failed");
    assert_eq!(thread.items[2].detail, "a\nb");
    assert_eq!(thread.items[3].text, "+3 −1");
    assert_eq!(thread.items[4].title, "mcp__l8db__query");
    assert!(thread.items[4].text.contains("select 1"));
    assert!(thread.items[5].open);
    assert_eq!(thread.items[5].title, "Befehl ausführen?");
    assert!(thread.items[6].open);
    assert_eq!(thread.items[7].text, "- [x] Zählen\n- [ ] Antworten");
    assert_eq!(thread.items[8].text, "Limit erreicht");
    assert_eq!(thread.meta["running"], true);
    assert_eq!(thread.meta["waiting"], true);
    assert_eq!(thread.meta["title"], "Bestellungen prüfen");
    let summary = thread.summary();
    assert_eq!(summary["items"].as_array().unwrap().len(), 11);
    assert!(summary["items"][10].get("messageId").is_none());
}

#[test]
fn thread_snapshot_and_inserts_stay_bounded() {
    let items: Vec<Value> = (0..1500)
        .map(|index| {
            raw_item(
                &format!("i{index}"),
                1,
                index,
                "assistant_message",
                json!({"text": "x".repeat(50)}),
            )
        })
        .collect();
    let mut thread = Thread::from_snapshot(&projection(vec![raw_run(1, "completed")], items));
    assert_eq!(thread.items.len(), thread::MAX_ITEMS);
    assert_eq!(thread.hidden, 1100);
    assert_eq!(thread.items[0].id, "i1100");
    for index in 1500..1600 {
        thread.apply(&event(
            "turn-item.updated",
            raw_item(
                &format!("i{index}"),
                1,
                index,
                "assistant_message",
                json!({"text": "y"}),
            ),
        ));
    }
    assert_eq!(thread.items.len(), thread::MAX_ITEMS);
    assert_eq!(thread.hidden, 1200);
    assert_eq!(thread.items.last().unwrap().id, "i1599");
    let huge = "z".repeat(1_000_000);
    thread.apply(&event(
        "turn-item.updated",
        raw_item("big", 1, 2000, "assistant_message", json!({"text": huge})),
    ));
    assert!(thread.items.last().unwrap().text.len() <= 200_004);
}

#[test]
fn text_deltas_respect_utf16_offsets_and_pending_items() {
    let mut thread = Thread::from_snapshot(&projection(vec![raw_run(1, "running")], vec![]));
    let pending = thread.apply(&json!({"kind": "text-delta", "target": "turn-item", "id": "a", "offset": 0, "chunk": "Grüße 😀"}));
    assert!(pending.is_empty());
    let updates = thread.apply(&event(
        "turn-item.updated",
        raw_item(
            "a",
            1,
            1,
            "assistant_message",
            json!({"status": "running", "text": "", "streaming": true}),
        ),
    ));
    assert!(matches!(&updates[0], Update::Item(item) if item.text == "Grüße 😀"));
    let updates = thread.apply(&json!({"kind": "text-delta", "target": "turn-item", "id": "a", "offset": 8, "chunk": " und mehr"}));
    assert_eq!(
        updates,
        vec![Update::Text {
            id: "a".into(),
            offset: 8,
            chunk: " und mehr".into()
        }]
    );
    assert_eq!(thread.items[0].text, "Grüße 😀 und mehr");
    assert!(thread.apply(&json!({"kind": "text-delta", "target": "turn-item", "id": "a", "offset": 7, "chunk": "x"})).is_empty());
    assert!(thread.apply(&json!({"kind": "text-delta", "target": "turn-item", "id": "a", "offset": 99, "chunk": "x"})).is_empty());
    let updates = thread.apply(
        &json!({"kind": "text-delta", "target": "turn-item", "id": "a", "offset": 6, "chunk": "!"}),
    );
    assert_eq!(updates.len(), 1);
    assert_eq!(thread.items[0].text, "Grüße !");
    thread.apply(&event(
        "turn-item.updated",
        raw_item(
            "a",
            1,
            1,
            "assistant_message",
            json!({"status": "running", "text": "Grüße", "streaming": true, "messageId": "m-a"}),
        ),
    ));
    assert_eq!(thread.items[0].text, "Grüße !");
    let updates = thread.apply(
        &json!({"kind": "text-delta", "target": "message", "id": "m-a", "offset": 7, "chunk": "?"}),
    );
    assert_eq!(updates.len(), 1);
    assert_eq!(thread.items[0].text, "Grüße !?");
    thread.apply(&event(
        "turn-item.updated",
        raw_item(
            "a",
            1,
            1,
            "assistant_message",
            json!({"status": "completed", "text": "Fertig."}),
        ),
    ));
    assert_eq!(thread.items[0].text, "Fertig.");
}

#[test]
fn message_deltas_before_their_item_are_kept() {
    let mut thread = Thread::from_snapshot(&projection(vec![raw_run(1, "running")], vec![]));
    assert!(thread
        .apply(&json!({"kind": "text-delta", "target": "message", "id": "m-b", "offset": 0, "chunk": "Hallo"}))
        .is_empty());
    let updates = thread.apply(&event(
        "turn-item.updated",
        raw_item(
            "b",
            1,
            1,
            "assistant_message",
            json!({"status": "running", "text": "", "streaming": true, "messageId": "m-b"}),
        ),
    ));
    assert!(matches!(&updates[0], Update::Item(item) if item.text == "Hallo"));
    let updates = thread.apply(
        &json!({"kind": "text-delta", "target": "message", "id": "m-b", "offset": 5, "chunk": " Welt"}),
    );
    assert_eq!(updates.len(), 1);
    assert_eq!(thread.items[0].text, "Hallo Welt");
}

#[test]
fn unwatch_before_register_cancels_and_release_keeps_newer_watches() {
    let state = super::T3State::default();
    state.unwatch("main:w1");
    assert!(state.register("main:w1").unwrap().is_none());
    let (first, old) = state.register("main:w1").unwrap().unwrap();
    let (second, new) = state.register("main:w1").unwrap().unwrap();
    assert!(*first.borrow());
    state.release("main:w1", old);
    state.unwatch("main:w1");
    assert!(*second.borrow());
    state.release("main:w1", new);
    for index in 0..1000 {
        state.unwatch(&format!("main:gone-{index}"));
    }
    let (third, _) = state.register("other:w2").unwrap().unwrap();
    state.cancel("other");
    assert!(*third.borrow());
}

#[test]
fn requests_close_and_runs_update_the_meta() {
    let mut thread = Thread::from_snapshot(&projection(
        vec![raw_run(1, "running")],
        vec![raw_item(
            "ap",
            1,
            1,
            "approval_request",
            json!({"status": "pending", "requestId": "req-1"}),
        )],
    ));
    assert_eq!(thread.meta["waiting"], true);
    let updates = thread.apply(&event(
        "runtime-request.updated",
        json!({"id": "req-1", "status": "resolved"}),
    ));
    assert!(updates
        .iter()
        .any(|update| matches!(update, Update::Item(item) if !item.open)));
    assert!(updates.contains(&Update::Meta));
    assert_eq!(thread.meta["waiting"], false);
    let updates = thread.apply(&event("run.updated", raw_run(1, "completed")));
    assert_eq!(updates, vec![Update::Meta]);
    assert_eq!(thread.meta["running"], false);
    assert!(thread
        .apply(&event("run.updated", raw_run(1, "completed")))
        .is_empty());
    thread.apply(&event("run.created", raw_run(2, "queued")));
    assert_eq!(thread.max_run_ordinal(), 2);
    assert_eq!(thread.meta["running"], true);
    assert_eq!(thread::encode(&thread, &Update::Meta)["kind"], "thread");
    assert!(thread
        .apply(&json!({"kind": "unknown-event", "eventType": "x"}))
        .is_empty());
}

#[test]
fn mapper_streams_only_the_new_run() {
    let mut mapper = Mapper::new(1);
    let mut old = thread::item(&raw_item(
        "old",
        1,
        1,
        "assistant_message",
        json!({"text": "alt"}),
    ))
    .unwrap();
    assert!(mapper.map(&old).is_empty());
    old.text.push('!');
    assert!(mapper.map(&old).is_empty());
    let mut text = thread::item(&raw_item(
        "a1",
        2,
        1,
        "assistant_message",
        json!({"text": "Hal", "status": "running"}),
    ))
    .unwrap();
    let emitted = |actions: Vec<Action>| -> Vec<(String, Value)> {
        actions
            .into_iter()
            .filter_map(|action| match action {
                Action::Emit(kind, data) => Some((kind.to_string(), data)),
                _ => None,
            })
            .collect()
    };
    assert_eq!(
        emitted(mapper.map(&text)),
        vec![("text".to_string(), json!({"delta": "Hal"}))]
    );
    text.text.push_str("lo");
    assert_eq!(
        emitted(mapper.map(&text)),
        vec![("text".to_string(), json!({"delta": "lo"}))]
    );
    assert!(mapper.map(&text).is_empty());
    let mut command = thread::item(&raw_item(
        "c1",
        2,
        2,
        "command_execution",
        json!({"input": "ls", "status": "running"}),
    ))
    .unwrap();
    let events = emitted(mapper.map(&command));
    assert_eq!(events[0].1["status"], "running");
    assert_eq!(events[0].1["arguments"]["command"], "ls");
    assert!(mapper.map(&command).is_empty());
    command.status = "completed".into();
    assert_eq!(emitted(mapper.map(&command))[0].1["status"], "completed");
    let second = thread::item(&raw_item(
        "a2",
        2,
        3,
        "assistant_message",
        json!({"text": "Fertig"}),
    ))
    .unwrap();
    assert_eq!(emitted(mapper.map(&second))[0].1["delta"], "\n\nFertig");
    let reasoning =
        thread::item(&raw_item("r", 2, 4, "reasoning", json!({"text": "denke"}))).unwrap();
    assert_eq!(
        emitted(mapper.map(&reasoning)),
        vec![("reasoning".to_string(), json!({"delta": "denke"}))]
    );
    let approval = thread::item(&raw_item(
        "ap",
        2,
        5,
        "approval_request",
        json!({"status": "pending", "requestId": "req"}),
    ))
    .unwrap();
    assert!(matches!(
        mapper.map(&approval).as_slice(),
        [Action::Approve(_)]
    ));
    assert!(mapper.map(&approval).is_empty());
    let question = thread::item(&raw_item(
        "q",
        2,
        6,
        "user_input_request",
        json!({"status": "pending", "requestId": "req-q", "questions": []}),
    ))
    .unwrap();
    assert!(matches!(mapper.map(&question).as_slice(), [Action::Ask(_)]));
    let file = thread::item(&raw_item(
        "f",
        2,
        7,
        "file_change",
        json!({"fileName": "a.sql", "diffStr": "+x"}),
    ))
    .unwrap();
    let events = emitted(mapper.map(&file));
    assert_eq!(events[0].1["result"]["changes"][0]["diff"], "+x");
    let plan = thread::item(&raw_item("p", 2, 8, "todo_list", json!({"items": [{"content": "A", "status": "completed"}, {"content": "B", "status": "pending"}]}))).unwrap();
    let events = emitted(mapper.map(&plan));
    assert_eq!(events[0].0, "metadata");
    assert_eq!(
        events[0].1["plan"],
        json!([{"step": "A", "status": "completed"}, {"step": "B", "status": "pending"}])
    );
    let error = thread::item(&raw_item(
        "e",
        2,
        9,
        "error",
        json!({"failure": {"message": "kaputt"}}),
    ))
    .unwrap();
    assert!(mapper.map(&error).is_empty());
    assert_eq!(mapper.error.as_deref(), Some("kaputt"));
}

#[test]
fn finished_waits_for_every_new_run() {
    let mut thread = Thread::from_snapshot(&projection(vec![raw_run(1, "completed")], vec![]));
    assert_eq!(assistant::finished(&thread, 1), None);
    thread.apply(&event("run.created", raw_run(2, "running")));
    assert_eq!(assistant::finished(&thread, 1), None);
    thread.apply(&event("run.updated", raw_run(2, "completed")));
    assert_eq!(
        assistant::finished(&thread, 1).as_deref(),
        Some("completed")
    );
    thread.apply(&event("run.created", raw_run(3, "queued")));
    assert_eq!(assistant::finished(&thread, 1), None);
    thread.apply(&event("run.updated", raw_run(3, "failed")));
    assert_eq!(assistant::finished(&thread, 1).as_deref(), Some("failed"));
}

fn request(messages: &[(&str, &str)], session: Option<&str>, cwd: &str) -> RunRequest {
    RunRequest {
        run_id: "fixture-run".into(),
        profile: Profile {
            id: "t3".into(),
            provider: "t3".into(),
            binary: String::new(),
            home: String::new(),
            endpoint: String::new(),
            model: String::new(),
            effort: String::new(),
            fast: false,
            mode: String::new(),
            approval: String::new(),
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

#[test]
fn compose_adds_context_and_history_only_for_new_threads() {
    let request = request(
        &[
            ("user", "Erste Frage"),
            ("assistant", "Antwort"),
            ("user", "Zweite Frage"),
        ],
        None,
        "/tmp",
    );
    let fresh = assistant::compose(&request, "Nutze SCOTT.ORDERS", true);
    assert!(fresh.starts_with("<l8db-kontext>\nNutze SCOTT.ORDERS"));
    assert!(fresh.contains("Nutzer: Erste Frage"));
    assert!(fresh.contains("Assistent: Antwort"));
    assert!(fresh.ends_with("Zweite Frage"));
    assert!(!fresh.contains("Nutzer: Zweite Frage"));
    assert_eq!(
        assistant::compose(&request, "Nutze SCOTT.ORDERS", false),
        "Zweite Frage"
    );
    let long: Vec<(&str, String)> = (0..400)
        .map(|index| ("user", format!("{index} {}", "x".repeat(500))))
        .collect();
    let borrowed: Vec<(&str, &str)> = long
        .iter()
        .map(|(role, text)| (*role, text.as_str()))
        .collect();
    let big = assistant::compose(
        &self::request(&borrowed, None, "/tmp"),
        &"k".repeat(100_000),
        true,
    );
    assert!(big.len() < 75_000);
    assert!(big.contains("398 "));
    assert!(!big.contains("\nNutzer: 0 "));
}

struct World {
    token: String,
    projects: Mutex<Value>,
    shell: Value,
    snapshot: Value,
    script: Mutex<Vec<Value>>,
    commands: Mutex<Vec<Value>>,
    interrupts: AtomicUsize,
    acks: AtomicUsize,
    unacked: AtomicUsize,
    notify: Notify,
}

impl World {
    fn new(snapshot: Value, script: Vec<Value>) -> Arc<World> {
        Arc::new(World {
            token: "good".into(),
            projects: Mutex::new(json!({"projects": []})),
            shell: json!({"threads": [{"id": "t0", "projectId": "other", "modelSelection": {"instanceId": "claude", "model": "claude-haiku-5-5"}, "runtimeMode": "full-access", "updatedAt": "2026-12-01T00:00:00Z", "lineage": {"parentThreadId": null}}]}),
            snapshot,
            script: Mutex::new(script),
            commands: Mutex::new(vec![]),
            interrupts: AtomicUsize::new(0),
            acks: AtomicUsize::new(0),
            unacked: AtomicUsize::new(0),
            notify: Notify::new(),
        })
    }

    fn commands(&self) -> Vec<Value> {
        self.commands.lock().unwrap().clone()
    }

    async fn wait_for(&self, kind: &str) -> Value {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let notified = self.notify.notified();
            if let Some(found) = self
                .commands()
                .into_iter()
                .find(|command| command["type"] == kind || command["tag"] == kind)
            {
                return found;
            }
            assert!(Instant::now() < deadline, "{kind} kam nicht an");
            tokio::select! { _ = notified => {}, _ = tokio::time::sleep(Duration::from_millis(50)) => {} }
        }
    }
}

async fn serve_http(mut stream: TcpStream, world: Arc<World>) {
    let mut buffer = vec![0u8; 8192];
    let count = stream.read(&mut buffer).await.unwrap_or(0);
    let head = String::from_utf8_lossy(&buffer[..count]).to_string();
    let path = head.split_whitespace().nth(1).unwrap_or("/").to_string();
    let authorized = head
        .lines()
        .any(|line| line.to_ascii_lowercase() == format!("authorization: bearer {}", world.token));
    let (status, body) = if path == "/.well-known/t3/environment" {
        (
            "200 OK",
            json!({"environmentId": "env-1", "serverVersion": "0.1.16-test", "orchestrationProtocolVersion": 2}),
        )
    } else if !authorized {
        ("401 Unauthorized", json!({"reason": "invalid_credential"}))
    } else if path == "/api/projects" {
        ("200 OK", world.projects.lock().unwrap().clone())
    } else if path.starts_with("/api/orchestration/shell") {
        ("200 OK", world.shell.clone())
    } else {
        ("404 Not Found", json!({}))
    };
    let body = body.to_string();
    let response = format!(
        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
}

async fn serve_socket(stream: TcpStream, world: Arc<World>) {
    let token = world.token.clone();
    let callback =
        move |request: &tokio_tungstenite::tungstenite::handshake::server::Request,
              response: tokio_tungstenite::tungstenite::handshake::server::Response| {
            let query = request.uri().query().unwrap_or_default().to_string();
            let header = request
                .headers()
                .get("authorization")
                .and_then(|value| value.to_str().ok())
                .unwrap_or_default()
                .to_string();
            if header != format!("Bearer {token}") {
                let mut denied =
                    tokio_tungstenite::tungstenite::handshake::server::ErrorResponse::new(None);
                *denied.status_mut() =
                    tokio_tungstenite::tungstenite::http::StatusCode::UNAUTHORIZED;
                return Err(denied);
            }
            assert!(query.contains("orchestrationProtocol=2"));
            Ok(response)
        };
    let Ok(mut socket) = tokio_tungstenite::accept_hdr_async(stream, callback).await else {
        return;
    };
    let mut queue: Vec<(String, Value)> = Vec::new();
    let mut waiting_ack = false;
    let mut streaming: Option<String> = None;
    loop {
        if !waiting_ack {
            if let Some(id) = streaming.clone() {
                let next = {
                    let mut script = world.script.lock().unwrap();
                    match script.first() {
                        Some(value) if value["waitFor"].is_string() => {
                            let kind = value["waitFor"].as_str().unwrap_or_default().to_string();
                            if world
                                .commands()
                                .iter()
                                .any(|command| command["type"] == kind)
                            {
                                script.remove(0);
                                continue;
                            }
                            None
                        }
                        Some(_) => Some(script.remove(0)),
                        None => None,
                    }
                };
                if let Some(value) = next {
                    queue.push((id, value));
                }
            }
        }
        if let Some((id, value)) = queue.first().cloned() {
            if !waiting_ack {
                queue.remove(0);
                world.unacked.fetch_add(1, Ordering::SeqCst);
                if socket
                    .send(Frame::text(
                        json!({"_tag": "Chunk", "requestId": id, "values": [value]}).to_string(),
                    ))
                    .await
                    .is_err()
                {
                    return;
                }
                waiting_ack = true;
                continue;
            }
        }
        let frame = tokio::select! {
            frame = socket.next() => frame,
            _ = world.notify.notified() => continue,
            _ = tokio::time::sleep(Duration::from_millis(50)) => continue,
        };
        let Some(Ok(Frame::Text(text))) = frame else {
            return;
        };
        let message: Value = serde_json::from_str(&text).unwrap();
        let id = message["id"].as_str().unwrap_or_default().to_string();
        let reply = |value: Value| {
            json!({"_tag": "Exit", "requestId": id, "exit": {"_tag": "Success", "value": value}})
                .to_string()
        };
        match message["_tag"].as_str().unwrap_or_default() {
            "Ack" => {
                world.acks.fetch_add(1, Ordering::SeqCst);
                world.unacked.fetch_sub(1, Ordering::SeqCst);
                waiting_ack = false;
            }
            "Interrupt" => {
                world.interrupts.fetch_add(1, Ordering::SeqCst);
                world.notify.notify_waiters();
                let _ = socket
                    .send(Frame::text(json!({"_tag": "Exit", "requestId": message["requestId"], "exit": {"_tag": "Failure", "cause": [{"_tag": "Interrupt", "fiberId": 1}]}}).to_string()))
                    .await;
                return;
            }
            "Request" => {
                let tag = message["tag"].as_str().unwrap_or_default();
                let mut record = message["payload"].clone();
                record["tag"] = json!(tag);
                world.commands.lock().unwrap().push(record);
                world.notify.notify_waiters();
                let response = match tag {
                    "server.probe" => Some(reply(json!({"serverTime": "2026-12-11T00:00:00Z"}))),
                    "projects.mutate" => {
                        if message["payload"]["type"] == "project.create" {
                            let project = &message["payload"];
                            *world.projects.lock().unwrap() = json!({"projects": [{"id": project["projectId"], "title": project["title"], "workspaceRoot": project["workspaceRoot"]}]});
                        }
                        Some(reply(json!({"sequence": 1})))
                    }
                    "orchestration.dispatchCommand" => Some(reply(json!({"sequence": 1}))),
                    "orchestration.launchThread" => Some(reply(json!({"threadId": "thread-1", "resumed": false}))),
                    "orchestration.getOlderSettledThreads" => Some(reply(json!({"threads": []}))),
                    "orchestration.subscribeThread" | "orchestration.subscribeShell" => {
                        queue.push((id.clone(), world.snapshot.clone()));
                        streaming = Some(id.clone());
                        None
                    }
                    _ => Some(json!({"_tag": "Exit", "requestId": id, "exit": {"_tag": "Failure", "cause": [{"_tag": "Fail", "error": {"_tag": "RpcError", "message": format!("unbekannt: {tag}")}}]}}).to_string()),
                };
                if let Some(response) = response {
                    if socket.send(Frame::text(response)).await.is_err() {
                        return;
                    }
                }
            }
            _ => {}
        }
    }
}

async fn fake(world: Arc<World>) -> u16 {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                return;
            };
            let world = world.clone();
            tokio::spawn(async move {
                let mut peek = [0u8; 16];
                let count = stream.peek(&mut peek).await.unwrap_or(0);
                if peek[..count].starts_with(b"GET /ws") {
                    serve_socket(stream, world).await;
                } else {
                    serve_http(stream, world).await;
                }
            });
        }
    });
    port
}

fn endpoint(port: u16, token: &str) -> Endpoint {
    Endpoint {
        port,
        token: token.into(),
    }
}

#[tokio::test]
async fn call_get_and_auth_errors_against_a_fake_server() {
    let world = World::new(json!({}), vec![]);
    let port = fake(world.clone()).await;
    let good = endpoint(port, "good");
    let probe = client::call(&good, "server.probe", json!({}))
        .await
        .unwrap();
    assert_eq!(probe["serverTime"], "2026-12-11T00:00:00Z");
    let error = client::call(&good, "orchestration.nope", json!({}))
        .await
        .unwrap_err();
    assert_eq!(
        error,
        Error::Failed("T3 Code: unbekannt: orchestration.nope".into())
    );
    let bad = endpoint(port, "bad");
    assert_eq!(
        client::call(&bad, "server.probe", json!({}))
            .await
            .unwrap_err(),
        Error::Unauthorized
    );
    assert_eq!(
        client::get(&bad, "/api/projects").await.unwrap_err(),
        Error::Unauthorized
    );
    assert_eq!(
        client::get(&good, "/api/projects").await.unwrap()["projects"],
        json!([])
    );
    let descriptor = client::descriptor(port).await.unwrap();
    assert_eq!(descriptor["environmentId"], "env-1");
    let closed = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let dead = closed.local_addr().unwrap().port();
    drop(closed);
    assert_eq!(
        client::call(&endpoint(dead, "good"), "server.probe", json!({}))
            .await
            .unwrap_err(),
        Error::NotRunning
    );
    assert_eq!(
        client::descriptor(dead).await.unwrap_err(),
        Error::NotRunning
    );
}

#[tokio::test]
async fn streams_ack_every_chunk_and_interrupt_on_cancel() {
    let chunks: Vec<Value> = (0..12)
        .map(|index| json!({"kind": "cursor", "sequence": index}))
        .collect();
    let world = World::new(
        json!({"kind": "snapshot", "snapshot": {"projects": [], "threads": []}}),
        chunks,
    );
    let port = fake(world.clone()).await;
    let (cancel, mut cancelled) = watch::channel(false);
    let (sender, mut receiver) = mpsc::channel(client::STREAM_BUFFER);
    let good = endpoint(port, "good");
    let task = tokio::spawn(async move {
        client::stream(
            &good,
            "orchestration.subscribeShell",
            json!({}),
            &mut cancelled,
            &sender,
        )
        .await
    });
    let mut seen = 0;
    while seen < 13 {
        let value = tokio::time::timeout(Duration::from_secs(5), receiver.recv())
            .await
            .unwrap()
            .unwrap();
        if value["kind"] == "cursor" {
            assert_eq!(value["sequence"], seen - 1);
        }
        seen += 1;
    }
    assert!(world.unacked.load(Ordering::SeqCst) <= 1);
    cancel.send_replace(true);
    tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(world.acks.load(Ordering::SeqCst) >= 12);
    tokio::time::timeout(Duration::from_secs(5), async {
        while world.interrupts.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn pump_stops_when_the_consumer_gives_up() {
    let chunks: Vec<Value> = (0..50)
        .map(|index| json!({"kind": "cursor", "sequence": index}))
        .collect();
    let world = World::new(
        json!({"kind": "snapshot", "snapshot": {"projects": [], "threads": []}}),
        chunks,
    );
    let port = fake(world.clone()).await;
    let (_cancel, cancelled) = watch::channel(false);
    let mut count = 0;
    let result = tokio::time::timeout(
        Duration::from_secs(5),
        super::pump(
            endpoint(port, "good"),
            "orchestration.subscribeShell",
            json!({}),
            cancelled,
            |_| {
                count += 1;
                count < 5
            },
        ),
    )
    .await
    .unwrap();
    assert!(result.is_ok());
    assert_eq!(count, 5);
}

#[tokio::test]
async fn pump_ends_on_an_idle_stream_once_the_consumer_is_done() {
    let world = World::new(
        json!({"kind": "snapshot", "snapshot": {"projects": [], "threads": []}}),
        vec![json!({"waitFor": "never"})],
    );
    let port = fake(world.clone()).await;
    let (_cancel, cancelled) = watch::channel(false);
    let started = Instant::now();
    let result = tokio::time::timeout(
        Duration::from_secs(5),
        super::pump(
            endpoint(port, "good"),
            "orchestration.subscribeShell",
            json!({}),
            cancelled,
            |_| false,
        ),
    )
    .await
    .expect("pump hängt nach dem letzten Wert");
    assert!(result.is_ok());
    assert!(started.elapsed() < Duration::from_secs(2));
    let deadline = Instant::now() + Duration::from_secs(2);
    while world.interrupts.load(Ordering::SeqCst) == 0 {
        assert!(Instant::now() < deadline, "kein Interrupt");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

fn fixture_run(approval: &str, answers: Value) -> (Arc<Run>, Arc<Mutex<Vec<Value>>>) {
    let state = Arc::new(AiState::default());
    let events = Arc::new(Mutex::new(vec![]));
    let captured = events.clone();
    let approvals = state.clone();
    let channel = Channel::new(move |body| {
        let InvokeResponseBody::Json(body) = body else {
            panic!("expected JSON event")
        };
        let event: Value = serde_json::from_str(&body).unwrap();
        if event["kind"] == "approval" || event["kind"] == "input" {
            let key = format!(
                "fixture-window:fixture-run:{}",
                event["data"]["id"].as_str().unwrap()
            );
            let answer = if event["kind"] == "approval" {
                json!(true)
            } else {
                answers.clone()
            };
            if let Some(sender) = approvals.approvals.lock().unwrap().remove(&key) {
                let _ = sender.send(answer);
            }
        }
        captured.lock().unwrap().push(event);
        Ok(())
    });
    (
        Arc::new(Run {
            scope: Default::default(),
            id: "fixture-run".into(),
            owner: "fixture-window".into(),
            plan_only: false,
            approval: approval.into(),
            state,
            channel,
        }),
        events,
    )
}

fn kinds(events: &Arc<Mutex<Vec<Value>>>) -> Vec<String> {
    events
        .lock()
        .unwrap()
        .iter()
        .map(|event| event["kind"].as_str().unwrap_or_default().to_string())
        .collect()
}

fn texts(events: &Arc<Mutex<Vec<Value>>>, kind: &str) -> String {
    events
        .lock()
        .unwrap()
        .iter()
        .filter(|event| event["kind"] == kind)
        .filter_map(|event| event["data"]["delta"].as_str().map(str::to_string))
        .collect()
}

#[tokio::test]
async fn assistant_launches_a_project_and_thread_and_streams_the_answer() {
    let cwd = std::env::temp_dir().canonicalize().unwrap();
    let script = vec![
        event(
            "turn-item.updated",
            raw_item("u", 1, 1, "user_message", json!({"text": "Hallo"})),
        ),
        event(
            "turn-item.updated",
            raw_item(
                "r",
                1,
                2,
                "reasoning",
                json!({"status": "running", "text": "Ich"}),
            ),
        ),
        json!({"kind": "text-delta", "target": "turn-item", "id": "r", "offset": 3, "chunk": " prüfe"}),
        event(
            "turn-item.updated",
            raw_item(
                "c",
                1,
                3,
                "command_execution",
                json!({"status": "running", "input": "ls"}),
            ),
        ),
        event(
            "turn-item.updated",
            raw_item(
                "c",
                1,
                3,
                "command_execution",
                json!({"status": "completed", "input": "ls", "output": "a.sql", "exitCode": 0}),
            ),
        ),
        event(
            "turn-item.updated",
            raw_item(
                "a",
                1,
                4,
                "assistant_message",
                json!({"status": "running", "text": "Hal", "streaming": true}),
            ),
        ),
        json!({"kind": "text-delta", "target": "turn-item", "id": "a", "offset": 3, "chunk": "lo"}),
        json!({"kind": "text-delta", "target": "turn-item", "id": "a", "offset": 5, "chunk": " Welt"}),
        event(
            "turn-item.updated",
            raw_item(
                "a",
                1,
                4,
                "assistant_message",
                json!({"status": "completed", "text": "Hallo Welt"}),
            ),
        ),
        event("run.updated", raw_run(1, "completed")),
    ];
    let world = World::new(
        json!({"kind": "snapshot", "projection": projection(vec![raw_run(1, "running")], vec![])}),
        script,
    );
    let port = fake(world.clone()).await;
    let (run, events) = fixture_run("", json!({}));
    let request = request(&[("user", "Hallo")], None, cwd.to_str().unwrap());
    tokio::time::timeout(
        Duration::from_secs(10),
        assistant::run_with(&endpoint(port, "good"), &request, "Kontext", &run),
    )
    .await
    .unwrap()
    .unwrap();
    let commands = world.commands();
    let created = commands
        .iter()
        .find(|command| command["type"] == "project.create")
        .unwrap();
    assert_eq!(created["workspaceRoot"], cwd.to_string_lossy().as_ref());
    let launch = commands
        .iter()
        .find(|command| command["tag"] == "orchestration.launchThread")
        .unwrap();
    assert_eq!(launch["projectId"], created["projectId"]);
    assert_eq!(launch["runtimeMode"], "approval-required");
    assert_eq!(launch["interactionMode"], "default");
    assert_eq!(launch["modelSelection"]["model"], "claude-haiku-5-5");
    assert_eq!(launch["title"], "Hallo");
    let initial = launch["initialMessage"]["text"].as_str().unwrap();
    assert!(initial.starts_with("<l8db-kontext>\nKontext"));
    assert!(initial.ends_with("Hallo"));
    assert_eq!(texts(&events, "text"), "Hallo Welt");
    assert_eq!(texts(&events, "reasoning"), "Ich prüfe");
    let kinds = kinds(&events);
    assert_eq!(kinds.first().map(String::as_str), Some("session"));
    assert_eq!(events.lock().unwrap()[0]["data"]["sessionId"], "thread-1");
    let tools: Vec<Value> = events
        .lock()
        .unwrap()
        .iter()
        .filter(|event| event["kind"] == "tool")
        .cloned()
        .collect();
    assert_eq!(tools.len(), 2);
    assert_eq!(tools[1]["data"]["status"], "completed");
    assert_eq!(tools[1]["data"]["result"]["output"], "a.sql");
    assert!(!commands
        .iter()
        .any(|command| command["type"] == "thread.stop"));
}

#[tokio::test]
async fn assistant_continues_a_thread_and_answers_approvals_and_questions() {
    let cwd = std::env::temp_dir().canonicalize().unwrap();
    let old = raw_item(
        "old",
        1,
        1,
        "assistant_message",
        json!({"text": "Alte Antwort"}),
    );
    let script = vec![
        json!({"waitFor": "message.dispatch"}),
        event("run.created", raw_run(2, "running")),
        event(
            "turn-item.updated",
            raw_item(
                "old",
                1,
                1,
                "assistant_message",
                json!({"text": "Alte Antwort!"}),
            ),
        ),
        event(
            "turn-item.updated",
            raw_item(
                "ap",
                2,
                1,
                "approval_request",
                json!({"status": "pending", "requestId": "req-a", "requestKind": "command", "prompt": "DROP TABLE ORDERS"}),
            ),
        ),
        json!({"waitFor": "runtime-request.respond"}),
        event(
            "runtime-request.updated",
            json!({"id": "req-a", "status": "resolved"}),
        ),
        event(
            "turn-item.updated",
            raw_item(
                "q",
                2,
                2,
                "user_input_request",
                json!({"status": "pending", "requestId": "req-q", "questions": [{"question": "Welches Schema?", "options": [{"label": "SCOTT"}]}]}),
            ),
        ),
        json!({"waitFor": "never"}),
    ];
    let world = World::new(
        json!({"kind": "snapshot", "projection": projection(vec![raw_run(1, "completed")], vec![old])}),
        script,
    );
    let port = fake(world.clone()).await;
    let (run, events) = fixture_run(
        "",
        json!({"answers": {"Welches Schema?": {"answers": ["SCOTT"]}}}),
    );
    let request = request(
        &[
            ("user", "Vorher"),
            ("assistant", "Alte Antwort"),
            ("user", "Weiter"),
        ],
        Some("thread-1"),
        cwd.to_str().unwrap(),
    );
    let endpoint = endpoint(port, "good");
    let task = tokio::spawn({
        let run = run.clone();
        async move { assistant::run_with(&endpoint, &request, "Kontext", &run).await }
    });
    let dispatched = world.wait_for("message.dispatch").await;
    let types: Vec<String> = world
        .commands()
        .iter()
        .filter_map(|command| command["type"].as_str().map(str::to_string))
        .collect();
    assert_eq!(
        &types[..3],
        [
            "thread.runtime-mode.set",
            "thread.interaction-mode.set",
            "message.dispatch"
        ]
    );
    let modes = world.commands();
    let mode = |kind: &str| {
        modes
            .iter()
            .find(|command| command["type"] == kind)
            .cloned()
            .unwrap_or_default()
    };
    assert_eq!(
        mode("thread.runtime-mode.set")["runtimeMode"],
        "approval-required"
    );
    assert_eq!(
        mode("thread.interaction-mode.set")["interactionMode"],
        "default"
    );
    assert_eq!(dispatched["text"], "Weiter");
    assert_eq!(dispatched["dispatchMode"]["type"], "queue_after_active");
    assert_eq!(dispatched["threadId"], "thread-1");
    let approval = world.wait_for("runtime-request.respond").await;
    assert_eq!(approval["requestId"], "req-a");
    assert_eq!(approval["decision"], "accept");
    let deadline = Instant::now() + Duration::from_secs(10);
    let answer = loop {
        let found = world.commands().into_iter().find(|command| {
            command["type"] == "runtime-request.respond" && command["requestId"] == "req-q"
        });
        if let Some(found) = found {
            break found;
        }
        assert!(Instant::now() < deadline, "Antwort fehlt");
        tokio::time::sleep(Duration::from_millis(20)).await;
    };
    assert_eq!(answer["answers"], json!({"Welches Schema?": "SCOTT"}));
    assert!(!world
        .commands()
        .iter()
        .any(|command| command["tag"] == "orchestration.launchThread"));
    assert_eq!(texts(&events, "text"), "");
    let kinds = kinds(&events);
    assert!(kinds.contains(&"approval".to_string()));
    assert!(kinds.contains(&"input".to_string()));
    assert!(!kinds.contains(&"session".to_string()));
    task.abort();
    let stop = world.wait_for("thread.stop").await;
    assert_eq!(stop["threadId"], "thread-1");
}

#[tokio::test]
async fn assistant_reports_failed_runs_and_unknown_threads_start_fresh() {
    let cwd = std::env::temp_dir().canonicalize().unwrap();
    let script = vec![
        event(
            "turn-item.updated",
            raw_item(
                "e",
                1,
                1,
                "error",
                json!({"failure": {"message": "Nutzungslimit erreicht"}}),
            ),
        ),
        event("run.updated", raw_run(1, "failed")),
    ];
    let world = World::new(
        json!({"kind": "snapshot", "projection": projection(vec![raw_run(1, "running")], vec![])}),
        script,
    );
    *world.projects.lock().unwrap() =
        json!({"projects": [{"id": "p-root", "title": "Root", "workspaceRoot": "/"}]});
    let port = fake(world.clone()).await;
    let (run, _events) = fixture_run("all", json!({}));
    let mut request = request(&[("user", "Los")], Some("bad id!"), cwd.to_str().unwrap());
    request.profile.approval = "all".into();
    let error = tokio::time::timeout(
        Duration::from_secs(10),
        assistant::run_with(&endpoint(port, "good"), &request, "", &run),
    )
    .await
    .unwrap()
    .unwrap_err();
    assert_eq!(error, "Nutzungslimit erreicht");
    let commands = world.commands();
    assert!(!commands
        .iter()
        .any(|command| command["type"] == "project.create"));
    let launch = commands
        .iter()
        .find(|command| command["tag"] == "orchestration.launchThread")
        .unwrap();
    assert_eq!(launch["projectId"], "p-root");
    assert_eq!(launch["runtimeMode"], "full-access");
    assert_eq!(launch["initialMessage"]["text"], "Los");
}

#[test]
fn thread_condensing_is_fast_for_large_threads() {
    let items: Vec<Value> = (0..20_000)
        .map(|index| {
            let kind = ["assistant_message", "command_execution", "reasoning", "dynamic_tool"][index % 4];
            raw_item(&format!("i{index}"), 1 + index as i64 / 100, index as i64, kind, json!({"text": "t".repeat(400), "input": "ls -la", "output": "o".repeat(2000), "toolName": "query"}))
        })
        .collect();
    let large = projection(vec![raw_run(1, "completed")], items);
    let mut durations = Vec::new();
    let mut size = 0;
    for _ in 0..5 {
        let start = Instant::now();
        let thread = Thread::from_snapshot(&large);
        size = serde_json::to_string(&thread.summary()).unwrap().len();
        durations.push(start.elapsed());
    }
    durations.sort();
    eprintln!(
        "t3 thread snapshot 20k items: median {:?}, max {:?}, summary {} bytes",
        durations[2], durations[4], size
    );
    assert!(
        durations[2] < Duration::from_millis(400),
        "median {:?}",
        durations[2]
    );
    assert!(size < 2_000_000, "summary {size} bytes");

    let mut thread = Thread::from_snapshot(&projection(
        vec![raw_run(1, "running")],
        vec![raw_item(
            "a",
            1,
            1,
            "assistant_message",
            json!({"status": "running", "text": ""}),
        )],
    ));
    let start = Instant::now();
    let mut offset = 0;
    for _ in 0..20_000 {
        let updates = thread.apply(&json!({"kind": "text-delta", "target": "turn-item", "id": "a", "offset": offset, "chunk": "token "}));
        assert_eq!(updates.len(), 1);
        offset += 6;
    }
    let elapsed = start.elapsed();
    eprintln!(
        "t3 20k text deltas: {elapsed:?}, text {} bytes",
        thread.items[0].text.len()
    );
    assert!(elapsed < Duration::from_secs(3), "{elapsed:?}");
}

#[test]
fn shell_condensing_is_fast_for_thousands_of_threads() {
    let threads: Vec<Value> = (0..5000)
        .map(|index| json!({"id": format!("t{index}"), "projectId": format!("p{}", index % 20), "title": format!("Thread {index}"), "status": "completed", "updatedAt": format!("2026-12-{:02}T00:00:00Z", 1 + index % 28), "lineage": {"parentThreadId": null}, "modelSelection": {"model": "m"}, "pullRequests": [], "providerInstanceHistory": ["x".repeat(500)]}))
        .collect();
    let snapshot = json!({"kind": "snapshot", "snapshot": {"projects": [], "threads": threads}});
    let start = Instant::now();
    let mut shell = Shell::default();
    let out = shell.apply(&snapshot);
    let elapsed = start.elapsed();
    let size = out[0].to_string().len();
    eprintln!("t3 shell 5000 threads: {elapsed:?}, {size} bytes");
    assert_eq!(
        out[0]["threads"].as_array().unwrap().len(),
        shell::MAX_THREADS
    );
    assert!(elapsed < Duration::from_millis(500), "{elapsed:?}");
    assert!(size < 1_000_000);
    let start = Instant::now();
    for index in 0..2000 {
        shell.apply(&json!({"kind": "thread.patched", "location": "active", "threadId": format!("t{index}"), "patch": {"status": "running"}}));
    }
    assert!(start.elapsed() < Duration::from_millis(500));
}

#[test]
fn model_override_accepts_instance_and_model() {
    let base = json!({"instanceId": "codex", "model": "gpt", "options": [{"id": "reasoningEffort", "value": "xhigh"}]});
    let known = ["claudeAgent".to_string(), "codex".to_string()];
    assert_eq!(super::model_override(base.clone(), "", &known), base);
    assert_eq!(
        super::model_override(base.clone(), "claudeAgent/claude-haiku-5-5", &known),
        json!({"instanceId": "claudeAgent", "model": "claude-haiku-5-5"})
    );
    assert_eq!(
        super::model_override(base.clone(), "gpt-mini", &known),
        json!({"instanceId": "codex", "model": "gpt-mini"})
    );
    assert_eq!(
        super::model_override(base.clone(), "/x", &known),
        json!({"instanceId": "codex", "model": "/x"})
    );
    assert_eq!(
        super::model_override(base.clone(), "anthropic/claude-sonnet", &known),
        json!({"instanceId": "codex", "model": "anthropic/claude-sonnet"})
    );
}
