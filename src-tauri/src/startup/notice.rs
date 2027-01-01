use std::cell::{Cell, RefCell};
use std::ptr::NonNull;
use std::rc::Rc;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObjectProtocol, ProtocolObject};
use objc2_app_kit::NSWindow;
use objc2_foundation::{NSNotification, NSNotificationCenter, NSNotificationName};

type Observer = Retained<ProtocolObject<dyn NSObjectProtocol>>;

pub fn observe(
    name: &NSNotificationName,
    window: Option<&NSWindow>,
    run: impl Fn(&NSWindow) + 'static,
) -> Observer {
    let block = RcBlock::new(move |notice: NonNull<NSNotification>| {
        // SAFETY: the notification center passes a notification that lives for the duration of the call
        let sender = unsafe { notice.as_ref() }.object();
        if let Some(window) = sender.as_ref().and_then(|sender| sender.downcast_ref()) {
            run(window);
        }
    });
    let window = window.map(|window| -> &AnyObject { window.as_ref() });
    // SAFETY: the sender is a live window or any window and the block matches the signature the notification center calls on the posting thread
    unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(name),
            window,
            None,
            &block,
        )
    }
}

pub fn once(
    name: &NSNotificationName,
    window: Option<&NSWindow>,
    run: impl FnOnce(&NSWindow) + 'static,
) {
    let observer = Rc::new(RefCell::new(None::<Observer>));
    let own = observer.clone();
    let run = Cell::new(Some(run));
    observer.replace(Some(observe(name, window, move |window| {
        if let Some(observer) = own.take() {
            // SAFETY: the token comes from addObserverForName and is removed exactly once
            unsafe { NSNotificationCenter::defaultCenter().removeObserver((*observer).as_ref()) };
        }
        if let Some(run) = run.take() {
            run(window);
        }
    })));
}
