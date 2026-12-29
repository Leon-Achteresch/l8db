use crate::cloud_accounts::{http as cloud_http, oauth};
use crate::db::secrets::{backend_secret, remove_backend_secret, set_backend_secret};
use base64::Engine;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;

pub(crate) mod discovery;
pub(crate) mod policy;
#[cfg(test)]
mod tests;

const LOGIN_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_CALLBACKS: usize = 32;
const SMALL: usize = 64 * 1024;
const LIST_LIMIT: usize = 16 * 1024 * 1024;
const MAX_ITEMS: usize = 5000;
const ITEM_LIMIT: usize = 2 * 1024 * 1024;
const AUDIT_PAGE: usize = 100;
const ROLES: [&str; 3] = ["viewer", "editor", "admin"];

fn client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client);
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("HTTP-Client konnte nicht erstellt werden: {e}"))?;
    Ok(CLIENT.get_or_init(|| client))
}

pub(super) async fn remove_cache(path: &Path) {
    if let Err(error) = tokio::fs::remove_file(path).await {
        if error.kind() != std::io::ErrorKind::NotFound {
            log::warn!(
                "Team-Server: Cache {} konnte nicht gelöscht werden: {error}",
                path.display()
            );
        }
    }
}

pub(crate) fn base_url(input: &str) -> Result<url::Url, String> {
    let input = input.trim();
    if input.len() > 300 {
        return Err("Server-Adresse ist zu lang.".into());
    }
    let mut url = url::Url::parse(input).map_err(|_| "Server-Adresse ist ungültig.".to_string())?;
    let local = url.host().as_ref().is_some_and(cloud_http::is_loopback);
    if url.scheme() != "https" && !(url.scheme() == "http" && local) {
        return Err(
            "Der Team-Server braucht https://. http:// ist nur für localhost erlaubt.".into(),
        );
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Server-Adresse darf keine Zugangsdaten oder Parameter enthalten.".into());
    }
    let path = format!("{}/", url.path().trim_end_matches('/'));
    url.set_path(&path);
    Ok(url)
}

fn choose(managed: &str, server: &str) -> Result<Option<url::Url>, String> {
    let address = if managed.trim().is_empty() {
        server
    } else {
        managed
    };
    if address.trim().is_empty() {
        return Ok(None);
    }
    base_url(address).map(Some)
}

pub(crate) fn resolve(server: &str) -> Result<Option<url::Url>, String> {
    choose(
        &crate::organization::current(false)?.policy.team_server,
        server,
    )
}

fn required(server: &str) -> Result<url::Url, String> {
    resolve(server)?.ok_or_else(|| "Kein Team-Server eingestellt.".to_string())
}

fn endpoint(base: &url::Url, path: &str) -> Result<url::Url, String> {
    base.join(path)
        .map_err(|_| "Server-Adresse ist ungültig.".to_string())
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct User {
    pub id: i64,
    pub email: String,
    pub name: String,
    pub role: String,
}

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct Session {
    token: String,
    expires: i64,
    user: User,
    organization: String,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub url: String,
    pub state: &'static str,
    pub organization: String,
    pub user: Option<User>,
    pub expires: Option<i64>,
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn account(base: &url::Url) -> String {
    format!("backend:team-server:{base}")
}

async fn session(base: &url::Url) -> Result<Option<Session>, String> {
    Ok(backend_secret(account(base))
        .await?
        .and_then(|raw| serde_json::from_str(&raw).ok()))
}

async fn store(base: &url::Url, session: &Session) -> Result<(), String> {
    set_backend_secret(
        account(base),
        serde_json::to_string(session).map_err(|e| e.to_string())?,
    )
    .await
}

fn live(session: &Session) -> bool {
    !session.token.is_empty() && session.expires > now()
}

fn status_of(base: Option<&url::Url>, session: Option<&Session>) -> Status {
    Status {
        url: base.map(ToString::to_string).unwrap_or_default(),
        state: match (base, session) {
            (None, _) => "off",
            (_, None) => "signedOut",
            (_, Some(session)) if live(session) => "signedIn",
            _ => "expired",
        },
        organization: session
            .map(|session| session.organization.clone())
            .unwrap_or_default(),
        user: session.map(|session| session.user.clone()),
        expires: session.map(|session| session.expires),
    }
}

pub(crate) async fn status(base: Option<&url::Url>) -> Result<Status, String> {
    let session = match base {
        Some(base) => session(base).await?,
        None => None,
    };
    Ok(status_of(base, session.as_ref()))
}

fn sessions() -> &'static tokio::sync::Mutex<()> {
    static SESSIONS: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    SESSIONS.get_or_init(Default::default)
}

async fn expire(base: &url::Url, token: &str) {
    let _guard = sessions().lock().await;
    if let Ok(Some(mut current)) = session(base).await {
        if current.token == token {
            current.token.clear();
            let _ = store(base, &current).await;
        }
    }
}

pub(crate) struct Reply {
    pub status: u16,
    pub etag: Option<String>,
    pub body: Vec<u8>,
}

async fn send(request: reqwest::RequestBuilder, limit: usize) -> Result<Reply, String> {
    let response = request.send().await.map_err(|error| {
        if error.is_timeout() {
            "Team-Server antwortet nicht (Zeitüberschreitung).".to_string()
        } else {
            "Team-Server nicht erreichbar.".to_string()
        }
    })?;
    let status = response.status().as_u16();
    let etag = response
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|value| value.to_str().ok())
        .filter(|value| value.len() <= 200)
        .map(str::to_string);
    let mut body = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| "Antwort des Team-Servers wurde abgebrochen.".to_string())?;
        if body.len() + chunk.len() > limit {
            return Err("Antwort des Team-Servers ist zu groß.".into());
        }
        body.extend_from_slice(&chunk);
    }
    Ok(Reply { status, etag, body })
}

#[derive(Debug, PartialEq)]
pub(crate) enum Failure {
    SignedOut,
    Expired,
    Offline(String),
    Api {
        status: u16,
        code: String,
        rev: Option<i64>,
    },
}

impl Failure {
    pub(crate) fn text(&self) -> String {
        match self {
            Failure::SignedOut => "Nicht am Team-Server angemeldet.".into(),
            Failure::Expired => {
                "Die Anmeldung am Team-Server ist abgelaufen. Bitte neu anmelden.".into()
            }
            Failure::Offline(message) => message.clone(),
            Failure::Api { code, .. } => match code.as_str() {
                "forbidden" => "Deine Rolle auf dem Team-Server erlaubt das nicht.".into(),
                "not_found" => "Eintrag auf dem Team-Server nicht gefunden.".into(),
                "conflict" => "Jemand anderes hat den Eintrag inzwischen geändert.".into(),
                "full" => "Der Team-Server ist voll.".into(),
                "too_large" => "Der Eintrag ist zu groß (höchstens 1 MB).".into(),
                "secret_not_allowed" => {
                    "Der Eintrag enthält Zugangsdaten und wurde abgelehnt.".into()
                }
                "invalid_grant" => "Die Anmeldung ist abgelaufen. Bitte erneut starten.".into(),
                code => format!("Team-Server meldet einen Fehler ({code})."),
            },
        }
    }
}

impl From<Failure> for String {
    fn from(failure: Failure) -> Self {
        failure.text()
    }
}

fn api_failure(reply: &Reply) -> Failure {
    let body = serde_json::from_slice::<Value>(&reply.body).unwrap_or(Value::Null);
    let code: String = body["error"]
        .as_str()
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_ascii_lowercase() || *c == '_')
        .take(40)
        .collect();
    if code.is_empty() {
        return Failure::Offline(format!(
            "Team-Server antwortet unerwartet (HTTP {}).",
            reply.status
        ));
    }
    Failure::Api {
        status: reply.status,
        code,
        rev: body["rev"].as_i64(),
    }
}

pub(crate) async fn authorized(
    base: &url::Url,
    build: impl FnOnce(&reqwest::Client) -> reqwest::RequestBuilder,
    limit: usize,
) -> Result<Reply, Failure> {
    let session = session(base)
        .await
        .map_err(Failure::Offline)?
        .ok_or(Failure::SignedOut)?;
    if !live(&session) {
        return Err(Failure::Expired);
    }
    let reply = send(
        build(client().map_err(Failure::Offline)?).bearer_auth(&session.token),
        limit,
    )
    .await
    .map_err(Failure::Offline)?;
    match reply.status {
        401 => {
            expire(base, &session.token).await;
            Err(Failure::Expired)
        }
        200..=299 | 304 => Ok(reply),
        _ => Err(api_failure(&reply)),
    }
}

fn clip(value: &Value, max: usize) -> String {
    value
        .as_str()
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(max)
        .collect()
}

fn user(value: &Value) -> Result<User, String> {
    let role = value["role"].as_str().unwrap_or_default();
    match value["id"].as_i64() {
        Some(id) if ROLES.contains(&role) => Ok(User {
            id,
            email: clip(&value["email"], 320),
            name: clip(&value["name"], 200),
            role: role.to_string(),
        }),
        _ => Err("Team-Server hat eine ungültige Anmeldung geliefert.".into()),
    }
}

async fn info(base: &url::Url) -> Result<String, String> {
    let reply = send(client()?.get(endpoint(base, "api/info")?), SMALL).await?;
    let body = serde_json::from_slice::<Value>(&reply.body).unwrap_or(Value::Null);
    if reply.status != 200 || body["name"] != "l8db-server" {
        return Err("Unter dieser Adresse antwortet kein l8db-Server.".into());
    }
    if body["api"] != 1 {
        return Err(
            "Dieser Team-Server spricht eine andere Schnittstelle. Bitte l8db aktualisieren."
                .into(),
        );
    }
    Ok(clip(&body["organization"], 200))
}

fn denied(reason: &str) -> String {
    match reason {
        "denied" => "Anmeldung abgebrochen.".into(),
        "forbidden" => {
            "Dein Konto hat auf diesem Team-Server keine Rolle. Bitte die IT kontaktieren.".into()
        }
        "identity_provider" => "Der Identity-Provider hat die Anmeldung abgelehnt.".into(),
        _ => "Der Team-Server konnte die Anmeldung nicht abschließen.".into(),
    }
}

async fn answer(mut stream: tokio::net::TcpStream, state: String) -> oauth::CallbackOutcome {
    let Some(head) = oauth::read_head(&mut stream).await else {
        return oauth::CallbackOutcome::Ignored;
    };
    let (status, outcome) = oauth::parse_callback(&head, &state);
    let message = match &outcome {
        oauth::CallbackOutcome::Code(_) => "Du kannst dieses Fenster schließen.",
        oauth::CallbackOutcome::Denied(_) => {
            "Anmeldung fehlgeschlagen. Du kannst dieses Fenster schließen."
        }
        oauth::CallbackOutcome::Ignored => "Ungültige Anfrage.",
    };
    if let Err(error) = stream.write_all(&oauth::page(status, message)).await {
        log::debug!("Team-Server: Anmeldeseite nicht ausgeliefert: {error}");
    } else if let Err(error) = stream.shutdown().await {
        log::debug!("Team-Server: Anmeldeverbindung nicht sauber geschlossen: {error}");
    }
    outcome
}

async fn callback(
    listener: tokio::net::TcpListener,
    state: &str,
    cancel: &CancellationToken,
) -> Result<String, String> {
    let deadline = tokio::time::sleep(LOGIN_TIMEOUT);
    tokio::pin!(deadline);
    let mut open = tokio::task::JoinSet::new();
    let mut accepted = 0;
    loop {
        tokio::select! {
            _ = cancel.cancelled() => return Err("Anmeldung abgebrochen.".into()),
            _ = &mut deadline => return Err("Anmeldung: Zeitüberschreitung. Bitte erneut starten.".into()),
            connection = listener.accept(), if accepted < MAX_CALLBACKS => {
                if let Ok((stream, _)) = connection {
                    accepted += 1;
                    open.spawn(answer(stream, state.to_string()));
                }
            }
            Some(outcome) = open.join_next() => match outcome {
                Ok(oauth::CallbackOutcome::Code(code)) => return Ok(code),
                Ok(oauth::CallbackOutcome::Denied(reason)) => return Err(denied(&reason)),
                _ if accepted >= MAX_CALLBACKS && open.is_empty() => {
                    return Err("Anmeldung: zu viele ungültige Rückrufe. Bitte erneut starten.".into())
                }
                _ => {}
            },
        }
    }
}

fn random_token<const N: usize>() -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(cloud_http::random_bytes::<N>())
}

pub(crate) async fn authenticate(
    base: &url::Url,
    open: impl FnOnce(&str) -> Result<(), String>,
    cancel: &CancellationToken,
) -> Result<Session, String> {
    let organization = info(base).await?;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|_| "Lokaler Anmelde-Port konnte nicht geöffnet werden.".to_string())?;
    let port = listener
        .local_addr()
        .map(|address| address.port())
        .ok()
        .filter(|port| *port >= 1024)
        .ok_or("Lokaler Anmelde-Port nicht verfügbar.")?;
    let state = random_token::<24>();
    let verifier = random_token::<32>();
    let mut start = endpoint(base, "auth/start")?;
    start
        .query_pairs_mut()
        .append_pair("port", &port.to_string())
        .append_pair("state", &state)
        .append_pair("challenge", &oauth::challenge(&verifier));
    open(start.as_str())?;
    let code = callback(listener, &state, cancel).await?;
    let reply = send(
        client()?
            .post(endpoint(base, "api/token")?)
            .json(&json!({"code": code, "verifier": verifier})),
        SMALL,
    )
    .await?;
    if reply.status != 200 {
        return Err(api_failure(&reply).text());
    }
    let body = serde_json::from_slice::<Value>(&reply.body).unwrap_or(Value::Null);
    let token = body["token"].as_str().unwrap_or_default();
    let expires = body["expires"].as_i64().unwrap_or_default();
    if token.is_empty() || token.len() > 512 || expires <= now() {
        return Err("Team-Server hat eine ungültige Anmeldung geliefert.".into());
    }
    Ok(Session {
        token: token.to_string(),
        expires,
        user: user(&body["user"])?,
        organization,
    })
}

fn pending() -> &'static Mutex<Option<CancellationToken>> {
    static PENDING: OnceLock<Mutex<Option<CancellationToken>>> = OnceLock::new();
    PENDING.get_or_init(Default::default)
}

fn replace_pending(next: Option<CancellationToken>) {
    let mut pending = pending().lock().unwrap_or_else(|lock| lock.into_inner());
    if let Some(previous) = std::mem::replace(&mut *pending, next) {
        previous.cancel();
    }
}

pub(crate) async fn sign_out(base: &url::Url, cache: &Path) -> Result<(), String> {
    let ended = {
        let _guard = sessions().lock().await;
        let ended = session(base).await?.filter(live);
        remove_backend_secret(account(base)).await?;
        ended
    };
    if let Some(session) = ended {
        let request = client().and_then(|client| {
            Ok(client
                .post(endpoint(base, "api/logout")?)
                .bearer_auth(&session.token))
        });
        let sent = match request {
            Ok(request) => send(request, SMALL).await.map(|_| ()),
            Err(error) => Err(error),
        };
        if let Err(error) = sent {
            log::warn!("Team-Server: Abmeldung am Server fehlgeschlagen: {error}");
        }
    }
    remove_cache(cache).await;
    Ok(())
}

#[derive(Default)]
pub(crate) struct Pulled {
    pub status: Value,
    pub connections: Vec<Value>,
    pub host_groups: Value,
}

#[derive(Default, Serialize, Deserialize)]
struct Cache {
    url: String,
    etag: String,
    connections: Vec<Value>,
    #[serde(default)]
    host_groups: Value,
}

pub(crate) fn cache_file() -> PathBuf {
    crate::mcp::config::config_dir().join("team-server.json")
}

async fn read_cache(path: &Path, base: &url::Url) -> Cache {
    match tokio::fs::metadata(path).await {
        Ok(meta) if meta.len() <= 2 * LIST_LIMIT as u64 => {}
        _ => return Cache::default(),
    }
    tokio::fs::read(path)
        .await
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Cache>(&bytes).ok())
        .filter(|cache| cache.url == base.as_str())
        .unwrap_or_default()
}

async fn write_private(path: &Path, content: &impl Serialize) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;
    let bytes = serde_json::to_vec(content).map_err(|e| e.to_string())?;
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    let mut options = tokio::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.open(&tmp).await.map_err(|e| e.to_string())?;
    file.write_all(&bytes).await.map_err(|e| e.to_string())?;
    file.flush().await.map_err(|e| e.to_string())?;
    drop(file);
    tokio::fs::rename(&tmp, path)
        .await
        .map_err(|e| e.to_string())
}

fn entries(body: &[u8]) -> Option<(Vec<Value>, Value)> {
    let mut list = serde_json::from_slice::<Value>(body).ok()?;
    let host_groups = list
        .get_mut("hostGroups")
        .map(Value::take)
        .unwrap_or_default();
    let items = list.get_mut("items")?.as_array_mut()?;
    Some((
        items
            .drain(..)
            .take(MAX_ITEMS)
            .map(|mut item| {
                let mut entry = match item.get_mut("data").map(Value::take) {
                    Some(Value::Object(data)) => data,
                    _ => return None,
                };
                entry.insert("id".into(), item.get_mut("id")?.take());
                entry.insert("name".into(), item.get_mut("name")?.take());
                Some(Value::Object(entry))
            })
            .collect::<Option<Vec<Value>>>()?,
        host_groups,
    ))
}

pub(crate) async fn pull(server: &str, network: bool) -> Pulled {
    pull_with(resolve(server), &cache_file(), network).await
}

async fn pull_with(base: Result<Option<url::Url>, String>, path: &Path, network: bool) -> Pulled {
    let base = match base {
        Ok(Some(base)) => base,
        Ok(None) => {
            return Pulled {
                status: json!(status_of(None, None)),
                ..Default::default()
            }
        }
        Err(error) => {
            return Pulled {
                status: json!({"url": "", "state": "off", "error": error}),
                ..Default::default()
            }
        }
    };
    let mut cache = read_cache(path, &base).await;
    let mut error = None;
    let fetched = match endpoint(&base, "api/connections?full=1&hostGroups=1") {
        Ok(_) if !network => Err(Failure::SignedOut),
        Ok(url) => {
            authorized(
                &base,
                |client| {
                    let request = client.get(url);
                    if cache.etag.is_empty() {
                        request
                    } else {
                        request.header(reqwest::header::IF_NONE_MATCH, &cache.etag)
                    }
                },
                LIST_LIMIT,
            )
            .await
        }
        Err(error) => Err(Failure::Offline(error)),
    };
    match fetched {
        Ok(reply) if reply.status == 304 => {}
        Ok(reply) => match entries(&reply.body) {
            Some((connections, host_groups)) => {
                cache = Cache {
                    url: base.to_string(),
                    etag: reply.etag.unwrap_or_default(),
                    connections,
                    host_groups,
                };
                error = write_private(path, &cache).await.err();
            }
            None => error = Some("Team-Server hat eine ungültige Liste geliefert.".to_string()),
        },
        Err(Failure::SignedOut | Failure::Expired) => {}
        Err(failure) => error = Some(failure.text()),
    }
    let mut status = match status(Some(&base)).await {
        Ok(status) => json!(status),
        Err(failure) => {
            error = Some(failure);
            json!({"url": base.as_str(), "state": "signedOut"})
        }
    };
    if status["state"] == "signedOut" && error.is_none() {
        remove_cache(path).await;
        return Pulled {
            status,
            ..Default::default()
        };
    }
    if cache.url.is_empty() && (!network || error.is_some() || status["state"] != "signedIn") {
        status["unknown"] = json!(true);
    }
    if let Some(error) = error {
        status["error"] = json!(error);
    }
    Pulled {
        status,
        connections: cache.connections,
        host_groups: cache.host_groups,
    }
}

fn item_path(kind: &str, id: Option<&str>) -> Result<String, String> {
    if kind != "dashboards" {
        return Err("Diese Art von Einträgen wird nicht unterstützt.".into());
    }
    match id {
        None => Ok(format!("api/{kind}")),
        Some(id)
            if (1..=64).contains(&id.len())
                && id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-') =>
        {
            Ok(format!("api/{kind}/{id}"))
        }
        Some(_) => Err("Ungültige Kennung.".into()),
    }
}

async fn request(
    base: &url::Url,
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
    limit: usize,
) -> Result<Value, Failure> {
    let url = endpoint(base, path).map_err(Failure::Offline)?;
    let reply = authorized(
        base,
        |client| {
            let request = client.request(method, url);
            match &body {
                Some(body) => request.json(body),
                None => request,
            }
        },
        limit,
    )
    .await?;
    if reply.body.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&reply.body)
        .map_err(|_| Failure::Offline("Team-Server hat eine ungültige Antwort geliefert.".into()))
}

async fn put(
    base: &url::Url,
    kind: &str,
    id: &str,
    name: &str,
    data: Value,
    rev: Option<i64>,
) -> Result<Value, String> {
    let path = item_path(kind, Some(id))?;
    replace(base, &path, json!({"name": name, "data": data, "rev": rev})).await
}

async fn replace(base: &url::Url, path: &str, body: Value) -> Result<Value, String> {
    match request(base, reqwest::Method::PUT, path, Some(body), SMALL).await {
        Ok(reply) => Ok(reply),
        Err(Failure::Api { code, rev, .. }) if code == "conflict" => Ok(json!({"conflict": rev})),
        Err(failure) => Err(failure.text()),
    }
}

#[tauri::command]
pub async fn team_server_list(server: String, kind: String) -> Result<Value, String> {
    let path = item_path(&kind, None)?;
    Ok(request(
        &required(&server)?,
        reqwest::Method::GET,
        &path,
        None,
        LIST_LIMIT,
    )
    .await?)
}

#[tauri::command]
pub async fn team_server_get(server: String, kind: String, id: String) -> Result<Value, String> {
    let path = item_path(&kind, Some(&id))?;
    Ok(request(
        &required(&server)?,
        reqwest::Method::GET,
        &path,
        None,
        ITEM_LIMIT,
    )
    .await?)
}

#[tauri::command]
pub async fn team_server_put(
    server: String,
    kind: String,
    id: String,
    name: String,
    data: Value,
    rev: Option<i64>,
) -> Result<Value, String> {
    put(&required(&server)?, &kind, &id, &name, data, rev).await
}

#[tauri::command]
pub async fn team_server_put_host_groups(
    server: String,
    rules: Value,
    rev: i64,
) -> Result<Value, String> {
    replace(
        &required(&server)?,
        "api/host-groups",
        json!({"rules": rules, "rev": rev}),
    )
    .await
}

fn audit_path(before: Option<i64>) -> String {
    match before {
        Some(before) => format!("api/audit?limit={AUDIT_PAGE}&before={before}"),
        None => format!("api/audit?limit={AUDIT_PAGE}"),
    }
}

#[tauri::command]
pub async fn team_server_audit(server: String, before: Option<i64>) -> Result<Value, String> {
    Ok(request(
        &required(&server)?,
        reqwest::Method::GET,
        &audit_path(before),
        None,
        ITEM_LIMIT,
    )
    .await?)
}

#[tauri::command]
pub async fn team_server_users(server: String) -> Result<Value, String> {
    Ok(request(
        &required(&server)?,
        reqwest::Method::GET,
        "api/users",
        None,
        LIST_LIMIT,
    )
    .await?)
}

#[tauri::command]
pub async fn team_server_end_sessions(server: String, id: i64) -> Result<Value, String> {
    Ok(request(
        &required(&server)?,
        reqwest::Method::DELETE,
        &format!("api/users/{id}/sessions"),
        None,
        SMALL,
    )
    .await?)
}

#[tauri::command]
pub async fn team_server_discover() -> Vec<discovery::Found> {
    if !matches!(resolve(""), Ok(None)) {
        return Vec::new();
    }
    let targets = [
        (std::net::Ipv4Addr::BROADCAST, discovery::PORT).into(),
        (std::net::Ipv4Addr::LOCALHOST, discovery::PORT).into(),
    ];
    let local = usize::from(cfg!(debug_assertions));
    discovery::search(&targets[..1 + local], discovery::WAIT).await
}

#[tauri::command]
pub async fn team_server_status(server: String) -> Result<Status, String> {
    status(resolve(&server)?.as_ref()).await
}

#[tauri::command]
pub async fn team_server_sign_in(app: tauri::AppHandle, server: String) -> Result<Status, String> {
    use tauri_plugin_opener::OpenerExt;
    let base = required(&server)?;
    let cancel = CancellationToken::new();
    replace_pending(Some(cancel.clone()));
    let session = authenticate(
        &base,
        |url| {
            app.opener()
                .open_url(url, None::<&str>)
                .map_err(|_| "Der Browser konnte nicht geöffnet werden.".to_string())
        },
        &cancel,
    )
    .await?;
    if cancel.is_cancelled() {
        return Err("Anmeldung abgebrochen.".into());
    }
    let _guard = sessions().lock().await;
    store(&base, &session).await?;
    Ok(status_of(Some(&base), Some(&session)))
}

#[tauri::command]
pub fn team_server_cancel_sign_in() {
    replace_pending(None);
}

#[tauri::command]
pub async fn team_server_sign_out(server: String) -> Result<Status, String> {
    let base = required(&server)?;
    sign_out(&base, &cache_file()).await?;
    status(Some(&base)).await
}
