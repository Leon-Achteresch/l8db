use super::{base_url, info, random_token};
use crate::cloud_accounts::http::is_loopback;
use serde::Serialize;
use serde_json::Value;
use std::net::SocketAddr;
use std::time::Duration;
use tokio::net::UdpSocket;

pub(crate) const PORT: u16 = 48808;
pub(crate) const WAIT: Duration = Duration::from_millis(1200);
const PROBE: &[u8] = b"l8db-discover 1 ";
const PROBE_SIZE: usize = 512;
const VERIFY: Duration = Duration::from_secs(4);
const MAX_FOUND: usize = 4;
const MAX_CANDIDATES: usize = 16;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Found {
    pub url: String,
    pub organization: String,
}

pub(crate) fn announced(datagram: &[u8], nonce: &str, peer: SocketAddr) -> Option<url::Url> {
    let body: Value = serde_json::from_slice(datagram).ok()?;
    if body["name"] != "l8db-server" || body["api"] != 1 || body["nonce"] != nonce {
        return None;
    }
    base_url(body["url"].as_str()?)
        .ok()
        .filter(|url| peer.ip().is_loopback() || !url.host().as_ref().is_some_and(is_loopback))
}

pub(crate) async fn search(targets: &[SocketAddr], wait: Duration) -> Vec<Found> {
    let Ok(socket) = UdpSocket::bind(("0.0.0.0", 0)).await else {
        return Vec::new();
    };
    let _ = socket.set_broadcast(true);
    let nonce = random_token::<18>();
    let mut probe = [PROBE, nonce.as_bytes()].concat();
    probe.resize(PROBE_SIZE, 0);
    for target in targets {
        let _ = socket.send_to(&probe, target).await;
    }
    let mut candidates: Vec<url::Url> = Vec::new();
    let mut buffer = [0u8; 1024];
    let deadline = tokio::time::Instant::now() + wait;
    while let Ok(received) = tokio::time::timeout_at(deadline, socket.recv_from(&mut buffer)).await
    {
        let Ok((length, peer)) = received else {
            tokio::task::yield_now().await;
            continue;
        };
        if let Some(url) = announced(&buffer[..length], &nonce, peer) {
            if candidates.len() < MAX_CANDIDATES && !candidates.contains(&url) {
                candidates.push(url);
            }
        }
    }
    let checks = candidates.into_iter().map(|base| async move {
        let organization = tokio::time::timeout(VERIFY, info(&base)).await.ok()?.ok()?;
        Some(Found {
            url: base.to_string(),
            organization,
        })
    });
    futures_util::future::join_all(checks)
        .await
        .into_iter()
        .flatten()
        .take(MAX_FOUND)
        .collect()
}
