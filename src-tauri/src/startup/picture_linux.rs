use std::cell::{Cell, RefCell};

use gtk::cairo::{Context, Format, ImageSurface, Surface};
use gtk::glib::{Propagation, SignalHandlerId};
use gtk::prelude::{ContainerExt, GtkWindowExt, ObjectExt, WidgetExt};
use tauri::webview::Color;
use tauri::{Runtime, WebviewWindow};
use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};

pub use super::picture_file::{load, Picture};

const PIXEL: usize = 4;

struct Cover {
    area: gtk::Box,
    size: (i32, i32),
    handler: SignalHandlerId,
}

fn fits(area: &gtk::Box, size: (i32, i32)) -> bool {
    (area.allocated_width(), area.allocated_height()) == size
}

thread_local! {
    static COVER: RefCell<Option<Cover>> = const { RefCell::new(None) };
    static PAGE_COLOR: Cell<Option<Color>> = const { Cell::new(None) };
    static OFFSCREEN: RefCell<Option<gtk::OffscreenWindow>> = const { RefCell::new(None) };
}

fn surface(picture: Picture) -> Option<(ImageSurface, (i32, i32))> {
    let (width, height) = (
        i32::try_from(picture.width).ok()?,
        i32::try_from(picture.height).ok()?,
    );
    let scale = i32::try_from(picture.scale)
        .ok()
        .filter(|scale| *scale > 0)?;
    let stride = width.checked_mul(PIXEL as i32)?;
    let surface =
        ImageSurface::create_for_data(picture.pixels, Format::Rgb24, width, height, stride).ok()?;
    surface.set_device_scale(f64::from(scale), f64::from(scale));
    Some((surface, (width / scale, height / scale)))
}

pub fn attach<R: Runtime>(
    window: &WebviewWindow<R>,
    picture: Option<Picture>,
    color: Color,
) -> tauri::Result<()> {
    let scale = window.scale_factor()?.round();
    let fitting = picture.filter(|picture| f64::from(picture.scale) == scale);
    let Some((surface, size)) = fitting.and_then(surface) else {
        return Ok(());
    };
    let area = window.default_vbox()?;
    let handler = area.connect_draw(move |area, context| {
        if fits(area, size) {
            let painted = context
                .set_source_surface(&surface, 0.0, 0.0)
                .and_then(|()| context.paint());
            if let Err(error) = painted {
                log::warn!("startup picture not painted: {error}");
            }
        }
        Propagation::Proceed
    });
    COVER.set(Some(Cover {
        area,
        size,
        handler,
    }));
    PAGE_COLOR.set(Some(color));
    window.with_webview(|platform| {
        platform
            .inner()
            .set_background_color(&gtk::gdk::RGBA::new(0.0, 0.0, 0.0, 0.0));
    })
}

pub fn drawn() -> bool {
    COVER.with_borrow(|cover| {
        cover
            .as_ref()
            .is_some_and(|cover| fits(&cover.area, cover.size))
    })
}

pub fn uncover<R: Runtime>(window: &WebviewWindow<R>) {
    let Some(color) = PAGE_COLOR.take() else {
        return;
    };
    if let Some(cover) = COVER.take() {
        cover.area.disconnect(cover.handler);
    }
    if let Err(error) = window.set_background_color(Some(color)) {
        log::warn!("window color not set after the startup picture: {error}");
    }
}

pub fn conceal<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    let page = window.clone();
    window.with_webview(move |platform| {
        let Ok(area) = page.default_vbox() else {
            return;
        };
        let webview = platform.inner();
        let offscreen = gtk::OffscreenWindow::new();
        offscreen.set_default_size(webview.allocated_width(), webview.allocated_height());
        area.remove(&webview);
        offscreen.add(&webview);
        offscreen.show_all();
        OFFSCREEN.set(Some(offscreen));
    })?;
    window.hide()
}

fn to_png(source: &Surface, width: i32, height: i32) -> Result<Vec<u8>, String> {
    let text = |error: gtk::cairo::Error| error.to_string();
    let mut copy = ImageSurface::create(Format::Rgb24, width, height).map_err(text)?;
    let (across, down) = source.device_scale();
    {
        let context = Context::new(&copy).map_err(text)?;
        context.scale(across, down);
        context.set_source_surface(source, 0.0, 0.0).map_err(text)?;
        context.paint().map_err(text)?;
    }
    let stride = usize::try_from(copy.stride()).map_err(|error| error.to_string())?;
    let (width, height) = (width.unsigned_abs(), height.unsigned_abs());
    let data = copy.data().map_err(|error| error.to_string())?;
    let pixels: Vec<u8> = data
        .chunks_exact(stride)
        .flat_map(|row| row[..width as usize * PIXEL].as_chunks::<PIXEL>().0)
        .flat_map(|[blue, green, red, _]| [*red, *green, *blue])
        .collect();
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, width, height);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().map_err(|error| error.to_string())?;
    writer
        .write_image_data(&pixels)
        .and_then(|()| writer.finish())
        .map_err(|error| error.to_string())?;
    Ok(png)
}

pub async fn take<R: Runtime>(window: &WebviewWindow<R>, key: &str) -> Result<Vec<u8>, String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |platform| {
            let webview = platform.inner();
            let scale = webview.scale_factor();
            let (width, height) = (
                webview.allocated_width() * scale,
                webview.allocated_height() * scale,
            );
            webview.snapshot(
                SnapshotRegion::Visible,
                SnapshotOptions::NONE,
                None::<&gtk::gio::Cancellable>,
                move |taken| {
                    let png = taken
                        .map_err(|error| error.to_string())
                        .and_then(|source| to_png(&source, width, height));
                    if sender.send((png, scale)).is_err() {
                        log::warn!("startup picture came too late");
                    }
                },
            );
        })
        .map_err(|error| error.to_string())?;
    let (png, scale) = receiver.await.map_err(|error| error.to_string())?;
    Ok(super::picture_file::encode(
        key,
        scale.unsigned_abs(),
        &png?,
    ))
}
