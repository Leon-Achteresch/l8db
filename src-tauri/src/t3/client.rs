use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::net::TcpStream;
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::{
    client::IntoClientRequest, http::HeaderValue, protocol::WebSocketConfig, Message,
};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream};

pub const PROTOCOL: u64 = 2;
const ACCOUNT: &str = "backend:t3:session";
pub(crate) const STREAM_BUFFER: usize = 256;
const TIMEOUT: Duration = Duration::from_secs(20);
const MAX_MESSAGE: usize = 256 << 20;

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

#[derive(Debug, PartialEq)]
pub enum Error {
    NotInstalled,
    NotRunning,
    NotConnected,
    Unauthorized,
    Protocol(u64),
    Failed(String),
}

impl Error {
    pub fn message(&self) -> String {
        match self {
            Error::NotInstalled => "T3 Code ist nicht installiert.".into(),
            Error::NotRunning => "T3 Code läuft nicht. T3 Code starten und erneut versuchen.".into(),
            Error::NotConnected => "l8db ist nicht mit T3 Code verbunden.".into(),
            Error::Unauthorized => "Die Verbindung zu T3 Code ist abgelaufen. Neu verbinden.".into(),
            Error::Protocol(version) => format!(
                "Diese T3-Code-Version wird nicht unterstützt (Protokoll {version}, erwartet {PROTOCOL})."
            ),
            Error::Failed(message) => message.clone(),
        }
    }
}

impl From<Error> for String {
    fn from(error: Error) -> Self {
        error.message()
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub token: String,
    pub session_id: String,
    #[serde(default)]
    pub expires_at: String,
}

#[derive(Clone)]
pub struct Endpoint {
    pub port: u16,
    pub token: String,
}

pub fn home() -> PathBuf {
    if let Some(path) = std::env::var_os("T3CODE_HOME").filter(|value| !value.is_empty()) {
        return PathBuf::from(path);
    }
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".t3")
}

pub fn cli(home: &Path) -> Option<PathBuf> {
    let names: &[&str] = if cfg!(windows) {
        &["t3.cmd", "t3.exe", "t3.bat"]
    } else {
        &["t3"]
    };
    names
        .iter()
        .map(|name| home.join("bin").join(name))
        .find(|path| path.is_file())
}

pub fn runtime_port(text: &str) -> Result<u16, Error> {
    let runtime: Value = serde_json::from_str(text)
        .map_err(|_| Error::Failed("T3-Laufzeitdatei ist ungültig.".into()))?;
    let origin = runtime["origin"].as_str().unwrap_or_default();
    let url = url::Url::parse(origin)
        .map_err(|_| Error::Failed("T3-Serveradresse ist ungültig.".into()))?;
    let loopback = match url.host() {
        Some(url::Host::Ipv4(address)) => address == std::net::Ipv4Addr::LOCALHOST,
        Some(url::Host::Domain(name)) => name == "localhost",
        _ => false,
    };
    if url.scheme() != "http" || !loopback {
        return Err(Error::Failed(
            "T3 Code läuft nicht lokal; l8db verbindet sich nur mit einem lokalen T3-Server."
                .into(),
        ));
    }
    url.port_or_known_default()
        .ok_or_else(|| Error::Failed("T3-Serverport fehlt.".into()))
}

pub async fn port(home: &Path) -> Result<u16, Error> {
    match tokio::fs::read_to_string(home.join("userdata").join("server-runtime.json")).await {
        Ok(text) => runtime_port(&text),
        Err(_) => Err(Error::NotRunning),
    }
}

pub async fn stored() -> Option<Session> {
    crate::db::secrets::backend_secret(ACCOUNT.into())
        .await
        .ok()
        .flatten()
        .and_then(|text| serde_json::from_str(&text).ok())
}

async fn store(session: &Session) -> Result<(), Error> {
    let text = serde_json::to_string(session).map_err(|error| Error::Failed(error.to_string()))?;
    crate::db::secrets::set_backend_secret(ACCOUNT.into(), text)
        .await
        .map_err(Error::Failed)
}

pub async fn forget() -> Result<(), Error> {
    crate::db::secrets::remove_backend_secret(ACCOUNT.into())
        .await
        .map_err(Error::Failed)
}

async fn run_cli(home: &Path, args: &[&str]) -> Result<String, Error> {
    let binary = cli(home).ok_or(Error::NotInstalled)?;
    let mut command = crate::process::command(&binary);
    command
        .args(args)
        .env("T3CODE_HOME", home)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(60), command.output())
        .await
        .map_err(|_| Error::Failed("T3 Code antwortet nicht.".into()))?
        .map_err(|error| Error::Failed(format!("T3 Code nicht startbar: {error}")))?;
    if !output.status.success() {
        let text = String::from_utf8_lossy(&output.stderr);
        if text.contains("not running") || text.contains("NotRunning") {
            return Err(Error::NotRunning);
        }
        let line = text
            .lines()
            .rev()
            .find(|line| !line.trim().is_empty())
            .unwrap_or("");
        return Err(Error::Failed(format!(
            "T3 Code meldet einen Fehler: {}",
            line.chars().take(300).collect::<String>()
        )));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub fn parse_session(text: &str) -> Result<Session, Error> {
    let value: Value = serde_json::from_str(text.trim())
        .map_err(|_| Error::Failed("T3 Code hat keinen Zugang ausgegeben.".into()))?;
    let token = value["token"].as_str().unwrap_or_default();
    let session_id = value["sessionId"].as_str().unwrap_or_default();
    if token.is_empty() || session_id.is_empty() {
        return Err(Error::Failed(
            "T3 Code hat keinen Zugang ausgegeben.".into(),
        ));
    }
    Ok(Session {
        token: token.into(),
        session_id: session_id.into(),
        expires_at: value["expiresAt"].as_str().unwrap_or_default().into(),
    })
}

pub async fn issue_session(home: &Path, ttl: &str) -> Result<Session, Error> {
    let text = run_cli(
        home,
        &[
            "auth",
            "session",
            "issue",
            "--scope",
            "orchestration:read",
            "--scope",
            "orchestration:operate",
            "--ttl",
            ttl,
            "--label",
            "l8db",
            "--json",
        ],
    )
    .await?;
    parse_session(&text)
}

pub async fn issue(home: &Path) -> Result<Session, Error> {
    let session = issue_session(home, "30d").await?;
    store(&session).await?;
    Ok(session)
}

pub async fn revoke(home: &Path, session: &Session) -> Result<(), Error> {
    run_cli(home, &["auth", "session", "revoke", &session.session_id]).await?;
    Ok(())
}

pub async fn endpoint() -> Result<Endpoint, Error> {
    let home = home();
    let port = port(&home).await?;
    let session = stored().await.ok_or(Error::NotConnected)?;
    Ok(Endpoint {
        port,
        token: session.token,
    })
}

static RENEWAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub async fn renew(stale: &str) -> Result<Endpoint, Error> {
    let _renewal = RENEWAL.lock().await;
    let home = home();
    let port = port(&home).await?;
    let previous = stored().await.ok_or(Error::NotConnected)?;
    if previous.token != stale {
        return Ok(Endpoint {
            port,
            token: previous.token,
        });
    }
    let session = issue(&home).await?;
    if let Err(error) = revoke(&home, &previous).await {
        log::warn!(
            "abgelaufener T3-Zugang nicht widerrufen: {}",
            error.message()
        );
    }
    Ok(Endpoint {
        port,
        token: session.token,
    })
}

pub async fn with_endpoint<T, F, Fut>(work: F) -> Result<T, Error>
where
    F: Fn(Endpoint) -> Fut,
    Fut: std::future::Future<Output = Result<T, Error>>,
{
    let current = endpoint().await?;
    let stale = current.token.clone();
    match work(current).await {
        Err(Error::Unauthorized) => work(renew(&stale).await?).await,
        result => result,
    }
}

fn http() -> Result<reqwest::Client, Error> {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(TIMEOUT)
        .build()
        .map_err(|error| Error::Failed(error.to_string()))
}

pub async fn descriptor(port: u16) -> Result<Value, Error> {
    let response = http()?
        .get(format!(
            "http://127.0.0.1:{port}/.well-known/t3/environment"
        ))
        .send()
        .await
        .map_err(|_| Error::NotRunning)?;
    if !response.status().is_success() {
        return Err(Error::NotRunning);
    }
    let value: Value = response.json().await.map_err(|_| Error::NotRunning)?;
    let protocol = value["orchestrationProtocolVersion"].as_u64().unwrap_or(0);
    if protocol != PROTOCOL {
        return Err(Error::Protocol(protocol));
    }
    Ok(value)
}

pub async fn get(endpoint: &Endpoint, path: &str) -> Result<Value, Error> {
    let response = http()?
        .get(format!("http://127.0.0.1:{}{path}", endpoint.port))
        .bearer_auth(&endpoint.token)
        .header("x-t3-orchestration-protocol", PROTOCOL.to_string())
        .send()
        .await
        .map_err(|_| Error::NotRunning)?;
    match response.status().as_u16() {
        401 | 403 => Err(Error::Unauthorized),
        426 => Err(Error::Protocol(0)),
        status if !(200..300).contains(&status) => Err(Error::Failed(format!(
            "T3 Code antwortet mit HTTP {status}."
        ))),
        _ => response
            .json()
            .await
            .map_err(|_| Error::Failed("T3 Code hat ungültige Daten gesendet.".into())),
    }
}

async fn open(endpoint: &Endpoint) -> Result<Socket, Error> {
    let mut request = format!(
        "ws://127.0.0.1:{}/ws?orchestrationProtocol={PROTOCOL}&ackWindow=4",
        endpoint.port
    )
    .into_client_request()
    .map_err(|error| Error::Failed(error.to_string()))?;
    request.headers_mut().insert(
        "authorization",
        HeaderValue::from_str(&format!("Bearer {}", endpoint.token))
            .map_err(|_| Error::Unauthorized)?,
    );
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_MESSAGE))
        .max_frame_size(Some(MAX_MESSAGE));
    let connect = tokio_tungstenite::connect_async_with_config(request, Some(config), true);
    match tokio::time::timeout(TIMEOUT, connect).await {
        Err(_) => Err(Error::NotRunning),
        Ok(Ok((socket, _))) => Ok(socket),
        Ok(Err(tokio_tungstenite::tungstenite::Error::Http(response))) => {
            match response.status().as_u16() {
                401 | 403 => Err(Error::Unauthorized),
                426 => Err(Error::Protocol(0)),
                status => Err(Error::Failed(format!(
                    "T3 Code lehnt die Verbindung ab (HTTP {status})."
                ))),
            }
        }
        Ok(Err(_)) => Err(Error::NotRunning),
    }
}

pub fn request(id: &str, tag: &str, payload: Value) -> String {
    json!({"_tag": "Request", "id": id, "tag": tag, "payload": payload, "headers": []}).to_string()
}

pub fn frames(text: &str) -> Vec<Value> {
    match serde_json::from_str::<Value>(text) {
        Ok(Value::Array(items)) => items,
        Ok(value) => vec![value],
        Err(_) => Vec::new(),
    }
}

pub fn failure(exit: &Value) -> String {
    let cause = exit["cause"].as_array().and_then(|causes| causes.first());
    let error = cause.map(|cause| &cause["error"]);
    let message = error
        .and_then(|error| error["message"].as_str())
        .or_else(|| cause.and_then(|cause| cause["defect"].as_str()))
        .or_else(|| error.and_then(|error| error["_tag"].as_str()))
        .or_else(|| cause.and_then(|cause| cause["_tag"].as_str()))
        .unwrap_or("unbekannter Fehler");
    format!(
        "T3 Code: {}",
        message
            .lines()
            .next()
            .unwrap_or(message)
            .chars()
            .take(300)
            .collect::<String>()
    )
}

fn exit_value(message: &Value) -> Result<Value, Error> {
    let exit = &message["exit"];
    if exit["_tag"] == "Success" {
        Ok(exit["value"].clone())
    } else {
        Err(Error::Failed(failure(exit)))
    }
}

async fn next_text(socket: &mut Socket) -> Result<Option<String>, Error> {
    loop {
        match socket.next().await {
            None | Some(Ok(Message::Close(_))) => return Ok(None),
            Some(Err(_)) => {
                return Err(Error::Failed("Verbindung zu T3 Code unterbrochen.".into()))
            }
            Some(Ok(Message::Text(text))) => return Ok(Some(text.to_string())),
            Some(Ok(Message::Binary(bytes))) => {
                return Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
            }
            Some(Ok(_)) => {}
        }
    }
}

pub async fn call(endpoint: &Endpoint, tag: &str, payload: Value) -> Result<Value, Error> {
    let mut socket = open(endpoint).await?;
    socket
        .send(Message::text(request("1", tag, payload)))
        .await
        .map_err(|_| Error::NotRunning)?;
    let result = tokio::time::timeout(TIMEOUT, async {
        loop {
            let Some(text) = next_text(&mut socket).await? else {
                return Err(Error::Failed("T3 Code hat die Verbindung beendet.".into()));
            };
            for message in frames(&text) {
                match message["_tag"].as_str() {
                    Some("Exit") if message["requestId"] == "1" => return exit_value(&message),
                    Some("Chunk") => {
                        socket
                            .send(Message::text(
                                json!({"_tag": "Ack", "requestId": message["requestId"]})
                                    .to_string(),
                            ))
                            .await
                            .map_err(|_| Error::NotRunning)?;
                    }
                    Some("Defect") | Some("ClientProtocolError") => {
                        return Err(Error::Failed("T3 Code hat die Anfrage abgelehnt.".into()))
                    }
                    _ => {}
                }
            }
        }
    })
    .await
    .unwrap_or_else(|_| Err(Error::Failed("T3 Code antwortet nicht.".into())));
    if socket.close(None).await.is_err() {
        return result;
    }
    result
}

pub async fn stream(
    endpoint: &Endpoint,
    tag: &str,
    payload: Value,
    cancel: &mut watch::Receiver<bool>,
    sink: &mpsc::Sender<Value>,
) -> Result<(), Error> {
    let mut socket = open(endpoint).await?;
    socket
        .send(Message::text(request("1", tag, payload)))
        .await
        .map_err(|_| Error::NotRunning)?;
    let interrupt = json!({"_tag": "Interrupt", "requestId": "1"}).to_string();
    let ack = json!({"_tag": "Ack", "requestId": "1"}).to_string();
    loop {
        if *cancel.borrow() {
            return finish(&mut socket, &interrupt).await;
        }
        let text = tokio::select! {
            changed = cancel.changed() => {
                if changed.is_err() || *cancel.borrow() {
                    return finish(&mut socket, &interrupt).await;
                }
                continue;
            }
            _ = sink.closed() => return finish(&mut socket, &interrupt).await,
            text = next_text(&mut socket) => text?,
        };
        let Some(text) = text else {
            return Err(Error::Failed("T3 Code hat die Verbindung beendet.".into()));
        };
        for message in frames(&text) {
            match message["_tag"].as_str() {
                Some("Chunk") if message["requestId"] == "1" => {
                    for value in message["values"].as_array().into_iter().flatten() {
                        if sink.send(value.clone()).await.is_err() {
                            return finish(&mut socket, &interrupt).await;
                        }
                    }
                    socket
                        .send(Message::text(ack.clone()))
                        .await
                        .map_err(|_| Error::Failed("Verbindung zu T3 Code unterbrochen.".into()))?;
                }
                Some("Exit") if message["requestId"] == "1" => {
                    return exit_value(&message).map(|_| ());
                }
                Some("Defect") | Some("ClientProtocolError") => {
                    return Err(Error::Failed("T3 Code hat das Abo abgelehnt.".into()))
                }
                _ => {}
            }
        }
    }
}

async fn finish(socket: &mut Socket, interrupt: &str) -> Result<(), Error> {
    if socket
        .send(Message::text(interrupt.to_string()))
        .await
        .is_err()
    {
        return Ok(());
    }
    if socket.close(None).await.is_err() {
        return Ok(());
    }
    Ok(())
}

pub async fn dispatch(endpoint: &Endpoint, mut command: Value) -> Result<Value, Error> {
    command["commandId"] = json!(uuid());
    call(endpoint, "orchestration.dispatchCommand", command).await
}

pub fn uuid() -> String {
    let value: u128 = rand::random();
    let bytes = value.to_be_bytes();
    let hex = bytes
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    format!(
        "{}-{}-4{}-{:x}{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[13..16],
        (bytes[8] & 0x3) | 0x8,
        &hex[17..20],
        &hex[20..32]
    )
}
