use std::cell::{Cell, RefCell};
use std::ffi::c_void;

use tauri::{Runtime, WebviewWindow};
use webview2_com::CapturePreviewCompletedHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{
    DwmFlush, DwmSetWindowAttribute, DWMWA_CLOAK, DWMWA_TRANSITIONS_FORCEDISABLED,
    DWMWINDOWATTRIBUTE,
};
use windows::Win32::Graphics::Gdi::{
    GdiFlush, RedrawWindow, SetDIBitsToDevice, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    DIB_RGB_COLORS, HDC, RDW_ERASE, RDW_ERASENOW, RDW_INVALIDATE,
};
use windows::Win32::System::Com::{IStream, STATFLAG_NONAME, STREAM_SEEK_SET};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Shell::{
    DefSubclassProc, RemoveWindowSubclass, SHCreateMemStream, SetWindowSubclass,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetClientRect, GetWindowLongPtrW, SetWindowLongPtrW, SetWindowsHookExW,
    ShowWindow, UnhookWindowsHookEx, CBT_CREATEWNDW, GWL_EXSTYLE, HCBT_CREATEWND, HHOOK, SW_HIDE,
    SW_SHOWNA, WH_CBT, WM_CREATE, WM_ERASEBKGND, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
};
use windows_core::BOOL;

pub use super::picture_file::{load, Picture};

const SUBCLASS: usize = 0x6c38;

thread_local! {
    static COVER: RefCell<Option<Picture>> = const { RefCell::new(None) };
    static WATCHED: Cell<Option<HWND>> = const { Cell::new(None) };
    static CLOAK: Cell<bool> = const { Cell::new(false) };
}

fn switch(window: HWND, attribute: DWMWINDOWATTRIBUTE, on: bool) -> windows_core::Result<()> {
    let on = BOOL::from(on);
    // SAFETY: the window belongs to this thread and the flag outlives the call, which reads its size
    unsafe {
        DwmSetWindowAttribute(
            window,
            attribute,
            (&raw const on).cast(),
            size_of::<BOOL>() as u32,
        )
    }
}

fn draw(picture: &Picture, context: HDC) {
    let (Ok(width), Ok(height)) = (i32::try_from(picture.width), i32::try_from(picture.height))
    else {
        return;
    };
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..BITMAPINFOHEADER::default()
        },
        ..BITMAPINFO::default()
    };
    // SAFETY: pixels holds width * height * 4 bytes as the header describes and the context comes with WM_ERASEBKGND
    unsafe {
        SetDIBitsToDevice(
            context,
            0,
            0,
            picture.width,
            picture.height,
            0,
            0,
            0,
            picture.height,
            picture.pixels.as_ptr().cast::<c_void>(),
            &info,
            DIB_RGB_COLORS,
        );
    }
}

fn fits(picture: &Picture, window: HWND) -> bool {
    let mut area = RECT::default();
    // SAFETY: the window is alive during the hook that calls this and area outlives the call
    let (read, dpi) = unsafe { (GetClientRect(window, &mut area), GetDpiForWindow(window)) };
    read.is_ok()
        && dpi == picture.scale
        && u32::try_from(area.right) == Ok(picture.width)
        && u32::try_from(area.bottom) == Ok(picture.height)
}

// SAFETY: only installed through SetWindowSubclass, which passes a live window and its messages
unsafe extern "system" fn startup_window(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
    if message == WM_CREATE && CLOAK.get() {
        let hidden = switch(window, DWMWA_TRANSITIONS_FORCEDISABLED, true)
            .and_then(|()| switch(window, DWMWA_CLOAK, true));
        CLOAK.set(hidden.is_ok());
    }
    if message == WM_ERASEBKGND {
        let drawn = COVER.with_borrow(|cover| {
            let picture = cover.as_ref().filter(|picture| fits(picture, window));
            picture.map(|picture| draw(picture, HDC(wparam.0 as *mut c_void)))
        });
        if drawn.is_some() {
            return LRESULT(1);
        }
    }
    // SAFETY: forwards the unchanged message to the next window procedure
    unsafe { DefSubclassProc(window, message, wparam, lparam) }
}

fn watch(window: HWND) {
    // SAFETY: runs on the thread that creates the window; the subclass is removed in uncover or ends with the window
    if unsafe { SetWindowSubclass(window, Some(startup_window), SUBCLASS, 0) }.as_bool() {
        WATCHED.set(Some(window));
    }
}

fn present(window: HWND) {
    // SAFETY: the window is alive while its first child is created; GdiFlush only affects this thread
    unsafe {
        let _ = RedrawWindow(
            Some(window),
            None,
            None,
            RDW_INVALIDATE | RDW_ERASE | RDW_ERASENOW,
        );
        let _ = GdiFlush();
    }
    if CLOAK.take() {
        // SAFETY: takes no arguments and only waits until the drawn window is composed
        let composed = unsafe { DwmFlush() };
        if let Err(error) = switch(window, DWMWA_CLOAK, false).and(composed) {
            log::warn!("main window not shown in time: {error}");
        }
    }
}

// SAFETY: only installed through SetWindowsHookExW as a WH_CBT hook of the current thread
unsafe extern "system" fn created(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if u32::try_from(code) == Ok(HCBT_CREATEWND) {
        // SAFETY: for this code lparam points to a CBT_CREATEWNDW that lives for the duration of the call
        let parent = unsafe { (lparam.0 as *const CBT_CREATEWNDW).as_ref() }
            // SAFETY: lpcs belongs to the same live structure
            .and_then(|created| unsafe { created.lpcs.as_ref() })
            .map(|created| created.hwndParent);
        match (WATCHED.get(), parent) {
            (None, Some(parent)) if parent.0.is_null() => watch(HWND(wparam.0 as *mut c_void)),
            (Some(window), Some(parent)) if parent == window => present(window),
            _ => {}
        }
    }
    // SAFETY: passes the unchanged arguments on, as every hook has to
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

pub struct Hook(HHOOK);

impl Drop for Hook {
    fn drop(&mut self) {
        // SAFETY: the handle comes from SetWindowsHookExW and is released once
        if let Err(error) = unsafe { UnhookWindowsHookEx(self.0) } {
            log::warn!("startup picture hook not removed: {error}");
        }
    }
}

pub fn show(picture: Option<Picture>) {
    COVER.set(picture);
}

pub fn watch_next_window(maximized: bool) -> Option<Hook> {
    WATCHED.set(None);
    // SAFETY: the hook only watches the current thread and is removed when the guard drops
    let hook = unsafe { SetWindowsHookExW(WH_CBT, Some(created), None, GetCurrentThreadId()) };
    CLOAK.set(maximized && hook.is_ok());
    hook.map(Hook).ok()
}

pub fn drawn() -> bool {
    WATCHED.get().is_some_and(|window| {
        COVER.with_borrow(|cover| cover.as_ref().is_some_and(|picture| fits(picture, window)))
    })
}

pub fn uncover<R: Runtime>(_window: &WebviewWindow<R>) {
    COVER.set(None);
    if let Some(window) = WATCHED.take() {
        if let Err(error) = switch(window, DWMWA_TRANSITIONS_FORCEDISABLED, false) {
            log::warn!("window transitions stay off: {error}");
        }
        // SAFETY: runs on the thread that installed the subclass; removing it from a closed window only fails
        let _ = unsafe { RemoveWindowSubclass(window, Some(startup_window), SUBCLASS) };
    }
}

pub fn conceal<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    window.set_enabled(false)?;
    let window = window.hwnd()?;
    switch(window, DWMWA_CLOAK, true).map_err(std::io::Error::from)?;
    // SAFETY: the handle belongs to this live window on the main thread
    unsafe {
        let _ = ShowWindow(window, SW_HIDE);
        let style = GetWindowLongPtrW(window, GWL_EXSTYLE);
        let style = (style | WS_EX_TOOLWINDOW.0 as isize) & !(WS_EX_APPWINDOW.0 as isize);
        SetWindowLongPtrW(window, GWL_EXSTYLE, style);
        let _ = ShowWindow(window, SW_SHOWNA);
    }
    Ok(())
}

fn read(stream: &IStream) -> windows_core::Result<Vec<u8>> {
    // SAFETY: the stream is a live memory stream and every buffer outlives the call that fills it
    unsafe {
        let mut stat = Default::default();
        stream.Stat(&mut stat, STATFLAG_NONAME)?;
        stream.Seek(0, STREAM_SEEK_SET, None)?;
        let mut bytes = vec![0u8; stat.cbSize as usize];
        let mut length = 0u32;
        stream
            .Read(
                bytes.as_mut_ptr().cast(),
                bytes.len() as u32,
                Some(&mut length),
            )
            .ok()?;
        bytes.truncate(length as usize);
        Ok(bytes)
    }
}

pub async fn take<R: Runtime>(window: &WebviewWindow<R>, key: &str) -> Result<Vec<u8>, String> {
    let handle = window.hwnd().map_err(|error| error.to_string())?;
    // SAFETY: only reads the scale of this live window
    let dpi = unsafe { GetDpiForWindow(handle) };
    let (sender, receiver) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |platform| {
            // SAFETY: with_webview runs on the WebView2 thread, where the controller is valid; the stream lives in the handler
            let started = unsafe {
                platform.controller().CoreWebView2().and_then(|core| {
                    let stream = SHCreateMemStream(None).ok_or_else(windows_core::Error::empty)?;
                    let written = stream.clone();
                    let handler = CapturePreviewCompletedHandler::create(Box::new(move |result| {
                        let taken = result.and_then(|()| read(&written));
                        if sender.send(taken).is_err() {
                            log::warn!("startup picture came too late");
                        }
                        Ok(())
                    }));
                    core.CapturePreview(
                        COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG,
                        &stream,
                        &handler,
                    )
                })
            };
            if let Err(error) = started {
                log::warn!("startup picture not taken: {error}");
            }
        })
        .map_err(|error| error.to_string())?;
    let png = receiver
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    Ok(super::picture_file::encode(key, dpi, &png))
}
