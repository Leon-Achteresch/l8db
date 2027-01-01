use std::cell::{Cell, RefCell};

use muda::accelerator::KeyAccelerator;
use muda::dpi::LogicalPosition;
use muda::{CheckMenuItem, ContextMenu, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, WebviewWindow};
use tokio::sync::oneshot;

const ID_PREFIX: &str = "context:";
const MAX_LABEL: usize = 72;

thread_local! {
    static OPEN: RefCell<Option<Menu>> = const { RefCell::new(None) };
    static PICKED: Cell<Option<u32>> = const { Cell::new(None) };
}

#[derive(Debug, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Entry {
    Separator,
    Label {
        label: String,
    },
    Item {
        id: u32,
        label: String,
        enabled: bool,
        checked: Option<bool>,
        key: Option<String>,
    },
    Submenu {
        label: String,
        enabled: bool,
        items: Vec<Entry>,
    },
}

#[derive(Debug, Serialize)]
pub struct Closed {
    picked: Option<u32>,
}

fn title(label: &str) -> String {
    let length = label.chars().count();
    let short = if length > MAX_LABEL {
        let half = MAX_LABEL / 2;
        let start: String = label.chars().take(half).collect();
        let end: String = label.chars().skip(length + 1 - half).collect();
        format!("{start}…{end}")
    } else {
        label.to_string()
    };
    short.replace('&', "&&")
}

pub fn parse_key(key: Option<&str>) -> Option<KeyAccelerator> {
    key.and_then(|key| key.parse().ok())
}

fn build(entry: &Entry) -> muda::Result<Box<dyn IsMenuItem>> {
    Ok(match entry {
        Entry::Separator => Box::new(PredefinedMenuItem::separator()),
        Entry::Label { label } => Box::new(PredefinedMenuItem::section_header(&title(label))),
        Entry::Item {
            id,
            label,
            enabled,
            checked,
            key,
        } => {
            let id = format!("{ID_PREFIX}{id}");
            let key = parse_key(key.as_deref());
            match checked {
                Some(checked) => {
                    let item = CheckMenuItem::with_id(id, title(label), *enabled, *checked, None);
                    item.set_key_accelerator(key)?;
                    Box::new(item)
                }
                None => {
                    let item = MenuItem::with_id(id, title(label), *enabled, None);
                    item.set_key_accelerator(key)?;
                    Box::new(item)
                }
            }
        }
        Entry::Submenu {
            label,
            enabled,
            items,
        } => {
            let submenu = Submenu::new(title(label), *enabled);
            for item in items {
                submenu.append(&*build(item)?)?;
            }
            Box::new(submenu)
        }
    })
}

fn append(menu: &Menu, entries: &[Entry]) -> Result<(), String> {
    entries
        .iter()
        .try_for_each(|entry| menu.append(&*build(entry)?))
        .map_err(|error| error.to_string())
}

fn show(window: &WebviewWindow, entries: &[Entry], x: f64, y: f64) -> Result<(), String> {
    let view = window.ns_view().map_err(|error| error.to_string())?;
    let menu = Menu::new();
    append(&menu, entries)?;
    PICKED.set(None);
    OPEN.set(Some(menu.clone()));
    // SAFETY: runs on the main thread and view is the content view of the live window held by this call
    unsafe { menu.show_context_menu_for_nsview(view, Some(LogicalPosition::new(x, y).into())) };
    Ok(())
}

async fn on_main_thread<T: Send + 'static>(
    window: &WebviewWindow,
    run: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let (sender, receiver) = oneshot::channel();
    window
        .run_on_main_thread(move || {
            if sender.send(run()).is_err() {
                log::warn!("context menu result came too late");
            }
        })
        .map_err(|error| error.to_string())?;
    receiver.await.map_err(|error| error.to_string())
}

pub fn pick(id: &str) -> bool {
    let Some(id) = id.strip_prefix(ID_PREFIX) else {
        return false;
    };
    PICKED.set(id.parse().ok());
    true
}

#[tauri::command]
pub async fn popup_context_menu(
    window: WebviewWindow,
    entries: Vec<Entry>,
    x: f64,
    y: f64,
) -> Result<Closed, String> {
    let target = window.clone();
    on_main_thread(&window, move || show(&target, &entries, x, y)).await??;
    let picked = on_main_thread(&window, || {
        OPEN.take();
        PICKED.take()
    })
    .await?;
    Ok(Closed { picked })
}

#[tauri::command]
pub fn extend_context_menu(app: AppHandle, entries: Vec<Entry>) -> Result<(), String> {
    app.run_on_main_thread(move || {
        OPEN.with_borrow(|menu| {
            if let Some(Err(error)) = menu.as_ref().map(|menu| append(menu, &entries)) {
                log::warn!("context menu could not be extended: {error}");
            }
        });
    })
    .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles_escape_ampersands_and_shorten_in_the_middle() {
        assert_eq!(title("Auftrag & Position"), "Auftrag && Position");
        assert_eq!(title("ORDERS"), "ORDERS");
        let long = title(&format!("{}{}", "ä".repeat(60), "z".repeat(60)));
        assert_eq!(long.chars().count(), MAX_LABEL);
        assert!(long.starts_with("ää") && long.contains('…') && long.ends_with("zz"));
    }

    #[test]
    fn keys_keep_characters_and_named_keys() {
        for key in [
            "Cmd+C",
            "Cmd++",
            "Cmd+Alt+C",
            "Cmd+Backspace",
            "Alt+ArrowLeft",
            "Ctrl+Space",
            "F2",
        ] {
            assert!(parse_key(Some(key)).is_some(), "{key}");
        }
        assert!(parse_key(Some("Cmd+")).is_some());
        assert!(parse_key(Some("")).is_none());
        assert!(parse_key(None).is_none());
    }

    #[test]
    fn picks_only_take_context_ids() {
        assert!(!pick("query.run"));
        assert!(pick("context:7"));
        assert_eq!(PICKED.take(), Some(7));
    }

    #[test]
    fn entries_arrive_in_the_shape_the_page_sends() {
        let entries: Vec<Entry> = serde_json::from_str(
            r#"[{"kind":"label","label":"Spalte"},{"kind":"separator"},
                {"kind":"item","id":0,"label":"Kopieren","enabled":true,"key":"Cmd+C"},
                {"kind":"submenu","label":"Mehr","enabled":true,"items":[
                  {"kind":"item","id":1,"label":"An","enabled":false,"checked":true}]}]"#,
        )
        .unwrap();
        assert!(matches!(
            &entries[3],
            Entry::Submenu { items, .. }
                if matches!(items[0], Entry::Item { id: 1, checked: Some(true), .. })
        ));
    }
}
