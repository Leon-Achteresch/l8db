use std::collections::HashMap;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, Manager, Runtime, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

const NEW_WINDOW_ARG: &str = "--new-window";
const MENU_ARG: &str = "--menu=";
const DOCK_PREFIX: &str = "dock.";
const DOCK_NEW_WINDOW: &str = "dock.new-window";
const DOCK_CONNECTION_PREFIX: &str = "dock.connection:";
const DOCK_SWITCH_PREFIX: &str = "dock.switch:";
const SWITCH_EVENT: &str = "switch-connection";
#[cfg(any(target_os = "macos", windows))]
const QUICK_ACTIONS: [(&str, &str); 3] = [
    (DOCK_NEW_WINDOW, "Neues Fenster"),
    ("dock.tab.newQuery", "Neue Abfrage"),
    ("dock.go.connections", "Verbindungen verwalten"),
];
#[cfg(any(target_os = "macos", windows))]
const RECENTS_TITLE: &str = "Verbindung öffnen";
const CASCADE_OFFSET: f64 = 28.0;
pub const MAIN_LABEL: &str = "main";
const TAB_PREFIX: &str = "tab-";
const TAB_WINDOWS_EVENT: &str = "tab-windows";
const TAB_WINDOW_SIZE: (f64, f64) = (1040.0, 720.0);
#[cfg(target_os = "macos")]
const QUIT_LIMIT: std::time::Duration = std::time::Duration::from_secs(5);

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(
    not(any(target_os = "macos", windows)),
    allow(
        dead_code,
        reason = "only macOS and Windows build the dock and jump list menus"
    )
)]
pub struct DockEntry {
    id: String,
    name: String,
}

#[derive(Default)]
pub struct WindowConnections(Mutex<HashMap<String, Vec<String>>>);

impl WindowConnections {
    fn window_with(&self, id: &str, except: Option<&str>) -> Option<String> {
        let map = self.0.lock().ok()?;
        map.iter()
            .find(|(label, ids)| {
                ids.iter().any(|used| used == id) && Some(label.as_str()) != except
            })
            .map(|(label, _)| label.clone())
    }

    fn set(&self, label: &str, id: Option<String>) {
        if let Ok(mut map) = self.0.lock() {
            match id {
                Some(id) => map.insert(label.to_string(), vec![id]),
                None => map.remove(label),
            };
        }
    }

    fn claim(&self, label: &str, id: String) {
        if let Ok(mut map) = self.0.lock() {
            let ids = map.entry(label.to_string()).or_default();
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
    }

    fn shown_in(&self, id: &str) -> Option<String> {
        let map = self.0.lock().ok()?;
        map.iter()
            .find(|(label, ids)| {
                !label.starts_with(TAB_PREFIX) && ids.iter().any(|used| used == id)
            })
            .map(|(label, _)| label.clone())
    }

    pub fn used_elsewhere(&self, id: &str, label: &str) -> bool {
        self.window_with(id, Some(label)).is_some()
    }

    fn release(&self, label: &str) -> Vec<String> {
        let Ok(mut map) = self.0.lock() else {
            return Vec::new();
        };
        let ids = map.remove(label).unwrap_or_default();
        ids.into_iter()
            .filter(|id| !map.values().any(|other| other.contains(id)))
            .collect()
    }

    fn publish(&self, latest: Option<String>) {
        let id = latest.or_else(|| {
            self.0
                .lock()
                .ok()?
                .values()
                .find_map(|ids| ids.first().cloned())
        });
        crate::cli::store::publish_active(id.as_deref());
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabWindow {
    label: String,
    connection: Option<String>,
    key: String,
}

#[derive(Default)]
pub struct TabWindows(Mutex<Vec<TabWindow>>);

impl TabWindows {
    fn list(&self) -> Vec<TabWindow> {
        self.0.lock().map(|list| list.clone()).unwrap_or_default()
    }

    fn label_of(&self, connection: Option<&str>, key: &str) -> Option<String> {
        self.0.lock().ok()?.iter().find_map(|entry| {
            (entry.key == key && entry.connection.as_deref() == connection)
                .then(|| entry.label.clone())
        })
    }

    fn reserve(
        &self,
        connection: Option<String>,
        key: String,
        open: &[String],
    ) -> Result<String, String> {
        let mut list = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(entry) = list
            .iter()
            .find(|entry| entry.key == key && entry.connection == connection)
        {
            return Err(entry.label.clone());
        }
        let label = (1u32..)
            .map(|index| format!("{TAB_PREFIX}{index}"))
            .find(|label| !open.contains(label) && !list.iter().any(|entry| &entry.label == label))
            .unwrap_or_else(|| format!("{TAB_PREFIX}0"));
        list.push(TabWindow {
            label: label.clone(),
            connection,
            key,
        });
        Ok(label)
    }

    fn remove(&self, label: &str) -> bool {
        let Ok(mut list) = self.0.lock() else {
            return false;
        };
        let before = list.len();
        list.retain(|entry| entry.label != label);
        list.len() != before
    }
}

fn announce_tab_windows<R: Runtime>(app: &AppHandle<R>) {
    let _ = app.emit(TAB_WINDOWS_EVENT, app.state::<TabWindows>().list());
}

fn app_path(path: &str) -> bool {
    path.starts_with('/')
        && !path.starts_with("//")
        && !path.contains('\\')
        && !path.chars().any(char::is_control)
}

pub fn forget<R: Runtime>(window: &tauri::Window<R>) {
    if window.state::<TabWindows>().remove(window.label()) {
        announce_tab_windows(window.app_handle());
    }
    let state = window.state::<WindowConnections>();
    let unused = state.release(window.label());
    state.publish(None);
    if unused.is_empty() {
        return;
    }
    let tunnels = window.state::<crate::db::ssh::SshState>().inner().clone();
    tauri::async_runtime::spawn(async move {
        for id in unused {
            let _ = tunnels.close(&id).await;
        }
    });
}

pub fn connection_label(id: &str) -> String {
    let safe: String = id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .collect();
    format!("conn-{safe}")
}

pub fn connection_url(id: &str) -> String {
    let encoded: String = url::form_urlencoded::byte_serialize(id.as_bytes()).collect();
    format!("/?connection={encoded}")
}

pub fn focus<R: Runtime>(window: &WebviewWindow<R>) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

pub fn focused_window<R: Runtime>(app: &AppHandle<R>) -> Option<WebviewWindow<R>> {
    app.webview_windows()
        .into_values()
        .find(|window| window.is_focused().unwrap_or(false))
}

fn is_tab_window<R: Runtime>(window: &WebviewWindow<R>) -> bool {
    window.label().starts_with(TAB_PREFIX)
}

pub fn target_window<R: Runtime>(app: &AppHandle<R>) -> Option<WebviewWindow<R>> {
    focused_window(app)
        .filter(|window| !is_tab_window(window))
        .or_else(|| app.get_webview_window(MAIN_LABEL))
        .or_else(|| {
            app.webview_windows()
                .into_values()
                .find(|window| !is_tab_window(window))
        })
        .or_else(|| main_window(app))
}

fn recreate_main(main_exists: bool, open_windows: usize) -> bool {
    !main_exists && open_windows > 0
}

pub fn main_window<R: Runtime>(app: &AppHandle<R>) -> Option<WebviewWindow<R>> {
    let existing = app.get_webview_window(MAIN_LABEL);
    if !recreate_main(existing.is_some(), app.webview_windows().len()) {
        return existing;
    }
    let config = crate::startup::main_config(app);
    match crate::startup::build_main(app, &config, None) {
        Ok(window) => Some(window),
        Err(error) => {
            log::error!("main window failed: {error}");
            None
        }
    }
}

pub fn open<R: Runtime>(app: &AppHandle<R>, connection: Option<&str>) -> tauri::Result<()> {
    let (label, url) = match connection {
        Some(id) => {
            let label = connection_label(id);
            let existing = app
                .state::<WindowConnections>()
                .shown_in(id)
                .and_then(|label| app.get_webview_window(&label))
                .or_else(|| app.get_webview_window(&label));
            if let Some(existing) = existing {
                focus(&existing);
                return Ok(());
            }
            (label, connection_url(id))
        }
        None => {
            let label = (1u32..)
                .map(|index| format!("win-{index}"))
                .find(|label| app.get_webview_window(label).is_none())
                .unwrap_or_else(|| "win-0".to_string());
            (label, "/?window=1".to_string())
        }
    };
    let mut config = app
        .config()
        .app
        .windows
        .first()
        .cloned()
        .unwrap_or_default();
    config.label = label;
    config.url = WebviewUrl::App(url.into());
    if let Some(origin) = focused_window(app) {
        if let (Ok(position), Ok(scale)) = (origin.outer_position(), origin.scale_factor()) {
            let position = position.to_logical::<f64>(scale);
            config.x = Some(position.x + CASCADE_OFFSET);
            config.y = Some(position.y + CASCADE_OFFSET);
        }
    }
    let window = WebviewWindowBuilder::from_config(app, &config)?.build()?;
    focus(&window);
    Ok(())
}

fn switch_connection<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let showing = app
        .state::<WindowConnections>()
        .shown_in(id)
        .and_then(|label| app.get_webview_window(&label));
    if let Some(window) = showing {
        focus(&window);
    } else if let Some(window) = target_window(app) {
        focus(&window);
        let _ = app.emit_to(window.label(), SWITCH_EVENT, id);
    } else if let Err(error) = open(app, Some(id)) {
        log::error!("connection window failed: {error}");
    }
}

pub fn handle_menu_event<R: Runtime>(app: &AppHandle<R>, id: &str) {
    if id == DOCK_NEW_WINDOW {
        if let Err(error) = open(app, None) {
            log::error!("new window failed: {error}");
        }
        return;
    }
    if let Some(connection) = id.strip_prefix(DOCK_CONNECTION_PREFIX) {
        if let Err(error) = open(app, Some(connection)) {
            log::error!("connection window failed: {error}");
        }
        return;
    }
    if let Some(connection) = id.strip_prefix(DOCK_SWITCH_PREFIX) {
        switch_connection(app, connection);
        return;
    }
    let Some(window) = target_window(app) else {
        return;
    };
    let from_dock = id.strip_prefix(DOCK_PREFIX);
    if from_dock.is_some() || !window.is_visible().unwrap_or(true) {
        focus(&window);
    }
    let action = from_dock.unwrap_or(id);
    let _ = app.emit_to(window.label(), "menu-action", action);
}

fn launch_actions(args: &[String], running: bool) -> Vec<&str> {
    args.iter()
        .filter_map(|arg| {
            if arg == NEW_WINDOW_ARG {
                Some(DOCK_NEW_WINDOW)
            } else {
                arg.strip_prefix(MENU_ARG)
                    .filter(|id| id.starts_with(DOCK_PREFIX))
            }
        })
        .filter(|id| {
            running || id.starts_with(DOCK_CONNECTION_PREFIX) || id.starts_with(DOCK_SWITCH_PREFIX)
        })
        .collect()
}

pub fn handle_args<R: Runtime>(app: &AppHandle<R>, args: &[String], running: bool) -> bool {
    let actions = launch_actions(args, running);
    for id in &actions {
        match id.strip_prefix(DOCK_SWITCH_PREFIX) {
            Some(connection) if !running => {
                handle_menu_event(app, &format!("{DOCK_CONNECTION_PREFIX}{connection}"))
            }
            _ => handle_menu_event(app, id),
        }
    }
    !actions.is_empty()
}

fn open_tab<R: Runtime>(
    app: &AppHandle<R>,
    connection: Option<String>,
    key: String,
    path: &str,
    title: &str,
) -> tauri::Result<()> {
    let state = app.state::<TabWindows>();
    let open: Vec<String> = app.webview_windows().into_keys().collect();
    let label = match state.reserve(connection, key, &open) {
        Ok(label) => label,
        Err(existing) => {
            if let Some(window) = app.get_webview_window(&existing) {
                focus(&window);
            }
            return Ok(());
        }
    };
    let mut config = app
        .config()
        .app
        .windows
        .first()
        .cloned()
        .unwrap_or_default();
    config.label = label.clone();
    config.url = WebviewUrl::App(path.into());
    config.title = title.to_string();
    (config.width, config.height) = TAB_WINDOW_SIZE;
    if let Some(origin) = focused_window(app) {
        if let (Ok(position), Ok(scale)) = (origin.outer_position(), origin.scale_factor()) {
            let position = position.to_logical::<f64>(scale);
            config.x = Some(position.x + CASCADE_OFFSET * 2.0);
            config.y = Some(position.y + CASCADE_OFFSET * 2.0);
        }
    }
    match WebviewWindowBuilder::from_config(app, &config).and_then(|builder| builder.build()) {
        Ok(window) => {
            announce_tab_windows(app);
            focus(&window);
            Ok(())
        }
        Err(error) => {
            state.remove(&label);
            Err(error)
        }
    }
}

#[tauri::command]
pub async fn open_tab_window(
    app: AppHandle,
    connection: Option<String>,
    key: String,
    path: String,
    title: String,
) -> Result<(), String> {
    if !app_path(&path) {
        return Err("Ungültiger Fensterpfad".to_string());
    }
    open_tab(&app, connection, key, &path, &title).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn close_tab_window(
    app: AppHandle,
    state: State<'_, TabWindows>,
    connection: Option<String>,
    key: String,
) {
    if let Some(window) = state
        .label_of(connection.as_deref(), &key)
        .and_then(|label| app.get_webview_window(&label))
    {
        let _ = window.close();
    }
}

#[tauri::command]
pub fn tab_windows(state: State<'_, TabWindows>) -> Vec<TabWindow> {
    state.list()
}

#[tauri::command]
pub async fn open_app_window(app: AppHandle, connection: Option<String>) -> Result<(), String> {
    open(&app, connection.as_deref()).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn set_window_connection(
    window: WebviewWindow,
    state: State<'_, WindowConnections>,
    id: Option<String>,
) {
    state.set(window.label(), id.clone());
    state.publish(id);
}

#[tauri::command]
pub fn claim_window_connection(
    window: WebviewWindow,
    state: State<'_, WindowConnections>,
    id: String,
) {
    state.claim(window.label(), id);
}

#[tauri::command]
pub fn connection_in_other_window(
    window: WebviewWindow,
    state: State<'_, WindowConnections>,
    id: String,
) -> bool {
    state.used_elsewhere(&id, window.label())
}

#[tauri::command]
pub fn set_dock_recents(app: AppHandle, recents: Vec<DockEntry>) {
    #[cfg(target_os = "macos")]
    let _ = app.run_on_main_thread(move || {
        dock::rebuild(&recents);
        crate::app_menu::set_recents(&dock::recent_items(&recents));
    });
    #[cfg(windows)]
    let _ = app.run_on_main_thread(move || jump_list::rebuild(&recents));
    #[cfg(not(any(target_os = "macos", windows)))]
    let _ = (app, recents);
}

pub fn request_quit<R: Runtime>(app: &AppHandle<R>) -> bool {
    let windows = app.webview_windows();
    if windows.contains_key(MAIN_LABEL) {
        crate::startup::quit_requested();
    }
    for window in windows.values() {
        if let Err(error) = window.close() {
            log::error!("closing {} for quit failed: {error}", window.label());
        }
    }
    windows.is_empty()
}

#[cfg(target_os = "macos")]
pub use dock::answer_quit;

pub fn install_quick_menu<R: Runtime>(app: &AppHandle<R>) {
    #[cfg(target_os = "macos")]
    {
        let app = app.clone();
        dock::install(Box::new(move || {
            let app = app.clone();
            let quit = request_quit(&app);
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(QUIT_LIMIT).await;
                app.run_on_main_thread(dock::give_up)
            });
            quit
        }));
        dock::rebuild(&[]);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[cfg(target_os = "macos")]
mod dock {
    use std::cell::{Cell, RefCell};
    use std::ffi::c_void;
    use std::sync::OnceLock;
    use std::time::Instant;

    use muda::{ContextMenu, Menu, MenuItem, PredefinedMenuItem};
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{class, msg_send, sel};

    use super::{DockEntry, DOCK_CONNECTION_PREFIX, QUICK_ACTIONS, QUIT_LIMIT, RECENTS_TITLE};

    thread_local! {
        static MENU: RefCell<Option<Menu>> = const { RefCell::new(None) };
        pub(super) static WAITING: Cell<Option<Instant>> = const { Cell::new(None) };
    }

    type QuitRequest = Box<dyn Fn() -> bool + Send + Sync>;

    static QUIT: OnceLock<QuitRequest> = OnceLock::new();

    const TERMINATE_CANCEL: usize = 0;
    const TERMINATE_NOW: usize = 1;
    const TERMINATE_LATER: usize = 2;

    fn session_ends() -> bool {
        // SAFETY: AppKit asks on the main thread; the event and its descriptor are live or null
        unsafe {
            let manager: *mut AnyObject =
                msg_send![class!(NSAppleEventManager), sharedAppleEventManager];
            let event: *mut AnyObject = msg_send![manager, currentAppleEvent];
            event.as_ref().is_some_and(|event| {
                let reason: *mut AnyObject = msg_send![
                    event,
                    attributeDescriptorForKeyword: u32::from_be_bytes(*b"why?")
                ];
                !reason.is_null()
            })
        }
    }

    pub fn answer_quit(quit: bool) {
        if WAITING.take().is_some() {
            // SAFETY: runs on the main thread and answers the one open applicationShouldTerminate:
            unsafe {
                let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
                let _: () = msg_send![app, replyToApplicationShouldTerminate: quit];
            }
        }
    }

    pub fn give_up() {
        if WAITING
            .get()
            .is_some_and(|asked| asked.elapsed() >= QUIT_LIMIT)
        {
            answer_quit(false);
        }
    }

    extern "C-unwind" fn should_terminate(
        _this: &AnyObject,
        _cmd: Sel,
        _sender: &AnyObject,
    ) -> usize {
        let asked = Instant::now();
        if QUIT.get().is_none_or(|request| request()) {
            TERMINATE_NOW
        } else if session_ends() {
            WAITING.set(Some(asked));
            TERMINATE_LATER
        } else {
            TERMINATE_CANCEL
        }
    }

    extern "C-unwind" fn dock_menu(
        _this: &AnyObject,
        _cmd: Sel,
        _sender: &AnyObject,
    ) -> *mut c_void {
        MENU.with_borrow(|menu| {
            menu.as_ref()
                .map_or(std::ptr::null_mut(), |menu| menu.ns_menu())
        })
    }

    pub fn install(quit: QuitRequest) {
        let _ = QUIT.set(quit);
        // SAFETY: runs once on the main thread at setup; the added methods match the type encodings passed to class_addMethod
        unsafe {
            let app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let delegate: *mut AnyObject = msg_send![app, delegate];
            let Some(delegate) = delegate.as_ref() else {
                log::warn!("dock menu unavailable: no application delegate");
                return;
            };
            let class = delegate.class() as *const AnyClass as *mut AnyClass;
            let imp: Imp = std::mem::transmute(
                dock_menu as extern "C-unwind" fn(&AnyObject, Sel, &AnyObject) -> *mut c_void,
            );
            objc2::ffi::class_addMethod(class, sel!(applicationDockMenu:), imp, c"@@:@".as_ptr());
            let imp: Imp = std::mem::transmute(
                should_terminate as extern "C-unwind" fn(&AnyObject, Sel, &AnyObject) -> usize,
            );
            objc2::ffi::class_addMethod(
                class,
                sel!(applicationShouldTerminate:),
                imp,
                c"Q@:@".as_ptr(),
            );
            let _: () = msg_send![app, setDelegate: delegate];
        }
    }

    pub fn recent_items(recents: &[DockEntry]) -> Vec<MenuItem> {
        let title = (!recents.is_empty()).then(|| MenuItem::new(RECENTS_TITLE, false, None));
        let entries = recents.iter().map(|entry| {
            let id = format!("{DOCK_CONNECTION_PREFIX}{}", entry.id);
            MenuItem::with_id(id, entry.name.replace('&', "&&"), true, None)
        });
        title.into_iter().chain(entries).collect()
    }

    pub fn rebuild(recents: &[DockEntry]) {
        let menu = Menu::new();
        for (id, label) in QUICK_ACTIONS {
            let _ = menu.append(&MenuItem::with_id(id, label, true, None));
        }
        if !recents.is_empty() {
            let _ = menu.append(&PredefinedMenuItem::separator());
            for item in recent_items(recents) {
                let _ = menu.append(&item);
            }
        }
        MENU.set(Some(menu));
    }
}

#[cfg(windows)]
mod jump_list {
    use std::mem::ManuallyDrop;

    use windows::core::{Interface, Result, HSTRING};
    use windows::Win32::Storage::EnhancedStorage::PKEY_Title;
    use windows::Win32::System::Com::StructuredStorage::{
        PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows::Win32::System::Variant::VT_LPWSTR;
    use windows::Win32::UI::Shell::Common::{IObjectArray, IObjectCollection};
    use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
    use windows::Win32::UI::Shell::{
        DestinationList, EnumerableObjectCollection, ICustomDestinationList, IShellLinkW,
        SHStrDupW, ShellLink,
    };

    use super::{DockEntry, DOCK_CONNECTION_PREFIX, MENU_ARG, QUICK_ACTIONS, RECENTS_TITLE};

    fn title(text: &str) -> Result<PROPVARIANT> {
        // SAFETY: SHStrDupW only reads the HSTRING and returns a CoTaskMem copy that the PROPVARIANT owns
        let value = unsafe { SHStrDupW(&HSTRING::from(text))? };
        Ok(PROPVARIANT {
            Anonymous: PROPVARIANT_0 {
                Anonymous: ManuallyDrop::new(PROPVARIANT_0_0 {
                    vt: VT_LPWSTR,
                    wReserved1: 0,
                    wReserved2: 0,
                    wReserved3: 0,
                    Anonymous: PROPVARIANT_0_0_0 { pwszVal: value },
                }),
            },
        })
    }

    fn link(exe: &HSTRING, id: &str, label: &str) -> Result<IShellLinkW> {
        // SAFETY: runs on the main thread where COM is initialized; all arguments are live HSTRINGs and interfaces
        unsafe {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            link.SetPath(exe)?;
            link.SetArguments(&HSTRING::from(format!("{MENU_ARG}{id}")))?;
            link.SetIconLocation(exe, 0)?;
            link.SetDescription(&HSTRING::from(label))?;
            let store: IPropertyStore = link.cast()?;
            store.SetValue(&PKEY_Title, &title(label)?)?;
            store.Commit()?;
            Ok(link)
        }
    }

    fn removed_arguments(removed: &IObjectArray) -> Vec<String> {
        // SAFETY: removed is a live IObjectArray returned by BeginList
        let count = unsafe { removed.GetCount() }.unwrap_or(0);
        (0..count)
            // SAFETY: index stays below GetCount of the same live IObjectArray
            .filter_map(|index| unsafe { removed.GetAt::<IShellLinkW>(index) }.ok())
            .filter_map(|link| {
                let mut buffer = [0u16; 1024];
                // SAFETY: GetArguments writes at most buffer.len() wide chars into the writable buffer
                unsafe { link.GetArguments(&mut buffer) }.ok()?;
                let len = buffer.iter().position(|c| *c == 0).unwrap_or(buffer.len());
                Some(String::from_utf16_lossy(&buffer[..len]))
            })
            .collect()
    }

    fn update(recents: &[DockEntry]) -> Result<()> {
        let Ok(exe) = std::env::current_exe() else {
            return Ok(());
        };
        let exe = HSTRING::from(exe.as_path());
        // SAFETY: runs on the main thread where COM is initialized; every interface used here stays alive in this scope
        unsafe {
            let list: ICustomDestinationList =
                CoCreateInstance(&DestinationList, None, CLSCTX_INPROC_SERVER)?;
            let mut slots = 0u32;
            let removed = removed_arguments(&list.BeginList::<IObjectArray>(&mut slots)?);
            let tasks: IObjectCollection =
                CoCreateInstance(&EnumerableObjectCollection, None, CLSCTX_INPROC_SERVER)?;
            for (id, label) in QUICK_ACTIONS {
                tasks.AddObject(&link(&exe, id, label)?)?;
            }
            list.AddUserTasks(&tasks.cast::<IObjectArray>()?)?;
            let connections: IObjectCollection =
                CoCreateInstance(&EnumerableObjectCollection, None, CLSCTX_INPROC_SERVER)?;
            let mut added = 0;
            for entry in recents {
                let id = format!("{DOCK_CONNECTION_PREFIX}{}", entry.id);
                if removed.contains(&format!("{MENU_ARG}{id}")) {
                    continue;
                }
                connections.AddObject(&link(&exe, &id, &entry.name)?)?;
                added += 1;
            }
            if added > 0 {
                list.AppendCategory(
                    &HSTRING::from(RECENTS_TITLE),
                    &connections.cast::<IObjectArray>()?,
                )?;
            }
            list.CommitList()
        }
    }

    pub fn rebuild(recents: &[DockEntry]) {
        if let Err(error) = update(recents) {
            log::warn!("jump list update failed: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn main_window_is_recreated_only_while_other_windows_are_open() {
        assert!(recreate_main(false, 1));
        assert!(recreate_main(false, 3));
        assert!(!recreate_main(true, 2));
        assert!(!recreate_main(false, 0));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn an_earlier_quit_request_does_not_answer_a_later_one() {
        let asked = std::time::Instant::now();
        dock::WAITING.set(Some(asked));
        dock::give_up();
        assert_eq!(dock::WAITING.take(), Some(asked));
    }

    #[test]
    fn window_connections_track_other_windows() {
        let state = WindowConnections::default();
        state.set("main", Some("a".into()));
        state.set("win-1", Some("b".into()));
        assert_eq!(state.window_with("a", None).as_deref(), Some("main"));
        assert_eq!(state.window_with("a", Some("main")), None);
        assert_eq!(
            state.window_with("b", Some("main")).as_deref(),
            Some("win-1")
        );
        state.set("win-1", None);
        assert_eq!(state.window_with("b", None), None);
    }

    #[test]
    fn closing_the_last_window_of_a_connection_releases_it() {
        let state = WindowConnections::default();
        state.set("main", Some("a".into()));
        state.set("win-1", Some("a".into()));
        state.set("win-2", Some("b".into()));
        assert!(state.used_elsewhere("a", "main"));
        assert!(state.release("win-1").is_empty());
        assert!(!state.used_elsewhere("a", "main"));
        assert_eq!(state.release("main"), ["a"]);
        assert!(state.release("main").is_empty());
        assert_eq!(state.release("win-2"), ["b"]);
    }

    #[test]
    fn a_window_keeps_its_connection_while_it_claims_the_next() {
        let state = WindowConnections::default();
        state.set("main", Some("a".into()));
        state.claim("main", "b".into());
        state.claim("main", "b".into());
        assert!(state.used_elsewhere("a", "win-1"));
        assert!(state.used_elsewhere("b", "win-1"));
        state.set("main", Some("b".into()));
        assert!(!state.used_elsewhere("a", "win-1"));
        state.claim("main", "c".into());
        assert_eq!(state.release("main"), ["b", "c"]);
    }

    #[test]
    fn tab_windows_are_found_per_connection_and_never_focused_as_connection_windows() {
        let tabs = TabWindows::default();
        let open = vec!["main".to_string(), "tab-1".to_string()];
        assert_eq!(
            tabs.reserve(Some("a".into()), "query:1".into(), &open),
            Ok("tab-2".to_string())
        );
        assert_eq!(
            tabs.reserve(Some("a".into()), "query:1".into(), &open),
            Err("tab-2".to_string())
        );
        assert_eq!(
            tabs.reserve(Some("b".into()), "query:1".into(), &open),
            Ok("tab-3".to_string())
        );
        assert!(tabs.remove("tab-3"));
        assert_eq!(
            tabs.label_of(Some("a"), "query:1").as_deref(),
            Some("tab-2")
        );
        assert_eq!(tabs.label_of(None, "query:1"), None);
        assert!(tabs.remove("tab-2"));
        assert!(!tabs.remove("tab-2"));
        assert!(tabs.list().is_empty());

        let state = WindowConnections::default();
        state.set("tab-1", Some("a".into()));
        assert_eq!(state.shown_in("a"), None);
        assert!(state.used_elsewhere("a", "main"));
        state.set("main", Some("a".into()));
        assert_eq!(state.shown_in("a").as_deref(), Some("main"));
    }

    #[test]
    fn tab_windows_only_load_app_paths() {
        assert!(app_path("/query/1?popout=query%3A1&connection=a"));
        assert!(!app_path("//example.com/x"));
        assert!(!app_path("https://example.com"));
        assert!(!app_path("/\\example.com"));
        assert!(!app_path("/\t/example.com"));
    }

    #[test]
    fn launch_arguments_map_to_quick_actions() {
        let args: Vec<String> = [
            "l8db",
            "--new-window",
            "--menu=dock.connection:abc",
            "--menu=dock.switch:abc",
            "--menu=dock.tab.newQuery",
            "--menu=query.run",
            "/tmp/a.db",
        ]
        .iter()
        .map(|arg| arg.to_string())
        .collect();
        assert_eq!(
            launch_actions(&args, true),
            vec![
                "dock.new-window",
                "dock.connection:abc",
                "dock.switch:abc",
                "dock.tab.newQuery"
            ]
        );
        assert_eq!(
            launch_actions(&args, false),
            vec!["dock.connection:abc", "dock.switch:abc"]
        );
    }

    #[test]
    fn connection_windows_use_safe_labels_and_encoded_urls() {
        assert_eq!(connection_label("a1-b_2"), "conn-a1-b_2");
        assert_eq!(connection_label("a b/c?d"), "conn-a-b-c-d");
        assert_eq!(connection_url("a1-b_2"), "/?connection=a1-b_2");
        assert_eq!(connection_url("a b&c"), "/?connection=a+b%26c");
    }
}
