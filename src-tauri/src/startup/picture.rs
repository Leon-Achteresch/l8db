use std::cell::{Cell, RefCell};
use std::ffi::c_void;
use std::io::BufReader;
use std::path::Path;
use std::ptr::{null, null_mut};
use std::sync::mpsc::{sync_channel, Receiver};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSApplication, NSImage, NSWindow, NSWindowDidUpdateNotification};
use objc2_core_foundation::{CFData, CFRetained, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    kCGColorSpaceDisplayP3, CGBitmapContextCreate, CGBitmapInfo, CGColorRenderingIntent,
    CGColorSpace, CGContext, CGDataProvider, CGDisplayBounds, CGImage, CGImageAlphaInfo,
    CGMainDisplayID,
};
use objc2_foundation::NSError;
use objc2_quartz_core::{CALayer, CATransaction};
use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};
use tauri::WebviewWindow;

use super::fullscreen::with_window;
use super::notice::once;
use super::Place;

const KEY: &str = "view";

pub struct Picture {
    image: CFRetained<CGImage>,
    width: usize,
    height: usize,
}

// SAFETY: a CGImage is immutable after creation and Core Foundation counts references atomically
unsafe impl Send for Picture {}

pub struct Pixels {
    bytes: Vec<u8>,
    width: usize,
    height: usize,
}

thread_local! {
    static COVER: RefCell<Option<Retained<CALayer>>> = const { RefCell::new(None) };
}

fn color_space() -> Option<CFRetained<CGColorSpace>> {
    // SAFETY: the color space name is a constant string of CoreGraphics
    CGColorSpace::with_name(Some(unsafe { kCGColorSpaceDisplayP3 }))
}

fn opaque_rgb() -> CGBitmapInfo {
    CGBitmapInfo(CGImageAlphaInfo::NoneSkipLast.0)
}

fn decode(path: &Path, key: &str) -> Option<Pixels> {
    let file = std::fs::File::open(path).ok()?;
    let mut reader = png::Decoder::new(BufReader::new(file)).read_info().ok()?;
    let info = reader.info();
    let saved = info.utf8_text.iter().find(|text| text.keyword == KEY)?;
    if saved.get_text().ok()? != key || info.color_type != png::ColorType::Rgba {
        return None;
    }
    let (width, height) = (info.width as usize, info.height as usize);
    let mut bytes = vec![0; reader.output_buffer_size()?];
    reader.next_frame(&mut bytes).ok()?;
    (bytes.len() == width * height * 4).then_some(Pixels {
        bytes,
        width,
        height,
    })
}

fn encode(pixels: &Pixels, key: &str) -> Result<Vec<u8>, png::EncodingError> {
    let mut out = Vec::with_capacity(1 << 20);
    let mut encoder = png::Encoder::new(&mut out, pixels.width as u32, pixels.height as u32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    encoder.add_itxt_chunk(KEY.into(), key.into())?;
    let mut writer = encoder.write_header()?;
    writer.write_image_data(&pixels.bytes)?;
    writer.finish()?;
    Ok(out)
}

fn to_image(pixels: &Pixels) -> Option<CFRetained<CGImage>> {
    let data = CFData::from_bytes(&pixels.bytes);
    let provider = CGDataProvider::with_cf_data(Some(&data))?;
    // SAFETY: the provider owns a copy of width * height * 4 bytes, which matches the layout passed here
    unsafe {
        CGImage::new(
            pixels.width,
            pixels.height,
            8,
            32,
            pixels.width * 4,
            color_space().as_deref(),
            opaque_rgb(),
            Some(&provider),
            null(),
            false,
            CGColorRenderingIntent::RenderingIntentDefault,
        )
    }
}

pub fn load(dir: &Path, key: String) -> Receiver<Option<Picture>> {
    let (sender, receiver) = sync_channel(1);
    let path = dir.join(super::VIEW_FILE);
    std::thread::spawn(move || {
        let picture = decode(&path, &key).and_then(|pixels| {
            Some(Picture {
                image: to_image(&pixels)?,
                width: pixels.width,
                height: pixels.height,
            })
        });
        sender.send(picture)
    });
    receiver
}

pub fn system_is_dark() -> bool {
    MainThreadMarker::new().is_some_and(|mtm| {
        let appearance = NSApplication::sharedApplication(mtm).effectiveAppearance();
        appearance.name().to_string().contains("Dark")
    })
}

fn host(window: &NSWindow) -> Option<Retained<CALayer>> {
    let content = window.contentView()?;
    content.setWantsLayer(true);
    content.layer()
}

fn cover(window: &NSWindow, picture: &Picture) {
    let (Some(content), Some(host)) = (window.contentView(), host(window)) else {
        return;
    };
    let scale = window.backingScaleFactor();
    let bounds = content.bounds();
    let pixels = |points: f64| (points * scale).round() as usize;
    if pixels(bounds.size.width) != picture.width || pixels(bounds.size.height) != picture.height {
        return;
    }
    let layer = CALayer::new();
    let image: &AnyObject = picture.image.as_ref();
    // SAFETY: a CGImage is a valid object for the contents of a layer, which retains it
    unsafe { layer.setContents(Some(image)) };
    layer.setContentsScale(scale);
    layer.setFrame(bounds);
    layer.setOpaque(true);
    layer.setZPosition(1000.0);
    host.addSublayer(&layer);
    COVER.set(Some(layer));
    CATransaction::flush();
}

fn move_to(window: &NSWindow, place: Place) {
    let bottom = CGDisplayBounds(CGMainDisplayID()).size.height - place.y - place.height;
    let content = CGRect::new(
        CGPoint::new(place.x, bottom),
        CGSize::new(place.width, place.height),
    );
    window.setFrame_display(window.frameRectForContentRect(content), false);
}

pub fn prepare_next_window(place: Option<Place>, maximized: bool, picture: Option<Picture>) {
    // SAFETY: the notification name is a constant string of AppKit
    let before_shown = unsafe { NSWindowDidUpdateNotification };
    once(before_shown, None, move |window| {
        if let Some(place) = place {
            move_to(window, place);
        }
        if maximized && !window.isZoomed() {
            window.zoom(None);
        }
        if let Some(picture) = &picture {
            cover(window, picture);
        }
    });
}

pub fn attach(window: &WebviewWindow) {
    with_window(window, |window| {
        if let Some(host) = host(window) {
            COVER.with_borrow(|layer| layer.iter().for_each(|layer| host.addSublayer(layer)));
        }
    });
}

pub fn uncover() {
    if let Some(layer) = COVER.take() {
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        layer.removeFromSuperlayer();
        CATransaction::commit();
    }
}

pub fn conceal(window: &WebviewWindow, hidden: bool) {
    with_window(window, move |window| {
        window.setAlphaValue(if hidden { 0.0 } else { 1.0 });
        window.setIgnoresMouseEvents(hidden);
        window.orderFrontRegardless();
    });
}

fn read_pixels(image: &NSImage) -> Option<Pixels> {
    // SAFETY: a null rect asks for the whole image
    let image = unsafe { image.CGImageForProposedRect_context_hints(null_mut(), None, None) }?;
    let (width, height) = (CGImage::width(Some(&image)), CGImage::height(Some(&image)));
    if width == 0 || height == 0 {
        return None;
    }
    let mut bytes = vec![0u8; width * height * 4];
    // SAFETY: the buffer holds width * height * 4 bytes and outlives the context, which is dropped below
    let context = unsafe {
        CGBitmapContextCreate(
            bytes.as_mut_ptr().cast::<c_void>(),
            width,
            height,
            8,
            width * 4,
            color_space().as_deref(),
            opaque_rgb().0,
        )
    }?;
    let area = CGRect::new(
        CGPoint::new(0.0, 0.0),
        CGSize::new(width as f64, height as f64),
    );
    CGContext::draw_image(Some(&context), area, Some(&image));
    drop(context);
    let mut samples = bytes.as_chunks::<4>().0.iter().step_by(991);
    let first = samples.next()?;
    if samples.all(|sample| sample[..3] == first[..3]) {
        return None;
    }
    bytes
        .iter_mut()
        .skip(3)
        .step_by(4)
        .for_each(|alpha| *alpha = 255);
    Some(Pixels {
        bytes,
        width,
        height,
    })
}

pub fn snapshot(
    window: &WebviewWindow,
    done: impl FnOnce(Option<Pixels>) + Send + 'static,
) -> tauri::Result<()> {
    window.with_webview(move |platform| {
        let uncovered = COVER.with_borrow(Option::is_none);
        // SAFETY: tauri hands out the live WKWebView of this window and runs the closure on the main thread
        let webview = unsafe { platform.inner().cast::<WKWebView>().as_ref() };
        let (Some(webview), Some(mtm)) = (webview.filter(|_| uncovered), MainThreadMarker::new())
        else {
            done(None);
            return;
        };
        let done = Cell::new(Some(done));
        let taken = RcBlock::new(move |image: *mut NSImage, _error: *mut NSError| {
            if let Some(done) = done.take() {
                // SAFETY: WebKit passes either null or an image that lives for the duration of the call
                done(unsafe { image.as_ref() }.and_then(read_pixels));
            }
        });
        // SAFETY: called on the main thread with a live webview; WebKit copies the block
        unsafe {
            let config = WKSnapshotConfiguration::new(mtm);
            config.setAfterScreenUpdates(false);
            webview.takeSnapshotWithConfiguration_completionHandler(Some(&config), &taken);
        }
    })
}

pub fn save(dir: &Path, key: &str, pixels: &Pixels) -> Result<(), String> {
    let png = encode(pixels, key).map_err(|error| error.to_string())?;
    super::write_private(dir, super::VIEW_FILE, &png).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_picture_only_opens_for_the_same_view() {
        let dir = tempfile::tempdir().unwrap();
        let bytes: Vec<u8> = (0..6u8).flat_map(|n| [n, 2 * n, 3 * n, 255]).collect();
        let pixels = Pixels {
            bytes: bytes.clone(),
            width: 3,
            height: 2,
        };
        save(dir.path(), "1.2.3 view ü", &pixels).unwrap();
        let file = dir.path().join(super::super::VIEW_FILE);
        let read = decode(&file, "1.2.3 view ü").unwrap();
        assert_eq!((read.width, read.height), (3, 2));
        assert_eq!(read.bytes, bytes);
        assert!(to_image(&read).is_some());
        assert!(decode(&file, "1.2.4 view ü").is_none());
    }
}
