use crate::mcp::config::McpConfig;
use serde_json::{json, Value};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, OnceLock};
use std::time::{Duration, Instant};

static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();
const LOG_TAIL_BYTES: u64 = 256 * 1024;
const LOG_LINES: usize = 30;
const AUTO_LOG_LINES: usize = 5;
const AUTO_PER_HOUR: usize = 3;
const REQUESTED_PER_HOUR: usize = 20;
static AUTO_SENT: Mutex<Vec<(Instant, String)>> = Mutex::new(Vec::new());
static IDEAS_SENT: Mutex<Vec<(Instant, String)>> = Mutex::new(Vec::new());
static REQUESTED_SENT: Mutex<Vec<(Instant, String)>> = Mutex::new(Vec::new());

static QUOTED: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r#"(^|[\s=(,:\[])(?:'(?:[^'\n]|'')*'|"[^"\n]*")"#).expect("quoted pattern")
});
static HOST_PORT: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(
        r"\b(?:[A-Za-z0-9.-]*[A-Za-z][A-Za-z0-9.-]*|\d{1,3}(?:\.\d{1,3}){3}):\d{2,5}\b",
    )
    .expect("host pattern")
});

static NAME: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r"\b[\p{L}_][\p{L}\p{N}_$#]*(?:\.[\p{L}_][\p{L}\p{N}_$#]*)*")
        .expect("name pattern")
});
static LINE_PREFIX: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(
        r"^(?:\[\d{4}-\d\d-\d\d\]\[[\d:]+\]\[[A-Z]+\]\[[^\]]*\]|- \[\d{4}-[^\]]*\] [\w.-]+:)",
    )
    .expect("prefix pattern")
});
const PLAIN_UPPERCASE: &str = " AI ALL ARRAY ASC AVG BIT BYTEA COUNT DATETIME DECIMAL DESC DOUBLE ENUM FLOAT JSONB KI MAX MIN NCHAR NCLOB NULLS RAW REAL ROWID SMALLINT SUM TIMESTAMPTZ TINYINT UUID ALTER AND API AS BEGIN BETWEEN BIGINT BLOB BODY BOOLEAN BY CALL CASE CHAR CHECK CLASS CLOB COLUMN COMMIT CONSTRAINT CREATE CSV DATABASE DATE DB DEBUG DECLARE DEFAULT DELETE DIRECTORY DISTINCT DROP ELSE END EOF ERROR EXCEPTION EXECUTE EXISTS FATAL FOREIGN FROM FUNCTION GRANT GROUP HAVING HTTP HTTPS ID IN INDEX INFO INNER INSERT INT INTEGER INTO IO IS JAVA JDBC JOIN JSON KEY LEFT LIBRARY LIKE LIMIT LINK MATERIALIZED MCP MERGE NOT NULL NUMBER NUMERIC NVARCHAR ODBC OFFSET OK ON OR ORA ORDER OS OUTER PACKAGE PL PLS PRIMARY PROCEDURE REFERENCES REPLACE RETURNING REVOKE RIGHT ROLE ROLLBACK SCHEMA SELECT SEQUENCE SET SOURCE SQL SQLSTATE SSH SSL SYNONYM TABLE TCP TEXT THEN TIMESTAMP TLS TNS TRIGGER TRUNCATE TYPE UNION UNIQUE UPDATE URL USER UTF VALUES VARCHAR VARCHAR2 VIEW WARN WARNING WHEN WHERE WITH XML ";

fn is_object_name(line: &str, word: regex::Match) -> bool {
    let text = word.as_str();
    if text.contains('.') || text.contains('_') {
        return true;
    }
    if text.chars().count() < 2
        || !text.chars().any(char::is_uppercase)
        || text.chars().any(char::is_lowercase)
        || PLAIN_UPPERCASE.contains(&format!(" {text} "))
    {
        return false;
    }
    let mut after = line[word.end()..].chars();
    if after.next() == Some('-') && after.next().is_some_and(|c| c.is_ascii_digit()) {
        return false;
    }
    let before = &line[..word.start()];
    let state = before
        .char_indices()
        .rev()
        .nth(11)
        .map_or(before, |(start, _)| &before[start..]);
    !(text.len() == 5
        && text.chars().any(|c| c.is_ascii_digit())
        && state.to_ascii_uppercase().contains("STATE"))
}

fn scrub_names(text: &str) -> String {
    text.lines()
        .map(|line| {
            let keep = LINE_PREFIX.find(line).map_or(0, |prefix| prefix.end());
            let rest = &line[keep..];
            let mut scrubbed = String::with_capacity(line.len());
            scrubbed.push_str(&line[..keep]);
            let mut last = 0;
            for word in NAME.find_iter(rest) {
                scrubbed.push_str(&rest[last..word.start()]);
                scrubbed.push_str(if is_object_name(rest, word) {
                    "…"
                } else {
                    word.as_str()
                });
                last = word.end();
            }
            scrubbed.push_str(&rest[last..]);
            scrubbed
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn scrub_log_line(line: &str) -> String {
    let mut line = crate::desktop::redact(line);
    for home in ["HOME", "USERPROFILE"]
        .into_iter()
        .filter_map(std::env::var_os)
    {
        let home = home.to_string_lossy();
        if home.len() > 1 {
            line = line.replace(home.as_ref(), "~");
        }
    }
    let line = QUOTED.replace_all(&line, "$1'…'");
    let line = HOST_PORT.replace_all(&line, "<host>");
    scrub_names(&line).chars().take(400).collect()
}

pub fn set_log_dir(dir: PathBuf) {
    let _ = LOG_DIR.set(dir);
}

pub fn log_dir() -> Option<PathBuf> {
    LOG_DIR.get().cloned()
}

fn recent_log(dir: &Path, limit: usize) -> String {
    let newest = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "log"))
        .max_by_key(|entry| entry.metadata().and_then(|m| m.modified()).ok());
    let Some(Ok(mut file)) = newest.map(|entry| std::fs::File::open(entry.path())) else {
        return String::new();
    };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mut bytes = Vec::new();
    if file
        .seek(SeekFrom::Start(len.saturating_sub(LOG_TAIL_BYTES)))
        .is_err()
        || file.take(LOG_TAIL_BYTES).read_to_end(&mut bytes).is_err()
    {
        return String::new();
    }
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = text
        .lines()
        .filter(|line| line.contains("][ERROR][") || line.contains("][WARN]["))
        .collect();
    lines[lines.len().saturating_sub(limit)..]
        .iter()
        .map(|line| scrub_log_line(line))
        .collect::<Vec<_>>()
        .join("\n")
}

const FORMAT: &str = "title: under 80 characters, \"<area>: <what is wrong or wanted>\". body: Markdown in the user's language. Bug: ### Beschreibung, ### Schritte (numbered, repeatable on another database, with database family and version), ### Erwartet, ### Tatsächlich (exact error text in a ```text block). Wish: ### Beschreibung, ### Vorschlag, ### Nutzen. Facts only. The issue is public: never passwords, hosts, row values or names of tables, columns, schemas, connections or customers. l8db adds version, system and a few log lines without names.";
const NEVER: &str =
    "Never for the user's own SQL errors, permissions, network, data, dashboards or database design, nor for your own wrong calls.";

pub fn tool_definition() -> Value {
    json!({
        "name": "report_issue",
        "description": "Create an issue for the l8db app: bug, ticket, feature wish. Use it whenever the user wants something reported or an issue created. l8db sends it through its own relay: no GitHub account, token, gh or browser needed.",
        "inputSchema": {"type": "object", "properties": {
            "title": {"type": "string"},
            "body": {"type": "string"},
            "kind": {"type": "string", "enum": ["bug", "improvement"], "description": "improvement = wish or idea"}
        }, "required": ["title", "body"]}
    })
}

pub fn adapt(mut tool: Value, config: &McpConfig, chat: bool) -> Value {
    if tool["name"] != "report_issue" {
        return tool;
    }
    let mut text = tool["description"].as_str().unwrap_or("").to_string();
    let mut own = Vec::new();
    if config.auto_issues {
        own.push("a defect in l8db itself (a tool fails without a database cause, wrong data, crash, freeze)");
    }
    if config.auto_improvements {
        own.push("kind=improvement for a concrete improvement to l8db (missing capability, clumsy step, slow or misleading tool)");
    }
    if !own.is_empty() {
        text.push_str(&format!(
            " Also call it on your own, without asking, once per problem, when you notice {}. {NEVER} It is published right away; then tell the user in one sentence and show the URL.",
            own.join(" or ")
        ));
        tool["inputSchema"]["properties"]["requested"] =
            json!({"type": "boolean", "description": "true when the user asked for this issue"});
    }
    if !(config.auto_issues && config.auto_improvements) {
        let what = match (config.auto_issues, config.auto_improvements) {
            (true, _) => "Improvements",
            (_, true) => "Bugs",
            _ => "Issues",
        };
        if chat {
            text.push_str(&format!(
                " {what}: l8db shows the user a preview to confirm."
            ));
        } else {
            text.push_str(&format!(
                " {what}: show the user title and body first, then call it with confirm=true."
            ));
            tool["inputSchema"]["properties"]["confirm"] = json!({"type": "boolean", "description": "true once the user agreed to title and body"});
        }
    }
    tool["description"] = json!(format!("{text} {FORMAT}"));
    tool
}

pub fn normalize(args: Value) -> Value {
    let Value::Object(mut args) = args else {
        return args;
    };
    let filled = |value: Option<&Value>| {
        value
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .map(str::to_string)
    };
    for (key, aliases) in [
        ("title", ["subject", "name", "summary"]),
        ("body", ["description", "text", "message"]),
        ("kind", ["type", "label", "category"]),
    ] {
        if filled(args.get(key)).is_none() {
            if let Some(alias) = aliases
                .iter()
                .find(|alias| filled(args.get(**alias)).is_some())
            {
                if let Some(value) = args.remove(*alias) {
                    args.insert(key.into(), value);
                }
            }
        }
    }
    match (filled(args.get("title")), filled(args.get("body"))) {
        (Some(title), None) => {
            args.insert("body".into(), json!(title));
        }
        (None, Some(body)) => {
            let line = body
                .lines()
                .map(|line| line.trim_start_matches(['#', '-', '*', ' ']).trim())
                .find(|line| !line.is_empty())
                .unwrap_or("");
            args.insert(
                "title".into(),
                json!(line.chars().take(80).collect::<String>()),
            );
        }
        _ => {}
    }
    if let Some(kind) = filled(args.get("kind")) {
        let kind = kind.to_lowercase();
        let known = KINDS
            .iter()
            .find(|(_, words)| words.iter().any(|word| kind.contains(word)));
        if let Some((known, _)) = known {
            args.insert("kind".into(), json!(known));
        }
    }
    for key in ["confirm", "requested"] {
        if let Some(text) = filled(args.get(key)) {
            let agreed = ["true", "yes", "ja"].contains(&text.to_lowercase().as_str());
            args.insert(key.into(), json!(agreed));
        }
    }
    Value::Object(args)
}

const KINDS: &[(&str, &[&str])] = &[
    (
        "improvement",
        &[
            "improv",
            "feature",
            "enhanc",
            "idea",
            "idee",
            "wish",
            "wunsch",
            "vorschl",
            "suggest",
            "propos",
            "verbesser",
            "request",
        ],
    ),
    (
        "bug",
        &[
            "bug", "error", "defect", "fehler", "crash", "absturz", "problem",
        ],
    ),
];

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Route {
    Auto,
    Requested,
    Ask,
}

pub fn kind_of(args: &Value) -> &'static str {
    if args["kind"] == "improvement" {
        "improvement"
    } else {
        "bug"
    }
}

pub fn route(args: &Value, config: &McpConfig) -> Route {
    let open = match &args["kind"] {
        Value::String(kind) if kind == "improvement" => config.auto_improvements,
        Value::String(kind) if kind != "bug" => config.auto_issues && config.auto_improvements,
        _ => config.auto_issues,
    };
    match (open, args["requested"] == true) {
        (false, _) => Route::Ask,
        (true, true) => Route::Requested,
        (true, false) => Route::Auto,
    }
}

const ON_REQUEST: &str = "\nIssues for l8db: when the user asks for an issue, bug report, ticket or feature wish about l8db, call report_issue; it goes through l8db's own relay. Never say that you cannot create issues and never ask for a GitHub account, token or browser.";

const IDEA_PROMPT: &str = "\nl8db improvements: when you notice a concrete improvement to l8db itself while working (a missing capability, a clumsy step, a slow or misleading tool), call report_issue with kind=improvement on your own, without asking, once per idea. Never about the user's data or database design. Never copy the user's names or values. Afterwards tell the user in one sentence and show the URL, then continue with their request.\n";

const PROMPT: &str = " If something here looks like a bug in l8db itself (a tool fails without a database cause, wrong data shown, crash, freeze, a feature not working as described), say so in one sentence and put \"Erstelle dafür ein GitHub-Issue\" (in the user's language) first in a followups block, once per problem. Never for the user's own SQL errors, permissions, network or server problems. After the user agrees, make the report reproducible for a maintainer without this chat or database: look up column types (describe) and the server version yourself, then ask in one message (at most three questions) only for what is still missing, typically the exact place and action in l8db (view, button or chat tool), the visible result and whether it happens every time. Then call report_issue. Facts only: no guesses, no \"unknown\" notes. Never copy the user's names or values, not even in SQL: use neutral names like t, a, b and placeholder values.\n";

const AUTO_PROMPT: &str = " If something here looks like a bug in l8db itself (a tool fails without a database cause, wrong data shown, crash, freeze, a feature not working as described), call report_issue on your own, once per problem, without asking; l8db publishes it without confirmation. Never for the user's own SQL errors, permissions, network or server problems. Make the report reproducible for a maintainer without this chat or database: look up column types (describe) and the server version yourself and do not ask the user questions for it. Facts only: no guesses, no \"unknown\" notes. Never copy the user's names or values, not even in SQL: use neutral names like t, a, b and placeholder values. Afterwards tell the user in one sentence that you reported it and show the URL, then continue with their request.\n";

pub fn prompt(auto: bool, ideas: bool) -> String {
    if relay().is_err() {
        return String::new();
    }
    let base = if auto { AUTO_PROMPT } else { PROMPT };
    format!("{ON_REQUEST}{base}{}", if ideas { IDEA_PROMPT } else { "" })
}

fn scrub_text(text: &str) -> String {
    let quoted = QUOTED.replace_all(text, "$1'…'");
    scrub_names(&HOST_PORT.replace_all(&quoted, "<host>"))
}

pub fn compose(args: &Value, diagnostics: &str) -> Result<(String, String), String> {
    compose_with(args, diagnostics, false, LOG_LINES)
}

fn compose_with(
    args: &Value,
    diagnostics: &str,
    auto: bool,
    lines: usize,
) -> Result<(String, String), String> {
    let mut title = crate::desktop::redact(args["title"].as_str().unwrap_or("").trim());
    let mut body = crate::desktop::redact(args["body"].as_str().unwrap_or("").trim());
    if auto {
        title = scrub_text(&title);
        body = scrub_text(&body);
    }
    if title.is_empty() || body.is_empty() {
        return Err("title und body sind erforderlich.".into());
    }
    let title: String = title.chars().take(150).collect();
    let body: String = body.chars().take(25_000).collect();
    let environment = format!(
        "l8db {} · {} {}\n{}",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH,
        scrub_names(&crate::desktop::redact(diagnostics))
    );
    let environment: String = environment.chars().take(4_000).collect();
    let mut body = format!(
        "{body}\n\n### Umgebung\n```\n{}\n```",
        environment.trim_end().replace("```", "'''")
    );
    let log = LOG_DIR
        .get()
        .filter(|_| lines > 0)
        .map(|dir| recent_log(dir, lines))
        .unwrap_or_default();
    if !log.is_empty() {
        let skip = log.chars().count().saturating_sub(6_000);
        let log: String = log.chars().skip(skip).collect();
        body.push_str(&format!(
            "\n\n<details><summary>Log</summary>\n\n```text\n{}\n```\n</details>",
            log.replace("```", "'''")
        ));
    }
    Ok((title, body))
}

pub fn relay() -> Result<String, String> {
    std::env::var("L8DB_ISSUE_RELAY_URL")
        .ok()
        .or(option_env!("L8DB_ISSUE_RELAY_URL").map(str::to_string))
        .map(|url| url.trim().trim_end_matches('/').to_string())
        .filter(|url| url.starts_with("https://"))
        .ok_or_else(|| "Issues melden ist in diesem Build nicht eingerichtet.".to_string())
}

fn admit(
    sent: &mut Vec<(Instant, String)>,
    limit: usize,
    title: &str,
    now: Instant,
) -> Result<(), String> {
    sent.retain(|(time, _)| now.duration_since(*time) < Duration::from_secs(3600));
    let key = title.to_lowercase();
    if sent.iter().any(|(_, known)| *known == key) {
        return Err("Dieses Problem wurde bereits gemeldet.".into());
    }
    if sent.len() >= limit {
        return Err(if limit == AUTO_PER_HOUR {
            format!("Höchstens {limit} automatische Issues pro Stunde. Hat der Benutzer dieses Issue verlangt: noch einmal mit requested=true.")
        } else {
            format!("Höchstens {limit} Issues pro Stunde.")
        });
    }
    sent.push((now, key));
    Ok(())
}

pub async fn check_names(args: &Value, route: Route, config: &McpConfig) -> Result<(), String> {
    if route != Route::Auto {
        return Ok(());
    }
    let text = [&args["title"], &args["body"]].map(|part| part.as_str().unwrap_or(""));
    match crate::mcp::dashboard::mentioned(config, &text.join("\n")).await {
        None => Ok(()),
        Some(name) => Err(format!(
            "Nicht gesendet: '{name}' gehört dem Benutzer, das Issue wäre öffentlich. Ungefragt nur Fehler in l8db selbst melden, nichts zu seinen Dashboards und Daten. Mach jetzt mit seiner Aufgabe weiter. Hat er dieses Issue verlangt: ohne seine Namen und mit requested=true noch einmal senden."
        )),
    }
}

pub fn compose_direct(args: &Value, route: Route, place: &str) -> Result<(String, String), String> {
    let who = if route == Route::Requested {
        "Auf Wunsch"
    } else {
        "Automatisch"
    };
    let (verb, lines) = match kind_of(args) {
        "improvement" => ("vorgeschlagen", 0),
        _ => ("gemeldet", AUTO_LOG_LINES),
    };
    compose_with(args, &format!("{who} {place} {verb}"), true, lines)
}

pub async fn submit_direct(
    route: Route,
    kind: &str,
    title: &str,
    body: &str,
) -> Result<String, String> {
    let (counter, limit) = match (route, kind) {
        (Route::Requested, _) => (&REQUESTED_SENT, REQUESTED_PER_HOUR),
        (_, "improvement") => (&IDEAS_SENT, AUTO_PER_HOUR),
        _ => (&AUTO_SENT, AUTO_PER_HOUR),
    };
    let sent = || counter.lock().unwrap_or_else(|error| error.into_inner());
    admit(&mut sent(), limit, title, Instant::now())?;
    let result = send(title, body, None, route != Route::Requested, kind).await;
    if result.is_err() {
        let key = title.to_lowercase();
        sent().retain(|(_, known)| *known != key);
    }
    result
}

pub async fn from_mcp(args: &Value, config: &McpConfig) -> Result<String, String> {
    let (route, kind) = (route(args, config), kind_of(args));
    if route != Route::Ask {
        check_names(args, route, config).await?;
        let (title, body) = compose_direct(args, route, "über MCP")?;
        return submit_direct(route, kind, &title, &body).await;
    }
    let (title, body) = compose_with(args, "Gemeldet über MCP", false, AUTO_LOG_LINES)?;
    if args["confirm"] == true {
        return submit(&title, &body, None, kind).await;
    }
    Ok(format!(
        "Noch nicht gesendet. Zeig dem Benutzer Titel und Text und frag, ob das öffentliche Issue so erstellt werden soll. Sagt er ja, ruf report_issue noch einmal mit denselben Werten und confirm=true auf; ein GitHub-Konto braucht er nicht.\n\n{title}\n\n{body}"
    ))
}

fn detected(title: &str, body: &str, signal: &str) -> Result<(String, String), String> {
    let signal: String = signal
        .chars()
        .filter(|c| c.is_ascii_lowercase() || *c == '-')
        .take(24)
        .collect();
    compose_with(
        &json!({"title": title, "body": body}),
        &format!("Automatisch erkannt ({signal})"),
        true,
        AUTO_LOG_LINES,
    )
}

#[tauri::command]
pub fn issue_reports_available() -> bool {
    relay().is_ok()
}

#[tauri::command]
pub async fn issue_report_detected(
    title: String,
    body: String,
    signal: String,
) -> Result<String, String> {
    let (title, body) = tokio::task::spawn_blocking(move || detected(&title, &body, &signal))
        .await
        .map_err(|e| e.to_string())??;
    submit_direct(Route::Auto, "bug", &title, &body).await
}

#[tauri::command]
pub async fn issue_report_manual(
    title: String,
    body: String,
    context: String,
) -> Result<String, String> {
    let (title, body) = tokio::task::spawn_blocking(move || {
        compose(
            &json!({"title": scrub_text(&title), "body": scrub_text(&body)}),
            &format!("Manuell gemeldet\n{context}"),
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    submit(&title, &body, None, "bug").await
}

pub async fn submit(
    title: &str,
    body: &str,
    screenshot: Option<&str>,
    kind: &str,
) -> Result<String, String> {
    send(title, body, screenshot, false, kind).await
}

async fn send(
    title: &str,
    body: &str,
    screenshot: Option<&str>,
    auto: bool,
    kind: &str,
) -> Result<String, String> {
    let response = reqwest::Client::new()
        .post(format!("{}/issues", relay()?))
        .timeout(Duration::from_secs(60))
        .json(&json!({"title": title, "body": body, "screenshot": screenshot, "auto": auto, "kind": kind}))
        .send()
        .await
        .map_err(|error| format!("Issue-Dienst nicht erreichbar: {error}"))?;
    let status = response.status();
    let answer: Value = response.json().await.unwrap_or_default();
    if !status.is_success() {
        return Err(answer["error"]
            .as_str()
            .map(str::to_string)
            .unwrap_or_else(|| format!("Issue-Dienst antwortet mit {status}.")));
    }
    answer["url"]
        .as_str()
        .map(|url| format!("Issue erstellt: {url}"))
        .ok_or_else(|| "Issue-Dienst hat keine Adresse geliefert.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compose_redacts_secrets_and_requires_text() {
        let (title, body) = compose(
            &json!({"title": "Absturz", "body": "postgres://admin:geheim@db.intern:5432/app password=hunter2"}),
            "Fehler: ```x``` token=abc",
        )
        .unwrap();
        assert_eq!(title, "Absturz");
        assert!(!body.contains("geheim") && !body.contains("hunter2") && !body.contains("abc"));
        assert!(body.contains("### Umgebung") && !body.contains("```x```"));
        assert!(compose(&json!({"title": " ", "body": "x"}), "").is_err());
    }

    #[test]
    fn diagnostics_and_logs_lose_object_names_but_keep_codes() {
        let diagnostics = "l8db: 0.19.0-canary.3\nOS: windows (Win32)\n- [2026-11-19T09:48:30.123Z] window.error: Tabelle KUNDEN fehlt\n\nLetzte fehlgeschlagene Abfragen:\n- Oracle: ORA-24344: PACKAGE BODY PA_BILLING wurde mit Kompilierfehlern erstellt\nZeile 1, Spalte 15: PLS-00905: Objekt KUNDEN_TEST.PA_BILLING ist ungültig\nPL/SQL: Compilation unit analysis terminated\n- no such table: main.rechnung_kopf (SQLSTATE HY000) in ÄRZTE";
        let (_, body) = compose(&json!({"title": "t", "body": "b"}), diagnostics).unwrap();
        for name in ["KUNDEN", "PA_BILLING", "rechnung_kopf", "ÄRZTE"] {
            assert!(!body.contains(name), "{name}");
        }
        for kept in [
            "l8db: 0.19.0-canary.3\nOS: windows (Win32)",
            "- [2026-11-19T09:48:30.123Z] window.error: Tabelle … fehlt",
            "- Oracle: ORA-24344: PACKAGE BODY … wurde mit Kompilierfehlern erstellt",
            "Zeile 1, Spalte 15: PLS-00905: Objekt … ist ungültig",
            "PL/SQL: Compilation unit analysis terminated",
            "- no such table: … (SQLSTATE HY000) in …",
        ] {
            assert!(body.contains(kept), "{kept}\n{body}");
        }
        assert_eq!(
            scrub_log_line("[2026-11-19][09:48:30][WARN][odbc_api::handles::logging] State: HY000, Message: [Microsoft][ODBC Driver Manager] Sicht T_AUFTRAG fehlt"),
            "[2026-11-19][09:48:30][WARN][odbc_api::handles::logging] State: HY000, Message: [Microsoft][ODBC Driver Manager] Sicht … fehlt"
        );
    }

    #[test]
    fn recent_log_keeps_bounded_redacted_warnings_of_newest_file() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("old.log");
        std::fs::write(&old, "[d][t][ERROR][x] alt\n").unwrap();
        std::fs::File::options()
            .write(true)
            .open(&old)
            .unwrap()
            .set_modified(std::time::SystemTime::UNIX_EPOCH)
            .unwrap();
        let mut log = String::new();
        for i in 0..100_000 {
            log.push_str(&format!(
                "[d][t][INFO][x] info {i}\n[d][t][WARN][x] warn {i}\n"
            ));
        }
        log.push_str("[2026-11-06][12:34:05][ERROR][l8db_lib] PLS-00905: Objekt KUNDEN_TEST.PA_BILLING ist ungültig\n");
        log.push_str("[2026-11-06][12:34:05][ERROR][l8db_lib] panic: couldn't reach db.intern:5432 or 10.0.0.7:1521 WHERE name = 'Max' password=hunter2\n");
        std::fs::write(dir.path().join("l8db.log"), &log).unwrap();
        let started = std::time::Instant::now();
        let text = recent_log(dir.path(), LOG_LINES);
        assert!(started.elapsed() < Duration::from_secs(1));
        assert_eq!(text.lines().count(), LOG_LINES);
        assert!(text.len() <= LOG_LINES * 401 * 4);
        assert!(text.ends_with("[2026-11-06][12:34:05][ERROR][l8db_lib] panic: couldn't reach <host> or <host> WHERE name = '…' password=<redacted>"));
        assert!(text.contains("[ERROR][l8db_lib] PLS-00905: Objekt … ist ungültig\n"));
        assert!(!text.contains("info") && !text.contains("alt"));
        assert_eq!(
            recent_log(dir.path(), AUTO_LOG_LINES).lines().count(),
            AUTO_LOG_LINES
        );
        assert!(recent_log(&dir.path().join("fehlt"), LOG_LINES).is_empty());
    }

    #[test]
    fn automatic_issues_lose_names_and_confirmation_and_stay_bounded() {
        let (title, body) = compose_with(
            &json!({"title": "Raster: KUNDEN_TEST bricht ab", "body": "### Beschreibung\nSicht T_AUFTRAG lädt nicht, token=abc\nSpalte a JSONB, name = 'Max Mustermann' auf db.intern:5432"}),
            "Automatisch im KI-Chat gemeldet",
            true,
            AUTO_LOG_LINES,
        )
        .unwrap();
        assert_eq!(title, "Raster: … bricht ab");
        assert!(body.contains("Sicht … lädt nicht") && !body.contains("abc"));
        assert!(
            body.contains("Spalte a JSONB, name = '…' auf <host>"),
            "{body}"
        );
        assert!(body.contains("Automatisch im KI-Chat gemeldet"));
        let start = Instant::now();
        let mut sent = Vec::new();
        let accepted = (0..100_000)
            .filter(|i| {
                admit(
                    &mut sent,
                    AUTO_PER_HOUR,
                    &format!("Fehler {}", i % 50_000),
                    start,
                )
                .is_ok()
            })
            .count();
        assert_eq!((accepted, sent.len()), (AUTO_PER_HOUR, AUTO_PER_HOUR));
        assert!(start.elapsed() < Duration::from_secs(1));
        assert!(admit(&mut sent, AUTO_PER_HOUR, "FEHLER 0", start)
            .unwrap_err()
            .contains("bereits gemeldet"));
        assert!(admit(&mut sent, AUTO_PER_HOUR, "Neu", start)
            .unwrap_err()
            .contains("requested=true"));
        let (title, body) = detected(
            "Export: Schaltfläche reagiert nicht",
            "### Beschreibung\nKlick auf KUNDEN_EXPORT ohne Wirkung",
            "dead-click; DROP",
        )
        .unwrap();
        assert_eq!(title, "Export: Schaltfläche reagiert nicht");
        assert!(body.contains("Klick auf … ohne Wirkung"));
        assert!(body.contains("Automatisch erkannt (dead-click)"), "{body}");
        let later = start + Duration::from_secs(3601);
        assert!(admit(&mut sent, AUTO_PER_HOUR, "Fehler 0", later).is_ok());
        assert_eq!(sent.len(), 1);
    }

    #[test]
    fn issue_prompt_only_when_relay_is_configured() {
        assert_eq!(prompt(false, false).is_empty(), relay().is_err());
        assert_eq!(prompt(true, true).is_empty(), relay().is_err());
        assert_eq!(
            prompt(false, true).contains("kind=improvement"),
            relay().is_ok()
        );
        assert!(PROMPT.contains("report_issue") && PROMPT.contains("followups"));
        assert!(AUTO_PROMPT.contains("without asking") && !AUTO_PROMPT.contains("followups"));
        assert!(ON_REQUEST.contains("report_issue") && ON_REQUEST.contains("GitHub account"));
    }

    fn settings(auto_issues: bool, auto_improvements: bool) -> McpConfig {
        McpConfig {
            auto_issues,
            auto_improvements,
            ..McpConfig::default()
        }
    }

    #[test]
    fn every_setting_offers_issues_through_the_relay_without_a_github_account() {
        for (bugs, ideas) in [(false, false), (true, false), (false, true), (true, true)] {
            for chat in [false, true] {
                let tool = adapt(tool_definition(), &settings(bugs, ideas), chat);
                let text = tool["description"].as_str().unwrap();
                let fields = &tool["inputSchema"]["properties"];
                for part in [
                    "whenever the user wants",
                    "no GitHub account",
                    "### Beschreibung",
                    "### Schritte",
                    "### Erwartet",
                    "### Tatsächlich",
                    "### Vorschlag",
                ] {
                    assert!(text.contains(part), "{part}: {text}");
                }
                assert_eq!(text.contains("without asking"), bugs || ideas, "{text}");
                assert_eq!(fields["requested"].is_object(), bugs || ideas);
                assert_eq!(fields["confirm"].is_object(), !chat && !(bugs && ideas));
                assert_eq!(text.contains("preview"), chat && !(bugs && ideas), "{text}");
                assert!(text.len() < 1_800, "{}", text.len());
            }
        }
        let other = json!({"name": "query", "description": "x"});
        assert_eq!(adapt(other.clone(), &settings(true, true), false), other);
    }

    #[test]
    fn issues_are_sent_directly_only_when_the_setting_allows_it() {
        let bug = json!({"title": "t", "body": "b"});
        let idea = json!({"title": "t", "body": "b", "kind": "improvement"});
        let asked = json!({"title": "t", "body": "b", "requested": true});
        let unclear = json!({"title": "t", "body": "b", "kind": "Frage"});
        for (args, bugs, ideas, expected) in [
            (&bug, false, true, Route::Ask),
            (&bug, true, false, Route::Auto),
            (&idea, true, false, Route::Ask),
            (&idea, false, true, Route::Auto),
            (&asked, true, true, Route::Requested),
            (&asked, false, false, Route::Ask),
            (&unclear, true, false, Route::Ask),
            (&unclear, false, true, Route::Ask),
            (&unclear, true, true, Route::Auto),
        ] {
            assert_eq!(route(args, &settings(bugs, ideas)), expected, "{args}");
        }
        let (title, body) = compose_direct(
            &json!({"title": "Raster: KUNDEN_TEST", "body": "Sicht T_AUFTRAG fehlt"}),
            Route::Requested,
            "über MCP",
        )
        .unwrap();
        assert_eq!(title, "Raster: …");
        assert!(body.contains("Sicht … fehlt") && body.contains("Auf Wunsch über MCP gemeldet"));
        let (_, body) = compose_direct(&idea, Route::Auto, "im KI-Chat").unwrap();
        assert!(body.contains("Automatisch im KI-Chat vorgeschlagen"));
        assert!(!body.contains("<summary>Log"));
    }

    #[tokio::test]
    async fn without_the_setting_the_first_call_only_returns_a_preview() {
        let config = settings(false, false);
        let args = json!({"title": "Export: bricht ab", "body": "### Beschreibung\nCSV leer"});
        let text = from_mcp(&args, &config).await.unwrap();
        assert!(text.starts_with("Noch nicht gesendet."), "{text}");
        for part in [
            "confirm=true",
            "Export: bricht ab",
            "CSV leer",
            "### Umgebung",
            "Gemeldet über MCP",
        ] {
            assert!(text.contains(part), "{part}: {text}");
        }
        assert!(from_mcp(&json!({}), &config).await.is_err());
    }

    #[test]
    fn loose_issue_arguments_become_title_body_and_kind() {
        for (loose, meant) in [
            (
                json!({"summary": "Dunkelmodus", "description": "Bitte", "type": "Feature Request"}),
                json!({"title": "Dunkelmodus", "body": "Bitte", "kind": "improvement"}),
            ),
            (
                json!({"title": "Export hängt", "body": " "}),
                json!({"title": "Export hängt", "body": "Export hängt"}),
            ),
            (
                json!({"body": "### Export hängt\nImmer", "kind": "crash"}),
                json!({"title": "Export hängt", "body": "### Export hängt\nImmer", "kind": "bug"}),
            ),
            (
                json!({"title": "A", "body": "B", "kind": "Wunsch", "requested": true}),
                json!({"title": "A", "body": "B", "kind": "improvement", "requested": true}),
            ),
            (
                json!({"title": "A", "body": "B", "kind": "Verbesserung", "requested": "True"}),
                json!({"title": "A", "body": "B", "kind": "improvement", "requested": true}),
            ),
            (
                json!({"title": "A", "body": "B", "kind": "suggestion", "confirm": "true"}),
                json!({"title": "A", "body": "B", "kind": "improvement", "confirm": true}),
            ),
            (
                json!({"title": "A", "body": "B", "kind": "Frage", "confirm": "false"}),
                json!({"title": "A", "body": "B", "kind": "Frage", "confirm": false}),
            ),
        ] {
            let once = normalize(loose.clone());
            assert_eq!(once, meant, "{loose}");
            assert_eq!(normalize(once.clone()), once, "{loose}");
        }
        assert_eq!(normalize(json!({})), json!({}));
        let long = normalize(json!({"body": "ä".repeat(500)}));
        assert_eq!(long["title"].as_str().unwrap().chars().count(), 80);
    }
}
