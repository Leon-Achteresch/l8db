use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

use muda::accelerator::KeyAccelerator;
use muda::{IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use objc2::rc::Retained;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSApplication, NSMenuItem};
use objc2_foundation::NSString;
use serde::Deserialize;
use tauri::webview::{PageLoadEvent, PageLoadPayload};
use tauri::{AppHandle, Emitter, Manager, Webview, WebviewWindow, WindowEvent};

use crate::windows;
use Row::{Item, Line, Native};

const COMMAND_EVENT: &str = "menu-command";
const NEW_WINDOW: &str = "window.new";
const CLOSE_WINDOW: &str = "window.close";
const HIDE_APP: &str = "app.hide";
const HIDE_KEY: &str = "Cmd+H";
const CONNECTIONS: &str = "Verbindung";
const WINDOWS: &str = "Fenster";
const HELP: &str = "Hilfe";

const WITHOUT_WINDOW: [&str; 11] = [
    NEW_WINDOW,
    "tab.newQuery",
    "query.openFile",
    "go.connections",
    "settings.open",
    "menu.about",
    "menu.updates",
    "menu.docs",
    "menu.releaseNotes",
    "menu.discover",
    "issue.report",
];

enum Row {
    Item(&'static str, &'static str),
    Line,
    Native(fn() -> PredefinedMenuItem),
}

const MENUS: [(&str, &[Row]); 9] = [
    (
        "l8db",
        &[
            Item("menu.about", "Über l8db"),
            Line,
            Item("settings.open", "Einstellungen …"),
            Item("menu.updates", "Nach Updates suchen …"),
            Line,
            Native(|| PredefinedMenuItem::services(Some("Dienste"))),
            Line,
            Item(HIDE_APP, "l8db ausblenden"),
            Native(|| PredefinedMenuItem::hide_others(Some("Andere ausblenden"))),
            Native(|| PredefinedMenuItem::show_all(Some("Alle einblenden"))),
            Line,
            Native(|| PredefinedMenuItem::quit(Some("l8db beenden"))),
        ],
    ),
    (
        "Ablage",
        &[
            Item(NEW_WINDOW, "Neues Fenster"),
            Item("tab.newQuery", "Neue Abfrage"),
            Item("query.openFile", "SQL-Datei öffnen …"),
            Item("tab.openLink", "Link aus Zwischenablage öffnen"),
            Line,
            Item("tab.reopen", "Geschlossenen Tab wieder öffnen"),
            Line,
            Item("query.save", "Abfrage speichern"),
            Item("query.saveAs", "Abfrage speichern unter"),
            Item("grid.export", "Ergebnisse exportieren"),
            Line,
            Item("tab.close", "Aktiven Tab schließen"),
            Item(CLOSE_WINDOW, "Fenster schließen"),
        ],
    ),
    (
        "Bearbeiten",
        &[
            Native(|| PredefinedMenuItem::undo(Some("Widerrufen"))),
            Native(|| PredefinedMenuItem::redo(Some("Wiederholen"))),
            Line,
            Native(|| PredefinedMenuItem::cut(Some("Ausschneiden"))),
            Native(|| PredefinedMenuItem::copy(Some("Kopieren"))),
            Native(|| PredefinedMenuItem::paste(Some("Einsetzen"))),
            Native(|| PredefinedMenuItem::select_all(Some("Alles auswählen"))),
            Line,
            Item("app.focusSearch", "Suche fokussieren"),
        ],
    ),
    (
        "Darstellung",
        &[
            Item("view.zoomIn", "Vergrößern"),
            Item("view.zoomOut", "Verkleinern"),
            Item("view.zoomReset", "Originalgröße"),
            Line,
            Item("sidebar.toggle", "Seitenleiste ein-/ausblenden"),
            Item("view.split", "Ansicht teilen"),
            Item("ai.toggle", "KI-Assistent öffnen oder schließen"),
            Line,
            Native(|| PredefinedMenuItem::fullscreen(Some("Vollbildmodus"))),
        ],
    ),
    (
        "Gehe zu",
        &[
            Item("go.back", "Zurück navigieren"),
            Item("go.forward", "Vorwärts navigieren"),
            Item("go.home", "Zur Startseite"),
            Line,
            Item("open:/dashboard", "Dashboard"),
            Item("open:/query", "SQL-Arbeitsplatz"),
            Item("open:/notebook", "SQL-Notebooks"),
            Item("open:/query-builder", "Query Builder"),
            Item("open:/er-diagram", "ER-Diagramm"),
            Line,
            Item("open:/invalid-objects", "Ungültige Objekte"),
            Item("open:/monitor", "Monitor"),
            Item("open:/health", "Health"),
            Item("open:/saved-plan", "Gespeicherte Pläne"),
            Line,
            Item("open:/compare", "Vergleich"),
            Item("open:/schema-compare", "Schema-Vergleich"),
            Item("open:/automation", "Automatisierung"),
            Item("go.mcp", "Zu MCP"),
            Line,
            Item("tab.next", "Nächster Tab"),
            Item("tab.prev", "Vorheriger Tab"),
            Line,
            Item("focus.nextRegion", "Zum nächsten Bereich"),
            Item("focus.prevRegion", "Zum vorherigen Bereich"),
            Item("focus.sidebar", "Seitenleiste fokussieren"),
            Item("focus.content", "Inhalt fokussieren"),
        ],
    ),
    (
        CONNECTIONS,
        &[
            Item("go.connections", "Zu Verbindungen"),
            Item("objects.search", "Spalten und Quelltext durchsuchen"),
            Item("app.refresh", "Aktuelle Ansicht neu laden"),
        ],
    ),
    (
        "Abfrage",
        &[
            Item("query.run", "Abfrage ausführen"),
            Item("query.runSelection", "Markierung ausführen"),
            Item("query.runStatement", "Anweisung unter dem Cursor ausführen"),
            Item("query.runScript", "Alles als Skript ausführen"),
            Item("query.cancel", "Laufende Abfrage abbrechen"),
            Line,
            Item("query.check", "Abfrage prüfen (kompilieren)"),
            Item("query.preview", "DML-Vorschau anzeigen"),
            Item("query.explain", "Ausführungsplan anzeigen"),
            Line,
            Item("query.format", "SQL formatieren"),
            Item("query.comment", "Zeile kommentieren"),
            Item("query.complete", "Vorschläge anzeigen"),
            Item("query.describe", "Objekt beschreiben"),
            Item("query.packageMembers", "Package-Funktionen suchen"),
            Line,
            Item("query.bookmark", "Lesezeichen umschalten"),
            Item("query.nextBookmark", "Nächstes Lesezeichen"),
            Item("query.prevBookmark", "Vorheriges Lesezeichen"),
            Line,
            Item("query.history", "Abfrageverlauf öffnen"),
        ],
    ),
    (
        WINDOWS,
        &[
            Native(|| PredefinedMenuItem::minimize(Some("Im Dock ablegen"))),
            Native(|| PredefinedMenuItem::maximize(Some("Zoomen"))),
            Line,
            Native(|| PredefinedMenuItem::bring_all_to_front(Some("Alle nach vorne bringen"))),
        ],
    ),
    (
        HELP,
        &[
            Item("menu.docs", "l8db-Dokumentation"),
            Item("shortcuts.open", "Tastenkürzel"),
            Item("menu.releaseNotes", "Neuigkeiten"),
            Item("menu.discover", "Entdecken"),
            Item("help.whatsThis", "Was ist das?"),
            Item("help.cheatsheet", "Spickzettel"),
            Line,
            Item("issue.report", "Fehler melden …"),
        ],
    ),
];

#[derive(Debug, Default, Deserialize)]
pub struct WindowState {
    enabled: HashSet<String>,
    keys: HashMap<String, String>,
}

struct Command {
    menu: &'static str,
    label: &'static str,
    item: MenuItem,
    enabled: bool,
    key: Option<String>,
}

impl Command {
    fn set_enabled(&mut self, enabled: bool) {
        if self.enabled != enabled {
            self.item.set_enabled(enabled);
            self.enabled = enabled;
        }
    }

    fn set_key(&mut self, key: Option<String>) {
        if self.key == key {
            return;
        }
        let native = native_item(self.menu, self.label);
        if let Some(native) = &native {
            let typed_with_shift = key.as_deref().is_some_and(|key| key.ends_with('/'));
            native.setAllowsAutomaticKeyEquivalentLocalization(!typed_with_shift);
        }
        match (parse_key(key.as_deref()), native) {
            (Some(key), _) => {
                if let Err(error) = self.item.set_key_accelerator(Some(key)) {
                    log::warn!("menu shortcut for {} failed: {error}", self.label);
                }
            }
            (None, Some(native)) => native.setKeyEquivalent(&NSString::new()),
            (None, None) => {}
        }
        self.key = key;
    }
}

struct Bar {
    _menu: Menu,
    commands: HashMap<&'static str, Command>,
    connections: Submenu,
    windows: HashMap<String, WindowState>,
    waiting: Option<(String, String)>,
}

thread_local! {
    static BAR: RefCell<Option<Bar>> = const { RefCell::new(None) };
}

enum Front {
    Window(WebviewWindow),
    Blocked,
    Nothing,
}

impl Front {
    fn find(app: &AppHandle) -> Self {
        if let Some(window) = windows::focused_window(app) {
            return Self::Window(window);
        }
        let on_screen = |window: &WebviewWindow| {
            window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false)
        };
        if app.webview_windows().values().any(on_screen) {
            Self::Blocked
        } else {
            Self::Nothing
        }
    }
}

fn parse_key(key: Option<&str>) -> Option<KeyAccelerator> {
    key.and_then(|key| key.parse().ok())
}

fn native_item(menu: &str, label: &str) -> Option<Retained<NSMenuItem>> {
    let main = MainThreadMarker::new()?;
    NSApplication::sharedApplication(main)
        .mainMenu()?
        .itemWithTitle(&NSString::from_str(menu))?
        .submenu()?
        .itemWithTitle(&NSString::from_str(label))
}

fn build() -> muda::Result<Bar> {
    let menu = Menu::new();
    let mut commands = HashMap::new();
    let mut submenus = HashMap::new();
    for (title, rows) in MENUS {
        let submenu = Submenu::new(title, true);
        for row in rows {
            match row {
                Item(id, label) => {
                    let enabled = *id == HIDE_APP;
                    let item = MenuItem::with_id(*id, label, enabled, None);
                    submenu.append(&item)?;
                    commands.insert(
                        *id,
                        Command {
                            menu: title,
                            label,
                            item,
                            enabled,
                            key: None,
                        },
                    );
                }
                Line => submenu.append(&PredefinedMenuItem::separator())?,
                Native(create) => submenu.append(&create())?,
            }
        }
        menu.append(&submenu)?;
        submenus.insert(title, submenu);
    }
    menu.init_for_nsapp();
    if let Some(submenu) = submenus.get(WINDOWS) {
        submenu.set_as_windows_menu_for_nsapp();
    }
    if let Some(submenu) = submenus.get(HELP) {
        submenu.set_as_help_menu_for_nsapp();
    }
    Ok(Bar {
        _menu: menu,
        commands,
        connections: submenus
            .remove(CONNECTIONS)
            .unwrap_or_else(|| Submenu::new(CONNECTIONS, true)),
        windows: HashMap::new(),
        waiting: None,
    })
}

pub fn install(app: &AppHandle) {
    match build() {
        Ok(bar) => {
            BAR.set(Some(bar));
            refresh(app);
        }
        Err(error) => log::error!("menu bar failed: {error}"),
    }
}

fn refresh(app: &AppHandle) {
    let front = Front::find(app);
    BAR.with_borrow_mut(|bar| {
        let Some(bar) = bar else { return };
        let Bar {
            commands, windows, ..
        } = bar;
        let state = match &front {
            Front::Window(window) => windows.get(window.label()),
            _ => None,
        };
        for (id, command) in commands {
            command.set_enabled(match &front {
                _ if *id == HIDE_APP => true,
                Front::Window(_) if *id == CLOSE_WINDOW => true,
                Front::Window(_) => state.is_some_and(|state| state.enabled.contains(*id)),
                Front::Blocked => false,
                Front::Nothing => WITHOUT_WINDOW.contains(id),
            });
            if let Some(state) = state {
                command.set_key(state.keys.get(*id).cloned());
            } else if *id == HIDE_APP {
                command.set_key(Some(HIDE_KEY.to_string()));
            }
        }
    });
}

fn send(app: &AppHandle, window: &WebviewWindow, id: &str) {
    let ready = BAR.with_borrow_mut(|bar| {
        let Some(bar) = bar else { return false };
        let ready = bar.windows.contains_key(window.label());
        bar.waiting = (!ready).then(|| (window.label().to_string(), id.to_string()));
        ready
    });
    if ready {
        if let Err(error) = app.emit_to(window.label(), COMMAND_EVENT, id) {
            log::error!("menu command {id} failed: {error}");
        }
    }
}

pub fn run(app: &AppHandle, id: &str) -> bool {
    let known = BAR.with_borrow(|bar| {
        bar.as_ref()
            .is_some_and(|bar| bar.commands.contains_key(id))
    });
    if !known {
        return false;
    }
    let done = match (id, Front::find(app)) {
        (HIDE_APP, _) => app.hide(),
        (_, Front::Blocked) => Ok(()),
        (NEW_WINDOW, _) => windows::open(app, None),
        (CLOSE_WINDOW, Front::Window(window)) => window.close(),
        (_, Front::Window(window)) => {
            send(app, &window, id);
            Ok(())
        }
        (_, Front::Nothing) => {
            if let Some(window) = windows::target_window(app) {
                windows::focus(&window);
                send(app, &window, id);
            }
            Ok(())
        }
    };
    if let Err(error) = done {
        log::error!("menu command {id} failed: {error}");
    }
    true
}

pub fn set_recents(items: &[MenuItem]) {
    BAR.with_borrow(|bar| {
        let Some(bar) = bar else { return };
        let fixed = MENUS
            .iter()
            .find(|(title, _)| *title == CONNECTIONS)
            .map_or(0, |(_, rows)| rows.len());
        while bar.connections.remove_at(fixed).is_some() {}
        if items.is_empty() {
            return;
        }
        let line = PredefinedMenuItem::separator();
        let rows = std::iter::once(&line as &dyn IsMenuItem)
            .chain(items.iter().map(|item| item as &dyn IsMenuItem));
        for row in rows {
            if let Err(error) = bar.connections.append(row) {
                log::warn!("recent connection is missing in the menu bar: {error}");
            }
        }
    });
}

fn forget(app: &AppHandle, label: &str) {
    BAR.with_borrow_mut(|bar| {
        if let Some(bar) = bar {
            bar.windows.remove(label);
        }
    });
    refresh(app);
}

pub fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    match event {
        WindowEvent::Focused(_) => refresh(window.app_handle()),
        WindowEvent::Destroyed => forget(window.app_handle(), window.label()),
        _ => {}
    }
}

pub fn on_page_load(webview: &Webview, page: &PageLoadPayload<'_>) {
    if page.event() == PageLoadEvent::Started {
        forget(webview.app_handle(), webview.label());
    }
}

#[tauri::command]
pub fn set_menu_state(window: WebviewWindow, state: WindowState) -> Result<(), String> {
    let app = window.app_handle().clone();
    app.clone()
        .run_on_main_thread(move || {
            let waiting = BAR.with_borrow_mut(|bar| {
                let bar = bar.as_mut()?;
                let label = window.label().to_string();
                let waiting = bar.waiting.take_if(|(target, _)| *target == label);
                bar.windows.insert(label, state);
                waiting
            });
            refresh(&app);
            if let Some((_, id)) = waiting {
                send(&app, &window, &id);
            }
        })
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn items() -> Vec<(&'static str, &'static str, &'static str)> {
        MENUS
            .iter()
            .flat_map(|(menu, rows)| {
                rows.iter().filter_map(|row| match row {
                    Item(id, label) => Some((*menu, *id, *label)),
                    _ => None,
                })
            })
            .collect()
    }

    #[test]
    fn every_command_and_label_is_unique() {
        let items = items();
        let ids: HashSet<_> = items.iter().map(|(_, id, _)| id).collect();
        let labels: HashSet<_> = items.iter().map(|(menu, _, label)| (menu, label)).collect();
        assert_eq!(ids.len(), items.len());
        assert_eq!(labels.len(), items.len());
    }

    #[test]
    fn commands_without_a_window_exist_in_the_bar() {
        let items = items();
        for id in WITHOUT_WINDOW {
            assert!(items.iter().any(|(_, item, _)| *item == id), "{id}");
        }
    }

    #[test]
    fn no_command_id_is_taken_for_a_dock_entry() {
        for (_, id, _) in items() {
            assert!(!id.starts_with("dock."), "{id}");
        }
    }

    #[test]
    fn keys_keep_characters_and_named_keys() {
        for key in [
            "Cmd+T",
            "Cmd++",
            "Cmd+/",
            "Alt+Shift+Cmd+Enter",
            "Alt+ArrowLeft",
            "Ctrl+Space",
            "F2",
        ] {
            assert!(parse_key(Some(key)).is_some(), "{key}");
        }
        assert!(parse_key(Some("")).is_none());
        assert!(parse_key(None).is_none());
    }
}
