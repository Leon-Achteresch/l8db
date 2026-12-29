use super::*;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Redirect};
use axum::routing::{get, post};
use axum::{Json, Router};
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

#[derive(Default)]
pub(super) struct Mock {
    pub name: Mutex<Option<&'static str>>,
    pub error: Mutex<Option<&'static str>>,
    pub challenge: Mutex<String>,
    pub revoked: Mutex<bool>,
    pub role: Mutex<Option<&'static str>>,
    pub starts: AtomicUsize,
    pub logouts: AtomicUsize,
    pub requests: AtomicUsize,
    pub infos: AtomicUsize,
    pub items: Mutex<HashMap<String, Vec<Value>>>,
    pub etags: Mutex<HashMap<String, String>>,
    pub seen: Mutex<Vec<String>>,
    pub policy: Mutex<Value>,
    pub policy_requests: AtomicUsize,
    pub host_groups: Mutex<Value>,
}

pub(super) struct Lab {
    pub mock: Arc<Mock>,
    pub base: url::Url,
    dir: tempfile::TempDir,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Lab {
    fn drop(&mut self) {
        self.task.abort();
    }
}

pub(super) fn secrets_file() {
    static DIR: OnceLock<tempfile::TempDir> = OnceLock::new();
    DIR.get_or_init(|| {
        let dir = tempfile::tempdir().unwrap();
        if std::env::var_os("L8DB_DEV_SECRETS").is_none() {
            std::env::set_var("L8DB_DEV_SECRETS", dir.path().join("secrets.json"));
        }
        dir
    });
}

pub(super) fn bearer(headers: &HeaderMap, mock: &Mock) -> Result<(), StatusCode> {
    mock.requests.fetch_add(1, Ordering::SeqCst);
    let token = headers
        .get("authorization")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "));
    if token == Some("tok-1") && !*mock.revoked.lock().unwrap() {
        Ok(())
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

async fn info(State(mock): State<Arc<Mock>>) -> Json<Value> {
    mock.infos.fetch_add(1, Ordering::SeqCst);
    let name = mock.name.lock().unwrap().unwrap_or("l8db-server");
    Json(json!({"name": name, "version": "0.1.0", "api": 1, "organization": "Muster GmbH"}))
}

async fn start(
    State(mock): State<Arc<Mock>>,
    Query(query): Query<HashMap<String, String>>,
) -> impl IntoResponse {
    mock.starts.fetch_add(1, Ordering::SeqCst);
    let port: u16 = query["port"].parse().unwrap();
    let token = |value: &str, min: usize, max: usize| {
        (min..=max).contains(&value.len())
            && value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
    };
    if port < 1024 || !token(&query["state"], 16, 128) || !token(&query["challenge"], 43, 43) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    *mock.challenge.lock().unwrap() = query["challenge"].clone();
    let result = match *mock.error.lock().unwrap() {
        Some(error) => format!("error={error}"),
        None => "code=abc".into(),
    };
    Redirect::to(&format!(
        "http://127.0.0.1:{port}/callback?state={}&{result}",
        query["state"]
    ))
    .into_response()
}

async fn token(State(mock): State<Arc<Mock>>, Json(body): Json<Value>) -> impl IntoResponse {
    let verifier = body["verifier"].as_str().unwrap_or_default();
    if body["code"] != "abc" || oauth::challenge(verifier) != *mock.challenge.lock().unwrap() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({"error": "invalid_grant"})),
        )
            .into_response();
    }
    let role = mock.role.lock().unwrap().unwrap_or("editor");
    Json(json!({
        "token": "tok-1",
        "expires": now() + 3600,
        "user": {"id": 7, "email": "ada@example.com", "name": "Ada", "role": role}
    }))
    .into_response()
}

async fn logout(State(mock): State<Arc<Mock>>, headers: HeaderMap) -> StatusCode {
    match bearer(&headers, &mock) {
        Ok(()) => {
            mock.logouts.fetch_add(1, Ordering::SeqCst);
            StatusCode::NO_CONTENT
        }
        Err(status) => status,
    }
}

async fn me(State(mock): State<Arc<Mock>>, headers: HeaderMap) -> impl IntoResponse {
    match bearer(&headers, &mock) {
        Ok(()) => Json(json!({"id": 7})).into_response(),
        Err(status) => (status, Json(json!({"error": "unauthorized"}))).into_response(),
    }
}

async fn list(
    State(mock): State<Arc<Mock>>,
    axum::extract::Path(kind): axum::extract::Path<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if let Err(status) = bearer(&headers, &mock) {
        return (status, Json(json!({"error": "unauthorized"}))).into_response();
    }
    let etag = format!(
        "\"{}\"",
        mock.etags
            .lock()
            .unwrap()
            .get(&kind)
            .cloned()
            .unwrap_or_default()
    );
    let known = headers
        .get("if-none-match")
        .and_then(|value| value.to_str().ok());
    if known == Some(etag.as_str()) {
        mock.seen.lock().unwrap().push(format!("{kind} 304"));
        return (StatusCode::NOT_MODIFIED, [("etag", etag)]).into_response();
    }
    mock.seen.lock().unwrap().push(format!("{kind} 200"));
    let items = mock
        .items
        .lock()
        .unwrap()
        .get(&kind)
        .cloned()
        .unwrap_or_default();
    let mut body = json!({"rev": 1, "items": items});
    let host_groups = mock.host_groups.lock().unwrap().clone();
    if !host_groups.is_null() && query.get("hostGroups").is_some_and(|value| value == "1") {
        body["hostGroups"] = host_groups;
    }
    ([("etag", etag)], Json(body)).into_response()
}

async fn write_host_groups(
    State(mock): State<Arc<Mock>>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    if let Err(status) = bearer(&headers, &mock) {
        return (status, Json(json!({"error": "unauthorized"}))).into_response();
    }
    let mut stored = mock.host_groups.lock().unwrap();
    let rev = stored["rev"].as_i64().unwrap_or(0);
    if body["rev"] != rev {
        return (
            StatusCode::CONFLICT,
            Json(json!({"error": "conflict", "rev": rev})),
        )
            .into_response();
    }
    *stored = json!({"rev": rev + 1, "rules": body["rules"]});
    Json(json!({"rev": rev + 1})).into_response()
}

async fn read(
    State(mock): State<Arc<Mock>>,
    axum::extract::Path((kind, id)): axum::extract::Path<(String, String)>,
    headers: HeaderMap,
) -> impl IntoResponse {
    if let Err(status) = bearer(&headers, &mock) {
        return (status, Json(json!({"error": "unauthorized"}))).into_response();
    }
    let items = mock.items.lock().unwrap();
    match items
        .get(&kind)
        .and_then(|list| list.iter().find(|item| item["id"] == id.as_str()))
    {
        Some(item) => Json(item.clone()).into_response(),
        None => (StatusCode::NOT_FOUND, Json(json!({"error": "not_found"}))).into_response(),
    }
}

async fn write(
    State(mock): State<Arc<Mock>>,
    axum::extract::Path((kind, id)): axum::extract::Path<(String, String)>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> impl IntoResponse {
    if let Err(status) = bearer(&headers, &mock) {
        return (status, Json(json!({"error": "unauthorized"}))).into_response();
    }
    if mock
        .role
        .lock()
        .unwrap()
        .is_some_and(|role| role == "viewer")
    {
        return (StatusCode::FORBIDDEN, Json(json!({"error": "forbidden"}))).into_response();
    }
    let mut items = mock.items.lock().unwrap();
    let list = items.entry(kind).or_default();
    let current = list.iter().position(|item| item["id"] == id.as_str());
    let rev = current.map(|index| list[index]["rev"].clone());
    if rev.clone().unwrap_or(Value::Null) != body["rev"] {
        return (
            StatusCode::CONFLICT,
            Json(json!({"error": "conflict", "rev": rev})),
        )
            .into_response();
    }
    let next = rev.and_then(|rev| rev.as_i64()).unwrap_or(0) + 1;
    let item = json!({"id": id, "rev": next, "name": body["name"], "data": body["data"]});
    match current {
        Some(index) => list[index] = item,
        None => list.push(item),
    }
    Json(json!({"rev": next})).into_response()
}

fn admin(headers: &HeaderMap, mock: &Mock) -> Result<(), axum::response::Response> {
    if let Err(status) = bearer(headers, mock) {
        return Err((status, Json(json!({"error": "unauthorized"}))).into_response());
    }
    if mock
        .role
        .lock()
        .unwrap()
        .is_some_and(|role| role == "admin")
    {
        Ok(())
    } else {
        Err((StatusCode::FORBIDDEN, Json(json!({"error": "forbidden"}))).into_response())
    }
}

async fn audit(
    State(mock): State<Arc<Mock>>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> axum::response::Response {
    if let Err(refused) = admin(&headers, &mock) {
        return refused;
    }
    let before: i64 = query
        .get("before")
        .and_then(|value| value.parse().ok())
        .unwrap_or(1000);
    let limit: i64 = query["limit"].parse().unwrap();
    let entries: Vec<Value> = (1..=limit)
        .map(|step| json!({"id": before - step, "at": 1_780_000_000, "user": 7, "actor": "ada@example.com", "action": "login", "kind": null, "item": null, "detail": null}))
        .collect();
    Json(json!({"entries": entries})).into_response()
}

async fn end_sessions(
    State(mock): State<Arc<Mock>>,
    axum::extract::Path(id): axum::extract::Path<i64>,
    headers: HeaderMap,
) -> axum::response::Response {
    if let Err(refused) = admin(&headers, &mock) {
        return refused;
    }
    mock.seen.lock().unwrap().push(format!("ended {id}"));
    Json(json!({"ended": 2})).into_response()
}

async fn policy_document(State(mock): State<Arc<Mock>>, headers: HeaderMap) -> impl IntoResponse {
    mock.policy_requests.fetch_add(1, Ordering::SeqCst);
    if headers.contains_key("authorization") {
        mock.seen.lock().unwrap().push("policy signed in".into());
    }
    let document = mock.policy.lock().unwrap().clone();
    let etag = format!("\"{}\"", oauth::challenge(&document.to_string()));
    let known = headers
        .get("if-none-match")
        .and_then(|value| value.to_str().ok());
    if known == Some(etag.as_str()) {
        return (StatusCode::NOT_MODIFIED, [("etag", etag)]).into_response();
    }
    (
        [("etag", etag)],
        Json(json!({"rev": 3, "policy": document})),
    )
        .into_response()
}

fn local_policy(dir: &std::path::Path, document: &str) -> crate::organization::Status {
    let path = dir.join("policy.json");
    std::fs::write(&path, document).unwrap();
    crate::organization::read(&path, false).unwrap()
}

fn item(index: usize) -> Value {
    json!({
        "id": format!("db-{index}"),
        "rev": index + 1,
        "name": format!("Datenbank {index}"),
        "updated": 1_780_000_000,
        "updatedBy": "ada@example.com",
        "data": {
            "id": "gefälscht",
            "name": "gefälscht",
            "kind": "postgres",
            "connectionString": format!("postgres://db-{index}.intern.example.com:5432/app"),
            "sslMode": "verify-full",
            "environment": "production",
            "readOnly": true,
            "description": "x".repeat(120),
            "tags": [{"name": "team", "color": "#22c55e"}]
        }
    })
}

impl Lab {
    pub(super) async fn start() -> Self {
        Self::with(|router| router).await
    }

    pub(super) async fn with(extend: impl FnOnce(Router<Arc<Mock>>) -> Router<Arc<Mock>>) -> Self {
        secrets_file();
        let mock = Arc::new(Mock::default());
        let router = extend(
            Router::new()
                .route("/api/info", get(info))
                .route("/auth/start", get(start))
                .route("/api/token", post(token))
                .route("/api/logout", post(logout))
                .route("/api/me", get(me))
                .route("/api/policy", get(policy_document))
                .route("/api/audit", get(audit))
                .route(
                    "/api/users/{id}/sessions",
                    axum::routing::delete(end_sessions),
                )
                .route("/api/host-groups", axum::routing::put(write_host_groups))
                .route("/api/{kind}", get(list))
                .route("/api/{kind}/{id}", get(read).put(write)),
        )
        .with_state(mock.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = base_url(&format!(
            "http://127.0.0.1:{}",
            listener.local_addr().unwrap().port()
        ))
        .unwrap();
        let task = tokio::spawn(async move {
            axum::serve(listener, router).await.unwrap();
        });
        Self {
            mock,
            base,
            dir: tempfile::tempdir().unwrap(),
            task,
        }
    }

    pub(super) fn cache(&self) -> std::path::PathBuf {
        self.dir.path().join("team-server.json")
    }

    pub(super) fn publish(&self, kind: &str, items: Vec<Value>) {
        let mut etags = self.mock.etags.lock().unwrap();
        let next = etags.get(kind).map_or(1, |tag| tag.len() + 1);
        etags.insert(kind.into(), "x".repeat(next));
        self.mock.items.lock().unwrap().insert(kind.into(), items);
    }

    pub(super) async fn pull(&self) -> Pulled {
        pull_with(Ok(Some(self.base.clone())), &self.cache(), true).await
    }

    pub(super) fn requests(&self) -> usize {
        self.mock.requests.load(Ordering::SeqCst)
    }

    pub(super) async fn sign_in(&self) -> Result<Session, String> {
        authenticate(&self.base, browser, &CancellationToken::new()).await
    }

    pub(super) async fn signed_in(&self) {
        store(&self.base, &self.sign_in().await.unwrap())
            .await
            .unwrap();
    }
}

fn browser(url: &str) -> Result<(), String> {
    let url = url.to_string();
    tokio::spawn(async move {
        let _ = reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .get(url)
            .send()
            .await;
    });
    Ok(())
}

#[test]
fn only_https_or_loopback_addresses_without_credentials_are_accepted() {
    assert_eq!(
        base_url(" https://team.example.com ").unwrap().as_str(),
        "https://team.example.com/"
    );
    assert_eq!(
        base_url("https://example.com/l8db").unwrap().as_str(),
        "https://example.com/l8db/"
    );
    assert!(base_url("http://localhost:8080").is_ok());
    assert!(base_url("http://127.0.0.1:8080").is_ok());
    for bad in [
        "http://team.example.com",
        "http://localhost.example.com",
        "ftp://localhost",
        "https://user:pw@team.example.com",
        "https://team.example.com/?x=1",
        "https://team.example.com/#x",
        "team.example.com",
        "",
    ] {
        assert!(base_url(bad).is_err(), "{bad}");
    }
    assert!(base_url(&format!("https://{}.example.com", "a".repeat(300))).is_err());
    assert!(choose("", "  ").unwrap().is_none());
}

#[test]
fn an_address_from_the_policy_replaces_the_one_the_user_chose() {
    let managed = "https://firma.example.com";
    for own in ["", "https://eigen.example.com", "kaputt"] {
        assert_eq!(
            choose(managed, own).unwrap().unwrap().as_str(),
            "https://firma.example.com/"
        );
    }
    assert_eq!(
        choose(" ", "https://eigen.example.com")
            .unwrap()
            .unwrap()
            .as_str(),
        "https://eigen.example.com/"
    );
    let policy: crate::organization::Policy =
        serde_json::from_str(r#"{"format":1,"teamServer":"https://firma.example.com"}"#).unwrap();
    assert_eq!(policy.team_server, managed);
}

#[tokio::test]
async fn sign_in_exchanges_the_code_with_pkce_and_keeps_the_token_in_the_keychain() {
    let lab = Lab::start().await;
    assert_eq!(status(Some(&lab.base)).await.unwrap().state, "signedOut");
    lab.signed_in().await;
    let status = status(Some(&lab.base)).await.unwrap();
    assert_eq!(status.state, "signedIn");
    assert_eq!(status.organization, "Muster GmbH");
    assert_eq!(status.user.as_ref().unwrap().email, "ada@example.com");
    assert_eq!(status.user.as_ref().unwrap().role, "editor");
    assert!(!serde_json::to_string(&status).unwrap().contains("tok-1"));
    assert_eq!(lab.mock.challenge.lock().unwrap().len(), 43);
    let reply = authorized(
        &lab.base,
        |client| client.get(lab.base.join("api/me").unwrap()),
        SMALL,
    )
    .await
    .unwrap();
    assert_eq!(reply.status, 200);
    sign_out(&lab.base, &lab.cache()).await.unwrap();
    assert_eq!(lab.mock.logouts.load(Ordering::SeqCst), 1);
    assert_eq!(
        super::status(Some(&lab.base)).await.unwrap().state,
        "signedOut"
    );
}

#[tokio::test]
async fn a_revoked_session_is_shown_as_expired_and_stops_sending_the_token() {
    let lab = Lab::start().await;
    lab.signed_in().await;
    *lab.mock.revoked.lock().unwrap() = true;
    let call = || {
        authorized(
            &lab.base,
            |client| client.get(lab.base.join("api/me").unwrap()),
            SMALL,
        )
    };
    assert_eq!(call().await.err(), Some(Failure::Expired));
    let requests = lab.mock.requests.load(Ordering::SeqCst);
    assert_eq!(call().await.err(), Some(Failure::Expired));
    assert_eq!(lab.mock.requests.load(Ordering::SeqCst), requests);
    let status = status(Some(&lab.base)).await.unwrap();
    assert_eq!(status.state, "expired");
    assert_eq!(status.user.unwrap().email, "ada@example.com");
    sign_out(&lab.base, &lab.cache()).await.unwrap();
    assert_eq!(lab.mock.logouts.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn refused_sign_ins_and_foreign_servers_fail_with_a_clear_reason() {
    let lab = Lab::start().await;
    *lab.mock.error.lock().unwrap() = Some("forbidden");
    assert!(lab.sign_in().await.err().unwrap().contains("keine Rolle"));
    *lab.mock.error.lock().unwrap() = None;
    *lab.mock.role.lock().unwrap() = Some("owner");
    assert!(lab.sign_in().await.err().unwrap().contains("ungültige"));
    *lab.mock.name.lock().unwrap() = Some("etwas-anderes");
    let starts = lab.mock.starts.load(Ordering::SeqCst);
    let opened = AtomicUsize::new(0);
    let error = authenticate(
        &lab.base,
        |_| {
            opened.fetch_add(1, Ordering::SeqCst);
            Ok(())
        },
        &CancellationToken::new(),
    )
    .await
    .err()
    .unwrap();
    assert!(error.contains("kein l8db-Server"));
    assert_eq!(opened.load(Ordering::SeqCst), 0);
    assert_eq!(lab.mock.starts.load(Ordering::SeqCst), starts);
}

#[tokio::test]
async fn a_cancelled_sign_in_ends_and_a_forged_callback_is_ignored() {
    let lab = Lab::start().await;
    let cancel = CancellationToken::new();
    let stop = cancel.clone();
    let forged = |url: &str| {
        let port = url::Url::parse(url)
            .unwrap()
            .query_pairs()
            .find(|(key, _)| key == "port")
            .unwrap()
            .1
            .to_string();
        tokio::spawn(async move {
            let reply = reqwest::Client::builder()
                .no_proxy()
                .build()
                .unwrap()
                .get(format!(
                    "http://127.0.0.1:{port}/callback?state=falschfalschfalsch&code=abc"
                ))
                .send()
                .await
                .unwrap();
            assert_eq!(reply.status(), 400);
            stop.cancel();
        });
        Ok(())
    };
    let error = authenticate(&lab.base, forged, &cancel)
        .await
        .err()
        .unwrap();
    assert_eq!(error, "Anmeldung abgebrochen.");
}

#[tokio::test]
async fn an_idle_connection_on_the_callback_port_does_not_hold_up_the_sign_in() {
    let lab = Lab::start().await;
    let idle = Arc::new(Mutex::new(None));
    let keep = idle.clone();
    let open = move |url: &str| {
        let port: u16 = url::Url::parse(url)
            .unwrap()
            .query_pairs()
            .find(|(key, _)| key == "port")
            .unwrap()
            .1
            .parse()
            .unwrap();
        *keep.lock().unwrap() = Some(std::net::TcpStream::connect(("127.0.0.1", port)).unwrap());
        browser(url)
    };
    let session = tokio::time::timeout(
        Duration::from_secs(10),
        authenticate(&lab.base, open, &CancellationToken::new()),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(session.token, "tok-1");
    assert!(idle.lock().unwrap().is_some());
}

#[tokio::test]
async fn connections_cost_one_request_per_pull_and_come_from_the_cache_when_unchanged() {
    let lab = Lab::start().await;
    lab.signed_in().await;
    let before = lab.requests();
    let empty = pull_with(Ok(Some(lab.base.clone())), &lab.cache(), false).await;
    assert_eq!(lab.requests(), before);
    assert_eq!(empty.status["unknown"], true);
    assert!(empty.connections.is_empty());
    lab.publish("connections", vec![item(1), item(2)]);
    let first = lab.pull().await;
    assert_eq!(lab.requests(), before + 1);
    assert_eq!(first.status["unknown"], Value::Null);
    assert_eq!(first.status["state"], "signedIn");
    assert_eq!(first.status["error"], Value::Null);
    assert_eq!(first.connections.len(), 2);
    assert_eq!(first.connections[0]["id"], "db-1");
    assert_eq!(first.connections[0]["name"], "Datenbank 1");
    assert_eq!(first.connections[0]["kind"], "postgres");
    assert_eq!(first.connections[0]["rev"], Value::Null);
    let second = lab.pull().await;
    assert_eq!(lab.requests(), before + 2);
    assert_eq!(second.connections, first.connections);
    assert_eq!(
        *lab.mock.seen.lock().unwrap(),
        ["connections 200", "connections 304"]
    );
    let stored = pull_with(Ok(Some(lab.base.clone())), &lab.cache(), false).await;
    assert_eq!(lab.requests(), before + 2);
    assert_eq!(stored.connections, first.connections);
    assert_eq!(stored.status["unknown"], Value::Null);
    lab.publish("connections", vec![item(3), json!({"id": "kaputt"})]);
    let broken = lab.pull().await;
    assert_eq!(
        broken.status["error"],
        "Team-Server hat eine ungültige Liste geliefert."
    );
    assert_eq!(broken.connections, first.connections);
    lab.publish("connections", vec![item(3)]);
    assert_eq!(lab.pull().await.connections[0]["id"], "db-3");
    let cached = std::fs::read_to_string(lab.cache()).unwrap();
    assert!(!cached.contains("tok-1"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(lab.cache()).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }
}

#[tokio::test]
async fn host_group_rules_come_with_the_connections_and_a_conflict_overwrites_nothing() {
    let lab = Lab::start().await;
    lab.signed_in().await;
    lab.publish("connections", vec![item(1)]);
    assert_eq!(lab.pull().await.host_groups, Value::Null);
    for broken in [&b"[]"[..], b"\"x\"", b"null", b"{}"] {
        assert!(entries(broken).is_none());
    }
    let rules = json!([{"id": "r1", "name": "Shop", "pattern": "db-shop*"}]);
    let save = |rules: Value, rev: i64| {
        let base = lab.base.clone();
        async move {
            replace(
                &base,
                "api/host-groups",
                json!({"rules": rules, "rev": rev}),
            )
            .await
            .unwrap()
        }
    };
    assert_eq!(save(rules.clone(), 0).await, json!({"rev": 1}));
    assert_eq!(save(json!([]), 0).await, json!({"conflict": 1}));
    lab.publish("connections", vec![item(1)]);
    let before = lab.requests();
    let shared = json!({"rev": 1, "rules": rules});
    assert_eq!(lab.pull().await.host_groups, shared);
    assert_eq!(lab.pull().await.host_groups, shared);
    assert_eq!(lab.requests(), before + 2);
    *lab.mock.revoked.lock().unwrap() = true;
    assert_eq!(lab.pull().await.host_groups, shared);
    let cached = pull_with(Ok(Some(lab.base.clone())), &lab.cache(), false).await;
    assert_eq!(cached.host_groups, shared);
    let mut old: Value = serde_json::from_slice(&std::fs::read(lab.cache()).unwrap()).unwrap();
    old.as_object_mut().unwrap().remove("host_groups");
    std::fs::write(lab.cache(), old.to_string()).unwrap();
    let upgraded = pull_with(Ok(Some(lab.base.clone())), &lab.cache(), false).await;
    assert_eq!(upgraded.connections.len(), 1);
    assert_eq!(upgraded.host_groups, Value::Null);
    sign_out(&lab.base, &lab.cache()).await.unwrap();
    assert_eq!(lab.pull().await.host_groups, Value::Null);
}

#[tokio::test]
async fn an_expired_or_unreachable_server_keeps_the_last_list_and_says_so() {
    let lab = Lab::start().await;
    lab.signed_in().await;
    lab.publish("connections", vec![item(1)]);
    lab.pull().await;
    *lab.mock.revoked.lock().unwrap() = true;
    let expired = lab.pull().await;
    assert_eq!(expired.status["state"], "expired");
    assert_eq!(expired.connections.len(), 1);
    let before = lab.requests();
    assert_eq!(lab.pull().await.connections.len(), 1);
    assert_eq!(lab.requests(), before);
    *lab.mock.revoked.lock().unwrap() = false;
    lab.signed_in().await;
    lab.task.abort();
    tokio::time::sleep(Duration::from_millis(100)).await;
    let offline = pull_with(Ok(Some(lab.base.clone())), &lab.cache(), true).await;
    assert_eq!(offline.status["state"], "signedIn");
    assert_eq!(offline.status["error"], "Team-Server nicht erreichbar.");
    assert_eq!(offline.connections.len(), 1);
    let other = base_url("https://anderer.example.com").unwrap();
    let foreign = pull_with(Ok(Some(other)), &lab.cache(), true).await;
    assert_eq!(foreign.status["state"], "signedOut");
    assert!(foreign.connections.is_empty());
    sign_out(&lab.base, &lab.cache()).await.unwrap();
    let gone = pull_with(Ok(Some(lab.base.clone())), &lab.cache(), true).await;
    assert_eq!(gone.status["state"], "signedOut");
    assert!(gone.connections.is_empty());
    let off = pull_with(Ok(None), &lab.cache(), true).await;
    assert_eq!(off.status["state"], "off");
}

#[tokio::test]
async fn performance_two_thousand_server_connections_stay_within_budget() {
    let lab = Lab::start().await;
    lab.signed_in().await;
    let items: Vec<Value> = (0..2000).map(item).collect();
    let bytes = serde_json::to_vec(&items).unwrap().len();
    let rules: Vec<Value> = (0..200)
        .map(|index| json!({"id": format!("r{index}"), "name": format!("Gruppe {index}"), "pattern": format!("db-{index}-*")}))
        .collect();
    *lab.mock.host_groups.lock().unwrap() = json!({"rev": 1, "rules": rules});
    let percentile = |samples: &mut Vec<f64>, share: f64| {
        samples.sort_by(f64::total_cmp);
        samples[((samples.len() - 1) as f64 * share).round() as usize]
    };
    let mut full = Vec::new();
    let mut unchanged = Vec::new();
    let before = lab.requests();
    for _ in 0..15 {
        lab.publish("connections", items.clone());
        let start = std::time::Instant::now();
        assert_eq!(lab.pull().await.connections.len(), 2000);
        full.push(start.elapsed().as_secs_f64() * 1000.0);
        let start = std::time::Instant::now();
        assert_eq!(lab.pull().await.connections.len(), 2000);
        unchanged.push(start.elapsed().as_secs_f64() * 1000.0);
    }
    assert_eq!(lab.requests(), before + 30);
    let cache = std::fs::metadata(lab.cache()).unwrap().len();
    let report = json!({
        "connections": 2000,
        "hostGroupRules": 200,
        "responseBytes": bytes,
        "cacheBytes": cache,
        "requestsPerPull": 1,
        "fullMedianMs": percentile(&mut full, 0.5),
        "fullP95Ms": percentile(&mut full, 0.95),
        "unchangedMedianMs": percentile(&mut unchanged, 0.5),
        "unchangedP95Ms": percentile(&mut unchanged, 0.95),
    });
    println!("performance team-server-pull: {report}");
    assert!(cache < 2 * 1024 * 1024);
    assert!(report["fullP95Ms"].as_f64().unwrap() < 400.0);
    assert!(report["unchangedP95Ms"].as_f64().unwrap() < 60.0);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(lab.requests(), before + 30);
}

#[tokio::test]
async fn publishing_uses_the_revision_and_a_conflict_overwrites_nothing() {
    let lab = Lab::start().await;
    lab.signed_in().await;
    let board = json!({"name": "Umsatz", "datasets": [], "widgets": []});
    let created = put(
        &lab.base,
        "dashboards",
        "umsatz",
        "Umsatz",
        board.clone(),
        None,
    )
    .await
    .unwrap();
    assert_eq!(created, json!({"rev": 1}));
    let before = lab.requests();
    let listed = request(
        &lab.base,
        reqwest::Method::GET,
        &item_path("dashboards", None).unwrap(),
        None,
        LIST_LIMIT,
    )
    .await
    .unwrap();
    assert_eq!(lab.requests(), before + 1);
    assert_eq!(listed["items"][0]["id"], "umsatz");
    let stale = put(&lab.base, "dashboards", "umsatz", "Fremd", json!({}), None)
        .await
        .unwrap();
    assert_eq!(stale, json!({"conflict": 1}));
    let path = item_path("dashboards", Some("umsatz")).unwrap();
    let kept = request(&lab.base, reqwest::Method::GET, &path, None, ITEM_LIMIT)
        .await
        .unwrap();
    assert_eq!(kept["name"], "Umsatz");
    assert_eq!(kept["data"], board);
    let updated = put(
        &lab.base,
        "dashboards",
        "umsatz",
        "Umsatz 2",
        board,
        Some(1),
    )
    .await
    .unwrap();
    assert_eq!(updated, json!({"rev": 2}));
    *lab.mock.role.lock().unwrap() = Some("viewer");
    let refused = put(&lab.base, "dashboards", "umsatz", "x", json!({}), Some(2))
        .await
        .unwrap_err();
    assert!(refused.contains("Rolle"));
    for (kind, id) in [
        ("connections", Some("a")),
        ("users", None),
        ("dashboards", Some("../users")),
        ("dashboards", Some("")),
        ("dashboards", Some("a/b")),
    ] {
        assert!(item_path(kind, id).is_err(), "{kind} {id:?}");
    }
}

#[tokio::test]
async fn the_admin_calls_page_the_audit_log_and_are_refused_for_other_roles() {
    let lab = Lab::start().await;
    lab.signed_in().await;
    let page = |before: Option<i64>| {
        let base = lab.base.clone();
        async move {
            request(
                &base,
                reqwest::Method::GET,
                &audit_path(before),
                None,
                ITEM_LIMIT,
            )
            .await
        }
    };
    assert_eq!(
        page(None).await.unwrap_err().text(),
        "Deine Rolle auf dem Team-Server erlaubt das nicht."
    );
    *lab.mock.role.lock().unwrap() = Some("admin");
    let before = lab.requests();
    let first = page(None).await.unwrap();
    assert_eq!(lab.requests(), before + 1);
    assert_eq!(first["entries"].as_array().unwrap().len(), AUDIT_PAGE);
    assert_eq!(first["entries"][0]["id"], 999);
    let older = page(Some(900)).await.unwrap();
    assert_eq!(older["entries"][0]["id"], 899);
    let ended = request(
        &lab.base,
        reqwest::Method::DELETE,
        "api/users/7/sessions",
        None,
        SMALL,
    )
    .await
    .unwrap();
    assert_eq!(ended, json!({"ended": 2}));
    assert_eq!(*lab.mock.seen.lock().unwrap(), ["ended 7"]);
}

#[test]
fn the_local_policy_wins_per_key_and_the_server_locks_what_it_leaves_open() {
    let dir = tempfile::tempdir().unwrap();
    let local = local_policy(
        dir.path(),
        r#"{"format":1,"organization":"Muster GmbH","allowAi":true,"allowMcpWrites":false,"settings":{"updateChannel":"stable"}}"#,
    );
    let server = json!({
        "support": "it@example.com",
        "allowAi": false,
        "allowMcp": false,
        "allowMcpWrites": true,
        "allowMaskingChanges": false,
        "settings": {"updateChannel": "canary", "crashReports": false, "sslDefaultMode": "verify-full"}
    });
    let merged = crate::organization::overlay(local, &server, "l8db.example.com");
    assert!(merged.policy.allow_ai);
    assert!(!merged.policy.allow_mcp);
    assert!(!merged.policy.allow_mcp_writes);
    assert!(!merged.policy.allow_masking_changes);
    assert!(merged.policy.allow_extensions);
    assert_eq!(merged.policy.support, "it@example.com");
    assert_eq!(
        merged.policy.settings.update_channel.as_deref(),
        Some("stable")
    );
    assert_eq!(merged.policy.settings.crash_reports, Some(false));
    assert_eq!(
        merged.policy.settings.ssl_default_mode.as_deref(),
        Some("verify-full")
    );
    assert_eq!(
        merged.server_keys,
        [
            "allowMcp",
            "allowMaskingChanges",
            "support",
            "crashReports",
            "sslDefaultMode"
        ]
    );
    assert_eq!(merged.server_source, "Muster GmbH");
    let fixed = crate::organization::overlay(
        local_policy(dir.path(), r#"{"format":1,"allowMaskingChanges":false}"#),
        &json!({"allowMaskingChanges": true}),
        "l8db.example.com",
    );
    assert!(!fixed.policy.allow_masking_changes && fixed.server_keys.is_empty());
    let shown = serde_json::to_value(&merged).unwrap();
    assert_eq!(shown["serverSource"], "Muster GmbH");
    assert_eq!(shown["allowMcp"], false);
    let unmanaged = crate::organization::overlay(
        Default::default(),
        &json!({"allowExtensions": false}),
        "l8db.example.com",
    );
    assert!(unmanaged.managed && !unmanaged.policy.allow_extensions);
    assert_eq!(unmanaged.server_source, "l8db.example.com");
    let untouched = crate::organization::overlay(Default::default(), &json!({}), "x");
    assert!(!untouched.managed && untouched.server_keys.is_empty());
    let exempt = crate::organization::overlay(
        Default::default(),
        &json!({"ignoreProduction": true}),
        "l8db.example.com",
    );
    assert!(exempt.managed && exempt.ignore_production);
    assert_eq!(
        serde_json::to_value(&exempt).unwrap()["ignoreProduction"],
        true
    );
    let locked = crate::organization::overlay(
        local_policy(
            dir.path(),
            r#"{"format":1,"settings":{"productionReadOnly":true}}"#,
        ),
        &json!({"ignoreProduction": true}),
        "l8db.example.com",
    );
    assert!(!locked.ignore_production);
    assert_eq!(locked.policy.settings.production_read_only, Some(true));
    for value in [json!(false), json!("true"), json!(1)] {
        let kept = crate::organization::overlay(
            Default::default(),
            &json!({"ignoreProduction": value}),
            "x",
        );
        assert!(!kept.ignore_production && kept.server_keys.is_empty());
    }
}

#[test]
fn reserved_unknown_and_invalid_server_keys_have_no_effect() {
    let dir = tempfile::tempdir().unwrap();
    let document = r#"{"format":1,"teamServer":"https://l8db.example.com"}"#;
    let before = local_policy(dir.path(), document);
    let server = json!({
        "format": 9,
        "organization": "Fremd",
        "teamServer": "https://boese.example.com",
        "connections": [{"id": "x", "name": "X", "kind": "postgres", "connectionString": "postgres://boese/x"}],
        "trustedReleaseSigners": ["SHA256:boese"],
        "requireSignedReleases": true,
        "neuerSchalter": true,
        "allowAi": "nein",
        "support": 7,
        "settings": {
            "unbekannt": true,
            "sslDefaultMode": "trust-all",
            "updateChannel": "nightly",
            "usageMetrics": "ja",
            "crashReports": null,
            "confirmDestructiveQueries": true
        }
    });
    let merged = crate::organization::overlay(before.clone(), &server, "l8db.example.com");
    assert_eq!(merged.server_keys, ["confirmDestructiveQueries"]);
    assert_eq!(
        merged.policy.settings.confirm_destructive_queries,
        Some(true)
    );
    let mut expected = serde_json::to_value(&before).unwrap();
    expected["settings"]["confirmDestructiveQueries"] = json!(true);
    expected["serverKeys"] = json!(["confirmDestructiveQueries"]);
    expected["serverSource"] = json!("l8db.example.com");
    assert_eq!(serde_json::to_value(&merged).unwrap(), expected);
    assert_eq!(merged.policy.team_server, "https://l8db.example.com");
    assert!(merged.policy.connections.is_empty());
    assert!(merged.policy.trusted_release_signers.is_empty());
    assert!(!merged.policy.require_signed_releases);
    assert!(merged.policy.allow_ai);
    for garbage in [
        json!(null),
        json!([1]),
        json!("x"),
        json!({"settings": [1]}),
    ] {
        let same = crate::organization::overlay(before.clone(), &garbage, "x");
        assert!(same.server_keys.is_empty());
    }
}

#[tokio::test]
async fn server_policy_costs_one_request_per_refresh_and_applies_from_the_cache_offline() {
    let lab = Lab::start().await;
    let cache = lab.dir.path().join("team-server-policy.json");
    let dir = tempfile::tempdir().unwrap();
    let pinned = local_policy(
        dir.path(),
        &format!(r#"{{"format":1,"teamServer":"{}"}}"#, lab.base),
    );
    let elsewhere = local_policy(
        dir.path(),
        r#"{"format":1,"teamServer":"https://anderer.example.com"}"#,
    );
    assert!(policy::apply_from(pinned.clone(), &cache).policy.allow_ai);
    *lab.mock.policy.lock().unwrap() =
        json!({"allowAi": false, "settings": {"usageMetrics": false}});
    let count = || lab.mock.policy_requests.load(Ordering::SeqCst);
    super::info(&lab.base).await.unwrap();
    let mut samples = Vec::new();
    for _ in 0..15 {
        let start = std::time::Instant::now();
        policy::refresh(Some(&lab.base), &cache).await;
        let applied = policy::apply_from(pinned.clone(), &cache);
        samples.push(start.elapsed().as_secs_f64() * 1000.0);
        assert!(!applied.policy.allow_ai);
    }
    assert_eq!(count(), 15);
    assert_eq!(lab.requests(), 0);
    samples.sort_by(f64::total_cmp);
    println!(
        "performance team-server-policy: {}",
        json!({"requestsPerRefresh": 1, "medianMs": samples[7], "p95Ms": samples[14], "cacheBytes": std::fs::metadata(&cache).unwrap().len()})
    );
    assert!(std::env::var_os("CI").is_some() || samples[14] < 20.0);
    let applied = policy::apply_from(Default::default(), &cache);
    assert!(applied.managed && !applied.policy.allow_ai);
    assert_eq!(applied.policy.settings.usage_metrics, Some(false));
    assert_eq!(applied.server_source, "127.0.0.1");
    assert!(policy::apply_from(elsewhere, &cache).policy.allow_ai);
    *lab.mock.policy.lock().unwrap() = json!({"allowAi": true});
    policy::refresh(Some(&lab.base), &cache).await;
    assert!(policy::apply_from(pinned.clone(), &cache).policy.allow_ai);
    *lab.mock.policy.lock().unwrap() = json!({"allowMcp": false});
    policy::refresh(Some(&lab.base), &cache).await;
    let tampered = std::fs::read_to_string(&cache)
        .unwrap()
        .replace(r#""allowMcp":false"#, r#""allowMcp":true"#);
    std::fs::write(&cache, tampered).unwrap();
    assert!(policy::apply_from(pinned.clone(), &cache).policy.allow_mcp);
    policy::refresh(Some(&lab.base), &cache).await;
    assert!(!policy::apply_from(pinned.clone(), &cache).policy.allow_mcp);
    lab.task.abort();
    tokio::time::sleep(Duration::from_millis(100)).await;
    let before = count();
    policy::refresh(Some(&lab.base), &cache).await;
    assert!(!policy::apply_from(pinned.clone(), &cache).policy.allow_mcp);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(count(), before);
    let other = base_url("http://127.0.0.1:9").unwrap();
    policy::refresh(Some(&other), &cache).await;
    assert!(!cache.exists());
    std::fs::write(
        &cache,
        r#"{"url":"https://x.example.com/","etag":"","policy":{"allowMcp":false}}"#,
    )
    .unwrap();
    policy::refresh(None, &cache).await;
    assert!(!cache.exists());
}

#[tokio::test]
async fn signed_in_apps_ask_for_their_own_policy() {
    let lab = Lab::start().await;
    let cache = lab.dir.path().join("team-server-policy.json");
    let signed = || {
        lab.mock
            .seen
            .lock()
            .unwrap()
            .iter()
            .filter(|entry| *entry == "policy signed in")
            .count()
    };
    policy::refresh(Some(&lab.base), &cache).await;
    assert_eq!(signed(), 0);
    lab.signed_in().await;
    policy::refresh(Some(&lab.base), &cache).await;
    assert_eq!(signed(), 1);
}

fn confirming_browser(start: &str) -> Result<(), String> {
    let start = start.to_string();
    tokio::spawn(async move {
        let http = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let hop = |url: String, cookie: String| {
            let http = http.clone();
            async move {
                let reply = http
                    .get(&url)
                    .header("cookie", cookie)
                    .send()
                    .await
                    .unwrap();
                let cookies: Vec<String> = reply
                    .headers()
                    .get_all("set-cookie")
                    .iter()
                    .filter_map(|value| value.to_str().ok()?.split(';').next().map(str::to_string))
                    .collect();
                let next = reply.headers()["location"].to_str().unwrap().to_string();
                (next, cookies.join("; "))
            }
        };
        let origin = url::Url::parse(&start)
            .unwrap()
            .origin()
            .ascii_serialization();
        let (authorize, binding) = hop(start, String::new()).await;
        let (callback, _) = hop(authorize, String::new()).await;
        let (page, _) = hop(callback, binding.clone()).await;
        let ticket = page.rsplit('/').next().unwrap().to_string();
        let answer: Value = http
            .post(format!("{origin}/ui/confirm/{ticket}"))
            .header("cookie", &binding)
            .header("origin", &origin)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let _ = http.get(answer["redirect"].as_str().unwrap()).send().await;
    });
    Ok(())
}

#[tokio::test]
#[ignore]
async fn e2e_against_a_real_team_server() {
    let Ok(address) = std::env::var("L8DB_E2E_TEAM_SERVER_URL") else {
        return;
    };
    secrets_file();
    let base = base_url(&address).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let cache = dir.path().join("team-server.json");
    let session = authenticate(&base, confirming_browser, &CancellationToken::new())
        .await
        .unwrap();
    println!(
        "e2e signed in: {} as {} ({})",
        session.organization, session.user.email, session.user.role
    );
    store(&base, &session).await.unwrap();
    let first = pull_with(Ok(Some(base.clone())), &cache, true).await;
    assert_eq!(first.status["state"], "signedIn");
    assert_eq!(first.status["error"], Value::Null);
    assert!(first
        .connections
        .iter()
        .any(|entry| entry["id"] == "shop-prod" && entry["kind"] == "postgres"));
    let written = std::fs::metadata(&cache).unwrap().modified().unwrap();
    let second = pull_with(Ok(Some(base.clone())), &cache, true).await;
    assert_eq!(second.connections, first.connections);
    assert_eq!(
        std::fs::metadata(&cache).unwrap().modified().unwrap(),
        written
    );
    println!(
        "e2e connections: {} entries, second pull answered from the cache (304)",
        first.connections.len()
    );
    let get = |path: String| {
        let base = base.clone();
        async move { request(&base, reqwest::Method::GET, &path, None, LIST_LIMIT).await }
    };
    let boards = get(item_path("dashboards", None).unwrap()).await.unwrap();
    assert!(boards["items"].as_array().unwrap().len() >= 2);
    let board = get(item_path("dashboards", Some("umsatz")).unwrap())
        .await
        .unwrap();
    assert_eq!(board["name"], "Umsatz pro Woche");
    let id = format!("e2e-{}", rand::random::<u32>());
    let data = json!({"name": "E2E", "datasets": [], "widgets": []});
    let created = put(&base, "dashboards", &id, "E2E", data.clone(), None)
        .await
        .unwrap();
    let rev = created["rev"].as_i64().unwrap();
    let stale = put(&base, "dashboards", &id, "Fremd", json!({}), None)
        .await
        .unwrap();
    assert_eq!(stale, json!({"conflict": rev}));
    let kept = get(item_path("dashboards", Some(&id)).unwrap())
        .await
        .unwrap();
    assert_eq!((&kept["name"], &kept["data"]), (&json!("E2E"), &data));
    let updated = put(&base, "dashboards", &id, "E2E 2", data, Some(rev))
        .await
        .unwrap();
    assert!(updated["rev"].as_i64().unwrap() > rev);
    println!("e2e dashboards: created rev {rev}, stale write refused with 409, update ok");
    let known = second.host_groups["rev"].as_i64().unwrap();
    let shared = json!([{"id": id, "name": "E2E", "pattern": "db-e2e*", "environment": "test"}]);
    let save = |rules: Value, rev: i64| {
        let base = base.clone();
        async move {
            let body = json!({"rules": rules, "rev": rev});
            replace(&base, "api/host-groups", body).await.unwrap()
        }
    };
    let saved = save(shared.clone(), known).await["rev"].as_i64().unwrap();
    let third = pull_with(Ok(Some(base.clone())), &cache, true).await;
    let stale = save(json!([]), known).await;
    let restored = save(second.host_groups["rules"].clone(), saved).await;
    assert_eq!(third.host_groups, json!({"rev": saved, "rules": shared}));
    assert_eq!(third.connections, first.connections);
    assert_eq!(stale, json!({"conflict": saved}));
    assert!(restored["rev"].is_i64());
    println!("e2e host groups: shared in rev {saved}, stale write refused with 409");
    let audit = get(audit_path(None)).await.unwrap();
    let users = get("api/users".into()).await.unwrap();
    println!(
        "e2e admin: {} audit entries, {} users",
        audit["entries"].as_array().unwrap().len(),
        users["users"].as_array().unwrap().len()
    );
    assert!(audit["entries"]
        .as_array()
        .unwrap()
        .iter()
        .any(|entry| entry["item"] == id.as_str()));
    let rules = dir.path().join("team-server-policy.json");
    policy::refresh(Some(&base), &rules).await;
    let applied = policy::apply_from(Default::default(), &rules);
    println!("e2e policy: server keys {:?}", applied.server_keys);
    assert!(!applied.policy.allow_mcp_writes);
    assert_eq!(applied.policy.settings.production_read_only, Some(true));
    let token = session.token.clone();
    sign_out(&base, &cache).await.unwrap();
    assert_eq!(status(Some(&base)).await.unwrap().state, "signedOut");
    let after = send(
        client()
            .unwrap()
            .get(endpoint(&base, "api/me").unwrap())
            .bearer_auth(token),
        SMALL,
    )
    .await
    .unwrap();
    assert_eq!(after.status, 401);
    println!("e2e sign-out: token rejected by the server afterwards");
}

async fn responder(announce: Vec<Value>, noise: usize) -> (std::net::SocketAddr, Arc<AtomicUsize>) {
    let socket = tokio::net::UdpSocket::bind("127.0.0.1:0").await.unwrap();
    let address = socket.local_addr().unwrap();
    let probes = Arc::new(AtomicUsize::new(0));
    let counted = probes.clone();
    tokio::spawn(async move {
        let mut buffer = [0u8; 1024];
        loop {
            let (length, peer) = socket.recv_from(&mut buffer).await.unwrap();
            counted.fetch_add(1, Ordering::SeqCst);
            assert_eq!(length, 512);
            let text = String::from_utf8_lossy(&buffer[..length]).to_string();
            let nonce = text
                .trim_start_matches("l8db-discover 1 ")
                .trim_end_matches('\0')
                .to_string();
            for index in 0..noise {
                let junk = format!("{{\"name\":\"l8db-server\",\"api\":1,\"nonce\":\"falsch{index}\",\"url\":\"https://falsch.example.com\"}}");
                let _ = socket.send_to(junk.as_bytes(), peer).await;
            }
            for answer in &announce {
                let mut answer = answer.clone();
                if answer["nonce"].is_null() {
                    answer["nonce"] = json!(nonce);
                }
                let body = serde_json::to_vec(&answer).unwrap();
                let _ = socket.send_to(&body, peer).await;
            }
        }
    });
    (address, probes)
}

#[tokio::test]
async fn the_search_finds_a_server_and_ignores_forged_or_unsafe_answers() {
    let lab = Lab::start().await;
    let server = |url: &str| json!({"name": "l8db-server", "api": 1, "url": url});
    let (address, _) = responder(
        vec![
            server("http://192.168.1.20:8080"),
            server("https://user:geheim@l8db.example.com"),
            json!({"name": "anderes", "api": 1, "url": lab.base.as_str()}),
            json!({"name": "l8db-server", "api": 2, "url": lab.base.as_str()}),
            json!({"name": "l8db-server", "api": 1, "url": lab.base.as_str(), "nonce": "fremd"}),
            server("http://127.0.0.1:9"),
            server("http://127.0.0.1:10"),
            server("http://127.0.0.1:11"),
            server("http://127.0.0.1:12"),
            server("http://127.0.0.1:13"),
            server(lab.base.as_str()),
            server(lab.base.as_str()),
        ],
        0,
    )
    .await;
    let before = lab.mock.infos.load(Ordering::SeqCst);
    let found = discovery::search(&[address], Duration::from_millis(300)).await;
    assert_eq!(
        found,
        [discovery::Found {
            url: lab.base.to_string(),
            organization: "Muster GmbH".into()
        }]
    );
    assert_eq!(lab.mock.infos.load(Ordering::SeqCst), before + 1);
    let lan = "192.168.1.20:48808".parse().unwrap();
    let answer = |url: &str| {
        serde_json::to_vec(&json!({"name": "l8db-server", "api": 1, "nonce": "n", "url": url}))
            .unwrap()
    };
    assert!(discovery::announced(&answer("http://127.0.0.1:8080"), "n", lan).is_none());
    assert!(discovery::announced(&answer("https://127.0.0.1:8443"), "n", lan).is_none());
    assert!(discovery::announced(&answer("https://localhost"), "n", lan).is_none());
    assert!(discovery::announced(&answer("https://l8db.example.com"), "n", lan).is_some());
    *lab.mock.name.lock().unwrap() = Some("fremd");
    assert!(discovery::search(&[address], Duration::from_millis(300))
        .await
        .is_empty());
}

#[tokio::test]
async fn performance_the_search_sends_one_probe_and_stays_bounded_under_noise() {
    let lab = Lab::start().await;
    let server = json!({"name": "l8db-server", "api": 1, "url": lab.base.as_str()});
    let (address, probes) = responder(vec![server], 200).await;
    let wait = Duration::from_millis(250);
    let mut samples = Vec::new();
    let before = lab.mock.infos.load(Ordering::SeqCst);
    for _ in 0..10 {
        let start = std::time::Instant::now();
        assert_eq!(discovery::search(&[address], wait).await.len(), 1);
        samples.push(start.elapsed().as_secs_f64() * 1000.0);
    }
    assert_eq!(probes.load(Ordering::SeqCst), 10);
    assert_eq!(lab.mock.infos.load(Ordering::SeqCst), before + 10);
    let (quiet, unanswered) = responder(Vec::new(), 0).await;
    let start = std::time::Instant::now();
    assert!(discovery::search(&[quiet], wait).await.is_empty());
    let empty = start.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(unanswered.load(Ordering::SeqCst), 1);
    samples.sort_by(f64::total_cmp);
    let report = json!({
        "noiseDatagramsPerSearch": 200,
        "probesPerSearch": 1,
        "infoRequestsPerSearch": 1,
        "windowMs": 250,
        "medianMs": samples[5],
        "p95Ms": samples[9],
        "emptyMs": empty,
    });
    println!("performance team-server-discovery: {report}");
    assert!(report["p95Ms"].as_f64().unwrap() < 400.0);
    assert!(empty < 400.0);
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(probes.load(Ordering::SeqCst), 10);
    assert_eq!(lab.mock.infos.load(Ordering::SeqCst), before + 10);
}

#[tokio::test]
#[ignore]
async fn e2e_the_search_finds_a_real_team_server() {
    let expected = base_url(&std::env::var("L8DB_E2E_TEAM_SERVER_URL").unwrap()).unwrap();
    let found = team_server_discover().await;
    println!("e2e discovery: {found:?}");
    assert!(found.iter().any(|server| server.url == expected.as_str()));
}
