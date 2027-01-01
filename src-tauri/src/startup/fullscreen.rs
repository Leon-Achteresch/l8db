use objc2_app_kit::{NSWindow, NSWindowDidExitFullScreenNotification};
use objc2_foundation::NSNotificationName;

use super::notice::{observe, once};

fn left() -> &'static NSNotificationName {
    // SAFETY: the notification name is a constant string of AppKit
    unsafe { NSWindowDidExitFullScreenNotification }
}

pub fn with_window(window: &tauri::WebviewWindow, run: impl FnOnce(&NSWindow) + Send + 'static) {
    let dispatched = window.with_webview(move |platform| {
        // SAFETY: tauri hands out the live NSWindow of this webview and runs the closure on the main thread
        if let Some(window) = unsafe { platform.ns_window().cast::<NSWindow>().as_ref() } {
            run(window);
        }
    });
    if let Err(error) = dispatched {
        log::warn!("main window not reached: {error}");
    }
}

pub fn keep_keyboard(window: &tauri::WebviewWindow) {
    let page = window.clone();
    with_window(window, move |window| {
        observe(left(), Some(window), move |_| {
            let page = page.clone();
            std::thread::spawn(move || AsRef::<tauri::Webview>::as_ref(&page).set_focus());
        });
    });
}

pub fn leave(window: &tauri::WebviewWindow, done: impl FnOnce() + Send + 'static) {
    with_window(window, move |window| {
        once(left(), Some(window), move |_| done());
    });
    if let Err(error) = window.set_fullscreen(false) {
        log::warn!("full screen not left: {error}");
    }
}
