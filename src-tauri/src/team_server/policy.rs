use super::{base_url, client, endpoint, remove_cache, send, write_private, SMALL};
use crate::organization::Status;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};

#[derive(Default, Serialize, Deserialize)]
struct Cache {
    url: String,
    policy: Value,
}

pub(crate) fn cache_file() -> PathBuf {
    crate::mcp::config::config_dir().join("team-server-policy.json")
}

fn read_cache(path: &Path) -> Option<Cache> {
    if std::fs::metadata(path).ok()?.len() > 4 * SMALL as u64 {
        return None;
    }
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

pub(crate) fn applied(status: Status) -> Status {
    apply_from(status, &cache_file())
}

pub(super) fn apply_from(status: Status, path: &Path) -> Status {
    let Some(cache) = read_cache(path) else {
        return status;
    };
    let Ok(url) = base_url(&cache.url) else {
        return status;
    };
    let pinned = &status.policy.team_server;
    if !pinned.is_empty() && base_url(pinned).ok().as_ref() != Some(&url) {
        return status;
    }
    crate::organization::overlay(status, &cache.policy, url.host_str().unwrap_or_default())
}

pub(crate) async fn refresh(base: Option<&url::Url>, path: &Path) {
    let Some(base) = base else {
        remove_cache(path).await;
        return;
    };
    let owned = path.to_path_buf();
    let cache = tokio::task::spawn_blocking(move || read_cache(&owned))
        .await
        .ok()
        .flatten()
        .filter(|cache| cache.url == base.as_str())
        .unwrap_or_default();
    if cache.url.is_empty() {
        remove_cache(path).await;
    }
    let Ok(url) = endpoint(base, "api/policy") else {
        return;
    };
    let Ok(client) = client() else {
        return;
    };
    let mut request = client.get(url);
    if let Some(session) = super::session(base)
        .await
        .ok()
        .flatten()
        .filter(super::live)
    {
        request = request.bearer_auth(session.token);
    }
    let Ok(reply) = send(request, SMALL).await else {
        return;
    };
    if reply.status != 200 {
        return;
    }
    let Ok(mut body) = serde_json::from_slice::<Value>(&reply.body) else {
        return;
    };
    let policy = body["policy"].take();
    if !policy.is_object() {
        return;
    }
    let _ = write_private(
        path,
        &Cache {
            url: base.to_string(),
            policy,
        },
    )
    .await;
}
