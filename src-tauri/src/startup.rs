use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::utils::config::WindowConfig;
use tauri::webview::Color;
use tauri::{
    AppHandle, Manager, RunEvent, Runtime, State, Theme, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};

use crate::windows::{focus, MAIN_LABEL};

#[cfg(not(target_os = "macos"))]
pub mod desktop;
#[cfg(target_os = "macos")]
mod fullscreen;
#[cfg(target_os = "macos")]
mod picture;
#[cfg(windows)]
#[path = "startup/picture_windows.rs"]
mod picture;
#[cfg(target_os = "linux")]
#[path = "startup/picture_linux.rs"]
mod picture;
#[cfg(not(target_os = "macos"))]
mod picture_file;
mod screens;

const STATE_FILE: &str = "state.json";
#[cfg(target_os = "macos")]
const VIEW_FILE: &str = "window.png";
#[cfg(not(target_os = "macos"))]
const VIEW_FILE: &str = "view.json";
#[cfg(not(target_os = "macos"))]
const MAX_VIEW: usize = 3 * 1024 * 1024;
const LIGHT: [u8; 3] = [250, 246, 240];
const DARK: [u8; 3] = [13, 17, 21];
#[cfg(not(target_os = "macos"))]
const PICTURE_FILE: &str = "window.png";
#[cfg(not(target_os = "macos"))]
const PICTURE_LIMIT: Duration = Duration::from_secs(1);
#[cfg(not(target_os = "macos"))]
const SAVED_FILES: &[&str] = &[VIEW_FILE, PICTURE_FILE];
#[cfg(target_os = "macos")]
const SAVED_FILES: &[&str] = &[VIEW_FILE];
const COVER_LIMIT: Duration = Duration::from_secs(4);
const LEAVE_LIMIT: Duration = Duration::from_secs(3);
const ORPHAN_LIMIT: Duration = Duration::from_secs(5);

#[cfg(target_os = "macos")]
const START_AGAIN: &str = "sessionStorage.removeItem('l8db.startup.capture');location.replace('/')";

static QUITTING: AtomicBool = AtomicBool::new(false);
static LEAVING: AtomicBool = AtomicBool::new(false);

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
struct Place {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Place {
    fn shared_with(&self, other: &Place) -> f64 {
        let across = (self.x + self.width).min(other.x + other.width) - self.x.max(other.x);
        let down = (self.y + self.height).min(other.y + other.height) - self.y.max(other.y);
        across.max(0.0) * down.max(0.0)
    }

    fn moved_into(&self, screen: &Place) -> Place {
        let (width, height) = (self.width.min(screen.width), self.height.min(screen.height));
        Place {
            x: self.x.clamp(screen.x, screen.x + screen.width - width),
            y: self.y.clamp(screen.y, screen.y + screen.height - height),
            width,
            height,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Geometry {
    place: Option<Place>,
    maximized: bool,
    fullscreen: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct StartupState {
    view: String,
    dark: bool,
    follows_system: bool,
    background: Option<[u8; 3]>,
    expires: Option<f64>,
}

impl StartupState {
    fn key(&self, version: &str) -> String {
        format!("{version} {}", self.view)
    }

    fn is_current(&self, now: Duration) -> bool {
        let now = now.as_secs_f64() * 1000.0;
        !self.view.is_empty() && self.expires.is_none_or(|expires| now < expires)
    }

    fn suits(&self, dark: bool) -> bool {
        !self.follows_system || self.dark == dark
    }

    fn page_color(&self, dark: bool) -> Color {
        let [red, green, blue] = self
            .background
            .filter(|_| self.suits(dark))
            .unwrap_or(if dark { DARK } else { LIGHT });
        Color(red, green, blue, 255)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Remembered {
    state: StartupState,
    window: Option<Geometry>,
}

pub struct Boot {
    dir: Option<PathBuf>,
    version: String,
    remembered: Remembered,
    picture: Option<std::sync::mpsc::Receiver<Option<picture::Picture>>>,
    #[cfg(not(target_os = "macos"))]
    view: Option<String>,
}

pub struct Startup {
    dir: Option<PathBuf>,
    version: String,
    remembered: Mutex<Remembered>,
}

fn write_private(dir: &Path, name: &str, bytes: &[u8]) -> std::io::Result<()> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
        builder.mode(0o700);
        options.mode(0o600);
    }
    builder.create(dir)?;
    let temporary = dir.join(format!("{name}.{}.tmp", std::process::id()));
    options
        .open(&temporary)
        .and_then(|mut file| file.write_all(bytes))
        .and_then(|()| std::fs::rename(&temporary, dir.join(name)))
}

fn read_remembered(dir: &Path) -> Remembered {
    std::fs::read(dir.join(STATE_FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub fn begin(config: &tauri::Config) -> Boot {
    let dir = dirs::cache_dir().map(|dir| dir.join(&config.identifier).join("startup"));
    let version = config.version.clone().unwrap_or_default();
    let remembered = dir.as_deref().map(read_remembered).unwrap_or_default();
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let saved = dir
        .as_deref()
        .filter(|_| remembered.state.is_current(now))
        .map(|dir| (dir, remembered.state.key(&version)));
    #[cfg(windows)]
    let saved = saved.filter(|_| {
        remembered
            .state
            .suits(desktop::system_is_dark().unwrap_or(remembered.state.dark))
    });
    let picture = saved
        .as_ref()
        .map(|(dir, key)| picture::load(dir, key.clone()));
    #[cfg(not(target_os = "macos"))]
    let view = saved.and_then(|(dir, key)| read_view(dir, &key));
    Boot {
        picture,
        #[cfg(not(target_os = "macos"))]
        view,
        dir,
        version,
        remembered,
    }
}

fn reachable(place: Place, screens: &[Place]) -> Option<Place> {
    const ENOUGH: f64 = 0.98;
    let values = [place.x, place.y, place.width, place.height];
    if values.iter().any(|value| !value.is_finite()) || place.width < 400.0 || place.height < 300.0
    {
        return None;
    }
    let total: f64 = screens.iter().map(|screen| place.shared_with(screen)).sum();
    if total >= place.width * place.height * ENOUGH {
        return Some(place);
    }
    screens
        .iter()
        .filter(|screen| place.shared_with(screen) > 0.0)
        .max_by(|a, b| place.shared_with(a).total_cmp(&place.shared_with(b)))
        .map(|screen| place.moved_into(screen))
}

#[derive(Deserialize)]
struct FormerWindow {
    width: f64,
    height: f64,
    x: f64,
    y: f64,
    prev_x: f64,
    prev_y: f64,
    maximized: bool,
}

fn former_geometry(saved: &[u8], screens: &[(Place, f64)]) -> Option<Geometry> {
    let windows: HashMap<String, FormerWindow> = serde_json::from_slice(saved).ok()?;
    let window = windows.get(MAIN_LABEL)?;
    let (x, y) = if window.maximized {
        (window.prev_x, window.prev_y)
    } else {
        (window.x, window.y)
    };
    let place = screens
        .iter()
        .map(|(screen, scale)| {
            let place = Place {
                x: x / scale,
                y: y / scale,
                width: window.width / scale,
                height: window.height / scale,
            };
            (place.shared_with(screen), place)
        })
        .max_by(|a, b| a.0.total_cmp(&b.0))?
        .1;
    Some(Geometry {
        place: Some(place),
        maximized: window.maximized,
        fullscreen: false,
    })
}

fn screens<R: Runtime>(app: &AppHandle<R>) -> Vec<(Place, f64)> {
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|monitor| (screens::place_of(monitor), monitor.scale_factor()))
        .collect()
}

pub fn main_config<R: Runtime>(app: &AppHandle<R>) -> WindowConfig {
    let windows = &app.config().app.windows;
    let mut config = windows
        .iter()
        .find(|config| config.label == MAIN_LABEL)
        .or_else(|| windows.first())
        .cloned()
        .unwrap_or_default();
    config.label = MAIN_LABEL.to_string();
    let screens = screens(app);
    let geometry = remembered_window(app)
        .or_else(|| {
            let file = app.path().app_config_dir().ok()?.join(".window-state.json");
            let units: Vec<_> = screens
                .iter()
                .map(|(screen, scale)| (*screen, screens::unit(*scale)))
                .collect();
            former_geometry(&std::fs::read(file).ok()?, &units)
        })
        .unwrap_or_default();
    config.maximized = geometry.maximized;
    config.fullscreen = geometry.fullscreen;
    let places: Vec<_> = screens.iter().map(|(screen, _)| *screen).collect();
    if let Some(place) = geometry.place.and_then(|place| reachable(place, &places)) {
        #[cfg(windows)]
        screens::apply(&mut config, place, &screens);
        #[cfg(not(windows))]
        {
            config.center = false;
            config.x = Some(place.x);
            config.y = Some(place.y);
            config.width = place.width;
            config.height = place.height;
        }
    }
    config
}

fn remembered_window<R: Runtime>(app: &AppHandle<R>) -> Option<Geometry> {
    app.try_state::<Startup>()?.remembered.lock().ok()?.window
}

pub fn build_main<R: Runtime>(
    app: &AppHandle<R>,
    config: &WindowConfig,
    script: Option<String>,
) -> tauri::Result<WebviewWindow<R>> {
    #[cfg(not(target_os = "macos"))]
    let first = script.is_some();
    let mut builder = WebviewWindowBuilder::from_config(app, config)?;
    if let Some(script) = script {
        builder = builder.initialization_script(script);
    }
    #[cfg(not(target_os = "macos"))]
    if let Some(startup) = app.try_state::<Startup>() {
        if let Ok(remembered) = startup.remembered.lock() {
            let state = &remembered.state;
            let dark = desktop::system_is_dark().unwrap_or(state.dark);
            let mut color = state.page_color(dark);
            if cfg!(windows) && first {
                color.3 = 0;
            }
            builder = builder.background_color(color);
        }
    }
    let window = builder.build()?;
    #[cfg(windows)]
    if !config.visible {
        screens::settle(&window, remembered_window(app).unwrap_or_default())?;
    }
    Ok(window)
}

fn boot_script(view: Option<&str>, covered: bool, dark: Option<bool>) -> String {
    let boot = serde_json::json!({ "view": view, "covered": covered, "dark": dark });
    format!("window.__L8DB_STARTUP__={boot};")
}

pub fn open_window(app: &AppHandle, boot: Boot) -> tauri::Result<()> {
    let state = boot.remembered.state.clone();
    app.manage(Startup {
        dir: boot.dir,
        version: boot.version,
        remembered: Mutex::new(boot.remembered),
    });
    let config = main_config(app);
    let picture = boot
        .picture
        .and_then(|receiver| receiver.recv_timeout(Duration::from_millis(60)).ok())
        .flatten()
        .filter(|_| !config.fullscreen);
    let drawn_for = state.follows_system.then_some(state.dark);
    #[cfg(target_os = "macos")]
    let script = boot_script(None, picture.is_some(), drawn_for);
    #[cfg(not(target_os = "macos"))]
    let script = boot_script(boot.view.as_deref(), boot.view.is_some(), drawn_for);

    #[cfg(windows)]
    let hook = picture::show_in_next_window(picture);
    let window = build_main(app, &config, Some(script))?;
    #[cfg(windows)]
    drop(hook);
    let dark = matches!(window.theme(), Ok(Theme::Dark));
    #[cfg(not(windows))]
    window.set_background_color(Some(state.page_color(dark)))?;
    #[cfg(windows)]
    picture::hold(state.page_color(dark));
    #[cfg(target_os = "linux")]
    picture::attach(
        &window,
        picture.filter(|_| state.suits(dark)),
        state.page_color(dark),
    )?;
    #[cfg(not(target_os = "macos"))]
    std::thread::spawn(move || {
        std::thread::sleep(COVER_LIMIT);
        let page = window.clone();
        window.run_on_main_thread(move || picture::uncover(&page))
    });

    #[cfg(target_os = "macos")]
    {
        picture::attach(&window, picture.filter(|_| state.suits(dark)));
        fullscreen::keep_keyboard(&window);
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(COVER_LIMIT);
            app.run_on_main_thread(picture::uncover)
        });
    }
    Ok(())
}

fn current_place<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<Place> {
    let scale = screens::unit(window.scale_factor()?);
    let position = window.outer_position()?;
    let mut size = window.inner_size()?;
    if cfg!(target_os = "macos") {
        let title_bar = window.inner_position()?.y.saturating_sub(position.y);
        size.height = window
            .outer_size()?
            .height
            .saturating_sub(u32::try_from(title_bar).unwrap_or(0));
    }
    let position = position.to_logical::<f64>(scale);
    let size = size.to_logical::<f64>(scale);
    Ok(Place {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    })
}

fn current_geometry<R: Runtime>(
    window: &WebviewWindow<R>,
    previous: Option<Geometry>,
) -> Option<Geometry> {
    if window.is_minimized().unwrap_or(false) || !window.is_visible().unwrap_or(false) {
        return previous;
    }
    let before = previous.unwrap_or_default();
    let maximized = window.is_maximized().unwrap_or(false);
    let fullscreen = window.is_fullscreen().unwrap_or(false);
    let covers = fullscreen || (maximized && cfg!(not(target_os = "macos")));
    Some(Geometry {
        place: if covers {
            #[cfg(target_os = "macos")]
            let place = before.place;
            #[cfg(not(target_os = "macos"))]
            let place = screens::beneath(window, before.place);
            place
        } else {
            current_place(window).ok()
        },
        maximized: if fullscreen {
            before.maximized
        } else {
            maximized
        },
        fullscreen,
    })
}

impl Startup {
    fn update(&self, change: impl FnOnce(&mut Remembered)) {
        let Ok(mut remembered) = self.remembered.lock() else {
            return;
        };
        let before = remembered.clone();
        change(&mut remembered);
        let Some(dir) = self.dir.as_deref().filter(|_| *remembered != before) else {
            return;
        };
        let saved = serde_json::to_vec(&*remembered)
            .map_err(std::io::Error::from)
            .and_then(|bytes| write_private(dir, STATE_FILE, &bytes));
        if let Err(error) = saved {
            log::warn!("startup state not saved: {error}");
        }
    }
}

fn remember_window<R: Runtime>(window: &WebviewWindow<R>) {
    if let Some(startup) = window.try_state::<Startup>() {
        startup
            .update(|remembered| remembered.window = current_geometry(window, remembered.window));
    }
}

pub fn on_run_event(app: &AppHandle, event: &RunEvent) {
    match event {
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::Focused(false) | WindowEvent::CloseRequested { .. },
            ..
        } if label == MAIN_LABEL => {
            if let Some(window) = app.get_webview_window(MAIN_LABEL) {
                remember_window(&window);
            }
        }
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::Destroyed,
            ..
        } if label == MAIN_LABEL => {
            #[cfg(not(target_os = "macos"))]
            desktop::closed(app);
            let app = app.clone();
            std::thread::spawn(move || {
                std::thread::sleep(ORPHAN_LIMIT);
                if app.get_webview_window(MAIN_LABEL).is_none() {
                    if let Some(startup) = app.try_state::<Startup>() {
                        startup.update(|remembered| remembered.state.view.clear());
                    }
                }
            });
        }
        RunEvent::Exit => {
            if let Some(window) = app.get_webview_window(MAIN_LABEL) {
                remember_window(&window);
            }
            #[cfg(not(target_os = "macos"))]
            desktop::relaunch(app);
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            come_back(app);
            let hidden = app
                .get_webview_window(MAIN_LABEL)
                .filter(|window| !has_visible_windows || !window.is_visible().unwrap_or(true));
            if let Some(window) = hidden {
                focus(&window);
            }
        }
        _ => {}
    }
}

pub fn quit_requested() {
    QUITTING.store(true, Ordering::SeqCst);
}

#[cfg(target_os = "macos")]
pub fn come_back(app: &AppHandle) {
    if !LEAVING.swap(false, Ordering::SeqCst) {
        return;
    }
    let Some(window) = app.get_webview_window(MAIN_LABEL) else {
        return;
    };
    let shown = app.run_on_main_thread(move || {
        picture::conceal(false);
        focus(&window);
        if let Err(error) = window.eval(START_AGAIN) {
            log::error!("main window not loaded again: {error}");
        }
    });
    if let Err(error) = shown {
        log::error!("main window not shown again: {error}");
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Closing {
    Stay,
    Leave,
    Picture,
}

#[tauri::command]
pub fn startup_close(window: WebviewWindow, blocked: bool, force: bool) -> Closing {
    let quitting = QUITTING.swap(false, Ordering::SeqCst);
    if blocked {
        if !window.is_visible().unwrap_or(true) {
            focus(&window);
        }
        return Closing::Stay;
    }
    #[cfg(target_os = "macos")]
    if !force && !quitting {
        hide(&window);
        return Closing::Stay;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (force, quitting);
    if window.is_minimized().unwrap_or(true) || window.is_fullscreen().unwrap_or(true) {
        return Closing::Leave;
    }
    LEAVING.store(true, Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    picture::conceal(true);
    #[cfg(not(target_os = "macos"))]
    {
        desktop::closing();
        #[cfg(windows)]
        let hidden = picture::conceal(&window).or_else(|_| window.hide());
        #[cfg(not(windows))]
        let hidden = window.hide();
        if let Err(error) = hidden {
            log::warn!("main window not hidden before closing: {error}");
        }
    }
    std::thread::spawn(move || {
        std::thread::sleep(LEAVE_LIMIT);
        if LEAVING.load(Ordering::SeqCst) {
            if let Err(error) = window.destroy() {
                log::error!("main window not closed: {error}");
            }
        }
    });
    Closing::Picture
}

#[cfg(target_os = "macos")]
fn hide(window: &WebviewWindow) {
    remember_window(window);
    crate::ai::close_window(&AsRef::<tauri::Webview>::as_ref(window).window());
    let page = window.clone();
    let hide = move || {
        if let Err(error) = page.hide() {
            log::error!("main window not hidden: {error}");
        }
    };
    if window.is_fullscreen().unwrap_or(false) {
        fullscreen::leave(window, hide);
    } else {
        hide();
    }
}

#[cfg(not(target_os = "macos"))]
#[derive(Serialize, Deserialize)]
struct SavedView {
    key: String,
    html: String,
}

#[cfg(not(target_os = "macos"))]
fn read_view(dir: &Path, key: &str) -> Option<String> {
    let bytes = std::fs::read(dir.join(VIEW_FILE)).ok()?;
    let saved: SavedView = serde_json::from_slice(&bytes).ok()?;
    (saved.key == key).then_some(saved.html)
}

#[cfg(not(target_os = "macos"))]
async fn save_view(
    window: &WebviewWindow,
    dir: PathBuf,
    key: String,
    html: String,
) -> Result<(), String> {
    if html.len() > MAX_VIEW {
        return Ok(());
    }
    save_picture(window, dir.clone(), &key).await;
    let bytes = serde_json::to_vec(&SavedView { key, html }).map_err(|error| error.to_string())?;
    tauri::async_runtime::spawn_blocking(move || write_private(&dir, VIEW_FILE, &bytes))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

#[cfg(not(target_os = "macos"))]
async fn save_picture(window: &WebviewWindow, dir: PathBuf, key: &str) {
    let saved = match tokio::time::timeout(PICTURE_LIMIT, picture::take(window, key)).await {
        Ok(Ok(bytes)) => tauri::async_runtime::spawn_blocking(move || {
            write_private(&dir, PICTURE_FILE, &bytes).map_err(|error| error.to_string())
        })
        .await
        .unwrap_or_else(|error| Err(error.to_string())),
        Ok(Err(error)) => Err(error),
        Err(_) => Err("no picture in time".to_string()),
    };
    if let Err(error) = saved {
        log::warn!("startup picture not saved: {error}");
    }
}

#[cfg(target_os = "macos")]
async fn save_view(
    window: &WebviewWindow,
    dir: PathBuf,
    key: String,
    _html: String,
) -> Result<(), String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    window
        .run_on_main_thread(move || {
            picture::snapshot(move |pixels| {
                if sender.send(pixels).is_err() {
                    log::warn!("startup picture came too late");
                }
            });
        })
        .map_err(|error| error.to_string())?;
    let Some(pixels) = receiver.await.map_err(|error| error.to_string())? else {
        return Ok(());
    };
    tauri::async_runtime::spawn_blocking(move || picture::save(&dir, &key, &pixels))
        .await
        .map_err(|error| error.to_string())?
}

fn forget_views(dir: &Path) -> std::io::Result<()> {
    SAVED_FILES
        .iter()
        .map(|name| match std::fs::remove_file(dir.join(name)) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        })
        .collect()
}

#[tauri::command]
pub async fn startup_remember(
    window: WebviewWindow,
    startup: State<'_, Startup>,
    state: StartupState,
    html: Option<String>,
) -> Result<(), String> {
    if window.label() != MAIN_LABEL {
        return Ok(());
    }
    let dir = startup.dir.clone();
    let forget = state.view.is_empty();
    if let (Some(dir), Some(html)) = (dir.clone(), html.filter(|_| !forget)) {
        save_view(&window, dir, state.key(&startup.version), html).await?;
    }
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(startup) = app.try_state::<Startup>() {
            startup.update(|remembered| remembered.state = state);
        }
        let Some(dir) = dir.filter(|_| forget) else {
            return Ok(());
        };
        forget_views(&dir).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn startup_painted(
    #[cfg_attr(
        target_os = "macos",
        allow(unused_variables, reason = "macOS keeps its only cover itself")
    )]
    window: WebviewWindow,
) {
    #[cfg(target_os = "macos")]
    picture::uncover();
    #[cfg(not(target_os = "macos"))]
    if window.label() == MAIN_LABEL {
        picture::uncover(&window);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Place = Place {
        x: 0.0,
        y: 0.0,
        width: 1512.0,
        height: 982.0,
    };
    const BESIDE: Place = Place {
        x: 1512.0,
        y: 0.0,
        width: 1920.0,
        height: 1080.0,
    };

    fn at(x: f64, y: f64) -> Place {
        Place {
            x,
            y,
            width: 1200.0,
            height: 800.0,
        }
    }

    #[test]
    fn window_returns_to_its_place_and_is_never_cut_off() {
        let both = [SCREEN, BESIDE];
        assert_eq!(reachable(at(100.0, 60.0), &[SCREEN]), Some(at(100.0, 60.0)));
        assert_eq!(reachable(at(1600.0, 100.0), &both), Some(at(1600.0, 100.0)));
        assert_eq!(reachable(at(900.0, 100.0), &both), Some(at(900.0, 100.0)));
        assert_eq!(
            reachable(at(1080.0, 289.0), &[SCREEN]),
            Some(at(312.0, 182.0))
        );
        assert_eq!(reachable(at(-1100.0, -20.0), &[SCREEN]), Some(at(0.0, 0.0)));
        let small = Place {
            width: 1024.0,
            height: 640.0,
            ..SCREEN
        };
        assert_eq!(reachable(at(100.0, 60.0), &[small]), Some(small));
    }

    #[test]
    fn window_opens_at_the_default_place_when_its_screen_is_gone() {
        assert_eq!(reachable(at(1600.0, 100.0), &[SCREEN]), None);
        assert_eq!(reachable(at(f64::NAN, 0.0), &[SCREEN]), None);
        let tiny = Place {
            width: 10.0,
            ..at(0.0, 0.0)
        };
        assert_eq!(reachable(tiny, &[SCREEN]), None);
        assert_eq!(reachable(at(0.0, 0.0), &[]), None);
    }

    #[test]
    fn the_first_start_takes_over_the_place_the_window_plugin_saved() {
        let saved = |maximized: bool| {
            serde_json::to_vec(&serde_json::json!({
                "main": {
                    "width": 2400, "height": 1600, "x": 200, "y": 120, "prev_x": 80,
                    "prev_y": 60, "maximized": maximized, "visible": true,
                    "decorated": true, "fullscreen": false
                }
            }))
            .unwrap()
        };
        let screens = [(SCREEN, 2.0)];
        assert_eq!(
            former_geometry(&saved(false), &screens),
            Some(Geometry {
                place: Some(at(100.0, 60.0)),
                ..Geometry::default()
            })
        );
        assert_eq!(
            former_geometry(&saved(true), &screens),
            Some(Geometry {
                place: Some(at(40.0, 30.0)),
                maximized: true,
                fullscreen: false
            })
        );
        assert_eq!(former_geometry(b"{}", &screens), None);
        assert_eq!(former_geometry(b"broken", &screens), None);
    }

    #[test]
    fn state_survives_a_round_trip_and_damage() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("startup");
        assert_eq!(read_remembered(&dir), Remembered::default());
        let remembered = Remembered {
            state: StartupState {
                view: "key".into(),
                dark: true,
                follows_system: true,
                background: Some([1, 2, 3]),
                expires: Some(5.0),
            },
            window: Some(Geometry {
                place: Some(at(5.0, 6.0)),
                maximized: true,
                fullscreen: false,
            }),
        };
        let bytes = serde_json::to_vec(&remembered).unwrap();
        write_private(&dir, STATE_FILE, &bytes).unwrap();
        assert_eq!(read_remembered(&dir), remembered);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode(&dir), 0o700);
            assert_eq!(mode(&dir.join(STATE_FILE)), 0o600);
        }
        write_private(&dir, STATE_FILE, b"{broken").unwrap();
        assert_eq!(read_remembered(&dir), Remembered::default());
    }

    #[test]
    fn a_view_is_only_shown_while_it_is_still_true() {
        let mut state = StartupState {
            view: "key".into(),
            dark: true,
            expires: Some(2_000.0),
            ..StartupState::default()
        };
        assert!(state.is_current(Duration::from_millis(1_999)));
        assert!(!state.is_current(Duration::from_millis(2_000)));
        assert!(state.suits(true) && state.suits(false));
        state.follows_system = true;
        assert!(state.suits(true) && !state.suits(false));
        state.view.clear();
        assert!(!state.is_current(Duration::ZERO));
    }

    #[test]
    fn boot_script_quotes_saved_markup() {
        let boot = |view, covered, dark| {
            let script = boot_script(view, covered, dark);
            let value = script
                .strip_prefix("window.__L8DB_STARTUP__=")
                .and_then(|script| script.strip_suffix(';'))
                .unwrap();
            serde_json::from_str::<serde_json::Value>(value).unwrap()
        };
        let view = "<b class=\"x\">\n</b>";
        assert_eq!(
            boot(Some(view), true, Some(true)),
            serde_json::json!({ "view": view, "covered": true, "dark": true })
        );
        assert_eq!(
            boot(None, false, None),
            serde_json::json!({ "view": null, "covered": false, "dark": null })
        );
    }
}
