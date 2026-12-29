mod auth;
pub mod command;
pub mod config;
pub mod kubernetes;
mod proxy;

use std::collections::HashMap;
use std::fmt;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use russh::client::{self, Handle};
use russh::keys::known_hosts::{
    check_known_hosts_path, known_host_keys_path, learn_known_hosts_path,
};
use russh::keys::{HashAlg, PublicKey, PublicKeyOrCertificate};
use russh::Channel;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, Mutex};
use tokio::task::JoinHandle;

pub use auth::SshAuthRequest;
pub use proxy::ProxyRequest;

const HOP_TIMEOUT: Duration = Duration::from_secs(15);
const KEEPALIVE_INTERVAL: Duration = Duration::from_secs(15);
const RECONNECT_BACKOFF: Duration = Duration::from_secs(3);
const RECONNECT_BACKOFF_MAX: Duration = Duration::from_secs(60);
const PENDING_CLIENT_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone)]
pub struct SshError(pub String);

impl fmt::Display for SshError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl std::error::Error for SshError {}

impl From<russh::Error> for SshError {
    fn from(value: russh::Error) -> Self {
        SshError(format!("SSH-Fehler: {value}"))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SshHopRequest {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub auth: SshAuthRequest,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SshTunnelRequest {
    pub id: String,
    pub host: String,
    pub port: u16,
    pub user: String,
    pub auth: SshAuthRequest,
    #[serde(default)]
    pub jump_hosts: Vec<SshHopRequest>,
    #[serde(default)]
    pub proxy: Option<ProxyRequest>,
    pub remote_host: String,
    pub remote_port: u16,
    pub accept_new_host_key: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProxyTunnelRequest {
    pub id: String,
    pub proxy: ProxyRequest,
    pub remote_host: String,
    pub remote_port: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TunnelKind {
    Ssh,
    Proxy,
    Command,
}

#[derive(Debug, Clone, Serialize)]
pub struct SshTunnelInfo {
    pub id: String,
    pub kind: TunnelKind,
    pub local_port: u16,
    pub ssh_host: String,
    pub ssh_port: u16,
    pub ssh_user: String,
    pub jump_hosts: Vec<String>,
    pub proxy: Option<String>,
    pub remote_host: String,
    pub remote_port: u16,
}

struct ActiveTunnel {
    info: SshTunnelInfo,
    signature: String,
    task: JoinHandle<()>,
    broken: Option<Arc<OnceLock<String>>>,
}

impl ActiveTunnel {
    fn is_broken(&self) -> bool {
        self.broken
            .as_ref()
            .is_some_and(|broken| broken.get().is_some())
    }
}

pub struct SshTunnelManager {
    tunnels: Mutex<HashMap<String, ActiveTunnel>>,
    notifier: OnceLock<TunnelNotifier>,
    pools: OnceLock<super::pool::PoolState>,
}

pub type SshState = Arc<SshTunnelManager>;

pub fn create_ssh_state() -> SshState {
    Arc::new(SshTunnelManager {
        tunnels: Mutex::new(HashMap::new()),
        notifier: OnceLock::new(),
        pools: OnceLock::new(),
    })
}

trait TunnelStream: AsyncRead + AsyncWrite + Unpin + Send {}

impl<T: AsyncRead + AsyncWrite + Unpin + Send> TunnelStream for T {}

type BoxedStream = Box<dyn TunnelStream + 'static>;

fn known_hosts_path() -> Option<PathBuf> {
    if let Some(custom) = std::env::var_os("L8DB_KNOWN_HOSTS") {
        return Some(PathBuf::from(custom));
    }
    auth::home_dir().map(|home| home.join(".ssh").join("known_hosts"))
}

fn key_fingerprint(key: &PublicKey) -> String {
    format!("{:?} {}", key.algorithm(), key.fingerprint(HashAlg::Sha256))
}

struct TunnelHandler {
    host: String,
    port: u16,
    accept_new_host_key: bool,
    pinned_key: Option<PublicKey>,
    verified_key: Arc<OnceLock<PublicKey>>,
    rejected_key: Arc<OnceLock<()>>,
}

impl TunnelHandler {
    async fn verify_server_key(&self, server_key: &PublicKey) -> Result<(), SshError> {
        if let Some(pinned) = &self.pinned_key {
            if pinned.key_data() == server_key.key_data() {
                return Ok(());
            }
            return Err(SshError(format!(
                "SSH-Host-Key von {}:{} hat sich seit dem Öffnen des Tunnels geändert ({} statt {}). Die Verbindung wird nicht automatisch wiederhergestellt; öffne den Tunnel neu.",
                self.host,
                self.port,
                key_fingerprint(server_key),
                key_fingerprint(pinned)
            )));
        }
        let (host, port, key, accept) = (
            self.host.clone(),
            self.port,
            server_key.clone(),
            self.accept_new_host_key,
        );
        tokio::task::spawn_blocking(move || {
            verify_known_host(known_hosts_path(), &host, port, &key, accept)
        })
        .await
        .map_err(|e| SshError(format!("known_hosts konnte nicht geprüft werden: {e}")))?
    }
}

fn verify_known_host(
    path: Option<PathBuf>,
    host: &str,
    port: u16,
    server_key: &PublicKey,
    accept_new_host_key: bool,
) -> Result<(), SshError> {
    if let Some(ref path) = path {
        if path.exists() {
            match check_known_hosts_path(host, port, server_key, path) {
                Ok(true) => return Ok(()),
                Ok(false) => {
                    if let Some((line, known)) = known_host_keys_path(host, port, path)
                        .unwrap_or_default()
                        .first()
                    {
                        return Err(SshError(format!(
                            "Für {host}:{port} ist in {} (Zeile {line}) nur ein Host-Key anderen Typs hinterlegt ({:?}), der Server meldet {}. Der Key wird nicht automatisch übernommen. Prüfe den Fingerprint und ergänze ihn in known_hosts.",
                            path.display(),
                            known.algorithm(),
                            key_fingerprint(server_key)
                        )));
                    }
                }
                Err(russh::keys::Error::KeyChanged { line }) => {
                    return Err(SshError(format!(
                        "WARNUNG: Der SSH-Host-Key von {host}:{port} hat sich geändert ({}). Das kann ein Man-in-the-Middle-Angriff sein oder der Server wurde neu aufgesetzt. Prüfe den Fingerprint beim Administrator und entferne erst dann Zeile {line} in {}.",
                        key_fingerprint(server_key),
                        path.display()
                    )));
                }
                Err(e) => {
                    return Err(SshError(format!(
                        "known_hosts konnte nicht geprüft werden ({}): {e}",
                        path.display()
                    )));
                }
            }
        }
    }
    if accept_new_host_key {
        if let Some(ref path) = path {
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).map_err(|e| {
                    SshError(format!(
                        "Ordner {} konnte nicht angelegt werden: {e}",
                        parent.display()
                    ))
                })?;
            }
            learn_known_hosts_path(host, port, server_key, path).map_err(|e| {
                SshError(format!(
                    "Host-Key konnte nicht in {} gespeichert werden: {e}",
                    path.display()
                ))
            })?;
        }
        return Ok(());
    }
    let hint = match path {
        Some(p) => format!(
            "Aktiviere in den Einstellungen „Neue SSH-Host-Keys akzeptieren“, um ihn beim ersten Verbinden in {} zu speichern.",
            p.display()
        ),
        None => "HOME ist nicht gesetzt, known_hosts kann nicht geprüft werden.".to_string(),
    };
    Err(SshError(format!(
        "Unbekannter SSH-Host-Key für {host}:{port} ({}). {hint}",
        key_fingerprint(server_key)
    )))
}

impl client::Handler for TunnelHandler {
    type Error = SshError;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKeyOrCertificate,
    ) -> Result<bool, SshError> {
        let server_key = match server_public_key {
            PublicKeyOrCertificate::PublicKey { key, .. } => key,
            PublicKeyOrCertificate::Certificate(_) => {
                return Err(SshError(
                    "SSH-Zertifikate werden in Phase 2 nicht unterstützt, nur Host-Keys."
                        .to_string(),
                ));
            }
        };
        if let Err(e) = self.verify_server_key(server_key).await {
            let _ = self.rejected_key.set(());
            return Err(e);
        }
        let _ = self.verified_key.set(server_key.clone());
        Ok(true)
    }
}

fn hop_label(index: usize, total: usize, hop: &SshHopRequest) -> String {
    if index + 1 == total {
        format!("SSH-Server {}:{}", hop.host, hop.port)
    } else {
        format!("Sprung-Host {} ({}:{})", index + 1, hop.host, hop.port)
    }
}

async fn open_first_stream(
    hop: &SshHopRequest,
    proxy: Option<&ProxyRequest>,
) -> Result<BoxedStream, String> {
    if let Some(proxy) = proxy {
        let stream = proxy::connect(proxy, &hop.host, hop.port).await?;
        return Ok(Box::new(stream));
    }
    let addr = tokio::net::lookup_host((hop.host.as_str(), hop.port))
        .await
        .map_err(|e| format!("Host {} konnte nicht aufgelöst werden: {e}", hop.host))?
        .next()
        .ok_or_else(|| format!("Host {} konnte nicht aufgelöst werden.", hop.host))?;
    let stream = TcpStream::connect(addr)
        .await
        .map_err(|e| format!("TCP-Verbindung fehlgeschlagen: {e}"))?;
    no_delay(&stream, "SSH-Verbindung");
    Ok(Box::new(stream))
}

const TUNNEL_BUFFER: usize = 64 * 1024;
#[cfg(windows)]
const LOCAL_SOCKET_BUFFER: u32 = 1024 * 1024;

fn no_delay(socket: &TcpStream, side: &str) {
    if let Err(error) = socket.set_nodelay(true) {
        log::debug!("Tunnel: TCP_NODELAY für {side} nicht gesetzt: {error}");
    }
}

async fn pipe<A, B>(upstream: &mut A, socket: &mut B)
where
    A: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + ?Sized,
    B: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + ?Sized,
{
    if let Err(error) =
        tokio::io::copy_bidirectional_with_sizes(upstream, socket, TUNNEL_BUFFER, TUNNEL_BUFFER)
            .await
    {
        log::debug!("Tunnel: Weiterleitung beendet: {error}");
    }
}

async fn connect_hop(
    config: Arc<client::Config>,
    previous: Option<&Handle<TunnelHandler>>,
    hop: &SshHopRequest,
    proxy: Option<&ProxyRequest>,
    accept_new_host_key: bool,
    pinned_key: Option<PublicKey>,
) -> Result<(Handle<TunnelHandler>, PublicKey), ChainFailure> {
    let stream: BoxedStream = match previous {
        Some(handle) => {
            let channel = handle
                .channel_open_direct_tcpip(hop.host.as_str(), u32::from(hop.port), "127.0.0.1", 0)
                .await
                .map_err(|e| {
                    format!("Weiterleitung über den vorherigen Sprung-Host abgelehnt: {e}")
                })?;
            Box::new(channel.into_stream())
        }
        None => open_first_stream(hop, proxy).await?,
    };
    let verified_key = Arc::new(OnceLock::new());
    let rejected_key = Arc::new(OnceLock::new());
    let handler = TunnelHandler {
        host: hop.host.clone(),
        port: hop.port,
        accept_new_host_key,
        pinned_key,
        verified_key: verified_key.clone(),
        rejected_key: rejected_key.clone(),
    };
    let mut handle = client::connect_stream(config, stream, handler)
        .await
        .map_err(|e| ChainFailure {
            message: format!("SSH-Verbindung fehlgeschlagen: {e}"),
            fatal: rejected_key.get().is_some(),
        })?;
    let host_key = verified_key.get().cloned().ok_or_else(|| ChainFailure {
        message: "SSH-Host-Key wurde nicht geprüft.".to_string(),
        fatal: true,
    })?;
    auth::authenticate(&mut handle, &hop.user, &hop.auth)
        .await
        .map_err(|message| ChainFailure {
            message,
            fatal: true,
        })?;
    Ok((handle, host_key))
}

fn client_config() -> client::Config {
    client::Config {
        inactivity_timeout: None,
        keepalive_interval: Some(KEEPALIVE_INTERVAL),
        keepalive_max: 3,
        ..Default::default()
    }
}

#[derive(Debug, Clone)]
struct ChainFailure {
    message: String,
    fatal: bool,
}

impl From<String> for ChainFailure {
    fn from(message: String) -> Self {
        ChainFailure {
            message,
            fatal: false,
        }
    }
}

struct SshChain {
    handles: Vec<Handle<TunnelHandler>>,
    host_keys: Vec<PublicKey>,
}

async fn connect_chain(
    request: &SshTunnelRequest,
    pinned_keys: &[PublicKey],
) -> Result<SshChain, ChainFailure> {
    let mut hops = request.jump_hosts.clone();
    hops.push(SshHopRequest {
        host: request.host.clone(),
        port: request.port,
        user: request.user.clone(),
        auth: request.auth.clone(),
    });
    if hops
        .iter()
        .any(|hop| hop.host.trim().is_empty() || hop.user.trim().is_empty() || hop.port == 0)
    {
        return Err(ChainFailure {
            message: "Host, Port und Benutzer sind für jeden SSH- und Sprung-Host erforderlich."
                .to_string(),
            fatal: true,
        });
    }
    let config = Arc::new(client_config());
    let total = hops.len();
    let mut handles: Vec<Handle<TunnelHandler>> = Vec::with_capacity(total);
    let mut host_keys: Vec<PublicKey> = Vec::with_capacity(total);
    for (index, hop) in hops.iter().enumerate() {
        let label = hop_label(index, total, hop);
        let (handle, host_key) = tokio::time::timeout(
            HOP_TIMEOUT,
            connect_hop(
                config.clone(),
                handles.last(),
                hop,
                request.proxy.as_ref(),
                request.accept_new_host_key,
                pinned_keys.get(index).cloned(),
            ),
        )
        .await
        .map_err(|_| format!("{label}: Verbindung hat länger als 15 Sekunden gedauert."))?
        .map_err(|e| ChainFailure {
            message: format!("{label}: {}", e.message),
            fatal: e.fatal,
        })?;
        handles.push(handle);
        host_keys.push(host_key);
    }
    Ok(SshChain { handles, host_keys })
}

struct ReconnectFailure {
    at: Instant,
    message: String,
    attempts: u32,
}

struct ChainLink {
    handles: Vec<Handle<TunnelHandler>>,
    failure: Option<ReconnectFailure>,
}

fn reconnect_backoff(attempts: u32) -> Duration {
    RECONNECT_BACKOFF
        .saturating_mul(1 << attempts.saturating_sub(1).min(5))
        .min(RECONNECT_BACKOFF_MAX)
}

#[derive(Debug, Clone, Serialize)]
pub struct TunnelFailure {
    pub id: String,
    pub error: String,
    pub fatal: bool,
}

pub type TunnelNotifier = Arc<dyn Fn(TunnelFailure) + Send + Sync>;

struct SshForward {
    request: SshTunnelRequest,
    host_keys: Vec<PublicKey>,
    link: Mutex<ChainLink>,
    broken: Arc<OnceLock<String>>,
    notifier: Option<TunnelNotifier>,
}

fn chain_is_closed(handles: &[Handle<TunnelHandler>]) -> bool {
    handles.is_empty() || handles.iter().any(Handle::is_closed)
}

async fn open_forward_channel(
    handles: &[Handle<TunnelHandler>],
    remote_host: &str,
    remote_port: u16,
) -> Result<Channel<client::Msg>, String> {
    let handle = handles
        .last()
        .ok_or_else(|| "SSH-Verbindung ist nicht aufgebaut.".to_string())?;
    handle
        .channel_open_direct_tcpip(remote_host, u32::from(remote_port), "127.0.0.1", 0)
        .await
        .map_err(|e| format!("Weiterleitung zur Datenbank abgelehnt: {e}"))
}

impl SshForward {
    fn new(request: SshTunnelRequest, chain: SshChain, notifier: Option<TunnelNotifier>) -> Self {
        SshForward {
            request,
            host_keys: chain.host_keys,
            link: Mutex::new(ChainLink {
                handles: chain.handles,
                failure: None,
            }),
            broken: Arc::new(OnceLock::new()),
            notifier,
        }
    }

    fn report(&self, failure: &ChainFailure, attempts: u32) {
        let id = self.request.id.as_str();
        if failure.fatal {
            let _ = self.broken.set(failure.message.clone());
            log::error!("SSH-Tunnel {id} dauerhaft getrennt: {}", failure.message);
        } else {
            log::warn!(
                "SSH-Tunnel {id}: Wiederverbinden fehlgeschlagen (Versuch {attempts}): {}",
                failure.message
            );
        }
        if !failure.fatal && attempts > 1 {
            return;
        }
        if let Some(notify) = &self.notifier {
            notify(TunnelFailure {
                id: id.to_string(),
                error: failure.message.clone(),
                fatal: failure.fatal,
            });
        }
    }

    async fn channel(&self, abandoned: impl Fn() -> bool) -> Result<Channel<client::Msg>, String> {
        let remote_host = self.request.remote_host.as_str();
        let remote_port = self.request.remote_port;
        let mut link = self.link.lock().await;
        if abandoned() {
            return Err("Lokale Verbindung wurde geschlossen.".to_string());
        }
        if let Some(error) = self.broken.get() {
            return Err(error.clone());
        }
        if !chain_is_closed(&link.handles) {
            match open_forward_channel(&link.handles, remote_host, remote_port).await {
                Ok(channel) => return Ok(channel),
                Err(e) if !chain_is_closed(&link.handles) => return Err(e),
                Err(_) => {}
            }
        }
        if let Some(failure) = &link.failure {
            if failure.at.elapsed() < reconnect_backoff(failure.attempts) {
                return Err(failure.message.clone());
            }
        }
        link.handles.clear();
        match connect_chain(&self.request, &self.host_keys).await {
            Ok(chain) => {
                link.handles = chain.handles;
                link.failure = None;
            }
            Err(failure) => {
                let attempts = link.failure.as_ref().map_or(1, |last| last.attempts + 1);
                self.report(&failure, attempts);
                link.failure = Some(ReconnectFailure {
                    at: Instant::now(),
                    message: failure.message.clone(),
                    attempts,
                });
                return Err(failure.message);
            }
        }
        if abandoned() {
            return Err("Lokale Verbindung wurde geschlossen.".to_string());
        }
        open_forward_channel(&link.handles, remote_host, remote_port).await
    }
}

async fn wait_for_channel(
    socket: &mut TcpStream,
    pending: &mut Vec<u8>,
    mut opening: oneshot::Receiver<Result<Channel<client::Msg>, String>>,
) -> Option<Channel<client::Msg>> {
    loop {
        tokio::select! {
            result = &mut opening => return result.ok().and_then(Result::ok),
            read = socket.read_buf(pending), if pending.len() < PENDING_CLIENT_BYTES => {
                if !matches!(read, Ok(n) if n > 0) {
                    return None;
                }
            }
        }
    }
}

async fn serve_ssh_client(mut socket: TcpStream, forward: Arc<SshForward>) {
    let (sender, receiver) = oneshot::channel();
    tokio::spawn(async move {
        let result = forward.channel(|| sender.is_closed()).await;
        if sender.send(result).is_err() {
            log::debug!("SSH: Kanal verworfen, der Client hat die Verbindung bereits beendet");
        }
    });
    let mut pending = Vec::new();
    let Some(channel) = wait_for_channel(&mut socket, &mut pending, receiver).await else {
        return;
    };
    let mut stream = channel.into_stream();
    if !pending.is_empty() && stream.write_all(&pending).await.is_err() {
        return;
    }
    pipe(&mut stream, &mut socket).await;
}

async fn run_ssh_forwarder(listener: TcpListener, forward: Arc<SshForward>) {
    loop {
        let (socket, _) = match listener.accept().await {
            Ok(pair) => pair,
            Err(_) => break,
        };
        no_delay(&socket, "lokale Tunnel-Verbindung");
        tokio::spawn(serve_ssh_client(socket, forward.clone()));
    }
}

async fn run_proxy_forwarder(
    listener: TcpListener,
    proxy: ProxyRequest,
    remote_host: String,
    remote_port: u16,
) {
    loop {
        let (mut socket, _) = match listener.accept().await {
            Ok(pair) => pair,
            Err(_) => break,
        };
        no_delay(&socket, "lokale Tunnel-Verbindung");
        let proxy = proxy.clone();
        let remote_host = remote_host.clone();
        tokio::spawn(async move {
            let Ok(mut upstream) = proxy::connect(&proxy, &remote_host, remote_port).await else {
                return;
            };
            pipe(&mut upstream, &mut socket).await;
        });
    }
}

#[cfg(windows)]
async fn listen_local() -> std::io::Result<TcpListener> {
    let socket = tokio::net::TcpSocket::new_v4()?;
    if let Err(error) = socket
        .set_recv_buffer_size(LOCAL_SOCKET_BUFFER)
        .and_then(|()| socket.set_send_buffer_size(LOCAL_SOCKET_BUFFER))
    {
        log::warn!("Tunnel-Puffer nicht vergrößert: {error}");
    }
    socket.bind(std::net::SocketAddr::from(([127, 0, 0, 1], 0)))?;
    socket.listen(1024)
}

#[cfg(not(windows))]
async fn listen_local() -> std::io::Result<TcpListener> {
    TcpListener::bind("127.0.0.1:0").await
}

async fn bind_local() -> Result<(TcpListener, u16), String> {
    let listener = listen_local()
        .await
        .map_err(|e| format!("Lokaler Tunnel-Port konnte nicht geöffnet werden: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Lokaler Tunnel-Port konnte nicht ermittelt werden: {e}"))?
        .port();
    Ok((listener, port))
}

fn signature<T: Serialize>(request: &T) -> String {
    serde_json::to_string(request).unwrap_or_default()
}

impl SshTunnelManager {
    async fn reuse(&self, id: &str, signature: &str) -> Result<Option<SshTunnelInfo>, String> {
        if id.trim().is_empty() {
            return Err("Tunnel-ID fehlt.".to_string());
        }
        let existing = self.tunnels.lock().await.get(id).map(|tunnel| {
            (
                tunnel.signature == signature && !tunnel.is_broken(),
                tunnel.info.clone(),
            )
        });
        match existing {
            Some((true, info)) => Ok(Some(info)),
            Some((false, _)) => {
                self.close(id).await?;
                Ok(None)
            }
            None => Ok(None),
        }
    }

    pub fn notify_with(&self, notifier: TunnelNotifier) {
        let _ = self.notifier.set(notifier);
    }

    pub fn release_pools_of(&self, pools: super::pool::PoolState) {
        let _ = self.pools.set(pools);
    }

    async fn retire(&self, tunnel: ActiveTunnel) {
        tunnel.task.abort();
        if let Some(pools) = self.pools.get() {
            pools.remove_port(tunnel.info.local_port).await;
        }
    }

    async fn register(
        &self,
        info: SshTunnelInfo,
        signature: String,
        task: JoinHandle<()>,
        broken: Option<Arc<OnceLock<String>>>,
    ) -> SshTunnelInfo {
        let replaced = {
            let mut tunnels = self.tunnels.lock().await;
            if let Some(existing) = tunnels
                .get(&info.id)
                .filter(|existing| existing.signature == signature && !existing.is_broken())
            {
                task.abort();
                return existing.info.clone();
            }
            tunnels.insert(
                info.id.clone(),
                ActiveTunnel {
                    info: info.clone(),
                    signature,
                    task,
                    broken,
                },
            )
        };
        if let Some(previous) = replaced {
            self.retire(previous).await;
        }
        info
    }

    pub async fn open(&self, request: SshTunnelRequest) -> Result<SshTunnelInfo, String> {
        if request.host.trim().is_empty() || request.user.trim().is_empty() {
            return Err("SSH-Host und -Benutzer sind erforderlich.".to_string());
        }
        let signature = signature(&request);
        if let Some(info) = self.reuse(&request.id, &signature).await? {
            return Ok(info);
        }
        let chain = connect_chain(&request, &[])
            .await
            .map_err(|failure| failure.message)?;
        let (listener, local_port) = bind_local().await?;
        let info = SshTunnelInfo {
            id: request.id.clone(),
            kind: TunnelKind::Ssh,
            local_port,
            ssh_host: request.host.clone(),
            ssh_port: request.port,
            ssh_user: request.user.clone(),
            jump_hosts: request
                .jump_hosts
                .iter()
                .map(|hop| format!("{}@{}:{}", hop.user, hop.host, hop.port))
                .collect(),
            proxy: request.proxy.as_ref().map(ProxyRequest::label),
            remote_host: request.remote_host.clone(),
            remote_port: request.remote_port,
        };
        let forward = SshForward::new(request, chain, self.notifier.get().cloned());
        let broken = forward.broken.clone();
        let task = tokio::spawn(run_ssh_forwarder(listener, Arc::new(forward)));
        Ok(self.register(info, signature, task, Some(broken)).await)
    }

    pub async fn open_proxy(&self, request: ProxyTunnelRequest) -> Result<SshTunnelInfo, String> {
        if request.remote_host.trim().is_empty() || request.remote_port == 0 {
            return Err("Zielhost und -port der Datenbank sind erforderlich.".to_string());
        }
        let signature = signature(&request);
        if let Some(info) = self.reuse(&request.id, &signature).await? {
            return Ok(info);
        }
        drop(proxy::connect(&request.proxy, &request.remote_host, request.remote_port).await?);
        let (listener, local_port) = bind_local().await?;
        let info = SshTunnelInfo {
            id: request.id.clone(),
            kind: TunnelKind::Proxy,
            local_port,
            ssh_host: request.proxy.host.clone(),
            ssh_port: request.proxy.port,
            ssh_user: request.proxy.username.clone().unwrap_or_default(),
            jump_hosts: Vec::new(),
            proxy: Some(request.proxy.label()),
            remote_host: request.remote_host.clone(),
            remote_port: request.remote_port,
        };
        let task = tokio::spawn(run_proxy_forwarder(
            listener,
            request.proxy.clone(),
            request.remote_host.clone(),
            request.remote_port,
        ));
        Ok(self.register(info, signature, task, None).await)
    }

    pub async fn open_command(
        &self,
        request: command::CommandTunnelRequest,
    ) -> Result<SshTunnelInfo, String> {
        let signature = signature(&request);
        if let Some(info) = self.reuse(&request.id, &signature).await? {
            return Ok(info);
        }
        let (guard, port, stderr) = command::start(&request).await?;
        let info = command::info(&request, port);
        let broken = Arc::new(OnceLock::new());
        let task = tokio::spawn(command::supervise(
            request.id.clone(),
            guard,
            stderr,
            broken.clone(),
            self.notifier.get().cloned(),
        ));
        Ok(self.register(info, signature, task, Some(broken)).await)
    }

    pub async fn close(&self, id: &str) -> Result<(), String> {
        let removed = self.tunnels.lock().await.remove(id);
        if let Some(tunnel) = removed {
            self.retire(tunnel).await;
        }
        Ok(())
    }

    pub async fn list(&self) -> Vec<SshTunnelInfo> {
        self.tunnels
            .lock()
            .await
            .values()
            .filter(|t| !t.is_broken())
            .map(|t| t.info.clone())
            .collect()
    }
}

#[tauri::command]
pub async fn open_ssh_tunnel(
    app: tauri::AppHandle,
    request: SshTunnelRequest,
    ssh_state: tauri::State<'_, SshState>,
    pool_state: tauri::State<'_, super::pool::PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<SshTunnelInfo, String> {
    ssh_state.release_pools_of(pool_state.inner().clone());
    ssh_state.notify_with(Arc::new(move |failure| {
        let _ = tauri::Emitter::emit(&app, "ssh-tunnel-failed", failure);
    }));
    super::execution::run(
        options,
        false,
        super::execution::connect(ssh_state.open(request)),
    )
    .await
}

#[tauri::command]
pub async fn open_proxy_tunnel(
    request: ProxyTunnelRequest,
    ssh_state: tauri::State<'_, SshState>,
    pool_state: tauri::State<'_, super::pool::PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<SshTunnelInfo, String> {
    ssh_state.release_pools_of(pool_state.inner().clone());
    super::execution::run(
        options,
        false,
        super::execution::connect(ssh_state.open_proxy(request)),
    )
    .await
}

#[tauri::command]
pub async fn open_command_tunnel(
    app: tauri::AppHandle,
    request: command::CommandTunnelRequest,
    ssh_state: tauri::State<'_, SshState>,
    pool_state: tauri::State<'_, super::pool::PoolState>,
    options: Option<super::execution::ExecutionOptions>,
) -> Result<SshTunnelInfo, String> {
    ssh_state.release_pools_of(pool_state.inner().clone());
    ssh_state.notify_with(Arc::new(move |failure| {
        let _ = tauri::Emitter::emit(&app, "ssh-tunnel-failed", failure);
    }));
    super::execution::run(options, false, ssh_state.open_command(request)).await
}

#[tauri::command]
pub async fn close_ssh_tunnel(
    window: tauri::WebviewWindow,
    id: String,
    ssh_state: tauri::State<'_, SshState>,
    windows: tauri::State<'_, crate::windows::WindowConnections>,
) -> Result<(), String> {
    if windows.used_elsewhere(&id, window.label()) {
        return Ok(());
    }
    ssh_state.close(&id).await
}

#[tauri::command]
pub async fn release_connection_pools(
    connection_string: String,
    pool_state: tauri::State<'_, super::pool::PoolState>,
) -> Result<(), String> {
    pool_state.remove_source(&connection_string).await;
    Ok(())
}

#[tauri::command]
pub async fn list_ssh_tunnels(
    ssh_state: tauri::State<'_, SshState>,
) -> Result<Vec<SshTunnelInfo>, String> {
    Ok(ssh_state.list().await)
}

#[cfg(test)]
mod tests;
