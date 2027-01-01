use std::ffi::OsString;
use std::path::Path;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter, Manager};

use super::listener::Bell;

pub const OPEN_EVENT: &str = "mcp-open-requests";
pub const DASHBOARDS_EVENT: &str = "mcp-dashboards-changed";
pub const ACTIVITY_EVENT: &str = "automation-ai-activity";
pub const AUDIT_EVENT: &str = "mcp-audit-changed";
const ACTIVE_TICK: Duration = Duration::from_millis(250);
const IDLE_TICK: Duration = Duration::from_millis(750);
const QUIET_TICK: Duration = Duration::from_secs(5);
const IDLE_STREAK_LIMIT: u8 = 16;

type Stamp = Option<(SystemTime, u64)>;

fn stamp(path: &Path) -> Stamp {
    stamp_of(&std::fs::metadata(path).ok()?)
}

fn stamp_of(meta: &std::fs::Metadata) -> Stamp {
    Some((meta.modified().ok()?, meta.len()))
}

fn entry_stamp(entry: &std::fs::DirEntry) -> Stamp {
    let meta = entry.metadata().ok()?;
    if meta.is_symlink() {
        return stamp(&entry.path());
    }
    stamp_of(&meta)
}

fn dir_stamp(dir: &Path) -> Vec<(OsString, Stamp)> {
    let mut list: Vec<_> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .map(|entry| {
            let stamp = entry_stamp(&entry);
            (entry.file_name(), stamp)
        })
        .collect();
    list.sort();
    list
}

fn dashboards_stamp() -> (Stamp, Vec<(OsString, Stamp)>) {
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

fn pause(idle_streak: u8, bell: bool) -> Duration {
    match (idle_streak >= IDLE_STREAK_LIMIT, bell) {
        (false, _) => ACTIVE_TICK,
        (true, true) => QUIET_TICK,
        (true, false) => IDLE_TICK,
    }
}

struct ProbeResult {
    open_pending: bool,
    dashboards: (Stamp, Vec<(OsString, Stamp)>),
    activity: Option<(Stamp, Stamp)>,
    audit: Stamp,
}

pub fn spawn(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let bell = Bell::hang(&super::bell::path())
            .await
            .inspect_err(|error| log::warn!("MCP-Klingel nicht verfügbar: {error}"))
            .ok();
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
                let main = app
                    .get_webview_window(crate::windows::MAIN_LABEL)
                    .filter(|_| probe.open_pending);
                if let Some(main) = main {
                    if !main.is_visible().unwrap_or(true) {
                        if let Err(error) = main.show() {
                            log::warn!("main window not shown for an MCP request: {error}");
                        }
                    }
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
            let delay = pause(idle_streak, bell.is_some());
            match &bell {
                Some(bell) => tokio::select! {
                    _ = tokio::time::sleep(delay) => {}
                    _ = bell.rung() => {}
                },
                None => tokio::time::sleep(delay).await,
            }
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
    fn dashboard_probe_stays_cheap_and_sees_every_change() {
        let dir = tempfile::tempdir().unwrap();
        for index in 0..300 {
            std::fs::write(dir.path().join(format!("board-{index:03}.json")), b"one").unwrap();
        }
        let median = |run: &dyn Fn()| {
            let mut times: Vec<_> = (0..15)
                .map(|_| {
                    let started = std::time::Instant::now();
                    run();
                    started.elapsed()
                })
                .collect();
            times.sort();
            times[7]
        };
        let probe = median(&|| assert_eq!(dir_stamp(dir.path()).len(), 300));
        let opened = median(&|| {
            for entry in std::fs::read_dir(dir.path()).unwrap() {
                assert!(stamp(&entry.unwrap().path()).is_some());
            }
        });
        eprintln!("perf inbox probe: 300 dashboards, listing {probe:?}, opening each {opened:?}");
        #[cfg(windows)]
        assert!(probe * 3 < opened, "{probe:?} statt {opened:?}");
        assert!(probe < Duration::from_millis(100), "{probe:?}");

        let board = dir.path().join("board-000.json");
        let before = dir_stamp(dir.path());
        std::thread::sleep(Duration::from_millis(20));
        std::fs::write(&board, b"two").unwrap();
        let rewritten = dir_stamp(dir.path());
        assert_ne!(before, rewritten);
        std::fs::remove_file(&board).unwrap();
        let removed = dir_stamp(dir.path());
        assert_ne!(rewritten, removed);
        #[cfg(unix)]
        {
            let target = tempfile::NamedTempFile::new().unwrap();
            std::os::unix::fs::symlink(target.path(), &board).unwrap();
            let linked = dir_stamp(dir.path());
            std::fs::write(target.path(), b"changed").unwrap();
            assert_ne!(linked, dir_stamp(dir.path()));
        }
    }

    #[test]
    fn idle_probes_wait_for_the_bell() {
        assert_eq!(pause(0, true), ACTIVE_TICK);
        let per_minute = |bell| 60_000 / pause(IDLE_STREAK_LIMIT, bell).as_millis();
        assert_eq!(per_minute(false), 80);
        assert_eq!(per_minute(true), 12);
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
