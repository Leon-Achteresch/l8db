use std::cell::{Cell, RefCell};
use std::ptr::NonNull;
use std::rc::Rc;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObjectProtocol, ProtocolObject};
use objc2_app_kit::{NSWindow, NSWindowDidExitFullScreenNotification};
use objc2_foundation::{NSNotification, NSNotificationCenter};

type Observer = Retained<ProtocolObject<dyn NSObjectProtocol>>;

fn observe(window: &NSWindow, run: impl Fn() + 'static) -> Observer {
    let block = RcBlock::new(move |_: NonNull<NSNotification>| run());
    let window: &AnyObject = window.as_ref();
    // SAFETY: the sender is the live window and the block matches the signature the notification center calls on the posting thread
    unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSWindowDidExitFullScreenNotification),
            Some(window),
            None,
            &block,
        )
    }
}

fn with_window(window: &tauri::WebviewWindow, run: impl FnOnce(&NSWindow) + Send + 'static) {
    let dispatched = window.with_webview(move |platform| {
        // SAFETY: tauri hands out the live NSWindow of this webview and runs the closure on the main thread
        if let Some(window) = unsafe { platform.ns_window().cast::<NSWindow>().as_ref() } {
            run(window);
        }
    });
    if let Err(error) = dispatched {
        log::warn!("full screen change not observed: {error}");
    }
}

pub fn keep_keyboard(window: &tauri::WebviewWindow) {
    let page = window.clone();
    with_window(window, move |window| {
        observe(window, move || {
            let page = page.clone();
            std::thread::spawn(move || AsRef::<tauri::Webview>::as_ref(&page).set_focus());
        });
    });
}

pub fn leave(window: &tauri::WebviewWindow, done: impl FnOnce() + Send + 'static) {
    with_window(window, move |window| {
        let observer = Rc::new(RefCell::new(None::<Observer>));
        let done = Cell::new(Some(done));
        let own = observer.clone();
        observer.replace(Some(observe(window, move || {
            if let Some(observer) = own.take() {
                // SAFETY: the token comes from addObserverForName and is removed exactly once
                unsafe {
                    NSNotificationCenter::defaultCenter().removeObserver((*observer).as_ref())
                };
            }
            if let Some(done) = done.take() {
                done();
            }
        })));
    });
    if let Err(error) = window.set_fullscreen(false) {
        log::warn!("full screen not left: {error}");
    }
}
