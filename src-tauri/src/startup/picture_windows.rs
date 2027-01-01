use std::cell::{Cell, RefCell};
use std::ffi::c_void;
use std::path::Path;
use std::sync::mpsc::{sync_channel, Receiver};

use tauri::webview::Color;
use tauri::{Runtime, WebviewWindow};
use webview2_com::CapturePreviewCompletedHandler;
use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_CLOAK};
use windows::Win32::Graphics::Gdi::{
    RedrawWindow, SetDIBitsToDevice, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HDC,
    RDW_ERASE, RDW_ERASENOW, RDW_INVALIDATE,
};
use windows::Win32::System::Com::{IStream, STATFLAG_NONAME, STREAM_SEEK_SET};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::Shell::{
    DefSubclassProc, RemoveWindowSubclass, SHCreateMemStream, SetWindowSubclass,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetClassNameW, GetClientRect, GetWindowLongPtrW, SetWindowLongPtrW,
    SetWindowsHookExW, ShowWindow, UnhookWindowsHookEx, CBT_CREATEWNDW, GWL_EXSTYLE,
    HCBT_CREATEWND, HHOOK, SW_HIDE, SW_SHOWNA, WH_CBT, WM_ERASEBKGND, WS_EX_APPWINDOW,
    WS_EX_TOOLWINDOW,
};
use windows_core::BOOL;

const SUBCLASS: usize = 0x6c38;
const WEBVIEW_CLASS: PCWSTR = w!("WRY_WEBVIEW");

pub struct Picture {
    pixels: Vec<u8>,
    width: u32,
    height: u32,
    dpi: u32,
}

thread_local! {
    static COVER: RefCell<Option<Picture>> = const { RefCell::new(None) };
    static COVERED: RefCell<Option<HWND>> = const { RefCell::new(None) };
    static PAGE_COLOR: Cell<Option<Color>> = const { Cell::new(None) };
}

fn header(key: &str, dpi: u32) -> String {
    format!("{key}\n{dpi}\n")
}

fn decode(bytes: &[u8], key: &str) -> Option<Picture> {
    let rest = bytes.strip_prefix(key.as_bytes())?.strip_prefix(b"\n")?;
    let end = rest.iter().position(|byte| *byte == b'\n')?;
    let dpi = std::str::from_utf8(&rest[..end]).ok()?.parse().ok()?;
    let mut decoder = png::Decoder::new(std::io::Cursor::new(&rest[end + 1..]));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().ok()?;
    let mut raw = vec![0; reader.output_buffer_size()?];
    let info = reader.next_frame(&mut raw).ok()?;
    let pixels: Vec<u8> = match info.color_type {
        png::ColorType::Rgb => raw
            .as_chunks::<3>()
            .0
            .iter()
            .flat_map(|[red, green, blue]| [*blue, *green, *red, 255])
            .collect(),
        png::ColorType::Rgba => raw
            .as_chunks::<4>()
            .0
            .iter()
            .flat_map(|[red, green, blue, _]| [*blue, *green, *red, 255])
            .collect(),
        _ => return None,
    };
    let first = pixels.first_chunk::<4>()?;
    if pixels.as_chunks::<4>().0.iter().all(|pixel| pixel == first) {
        return None;
    }
    Some(Picture {
        pixels,
        width: info.width,
        height: info.height,
        dpi,
    })
}

pub fn load(dir: &Path, key: String) -> Receiver<Option<Picture>> {
    let (sender, receiver) = sync_channel(1);
    let path = dir.join(super::PICTURE_FILE);
    std::thread::spawn(move || {
        sender.send(
            std::fs::read(path)
                .ok()
                .and_then(|bytes| decode(&bytes, &key)),
        )
    });
    receiver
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
        && dpi == picture.dpi
        && u32::try_from(area.right) == Ok(picture.width)
        && u32::try_from(area.bottom) == Ok(picture.height)
}

// SAFETY: only installed through SetWindowSubclass, which passes a live window and its messages
unsafe extern "system" fn erase(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _data: usize,
) -> LRESULT {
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

fn cover(window: HWND) {
    let fitting =
        COVER.with_borrow(|cover| cover.as_ref().is_some_and(|picture| fits(picture, window)));
    if !fitting || COVERED.with_borrow(Option::is_some) {
        return;
    }
    // SAFETY: runs on the thread that owns the window; the subclass is removed in uncover or ends with the window
    unsafe {
        if SetWindowSubclass(window, Some(erase), SUBCLASS, 0).as_bool() {
            COVERED.set(Some(window));
            let _ = RedrawWindow(
                Some(window),
                None,
                None,
                RDW_INVALIDATE | RDW_ERASE | RDW_ERASENOW,
            );
        }
    }
}

// SAFETY: only installed through SetWindowsHookExW as a WH_CBT hook of the current thread
unsafe extern "system" fn created(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if u32::try_from(code) == Ok(HCBT_CREATEWND) {
        let mut name = [0u16; 32];
        // SAFETY: wparam is the window being created and lparam its CBT_CREATEWNDW for the duration of the call
        unsafe {
            let length = GetClassNameW(HWND(wparam.0 as *mut c_void), &mut name);
            let length = usize::try_from(length).unwrap_or(0);
            if name[..length] == *WEBVIEW_CLASS.as_wide() {
                let parent = (lparam.0 as *const CBT_CREATEWNDW)
                    .as_ref()
                    .and_then(|created| created.lpcs.as_ref())
                    .map(|created| created.hwndParent);
                if let Some(parent) = parent {
                    cover(parent);
                }
            }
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

pub fn show_in_next_window(picture: Option<Picture>) -> Option<Hook> {
    COVER.set(Some(picture?));
    // SAFETY: the hook only watches the current thread and is removed when the guard drops
    unsafe { SetWindowsHookExW(WH_CBT, Some(created), None, GetCurrentThreadId()) }
        .map(Hook)
        .ok()
}

pub fn hold(color: Color) {
    PAGE_COLOR.set(Some(color));
}

pub fn uncover<R: Runtime>(window: &WebviewWindow<R>) {
    let Some(color) = PAGE_COLOR.take() else {
        return;
    };
    COVER.set(None);
    if let Some(covered) = COVERED.take() {
        // SAFETY: runs on the thread that installed the subclass; removing it from a closed window only fails
        let _ = unsafe { RemoveWindowSubclass(covered, Some(erase), SUBCLASS) };
    }
    if let Err(error) = window.set_background_color(Some(color)) {
        log::warn!("window color not set after the startup picture: {error}");
    }
}

pub fn conceal<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    let handle = window.hwnd()?;
    let cloaked = BOOL::from(true);
    // SAFETY: the handle belongs to this live window on the main thread and cloaked outlives the call
    unsafe {
        DwmSetWindowAttribute(
            handle,
            DWMWA_CLOAK,
            (&raw const cloaked).cast(),
            size_of::<BOOL>() as u32,
        )
        .map_err(std::io::Error::from)?;
        let _ = ShowWindow(handle, SW_HIDE);
        let style = GetWindowLongPtrW(handle, GWL_EXSTYLE);
        let style = (style | WS_EX_TOOLWINDOW.0 as isize) & !(WS_EX_APPWINDOW.0 as isize);
        SetWindowLongPtrW(handle, GWL_EXSTYLE, style);
        let _ = ShowWindow(handle, SW_SHOWNA);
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
    Ok([header(key, dpi).as_bytes(), &png].concat())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn saved(key: &str, color: png::ColorType, pixels: &[u8]) -> Vec<u8> {
        let mut bytes = header(key, 144).into_bytes();
        let mut encoder = png::Encoder::new(&mut bytes, 2, 1);
        encoder.set_color(color);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(pixels).unwrap();
        writer.finish().unwrap();
        bytes
    }

    #[test]
    fn a_saved_picture_only_opens_for_the_same_view() {
        for (color, pixels) in [
            (png::ColorType::Rgb, &[1, 2, 3, 4, 5, 6][..]),
            (png::ColorType::Rgba, &[1, 2, 3, 255, 4, 5, 6, 255][..]),
        ] {
            let bytes = saved("1.2.3 view", color, pixels);
            let picture = decode(&bytes, "1.2.3 view").unwrap();
            assert_eq!(picture.pixels, [3, 2, 1, 255, 6, 5, 4, 255]);
            assert_eq!((picture.width, picture.height, picture.dpi), (2, 1, 144));
            assert!(decode(&bytes, "1.2.4 view").is_none());
            assert!(decode(&bytes[..bytes.len() / 2], "1.2.3 view").is_none());
        }
    }

    #[test]
    fn an_empty_picture_is_never_shown() {
        let bytes = saved("view", png::ColorType::Rgb, &[9; 6]);
        assert!(decode(&bytes, "view").is_none());
    }
}
