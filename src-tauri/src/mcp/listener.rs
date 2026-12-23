use std::net::Ipv4Addr;
use std::path::Path;
use std::time::Duration;

const SETTLE: Duration = Duration::from_millis(100);
const MAX_SIGNALS: usize = 1_024;

pub(super) struct Bell(tokio::net::UdpSocket);

impl Bell {
    pub(super) async fn hang(path: &Path) -> std::io::Result<Self> {
        let socket = tokio::net::UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let port = socket.local_addr()?.port();
        if let Some(dir) = path.parent() {
            tokio::fs::create_dir_all(dir).await?;
        }
        tokio::fs::write(path, port.to_string()).await?;
        Ok(Self(socket))
    }

    pub(super) async fn rung(&self) {
        let mut signal = [0u8; 8];
        if let Err(error) = self.0.recv_from(&mut signal).await {
            log::debug!("MCP-Klingel: {error}");
            return std::future::pending().await;
        }
        tokio::time::sleep(SETTLE).await;
        for _ in 0..MAX_SIGNALS {
            if self.0.try_recv_from(&mut signal).is_err() {
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::bell::ring_at;
    use std::time::Instant;

    #[tokio::test]
    async fn rings_arrive_quickly_coalesce_and_never_fire_by_themselves() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mcp-bell.port");
        ring_at(&path);
        let bell = Bell::hang(&path).await.unwrap();
        let mut times = Vec::new();
        for _ in 0..40 {
            let target = path.clone();
            let started = Instant::now();
            for _ in 0..20 {
                ring_at(&target);
            }
            bell.rung().await;
            times.push(started.elapsed());
            assert!(tokio::time::timeout(Duration::from_millis(5), bell.rung())
                .await
                .is_err());
        }
        times.sort();
        eprintln!(
            "perf mcp bell: 40 bursts of 20 rings, median {:?}, p95 {:?}",
            times[20], times[37]
        );
        assert!(times[20] < Duration::from_millis(250), "{:?}", times[20]);
        tokio::fs::write(&path, "kein Port").await.unwrap();
        ring_at(&path);
        assert!(tokio::time::timeout(Duration::from_millis(60), bell.rung())
            .await
            .is_err());
    }
}
