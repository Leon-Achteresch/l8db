use std::io::ErrorKind;
use std::net::{Ipv4Addr, UdpSocket};
use std::path::{Path, PathBuf};

pub(super) fn path() -> PathBuf {
    super::config::config_path().with_file_name("mcp-bell.port")
}

pub(super) fn ring() {
    ring_at(&path());
}

pub(super) fn ring_at(path: &Path) {
    let port = match std::fs::read_to_string(path) {
        Ok(text) => text.trim().parse::<u16>().unwrap_or(0),
        Err(error) => {
            if error.kind() != ErrorKind::NotFound {
                log::debug!("MCP-Klingel {} nicht lesbar: {error}", path.display());
            }
            0
        }
    };
    if port == 0 {
        return;
    }
    let sent = UdpSocket::bind((Ipv4Addr::LOCALHOST, 0))
        .and_then(|socket| socket.send_to(&[1], (Ipv4Addr::LOCALHOST, port)));
    if let Err(error) = sent {
        log::debug!("MCP-Klingel nicht erreicht: {error}");
    }
}
