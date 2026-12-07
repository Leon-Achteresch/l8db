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
    pub items: Mutex<HashMap<String, Vec<Value>>>,
    pub etags: Mutex<HashMap<String, String>>,
    pub seen: Mutex<Vec<String>>,
}

pub(super) struct Lab {
    pub mock: Arc<Mock>,
    pub base: url::Url,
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
                .route("/api/me", get(me)),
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
        Self { mock, base, task }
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
    sign_out(&lab.base).await.unwrap();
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
    sign_out(&lab.base).await.unwrap();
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
