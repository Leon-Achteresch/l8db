use std::collections::HashMap;

use super::*;

const MAX_LAYOUT_ROWS: usize = 60;

struct Entry {
    index: usize,
    w: Option<i64>,
}

fn int(value: Option<&Value>, at: &str) -> Result<Option<i64>, String> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_i64()
            .map(Some)
            .ok_or_else(|| format!("{at}: Ganzzahl")),
    }
}

fn entry(dashboard: &Value, value: &Value, at: &str) -> Result<Entry, String> {
    let (target, w) = match value {
        Value::String(target) => (target.as_str(), None),
        Value::Object(map) => (
            map.get("chart")
                .and_then(Value::as_str)
                .ok_or_else(|| format!("{at}: chart (Titel oder Id) fehlt"))?,
            int(map.get("w"), &format!("{at}.w"))?,
        ),
        _ => return Err(format!("{at}: Titel, Id oder {{chart, w}}")),
    };
    Ok(Entry {
        index: find_widget(dashboard, target).map_err(|error| format!("{at}: {error}"))?,
        w,
    })
}

fn sizes(widget: &Value) -> ((i64, i64), (i64, i64)) {
    match block_kind(widget) {
        Some(block) => block_sizes(block),
        None => widget["chart"]
            .as_str()
            .and_then(|name| kind(name).ok())
            .map_or(((6, 7), (3, 5)), |kind| (kind.size, min_size(kind))),
    }
}

fn table_rule(line: &str) -> bool {
    let line = line.trim();
    line.starts_with('|') && line.chars().all(|c| matches!(c, '|' | '-' | ':' | ' '))
}

pub(super) fn content_height(widget: &Value) -> i64 {
    let ((_, default_h), (_, min_h)) = sizes(widget);
    let height = if block_kind(widget).is_some() {
        widget["h"].as_i64().unwrap_or(default_h)
    } else if widget["chart"].as_str() == Some("card") {
        let template = widget["options"]["template"].as_str().unwrap_or("");
        let lines = template
            .lines()
            .filter(|line| !line.trim().is_empty() && !table_rule(line))
            .count() as i64;
        let headings = template
            .lines()
            .filter(|line| line.trim_start().starts_with('#'))
            .count() as i64;
        1 + (lines * 3 + 3) / 4 + headings / 2
    } else {
        default_h
    };
    height.clamp(min_h, MAX_H)
}

fn widths(entries: &[Entry], widgets: &[Value], at: &str) -> Result<Vec<i64>, String> {
    let info: Vec<((i64, i64), (i64, i64))> =
        entries.iter().map(|e| sizes(&widgets[e.index])).collect();
    let mut out = vec![0; entries.len()];
    let mut fixed = 0;
    for (i, e) in entries.iter().enumerate() {
        if let Some(w) = e.w {
            let min_w = info[i].1 .0;
            if !(min_w..=GRID_COLS).contains(&w) {
                return Err(format!(
                    "{at}: w für '{}' muss {min_w} bis {GRID_COLS} sein.",
                    widget_title_plain(&widgets[e.index])
                ));
            }
            out[i] = w;
            fixed += w;
        }
    }
    let open: Vec<usize> = (0..entries.len())
        .filter(|i| entries[*i].w.is_none())
        .collect();
    let need: i64 = open.iter().map(|i| info[*i].1 .0).sum();
    if fixed + need > GRID_COLS {
        return Err(format!(
            "{at}: zu breit – Mindestbreiten plus feste w ergeben {} von {GRID_COLS} Spalten. Charts auf zwei Zeilen verteilen.",
            fixed + need
        ));
    }
    if open.is_empty() {
        return Ok(out);
    }
    let rest = GRID_COLS - fixed;
    let weight: i64 = open.iter().map(|i| info[*i].0 .0).sum::<i64>().max(1);
    for i in &open {
        out[*i] = (rest * info[*i].0 .0 / weight).max(info[*i].1 .0);
    }
    let mut sum: i64 = open.iter().map(|i| out[*i]).sum();
    while sum > rest {
        let Some(&i) = open
            .iter()
            .filter(|i| out[**i] > info[**i].1 .0)
            .max_by_key(|i| out[**i])
        else {
            break;
        };
        out[i] -= 1;
        sum -= 1;
    }
    let mut turn = 0;
    while sum < rest {
        let i = open[turn % open.len()];
        out[i] += 1;
        sum += 1;
        turn += 1;
    }
    Ok(out)
}

fn widget_title_plain(widget: &Value) -> String {
    widget["title"]
        .as_str()
        .filter(|title| !title.is_empty())
        .or_else(|| widget["id"].as_str())
        .unwrap_or("")
        .to_string()
}

pub(super) fn arrange_layout(
    dashboard: &Value,
    layout: &Value,
) -> Result<(Vec<Value>, Vec<String>), String> {
    let rows = layout
        .as_array()
        .filter(|rows| (1..=MAX_LAYOUT_ROWS).contains(&rows.len()))
        .ok_or(format!(
            "layout: Liste mit 1 bis {MAX_LAYOUT_ROWS} Zeilen, je [\"Titel\", {{\"chart\": \"Titel\", \"w\": 8}}] oder {{\"charts\": [...], \"h\": 6}}."
        ))?;
    let widgets = dashboard["widgets"].as_array().cloned().unwrap_or_default();
    let pages = pages_of(dashboard);
    let mut used = vec![false; widgets.len()];
    let mut cursor: HashMap<Option<String>, i64> = HashMap::new();
    let mut placed: HashMap<usize, Value> = HashMap::new();
    let mut notes = Vec::new();
    for (n, row) in rows.iter().enumerate() {
        let at = format!("layout[{n}]");
        let (items, height) = match row {
            Value::Array(items) => (items.clone(), None),
            Value::Object(map) if map.contains_key("charts") => (
                map["charts"]
                    .as_array()
                    .cloned()
                    .ok_or_else(|| format!("{at}.charts: Liste"))?,
                int(map.get("h"), &format!("{at}.h"))?,
            ),
            Value::String(_) | Value::Object(_) => (vec![row.clone()], None),
            _ => {
                return Err(format!(
                    "{at}: je Zeile eine Liste von Titeln, z. B. [[\"A\",\"B\"],[\"C\"]]. Die Breite eines Charts ändert action=update_chart mit spec={{\"w\":12}}."
                ))
            }
        };
        if items.is_empty() || items.len() > GRID_COLS as usize {
            return Err(format!("{at}: 1 bis {GRID_COLS} Charts je Zeile."));
        }
        let entries = items
            .iter()
            .enumerate()
            .map(|(i, item)| entry(dashboard, item, &format!("{at}[{i}]")))
            .collect::<Result<Vec<_>, _>>()?;
        for e in &entries {
            if std::mem::replace(&mut used[e.index], true) {
                return Err(format!(
                    "{at}: '{}' steht mehrfach im layout.",
                    widget_title(dashboard, &widgets[e.index])
                ));
            }
        }
        let page = page_of(&widgets[entries[0].index], &pages);
        if entries
            .iter()
            .any(|e| page_of(&widgets[e.index], &pages) != page)
        {
            return Err(format!(
                "{at}: alle Charts einer Zeile müssen auf derselben Seite liegen."
            ));
        }
        let widths = widths(&entries, &widgets, &at)?;
        let min_h = entries
            .iter()
            .map(|e| sizes(&widgets[e.index]).1 .1)
            .max()
            .unwrap_or(1);
        let h = match height {
            Some(h) if (min_h..=MAX_H).contains(&h) => h,
            Some(_) => return Err(format!("{at}.h muss {min_h} bis {MAX_H} sein.")),
            None => entries
                .iter()
                .map(|e| content_height(&widgets[e.index]))
                .max()
                .unwrap_or(min_h),
        };
        let y = cursor.entry(page).or_insert(0);
        let mut x = 0;
        for (e, w) in entries.iter().zip(widths) {
            let mut widget = widgets[e.index].clone();
            widget["x"] = json!(x);
            widget["y"] = json!(*y);
            widget["w"] = json!(w);
            widget["h"] = json!(h);
            x += w;
            placed.insert(e.index, widget);
        }
        if x < GRID_COLS {
            notes.push(format!(
                "Zeile {} belegt {x} von {GRID_COLS} Spalten.",
                n + 1
            ));
        }
        *y += h;
    }
    let rest: Vec<usize> = (0..widgets.len()).filter(|i| !used[*i]).collect();
    if !rest.is_empty() {
        let group: Vec<Value> = rest.iter().map(|i| widgets[*i].clone()).collect();
        for mut widget in arrange_pages(&group, &pages) {
            let Some(&i) = rest.iter().find(|i| widgets[**i]["id"] == widget["id"]) else {
                continue;
            };
            let offset = cursor.get(&page_of(&widget, &pages)).copied().unwrap_or(0);
            widget["y"] = json!(widget["y"].as_i64().unwrap_or(0) + offset);
            placed.insert(i, widget);
        }
        notes.push(format!(
            "{} Charts ohne layout-Eintrag automatisch darunter angeordnet.",
            rest.len()
        ));
    }
    let out = (0..widgets.len())
        .map(|i| placed.remove(&i).unwrap_or_else(|| widgets[i].clone()))
        .collect();
    Ok((out, notes))
}
