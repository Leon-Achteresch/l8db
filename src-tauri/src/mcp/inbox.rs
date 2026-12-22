use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter, Manager};

pub const OPEN_EVENT: &str = "mcp-open-requests";
pub const DASHBOARDS_EVENT: &str = "mcp-dashboards-changed";
pub const ACTIVITY_EVENT: &str = "automation-ai-activity";
pub const AUDIT_EVENT: &str = "mcp-audit-changed";
const ACTIVE_TICK: Duration = Duration::from_millis(250);
const IDLE_TICK: Duration = Duration::from_millis(750);
const IDLE_STREAK_LIMIT: u8 = 16;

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

struct ProbeResult {
    open_pending: bool,
    dashboards: (Stamp, Vec<(PathBuf, Stamp)>),
    activity: Option<(Stamp, Stamp)>,
    audit: Stamp,
}

pub fn spawn(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut dashboards = None;
        let mut activity = None;
        let mut audit = None;
        let mut seq = None;
        let mut idle_streak: u8 = 0;
        loop {
            let db_path = crate::automation::APP_SERVICES
                .get()
                .map(|services| services.store.path().to_path_buf());
            let probe = tokio::task::spawn_blocking(move || ProbeResult {
                open_pending: super::open::pending(),
                dashboards: dashboards_stamp(),
                activity: db_path.as_deref().map(activity_stamp),
                audit: stamp(&super::config::audit_path()),
            })
            .await;
            let mut had_event = false;
            if let Ok(probe) = probe {
                if probe.open_pending
                    && app.get_webview_window(crate::windows::MAIN_LABEL).is_some()
                {
                    let _ = app.emit_to(crate::windows::MAIN_LABEL, OPEN_EVENT, ());
                    had_event = true;
                }
                if changed(&mut dashboards, probe.dashboards) {
                    let _ = app.emit(DASHBOARDS_EVENT, ());
                    had_event = true;
                }
                if changed(&mut audit, probe.audit) {
                    let _ = app.emit(AUDIT_EVENT, ());
                    had_event = true;
                }
                if let (Some(services), Some(next_activity)) =
                    (crate::automation::APP_SERVICES.get(), probe.activity)
                {
                    let moved = changed(&mut activity, next_activity);
                    if moved || seq.is_none() {
                        let after = seq.unwrap_or(0);
                        if let Ok(entries) = services.store.activity(after).await {
                            let newest = entries.last().map_or(after, |entry| entry.seq);
                            if seq.is_some_and(|last| newest > last) {
                                let _ = app.emit(ACTIVITY_EVENT, ());
                                had_event = true;
                            }
                            seq = Some(newest);
                        }
                    }
                }
            }
            if had_event {
                idle_streak = 0;
            } else {
                idle_streak = idle_streak.saturating_add(1);
            }
            let delay = if idle_streak >= IDLE_STREAK_LIMIT {
                IDLE_TICK
            } else {
                ACTIVE_TICK
            };
            tokio::time::sleep(delay).await;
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
