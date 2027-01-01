use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Manager, Runtime};

use crate::windows::MAIN_LABEL;

static CLOSING: AtomicBool = AtomicBool::new(false);
static LATE_LAUNCH: Mutex<Option<(Vec<String>, String)>> = Mutex::new(None);

pub fn closing() {
    CLOSING.store(true, Ordering::SeqCst);
}

fn take_late_launch() -> Option<(Vec<String>, String)> {
    LATE_LAUNCH.lock().ok()?.take()
}

pub fn hold_launch<R: Runtime>(app: &AppHandle<R>, args: &[String], cwd: &str) -> bool {
    if !CLOSING.load(Ordering::SeqCst) {
        return false;
    }
    if let Ok(mut late) = LATE_LAUNCH.lock() {
        *late = Some((args.to_vec(), cwd.to_string()));
    }
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        if let Err(error) = window.destroy() {
            log::warn!("main window not closed for the next launch: {error}");
        }
    }
    true
}

pub fn closed<R: Runtime>(app: &AppHandle<R>) {
    CLOSING.store(false, Ordering::SeqCst);
    if app
        .webview_windows()
        .keys()
        .any(|label| label != MAIN_LABEL)
    {
        if let Some((args, cwd)) = take_late_launch() {
            crate::launched(app, &args, &cwd);
        }
    }
}

pub fn relaunch<R: Runtime>(app: &AppHandle<R>) {
    let Some((args, cwd)) = take_late_launch() else {
        return;
    };
    tauri_plugin_single_instance::destroy(app);
    let started = std::env::current_exe().and_then(|exe| {
        Command::new(exe)
            .args(args.iter().skip(1))
            .current_dir(cwd)
            .spawn()
    });
    if let Err(error) = started {
        log::error!("app not started again: {error}");
    }
}

#[cfg(not(windows))]
pub fn system_is_dark() -> Option<bool> {
    None
}

#[cfg(windows)]
pub fn system_is_dark() -> Option<bool> {
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
    use windows_core::w;

    let mut light = 1u32;
    let mut size = u32::try_from(std::mem::size_of::<u32>()).ok()?;
    // SAFETY: both strings are NUL-terminated literals, light and size outlive the call and size is the size of light
    let read = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
            w!("AppsUseLightTheme"),
            RRF_RT_REG_DWORD,
            None,
            Some((&raw mut light).cast()),
            Some(&mut size),
        )
    };
    read.is_ok().then_some(light == 0)
}
