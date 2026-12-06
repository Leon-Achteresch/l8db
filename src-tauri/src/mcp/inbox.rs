use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter, Manager};

pub const OPEN_EVENT: &str = "mcp-open-requests";
pub const DASHBOARDS_EVENT: &str = "mcp-dashboards-changed";
pub const ACTIVITY_EVENT: &str = "automation-ai-activity";
const TICK: Duration = Duration::from_millis(250);

type Stamp = Option<(SystemTime, u64)>;

fn stamp(path: &Path) -> Stamp {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

fn dir_stamp(dir: &Path) -> Vec<(PathBuf, Stamp)> {
    let mut list: Vec<_> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .map(|entry| {
            let path = entry.path();
            let stamp = stamp(&path);
            (path, stamp)
        })
        .collect();
    list.sort();
    list
}

fn dashboards_stamp() -> (Stamp, Vec<(PathBuf, Stamp)>) {
    (
        stamp(&super::config::config_path()),
        dir_stamp(&super::dashboard::dir()),
    )
}

fn activity_stamp(db: &Path) -> (Stamp, Stamp) {
    let mut wal = db.as_os_str().to_owned();
    wal.push("-wal");
    (stamp(db), stamp(Path::new(&wal)))
}

fn changed<T: PartialEq>(last: &mut Option<T>, next: T) -> bool {
    let changed = last.as_ref().is_some_and(|last| *last != next);
    *last = Some(next);
    changed
}

pub fn spawn(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut dashboards = None;
        let mut activity = None;
        let mut seq = None;
        loop {
            if super::open::pending()
                && app.get_webview_window(crate::windows::MAIN_LABEL).is_some()
            {
                let _ = app.emit_to(crate::windows::MAIN_LABEL, OPEN_EVENT, ());
            }
            if changed(&mut dashboards, dashboards_stamp()) {
                let _ = app.emit(DASHBOARDS_EVENT, ());
            }
            if let Some(services) = crate::automation::APP_SERVICES.get() {
                let moved = changed(&mut activity, activity_stamp(services.store.path()));
                if moved || seq.is_none() {
                    let after = seq.unwrap_or(0);
                    if let Ok(entries) = services.store.activity(after).await {
                        let newest = entries.last().map_or(after, |entry| entry.seq);
                        if seq.is_some_and(|last| newest > last) {
                            let _ = app.emit(ACTIVITY_EVENT, ());
                        }
                        seq = Some(newest);
                    }
                }
            }
            tokio::time::sleep(TICK).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changed_ignores_first_observation_and_repeats() {
        let mut last = None;
        assert!(!changed(&mut last, 1));
        assert!(!changed(&mut last, 1));
        assert!(changed(&mut last, 2));
        assert!(!changed(&mut last, 2));
    }

    #[test]
    fn activity_stamp_sees_wal_writes() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("automation.db");
        std::fs::write(&db, b"x").unwrap();
        let before = activity_stamp(&db);
        std::fs::write(dir.path().join("automation.db-wal"), b"entry").unwrap();
        assert_ne!(before, activity_stamp(&db));
    }
}
