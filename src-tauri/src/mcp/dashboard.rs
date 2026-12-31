use serde_json::{json, Map, Value};
use std::collections::hash_map::{DefaultHasher, RandomState};
use std::collections::HashMap;
use std::hash::{BuildHasher, Hash, Hasher};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Instant;

use super::config::{self, McpConfig, McpConnection};
use super::dashboard_builder as builder;
use super::redact::{self, Redactor};
use super::server::{self, Server};
use crate::db::QueryResult;

const GRID_COLS: i64 = 12;
const MAX_H: i64 = 40;
const MAX_Y: i64 = 1000;
const MAX_CHARTS: usize = 60;
const MAX_SQL_CHARS: usize = 20_000;
const MAX_SHOWN_QUERY: usize = 1_500;
const MAX_CSS_BYTES: usize = 256 * 1024;
const MAX_NAME_CHARS: usize = 120;
const PERIODS: &[&str] = &["all", "7d", "30d", "90d", "quarter", "year", "12m"];

fn valid_period(period: &str) -> bool {
    if PERIODS.contains(&period) {
        return true;
    }
    let day = |text: &str| {
        (text.len() == 10 && !text.starts_with('0'))
            .then(|| chrono::NaiveDate::parse_from_str(text, "%Y-%m-%d").ok())
            .flatten()
    };
    match period.split_once("..") {
        Some((start, end)) => matches!((day(start), day(end)), (Some(a), Some(b)) if a <= b),
        None => false,
    }
}
const REFRESH_HINT: &str = "refreshSec muss 0 (aus) oder 10 bis 86400 sein";
const SERIES_KINDS: &[&str] = &[
    "column", "line", "area", "radar", "sankey", "heatmap", "pivot",
];
const MAX_PAGES: usize = 30;
const MAX_PAGE_NAME: usize = 60;
const MAX_IMAGE_CHARS: usize = 699_115;
const MAX_BLOCK_TEXT: usize = 20_000;
const MAX_HREF: usize = 2000;
const MAX_TARGET_LABEL: usize = 40;
const STYLE_OPTIONS: &[&str] = &[
    "prefix",
    "colors",
    "thresholds",
    "hideTitle",
    "transparent",
    "background",
];
const MAX_THRESHOLDS: usize = 10;
const MAX_NAMED_COLORS: usize = 50;
const MAX_COLUMN_FORMATS: usize = 40;
const IMAGE_TYPES: &[&str] = &["png", "jpeg", "gif", "webp", "svg+xml"];
const COLOR_FUNCTIONS: &[&str] = &["rgb", "rgba", "hsl", "hsla", "oklch", "oklab"];
const THEME_COLORS: &[&str] = &[
    "primary",
    "background",
    "surface",
    "text",
    "muted",
    "border",
];
const THEME_CHOICES: &[(&str, &[&str])] = &[
    (
        "font",
        &["system", "inter", "serif", "mono", "rounded", "condensed"],
    ),
    ("card", &["outlined", "elevated", "flat", "glass", "plain"]),
    ("density", &["compact", "normal", "spacious"]),
    ("nav", &["tabs", "sidebar"]),
];
const BLOCKS: &[(&str, (i64, i64), (i64, i64))] = &[
    ("text", (12, 2), (2, 1)),
    ("image", (3, 3), (1, 1)),
    ("link", (3, 1), (1, 1)),
    ("divider", (12, 1), (2, 1)),
    ("app", (12, 14), (2, 2)),
];
const BLOCK_KEYS: &[&str] = &[
    "text",
    "src",
    "href",
    "targetPage",
    "align",
    "variant",
    "fit",
];
const BLOCK_CHOICES: &[(&str, &[&str])] = &[
    ("align", &["left", "center", "right"]),
    ("variant", &["plain", "card", "accent"]),
    ("fit", &["contain", "cover"]),
];
const DATA_KEYS: &[&str] = &[
    "connection",
    "sql",
    "builder",
    "dimension",
    "dimension2",
    "metrics",
    "dateColumn",
];
const SPEC_KEYS: &[&str] = &[
    "type",
    "title",
    "subtitle",
    "connection",
    "sql",
    "builder",
    "dimension",
    "dimension2",
    "metrics",
    "dateColumn",
    "period",
    "options",
    "x",
    "y",
    "w",
    "h",
    "page",
    "text",
    "src",
    "href",
    "targetPage",
    "align",
    "variant",
    "fit",
    "code",
    "data",
    "edits",
];
const SPEC_ALIASES: &[(&str, &str)] = &[
    ("chart", "type"),
    ("chartType", "type"),
    ("chart_type", "type"),
    ("kind", "type"),
    ("query", "sql"),
    ("name", "title"),
    ("description", "subtitle"),
    ("metric", "metrics"),
    ("measures", "metrics"),
    ("values", "metrics"),
    ("category", "dimension"),
    ("groupBy", "dimension"),
    ("series", "dimension2"),
    ("date", "dateColumn"),
    ("markdown", "text"),
    ("content", "text"),
    ("label", "text"),
    ("url", "href"),
    ("html", "code"),
    ("jsx", "code"),
    ("component", "code"),
];

pub(crate) const EDITS: &[&str] = &[
    "create",
    "update",
    "delete",
    "add_charts",
    "update_chart",
    "remove_chart",
    "arrange",
];
const ACTIONS: &[&str] = &[
    "list",
    "get",
    "create",
    "update",
    "delete",
    "add_charts",
    "update_chart",
    "remove_chart",
    "preview",
    "run",
    "arrange",
    "joins",
    "choose",
    "chart_types",
];

struct Kind {
    name: &'static str,
    dim: &'static str,
    metrics: (usize, usize),
    size: (i64, i64),
    options: &'static str,
    hint: &'static str,
}

const KINDS: &[Kind] = &[
    Kind { name: "kpi", dim: "optional", metrics: (1, 1), size: (3, 4), options: "showValue showDelta showPeriod colorOffset compare headline unit decimals invertDelta curve drill target targetLabel", hint: "Big number with sparkline and trend %, never a bare number, so it needs a time dimension or a dateColumn. Time dimension (day/week/month, ORDER BY it): latest value (headline auto), trend vs. the previous bucket or comparison period. No dimension + dateColumn: period total, sparkline grouped by dateColumn per day/week/month (return rows per date, not one sum row), trend vs. the comparison period." },
    Kind { name: "area", dim: "required", metrics: (1, 6), size: (6, 7), options: "showValue showDelta showPeriod colorOffset compare headline unit decimals invertDelta showLegend stacked curve showGrid crossFilter drill target targetLabel yMin yMax", hint: "Filled areas over the dimension (usually time). dimension2 splits into series." },
    Kind { name: "line", dim: "required", metrics: (1, 6), size: (6, 7), options: "showValue showDelta showPeriod colorOffset compare headline unit decimals invertDelta showLegend curve showGrid labels crossFilter drill target targetLabel yMin yMax", hint: "One line per metric over the dimension. dimension2 splits into series." },
    Kind { name: "column", dim: "required", metrics: (1, 6), size: (6, 7), options: "showValue showDelta showPeriod colorOffset compare headline unit decimals invertDelta showLegend stacked showGrid labels sortBy horizontal crossFilter drill target targetLabel yMin yMax", hint: "Vertical columns per category (horizontal: bars to the right). Several metrics or dimension2 give grouped/stacked columns." },
    Kind { name: "bars", dim: "required", metrics: (1, 1), size: (4, 8), options: "showValue showDelta showPeriod colorOffset compare headline unit decimals invertDelta showLegend showPercent sortBy crossFilter drill target targetLabel", hint: "Horizontal bars with share of total (ranking, pipeline). Keep it to 12 bars or fewer." },
    Kind { name: "funnel", dim: "required", metrics: (1, 1), size: (6, 7), options: "showValue showDelta showPeriod colorOffset compare headline unit decimals invertDelta showLegend showPercent sortBy crossFilter drill", hint: "Funnel stages in row order with conversion percent." },
    Kind { name: "donut", dim: "required", metrics: (1, 1), size: (4, 8), options: "showValue showDelta showPeriod colorOffset compare headline unit decimals invertDelta showLegend showPercent sortBy crossFilter drill", hint: "Shares of a whole as ring. Keep it to 6 categories or fewer." },
    Kind { name: "rings", dim: "required", metrics: (1, 1), size: (4, 9), options: "showValue showDelta showPeriod colorOffset compare headline unit decimals invertDelta showLegend sortBy crossFilter drill", hint: "Concentric rings per category, relative to the largest." },
    Kind { name: "radar", dim: "required", metrics: (1, 3), size: (4, 9), options: "showValue showDelta showPeriod colorOffset compare headline unit decimals invertDelta showLegend sortBy crossFilter drill", hint: "Spider net, one axis per category, one polygon per metric or dimension2 value." },
    Kind { name: "scatter", dim: "optional", metrics: (2, 3), size: (6, 8), options: "showValue showDelta showPeriod colorOffset compare headline unit decimals invertDelta showLegend showGrid crossFilter drill", hint: "Bubbles: metrics are x, y and optional size; dimension colors groups." },
    Kind { name: "sankey", dim: "two", metrics: (1, 1), size: (6, 9), options: "showValue showDelta showPeriod colorOffset compare headline unit decimals invertDelta", hint: "Flows from dimension (source) to dimension2 (target) weighted by the metric." },
    Kind { name: "score", dim: "required", metrics: (2, 2), size: (4, 7), options: "showValue showDelta showPeriod colorOffset unit decimals showLegend", hint: "Achieved vs. maximum points per category: metrics = [value, max]." },
    Kind { name: "gauge", dim: "none", metrics: (2, 2), size: (3, 5), options: "showValue showDelta showPeriod colorOffset unit decimals", hint: "Half-circle gauge: metrics = [value, target], summed over all rows; with period quarter or year a pace marker shows the expected progress." },
    Kind { name: "treemap", dim: "required", metrics: (1, 1), size: (6, 7), options: "showValue showDelta showPeriod colorOffset compare headline unit decimals invertDelta showLegend labels sortBy crossFilter drill", hint: "Rectangles sized by the metric per category." },
    Kind { name: "heatmap", dim: "two", metrics: (1, 1), size: (6, 7), options: "showValue showDelta showPeriod colorOffset compare headline unit decimals invertDelta labels crossFilter drill", hint: "Matrix dimension (rows) x dimension2 (columns), colored by the metric." },
    Kind { name: "pivot", dim: "two", metrics: (1, 1), size: (6, 8), options: "showValue showPeriod colorOffset unit decimals totals dataBars crossFilter drill", hint: "Pivot table: rows = dimension, columns = dimension2, cells = metric, with row/column totals and optional color scale (dataBars). Classic BI cross-tab." },
    Kind { name: "table", dim: "optional", metrics: (0, 6), size: (6, 7), options: "showValue showPeriod compare unit decimals invertDelta totals dataBars crossFilter drill columns", hint: "Raw result rows as table; mapping is optional." },
    Kind { name: "stat", dim: "none", metrics: (1, 2), size: (3, 3), options: "unit decimals template columns drill align", hint: "Plain number tile without sparkline for KPI strips: metrics[0] is the big number (first row), optional metrics[1] is shown small next to it (format it via options.columns), options.template is the caption line under it with {{column}} placeholders from the first row. Use kpi instead when a trend over time matters." },
    Kind { name: "share", dim: "required", metrics: (1, 1), size: (4, 5), options: "showValue showDelta showPeriod colorOffset compare headline unit decimals invertDelta showPercent sortBy crossFilter drill", hint: "Part of a whole as one stacked bar plus a list with share and value per category (spend breakdown, status mix). Keep it to <= 6 categories; options.colors pins colors per category." },
    Kind { name: "card", dim: "optional", metrics: (0, 6), size: (4, 6), options: "showPeriod template columns drill align", hint: "Markdown text card filled from the query: options.template with {{column}} placeholders from the first result row, formatted via options.columns. Supports headings, lists, bold, links and tables (| Label | {{value}} |). Use for recommendations, summaries and side panels." },
];

fn kind(name: &str) -> Result<&'static Kind, String> {
    let lower = name.trim().to_lowercase().replace([' ', '-'], "_");
    let wanted = match lower
        .trim_end_matches("chart")
        .trim_end_matches("diagramm")
        .trim_end_matches("diagram")
        .trim_end_matches('_')
    {
        "pie" | "doughnut" | "kreis" | "torten" => "donut",
        "bar" | "vertical_bar" | "histogram" | "säulen" | "saeulen" => "column",
        "hbar" | "horizontal_bar" | "horizontal_bars" | "balken" => "bars",
        "linien" => "line",
        "flächen" | "flaechen" => "area",
        "trichter" => "funnel",
        "tabelle" => "table",
        "number" | "metric" | "kennzahl" => "kpi",
        "single_value" | "big_number" | "scorecard" | "tile" => "stat",
        "stacked_bar" | "proportion" | "breakdown" => "share",
        "text_card" | "summary" | "markdown_card" => "card",
        "scatterplot" | "bubble" => "scatter",
        "timeseries" | "time_series" => "line",
        other => other,
    };
    KINDS
        .iter()
        .find(|kind| kind.name == wanted)
        .ok_or_else(|| {
            let names: Vec<&str> = KINDS.iter().map(|kind| kind.name).collect();
            format!(
                "type '{name}' unbekannt. Möglich: {}; Inhaltsblöcke: {}",
                names.join(", "),
                block_names().join(", ")
            )
        })
}

fn min_size(kind: &Kind) -> (i64, i64) {
    if matches!(kind.name, "stat" | "card") {
        (2, 2)
    } else if matches!(kind.name, "kpi" | "gauge") {
        (2, 3)
    } else {
        (3, 5)
    }
}

fn block_names() -> Vec<&'static str> {
    BLOCKS.iter().map(|block| block.0).collect()
}

fn block_type(name: &str) -> Option<&'static str> {
    let lower = name.trim().to_lowercase();
    let wanted = match lower
        .trim_end_matches("block")
        .trim_end_matches(['_', '-', ' '])
    {
        "markdown" | "heading" | "note" => "text",
        "logo" | "picture" | "img" => "image",
        "button" => "link",
        "separator" | "section" | "hr" => "divider",
        "react" | "html" | "custom" | "component" | "page" => "app",
        other => other,
    };
    BLOCKS
        .iter()
        .find(|block| block.0 == wanted)
        .map(|block| block.0)
}

fn block_sizes(block: &str) -> ((i64, i64), (i64, i64)) {
    BLOCKS
        .iter()
        .find(|entry| entry.0 == block)
        .map_or(((12, 2), (1, 1)), |entry| (entry.1, entry.2))
}

fn block_of(widget: &Value) -> Option<&Value> {
    widget.get("block").filter(|block| block.is_object())
}

fn block_kind(widget: &Value) -> Option<&str> {
    block_of(widget).and_then(|block| block["type"].as_str())
}

fn full_width(widget: &Value) -> bool {
    match block_kind(widget) {
        Some("divider") => true,
        Some("text" | "app") => widget["w"].as_i64().unwrap_or(0) >= GRID_COLS,
        _ => false,
    }
}

fn valid_page_id(id: &str) -> bool {
    (1..=40).contains(&id.len())
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn pages_of(dashboard: &Value) -> Vec<Value> {
    dashboard["pages"].as_array().cloned().unwrap_or_default()
}

fn page_ids(pages: &[Value]) -> Vec<String> {
    pages
        .iter()
        .filter_map(|page| page["id"].as_str().map(str::to_string))
        .collect()
}

fn page_of(widget: &Value, pages: &[Value]) -> Option<String> {
    let ids = page_ids(pages);
    widget["page"]
        .as_str()
        .filter(|page| ids.iter().any(|id| id == page))
        .map(str::to_string)
        .or_else(|| ids.first().cloned())
}

fn page_list(pages: &[Value]) -> String {
    pages
        .iter()
        .map(|page| {
            format!(
                "{} ({})",
                page["name"].as_str().unwrap_or(""),
                page["id"].as_str().unwrap_or("")
            )
        })
        .collect::<Vec<_>>()
        .join(", ")
}

fn page_name(pages: &[Value], id: &str) -> String {
    pages
        .iter()
        .find(|page| page["id"].as_str() == Some(id))
        .and_then(|page| page["name"].as_str())
        .unwrap_or(id)
        .to_string()
}

fn resolve_page(pages: &[Value], value: &Value) -> Result<Option<String>, String> {
    let wanted = match value {
        Value::Null => return Ok(None),
        Value::String(name) if name.trim().is_empty() => return Ok(None),
        Value::String(name) => name.trim(),
        _ => return Err("page muss die Id oder der Name einer Seite sein.".into()),
    };
    if pages.is_empty() {
        return Err(format!(
            "Seite '{wanted}' gibt es nicht: Das Dashboard hat noch keine Seiten. Erst mit update pages anlegen."
        ));
    }
    let lower = wanted.to_lowercase();
    pages
        .iter()
        .find(|page| page["id"].as_str() == Some(wanted))
        .or_else(|| {
            pages.iter().find(|page| {
                ["name", "id"]
                    .iter()
                    .any(|key| page[*key].as_str().map(str::to_lowercase) == Some(lower.clone()))
            })
        })
        .and_then(|page| page["id"].as_str())
        .map(|id| Some(id.to_string()))
        .ok_or_else(|| {
            format!(
                "Seite '{wanted}' gibt es nicht. Seiten: {}",
                page_list(pages)
            )
        })
}

fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_lowercase().chars() {
        let part = match c {
            'ä' => "ae".to_string(),
            'ö' => "oe".to_string(),
            'ü' => "ue".to_string(),
            'ß' => "ss".to_string(),
            c if c.is_ascii_alphanumeric() => c.to_string(),
            _ => "-".to_string(),
        };
        if part == "-" && (out.is_empty() || out.ends_with('-')) {
            continue;
        }
        out.push_str(&part);
    }
    let out: String = out.trim_end_matches('-').chars().take(36).collect();
    let out = out.trim_end_matches('-').to_string();
    if out.is_empty() {
        "seite".into()
    } else {
        out
    }
}

fn validate_pages(value: Option<&Value>) -> Result<Vec<Value>, String> {
    let Some(value) = value.filter(|value| !value.is_null()) else {
        return Ok(Vec::new());
    };
    let list = value
        .as_array()
        .ok_or("pages muss eine Liste von Seiten sein.")?;
    if list.len() > MAX_PAGES {
        return Err(format!("Höchstens {MAX_PAGES} Seiten pro Dashboard."));
    }
    let mut out: Vec<Value> = Vec::new();
    for page in list {
        let id = page["id"]
            .as_str()
            .filter(|id| valid_page_id(id))
            .ok_or_else(|| {
                format!(
                    "Seiten-Id {} ist ungültig: 1 bis 40 Zeichen aus A-Z, a-z, 0-9, _ und -.",
                    page["id"]
                )
            })?;
        if out.iter().any(|other| other["id"] == id) {
            return Err(format!("Seiten-Id '{id}' ist doppelt."));
        }
        let name = page["name"].as_str().map(str::trim).unwrap_or("");
        if !(1..=MAX_PAGE_NAME).contains(&name.chars().count()) {
            return Err(format!(
                "Seite '{id}': name muss 1 bis {MAX_PAGE_NAME} Zeichen haben."
            ));
        }
        let mut clean = json!({"id": id, "name": name});
        match page.get("hidden") {
            None | Some(Value::Null) => {}
            Some(Value::Bool(hidden)) => clean["hidden"] = json!(hidden),
            Some(_) => return Err(format!("Seite '{id}': hidden muss true/false sein.")),
        }
        out.push(clean);
    }
    Ok(out)
}

fn prepare_pages(raw: Option<&Value>) -> Result<Vec<Value>, String> {
    let list = match raw {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(list)) => list,
        Some(_) => {
            return Err(
                "pages muss eine Liste sein, z. B. [{\"name\": \"Übersicht\"}, {\"name\": \"Vertrieb\"}].".into(),
            )
        }
    };
    let items: Vec<Value> = list
        .iter()
        .map(|item| match item {
            Value::String(name) => Ok(json!({"name": name})),
            Value::Object(_) => Ok(item.clone()),
            _ => Err("Jede Seite ist ein Objekt {id?, name, hidden?}.".to_string()),
        })
        .collect::<Result<_, _>>()?;
    let mut taken: Vec<String> = items
        .iter()
        .filter_map(|item| text(item, "id").map(str::to_string))
        .collect();
    let mut pages = Vec::new();
    for item in items {
        let name = text(&item, "name")
            .or_else(|| text(&item, "title"))
            .ok_or("Jede Seite braucht name.")?;
        let id = match text(&item, "id") {
            Some(id) => id.to_string(),
            None => {
                let base = slug(name);
                let mut id = base.clone();
                let mut n = 2;
                while taken.contains(&id) {
                    id = format!("{base}-{n}");
                    n += 1;
                }
                taken.push(id.clone());
                id
            }
        };
        let mut page = json!({"id": id, "name": name});
        if let Some(hidden) = item.get("hidden").filter(|hidden| !hidden.is_null()) {
            page["hidden"] = hidden.clone();
        }
        pages.push(page);
    }
    validate_pages(Some(&Value::Array(pages)))
}

fn valid_color(color: &str) -> bool {
    if color.len() > 64 {
        return false;
    }
    if let Some(hex) = color.strip_prefix('#') {
        return matches!(hex.len(), 3 | 4 | 6 | 8) && hex.chars().all(|c| c.is_ascii_hexdigit());
    }
    let Some((name, rest)) = color.split_once('(') else {
        return false;
    };
    COLOR_FUNCTIONS.contains(&name)
        && rest.strip_suffix(')').is_some_and(|inner| {
            inner
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || " .,%/+-".contains(c))
        })
}

fn shorten(value: &str) -> String {
    let short: String = value.chars().take(40).collect();
    if short.len() < value.len() {
        format!("{short}…")
    } else {
        short
    }
}

fn check_color(value: &Value, label: &str) -> Result<String, String> {
    let color = value.as_str().map(str::trim).unwrap_or("");
    if valid_color(color) {
        return Ok(color.to_string());
    }
    Err(format!(
        "{label}: '{}' ist keine erlaubte Farbe. Erlaubt sind #rgb, #rrggbb, #rrggbbaa oder rgb(), rgba(), hsl(), hsla(), oklch(), oklab() ohne weitere CSS-Angaben.",
        shorten(&value.as_str().map_or_else(|| value.to_string(), str::to_string))
    ))
}

fn check_image(value: &Value, label: &str) -> Result<String, String> {
    let invalid = || {
        format!(
            "{label} muss eine data:image/…-URL sein (png, jpeg, gif, webp oder svg+xml, z. B. data:image/svg+xml;base64,… oder data:image/svg+xml,<svg …>). Externe Bilder blockiert die Sicherheitsrichtlinie der App."
        )
    };
    let image = value.as_str().map(str::trim).ok_or_else(invalid)?;
    if image.chars().count() > MAX_IMAGE_CHARS {
        return Err(format!(
            "{label} darf höchstens 512 KiB groß sein ({MAX_IMAGE_CHARS} Zeichen)."
        ));
    }
    let start = image
        .chars()
        .take(80)
        .collect::<String>()
        .to_ascii_lowercase();
    let rest = start.strip_prefix("data:image/").ok_or_else(invalid)?;
    let mime = rest.find([';', ',']).map(|end| &rest[..end]).unwrap_or("");
    if !IMAGE_TYPES.contains(&mime) || !image.contains(',') {
        return Err(invalid());
    }
    if compacted(image) {
        return Err(format!(
            "{label} ist die gekürzte Anzeige aus get. Feld weglassen, um das gespeicherte Bild zu behalten, oder das vollständige Bild senden."
        ));
    }
    Ok(image.to_string())
}

fn compacted(image: &str) -> bool {
    image.ends_with(" KiB)")
        && image
            .split_once(',')
            .is_some_and(|(_, data)| data.starts_with("… ("))
}

fn keep_image(incoming: &Value, current: Option<&Value>) -> Value {
    match (incoming.as_str(), current.and_then(Value::as_str)) {
        (Some(new), Some(old)) if compacted(new) && new == compact_image(old) => json!(old),
        _ => incoming.clone(),
    }
}

fn check_href(value: &Value) -> Result<String, String> {
    let href = value.as_str().map(str::trim).unwrap_or("");
    let ok = href.len() > "https://".len()
        && href.len() <= MAX_HREF
        && href
            .get(.."https://".len())
            .is_some_and(|scheme| scheme.eq_ignore_ascii_case("https://"))
        && !href
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || "\"'<>".contains(c));
    if ok {
        Ok(href.to_string())
    } else {
        Err(format!(
            "href muss eine externe Adresse sein, die mit https beginnt (ohne Leerzeichen, höchstens {MAX_HREF} Zeichen)."
        ))
    }
}

fn validate_theme(value: Option<&Value>) -> Result<Value, String> {
    let Some(value) = value.filter(|value| !value.is_null()) else {
        return Ok(Value::Null);
    };
    let map = value
        .as_object()
        .ok_or("theme muss ein Objekt oder null sein.")?;
    let mut out = Map::new();
    for (key, value) in map {
        if blank(value) {
            continue;
        }
        let label = format!("theme.{key}");
        let clean = match key.as_str() {
            "brand" | "tagline" => {
                let max = if key == "brand" { 80 } else { 160 };
                let text = value
                    .as_str()
                    .ok_or_else(|| format!("{label} muss ein Text sein."))?
                    .trim();
                if text.chars().count() > max {
                    return Err(format!("{label} darf höchstens {max} Zeichen haben."));
                }
                if text.is_empty() {
                    continue;
                }
                json!(text)
            }
            "logo" => json!(check_image(value, &label)?),
            "palette" => {
                let list = value
                    .as_array()
                    .filter(|list| (1..=8).contains(&list.len()))
                    .ok_or_else(|| format!("{label} muss eine Liste mit 1 bis 8 Farben sein."))?;
                let colors: Vec<String> = list
                    .iter()
                    .map(|color| check_color(color, &label))
                    .collect::<Result<_, _>>()?;
                json!(colors)
            }
            "radius" => {
                let radius = value
                    .as_f64()
                    .filter(|n| n.fract() == 0.0 && (0.0..=32.0).contains(n))
                    .ok_or_else(|| format!("{label} muss eine Ganzzahl von 0 bis 32 sein."))?;
                json!(radius as i64)
            }
            "header" | "timeline" | "outline" => json!(value
                .as_bool()
                .ok_or_else(|| format!("{label} muss true/false sein."))?),
            name if THEME_COLORS.contains(&name) => json!(check_color(value, &label)?),
            name => match THEME_CHOICES.iter().find(|(choice, _)| *choice == name) {
                Some((_, allowed)) => {
                    let choice = value.as_str().map(str::trim).unwrap_or("");
                    if !allowed.contains(&choice) {
                        return Err(format!(
                            "{label} muss {} sein.",
                            allowed
                                .iter()
                                .map(|a| format!("'{a}'"))
                                .collect::<Vec<_>>()
                                .join(", ")
                        ));
                    }
                    json!(choice)
                }
                None => continue,
            },
        };
        out.insert(key.clone(), clean);
    }
    Ok(if out.is_empty() {
        Value::Null
    } else {
        Value::Object(out)
    })
}

fn blank(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::String(text) => text.trim().is_empty(),
        _ => false,
    }
}

fn theme_keys() -> Vec<&'static str> {
    let mut keys = vec![
        "brand", "tagline", "logo", "palette", "radius", "header", "timeline", "outline",
    ];
    keys.extend(THEME_COLORS);
    keys.extend(THEME_CHOICES.iter().map(|(key, _)| *key));
    keys
}

fn merge_theme(current: &Value, patch: &Value) -> Result<(Value, Vec<String>), String> {
    let patch = match patch {
        Value::Null => return Ok((Value::Null, Vec::new())),
        Value::Object(map) => map,
        _ => return Err("theme muss ein Objekt oder null sein.".into()),
    };
    let known = theme_keys();
    let ignored: Vec<String> = patch
        .keys()
        .filter(|key| !known.contains(&key.as_str()))
        .cloned()
        .collect();
    let mut merged = current.as_object().cloned().unwrap_or_default();
    for (key, value) in patch {
        if blank(value) {
            merged.remove(key);
        } else if key == "logo" {
            let kept = keep_image(value, current.get("logo"));
            merged.insert(key.clone(), kept);
        } else {
            merged.insert(key.clone(), value.clone());
        }
    }
    Ok((validate_theme(Some(&Value::Object(merged)))?, ignored))
}

fn compact_image(image: &str) -> String {
    match image.split_once(',') {
        Some((header, data)) if image.len() > 160 => {
            format!("{header},… ({} KiB)", data.len().div_ceil(1024))
        }
        _ => image.to_string(),
    }
}

fn reassign_pages(dashboard: &mut Value, old: &[Value]) -> usize {
    let pages = pages_of(dashboard);
    let ids = page_ids(&pages);
    let old_first = page_ids(old).first().cloned();
    let target = |widget: &Value| -> (Option<String>, bool) {
        let current = page_of(widget, old);
        match current {
            Some(page) if ids.contains(&page) => (Some(page), false),
            Some(page) if ids.is_empty() => (None, Some(page) != old_first),
            None => (ids.first().cloned(), false),
            Some(_) => (ids.first().cloned(), true),
        }
    };
    let widgets = dashboard["widgets"].as_array().cloned().unwrap_or_default();
    let plan: Vec<(Option<String>, bool)> = widgets.iter().map(&target).collect();
    let mut placed: Vec<(Option<String>, Value)> = widgets
        .iter()
        .zip(&plan)
        .filter(|(_, (_, moved))| !moved)
        .map(|(widget, (page, _))| (page.clone(), widget.clone()))
        .collect();
    let mut moved = 0;
    let mut out = Vec::new();
    for (mut widget, (page, move_it)) in widgets.into_iter().zip(plan) {
        if move_it {
            let peers: Vec<Value> = placed
                .iter()
                .filter(|(other, _)| *other == page)
                .map(|(_, w)| w.clone())
                .collect();
            let (_, _, w, h) = rect(&widget);
            let (x, y) = place(&peers, w.clamp(1, GRID_COLS), h.max(1));
            widget["x"] = json!(x);
            widget["y"] = json!(y);
            placed.push((page.clone(), widget.clone()));
            moved += 1;
        }
        match &page {
            Some(page) => widget["page"] = json!(page),
            None => {
                if let Some(map) = widget.as_object_mut() {
                    map.remove("page");
                }
            }
        }
        if let Some(block) = widget.get_mut("block").and_then(Value::as_object_mut) {
            let stale = block
                .get("page")
                .and_then(Value::as_str)
                .is_some_and(|link| !ids.iter().any(|id| id == link));
            if stale {
                match ids.first() {
                    Some(first) => {
                        block.insert("page".into(), json!(first));
                    }
                    None => {
                        block.remove("page");
                    }
                }
            }
        }
        out.push(widget);
    }
    dashboard["widgets"] = json!(out);
    moved
}

pub fn tool_definition() -> Value {
    let kinds: Vec<&str> = KINDS
        .iter()
        .map(|kind| kind.name)
        .chain(block_names())
        .collect();
    let choices = |key: &str| -> Vec<&str> {
        BLOCK_CHOICES
            .iter()
            .chain(THEME_CHOICES)
            .find(|(name, _)| *name == key)
            .map(|(_, list)| list.to_vec())
            .unwrap_or_default()
    };
    let nullable =
        |description: &str| json!({"type": ["string", "null"], "description": description});
    let style = json!({
            "prefix": nullable("All charts: text before values, 1-8 chars, e.g. $"),
            "colors": {"type": ["object", "null"], "additionalProperties": {"type": "string"}, "description": "All charts: fixed color per series (metric alias, dimension2 value) or category name, e.g. {\"Umsatz\": \"#0f766e\", \"Storno\": \"#e11d48\"}; max 50"},
            "thresholds": {"type": ["array", "null"], "items": {"type": "object", "properties": {"value": {"type": "number"}, "color": {"type": "string"}}, "required": ["value", "color"]}, "description": "All charts: conditional colors, a value >= step.value takes its color (highest matching step wins). Colors the big number, kpi sparkline, gauge, score, bars, single-series columns and table cells; max 10"},
            "yMin": {"type": ["number", "null"], "description": "line, area, column: lower bound of the value axis (values beyond are clipped)"},
            "yMax": {"type": ["number", "null"], "description": "line, area, column: upper bound of the value axis"},
            "hideTitle": {"type": ["boolean", "null"], "description": "All charts: hide title and subtitle"},
            "transparent": {"type": ["boolean", "null"], "description": "All charts: no card background, border or shadow"},
            "background": nullable("All charts: card background color, #hex or rgb()/hsl()/oklch()"),
            "template": nullable("stat: caption line under the number; card: Markdown body (headings, lists, bold, links, tables). {{column}} is replaced by that column of the first result row, formatted via columns; {{variable}} shows a filter value. Max 20000 chars"),
            "columns": {"type": ["object", "null"], "description": "table, stat, card: format per result column (SQL alias), e.g. {\"cr\": {\"label\": \"CR\", \"unit\": \"%\", \"decimals\": 2, \"thresholds\": [{\"value\": 0, \"color\": \"#e11d48\"}, {\"value\": 1, \"color\": \"#16a34a\"}]}, \"action\": {\"style\": \"badge\", \"badges\": {\"Turn off\": \"#e11d48\", \"Keep\": \"#71717a\"}, \"row\": true}, \"home\": {\"sub\": \"location\"}}. Fields: label (header), prefix, unit, decimals 0-4, thresholds [{value, color}] numeric colors, badges {cell text: color}, style text|badge|dot|steps (how a matched color is shown; steps draws pipeline progress dots), stages [\"Lead\", \"Viewing\", \"Offer\", \"Closed\"] (steps: the cell text picks the stage) or max (steps: number of dots for a numeric cell), sub (other column shown as a muted second line, hidden as own column), row true (a matched color tints the whole row), hidden, detail true (column moves into an expandable row detail), total sum|avg|min|max|count (footer value for this column). In cards, a {{column}} with thresholds or badges is shown in its color. In a table without dimension/metrics every result column is shown in SQL order; with a mapping, formatted extra columns are appended. Max 40 columns", "additionalProperties": {"type": "object"}}
    });
    let mut spec = json!({
        "type": "object",
        "properties": {
            "type": {"type": "string", "enum": kinds, "description": "Chart type, content block without data: text (Markdown), image, link (button), divider (section header), or app: free-form React/HTML page, see chart_types with chart=app"},
            "page": nullable("Page id or name the chart or block sits on (default: first page)"),
            "text": nullable("Blocks: Markdown for text (max 20000 chars, {{variable}} shows the current filter value), button label for link, optional section label for divider"),
            "src": nullable("image: data:image/(png|jpeg|gif|webp|svg+xml)[;base64],... URL, max 512 KiB. Remote image URLs are blocked by the app's CSP."),
            "href": nullable("image/link: external https:// URL opened on click"),
            "targetPage": nullable("link: page id or name to navigate to inside the dashboard"),
            "align": {"type": "string", "enum": choices("align")},
            "variant": {"type": "string", "enum": choices("variant"), "description": "Block look: plain, card (framed) or accent (filled with the primary color)"},
            "fit": {"type": "string", "enum": choices("fit"), "description": "image: contain (whole image) or cover (fill and crop)"},
            "title": {"type": "string"},
            "connection": {"type": ["string", "object", "array", "null"], "items": {"type": ["string", "object"]}, "description": "Own source: name, {connection, database?, schema?} or a list to compare; null resets"},
            "subtitle": nullable("Line under the title that says what is measured, e.g. 'Summe pro Monat' (max 120 chars, null removes it)"),
            "sql": {"type": "string", "description": "One read-only SELECT. Column aliases are the names used by the mapping fields and become legend/axis labels, so alias readably (AS \"Umsatz\"). Use {{variable}} for dashboard filters."},
            "builder": {"type": "object", "description": "Instead of sql: visual dataset the user can keep editing in the l8db chart studio. See action=chart_types for the format (table, joins, fields, dimension, dimension2, metrics, filters, dateColumn, sort, limit)."},
            "dimension": nullable("Result column for categories / x-axis"),
            "dimension2": nullable("Second category column: series split (column, line, area, radar), target (sankey), columns (heatmap)"),
            "metrics": {"type": "array", "items": {"type": "string"}, "description": "Numeric result columns"},
            "dateColumn": nullable("Date result column; enables the period filter"),
            "period": {"anyOf": [{"type": "string", "enum": PERIODS}, {"type": "string", "pattern": "^\\d{4}-\\d{2}-\\d{2}\\.\\.\\d{4}-\\d{2}-\\d{2}$"}], "description": "Preset or custom inclusive range YYYY-MM-DD..YYYY-MM-DD"},
            "options": {
                "type": "object",
                "description": "Display options per type, see chart_types. null removes an option.",
                "properties": {
                    "compare": nullable("none|previous|year: comparison period (default previous, needs dateColumn and period != all)"),
                    "headline": nullable("auto|total|last|average|max|min: value of the big number"),
                    "unit": nullable("Unit after values, 1-8 chars, e.g. €, %, ms, Stk."),
                    "decimals": {"type": ["integer", "null"], "minimum": 0, "maximum": 4},
                    "invertDelta": {"type": ["boolean", "null"], "description": "true when lower is better (costs, latency)"},
                    "crossFilter": {"type": ["boolean", "null"], "description": "Default true: clicking a category, bar or slice filters all other charts of the dashboard that use the same column"},
                    "drill": {"type": ["boolean", "null"], "description": "Default true: a click offers Details, a drill-through to the underlying rows"},
                    "totals": {"type": ["boolean", "null"], "description": "table, pivot: totals row/column (default true)"},
                    "dataBars": {"type": ["boolean", "null"], "description": "table, pivot: in-cell data bars / color scale (default false)"},
                    "target": {"type": ["number", "null"], "description": "Target/reference line (line, area, column, bars) or target marker (kpi)"},
                    "targetLabel": nullable("Label of the target line, max 40 chars")
                }
            },
            "x": {"type": "integer", "minimum": 0},
            "y": {"type": "integer", "minimum": 0},
            "w": {"type": "integer", "minimum": 1, "maximum": GRID_COLS, "description": "Width in grid columns; charts need at least 2-3, blocks 1"},
            "h": {"type": "integer", "minimum": 1, "maximum": MAX_H, "description": "Height in rows of ~44px; charts need at least 3-5, blocks 1"}
        }
    });
    if let (Some(target), Value::Object(extra)) = (
        spec["properties"]["options"]["properties"].as_object_mut(),
        style,
    ) {
        target.extend(extra);
    }
    if let (Some(target), Value::Object(extra)) =
        (spec["properties"].as_object_mut(), app::spec_properties())
    {
        target.extend(extra);
    }
    let mut described = spec.clone();
    described["description"] = json!(
        "update_chart: only the fields that change, like {\"type\":\"line\"}, {\"title\":\"Sales\"} or {\"w\":12} (width 1-12)"
    );
    json!({
        "name": "dashboard",
        "description": "Dashboards in l8db, also those the user built. Use names as the user says them. action: list; get = definition of one dashboard: charts and their SQL, no numbers; run = the numbers and values its charts show now; create = new dashboard with its charts: {\"action\":\"create\",\"connection\":\"…\",\"name\":\"…\",\"charts\":[{\"type\":\"bars\",\"title\":\"…\",\"sql\":\"SELECT …\"}]}; add_charts = add new charts to a dashboard, charts as in create; update_chart = change a chart, spec holds only what changes (title, type, w = width 1-12, sql): {\"action\":\"update_chart\",\"dashboard\":\"…\",\"chart\":\"…\",\"spec\":{\"type\":\"line\"}}; remove_chart; update = rename the dashboard (name) or settings; delete = whole dashboard; arrange = tidy layout; chart_types = guide for building, chart=app: free React/HTML page.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ACTIONS},
                "connection": {"type": "string", "description": "create: name from connections. Other actions: leave out"},
                "dashboard": {"type": "string", "description": "Name of the existing dashboard"},
                "name": {"type": "string", "description": "New name: create, update"},
                "refreshSec": {"type": "integer", "description": "0 = off"},
                "design": {"type": ["object", "null"], "description": "CSS (max 256 KiB). null resets. Scoped to this dashboard, all CSS properties supported. Stable selectors: .dashboard-surface (:root/:scope), .dashboard-toolbar, .dashboard-filters, .dashboard-canvas, .dashboard-grid, .dashboard-widget, .dashboard-widget-header, .dashboard-widget-title, .dashboard-widget-subtitle, .dashboard-widget-summary, .dashboard-widget-content, [data-widget-id=\"chart-id\"], [data-chart-type=\"kpi\"]. Theme variables: --background, --foreground, --card, --border, --muted-foreground. Chart colors: --dash-accent, --dash-color-1 through --dash-color-8, --dash-compare. Use unique @keyframes/font names. @import is not loaded; external URLs follow app CSP. CSS-only updates do not execute database queries.", "properties": {"css": {"type": "string"}, "enabled": {"type": "boolean"}}, "required": ["css", "enabled"], "additionalProperties": false},
                "pages": {"type": ["array", "null"], "items": {"type": "object", "properties": {"id": {"type": "string", "description": "1-40 chars A-Z a-z 0-9 _ -; generated from the name when missing"}, "name": {"type": "string", "description": "Tab label, 1-60 chars"}, "hidden": {"type": "boolean"}}, "required": ["name"]}, "description": "Max 30, replaces the list. Charts on removed pages move to the first page. [] or null = one implicit page."},
                "theme": {"type": ["object", "null"], "description": "Branding. update merges key by key (a key set to null removes it), theme null resets. Colors: #hex or rgb()/rgba()/hsl()/hsla()/oklch()/oklab() only. logo: data:image/... URL (png, jpeg, gif, webp, svg+xml; max 512 KiB), remote images are blocked.", "properties": {
                    "brand": {"type": ["string", "null"], "description": "Company or page title in the branded header, max 80 chars"},
                    "tagline": {"type": ["string", "null"], "description": "Max 160 chars"},
                    "logo": {"type": ["string", "null"]},
                    "primary": {"type": ["string", "null"], "description": "Accent color"},
                    "background": {"type": ["string", "null"]},
                    "surface": {"type": ["string", "null"], "description": "Card background"},
                    "text": {"type": ["string", "null"]},
                    "muted": {"type": ["string", "null"]},
                    "border": {"type": ["string", "null"]},
                    "palette": {"type": ["array", "null"], "items": {"type": "string"}, "description": "1-8 chart colors"},
                    "font": {"type": ["string", "null"], "enum": choices("font")},
                    "radius": {"type": ["integer", "null"], "minimum": 0, "maximum": 32, "description": "Card corner radius in px"},
                    "card": {"type": ["string", "null"], "enum": choices("card")},
                    "density": {"type": ["string", "null"], "enum": choices("density")},
                    "header": {"type": ["boolean", "null"], "description": "Show the branded header (logo, brand, tagline)"},
                    "nav": {"type": ["string", "null"], "enum": choices("nav"), "description": "Page navigation style"},
                    "timeline": {"type": ["boolean", "null"], "description": "Bar of the last 24 months above the charts, drag selects the period"},
                    "outline": {"type": ["boolean", "null"], "description": "Right panel listing the charts of the page"}
                }},
                "compare": {"type": ["array", "null"], "items": {}, "description": "Compare every chart with these connections (max 5), [] off"},
                "chart": {"type": "string", "description": "Title of the existing chart"},
                "limit": {"type": "integer"},
                "variables": {"type": "array", "items": {"type": "object", "properties": {"name": {"type": "string"}, "label": {"type": "string"}, "type": {"type": "string", "enum": ["select", "text", "number", "date"]}, "default": {"type": ["string", "number"]}, "options": {"type": "array", "items": {"type": "string"}}, "optionsSql": {"type": "string"}, "multiple": {"type": "boolean", "description": "select only: several values, value is a JSON array, {{name}} expands to a quoted list for IN ({{name}})"}, "column": {"type": "object", "properties": {"schema": {"type": "string"}, "table": {"type": "string"}, "column": {"type": "string"}, "dataType": {"type": "string"}}, "required": ["table", "column"], "description": "select only: values come from this column and the filter applies to every builder chart whose base table or a join is exactly this table"}}, "required": ["name"]}, "description": "Filters, update replaces the list. Empty value means no filter: builder filters bound to it are skipped, in SQL it becomes NULL."},
                "table": {"type": "string", "description": "joins: schema.table"},
                "tables": {"type": "array", "items": {"type": "string"}},
                "values": {"type": "object"},
                "charts": {"type": "array", "items": spec, "description": "create, add_charts: new charts. update_chart: several changes, each with chart"},
                "layout": {"type": ["array", "null"], "items": {}, "description": "arrange: rows"},
                "variants": {"type": "array", "minItems": 2, "maxItems": 2, "items": {"type": "object", "properties": {"dashboard": {"type": "string"}, "label": {"type": "string", "description": "Short name of the view, max 60 chars"}, "description": {"type": "string", "description": "What this view emphasizes, max 300 chars"}}, "required": ["dashboard"]}, "description": "choose: two dashboards, user picks one; question = title, wait = seconds (300, max 900), discard = delete the other (default true)"},
                "question": {"type": "string"},
                "wait": {"type": "integer"},
                "discard": {"type": "boolean"},
                "confirm": {"type": "boolean", "description": "delete: true for a dashboard the user built"},
                "spec": described
            },
            "required": ["action"]
        }
    })
}

pub fn dir() -> PathBuf {
    config::config_path().with_file_name("mcp-dashboards")
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn path_of(id: &str) -> Result<PathBuf, String> {
    if !valid_id(id) {
        return Err(format!("Ungültige Dashboard-Id '{id}'"));
    }
    Ok(dir().join(format!("{id}.json")))
}

fn stamp(bytes: &[u8]) -> String {
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    format!("{:016x}-{}", hasher.finish(), bytes.len())
}

fn new_id() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let part = || {
        let mut hasher = RandomState::new().build_hasher();
        std::time::SystemTime::now().hash(&mut hasher);
        COUNTER.fetch_add(1, Ordering::Relaxed).hash(&mut hasher);
        hasher.finish()
    };
    let hex = format!("{:016x}{:016x}", part(), part());
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

fn files() -> Result<Vec<(String, PathBuf)>, String> {
    let entries = match std::fs::read_dir(dir()) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Dashboard-Ordner: {error}")),
    };
    let mut list = Vec::new();
    for entry in entries {
        let path = entry.map_err(|e| format!("Dashboard-Ordner: {e}"))?.path();
        let id = path.file_stem().and_then(|stem| stem.to_str());
        if let (Some(id), Some("json")) = (id, path.extension().and_then(|ext| ext.to_str())) {
            if valid_id(id) {
                list.push((id.to_string(), path));
            }
        }
    }
    Ok(list)
}

fn parse(id: &str, bytes: &[u8]) -> Option<Value> {
    let value: Value = serde_json::from_slice(bytes).ok()?;
    (value["id"] == id && value["datasets"].is_array() && value["widgets"].is_array())
        .then_some(value)
}

fn read_all() -> Result<Vec<(Value, String)>, String> {
    let mut list: Vec<(Value, String)> = files()?
        .into_iter()
        .filter_map(|(id, path)| {
            let bytes = std::fs::read(path).ok()?;
            Some((parse(&id, &bytes)?, stamp(&bytes)))
        })
        .collect();
    list.sort_by_key(|(value, _)| value["createdAt"].as_i64().unwrap_or(0));
    Ok(list)
}

fn write(dashboard: &Value) -> Result<String, String> {
    let id = dashboard["id"].as_str().unwrap_or("");
    let path = path_of(id)?;
    std::fs::create_dir_all(dir()).map_err(|e| format!("Dashboard-Ordner: {e}"))?;
    let mut bytes = serde_json::to_vec_pretty(dashboard).map_err(|e| e.to_string())?;
    bytes.push(b'\n');
    let temp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    std::fs::write(&temp, &bytes).map_err(|e| format!("Dashboard schreiben: {e}"))?;
    config::restrict(&temp);
    std::fs::rename(&temp, &path).map_err(|e| {
        if let Err(error) = std::fs::remove_file(&temp) {
            log::warn!(
                "Temporäre Dashboard-Datei {} bleibt liegen: {error}",
                temp.display()
            );
        }
        format!("Dashboard schreiben: {e}")
    })?;
    super::bell::ring();
    Ok(stamp(&bytes))
}

pub(super) fn remove_file(id: &str) -> Result<(), String> {
    match std::fs::remove_file(path_of(id)?) {
        Ok(()) => {
            super::bell::ring();
            Ok(())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Dashboard löschen: {e}")),
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| format!("Dashboard-Datei: {e}"))?
}

async fn load_all() -> Result<Vec<(Value, String)>, String> {
    blocking(|| {
        let mut all = read_all()?;
        all.retain(|(value, _)| value["deleted"] != true);
        Ok(all)
    })
    .await
}

async fn store(dashboard: Value) -> Result<String, String> {
    blocking(move || write(&dashboard)).await
}

const NO_TREND: &str = "stat statt kpi, weil eine Zahl ohne Zeitspalte keinen Verlauf hat; für Sparkline und Trend type=kpi mit dimension=Zeitspalte";
const FILTER_PLACE: &str = "Ein Filter gehört als WHERE ins sql";
const CHANGED: &str = "Das Dashboard wurde gerade in l8db geändert, nichts wurde gespeichert. Denselben Aufruf noch einmal senden.";

async fn replace(before: &Value, dashboard: Value) -> Result<(), String> {
    if !load_all().await?.iter().any(|(value, _)| value == before) {
        return Err(CHANGED.into());
    }
    store(dashboard).await.map(|_| ())
}

pub(super) async fn remove(dashboard: &Value) -> Result<(), String> {
    if dashboard["own"] != true {
        let id = dashboard["id"].as_str().unwrap_or("").to_string();
        return blocking(move || remove_file(&id)).await;
    }
    let mut marker = json!({"own": true, "deleted": true, "datasets": [], "widgets": []});
    for key in ["id", "connectionId", "database", "name", "createdAt"] {
        marker[key] = dashboard[key].clone();
    }
    store(marker).await.map(|_| ())
}

fn trusted(dashboard: &Value, config: &McpConfig) -> bool {
    let Some(connection) = dashboard["connectionId"]
        .as_str()
        .and_then(|id| config.connections.iter().find(|c| c.id == id))
    else {
        return false;
    };
    let redactor = Redactor::new(&config.redaction, &[]);
    let index = redact::SchemaIndex::new(&[], &redactor, &[]);
    let variables = variables_of(dashboard);
    let empty = Map::new();
    let read_only = |sql: &str, connection: &McpConnection| {
        let sql = sql
            .trim()
            .trim_end_matches(|c: char| c == ';' || c.is_whitespace());
        sql.is_empty() || server::check_read_sql(sql, connection, &index).is_ok()
    };
    dashboard["datasets"]
        .as_array()
        .into_iter()
        .flatten()
        .all(|dataset| {
            let targets = sources::targets(config, connection, dashboard, dataset, true);
            targets.iter().all(|target| {
                target.connection.as_ref().is_ok_and(|connection| {
                    let dataset = sources::dataset_for(dataset, &targets[0], target);
                    read_only(
                        &dataset_query(&dataset, connection.kind, &variables, &empty).0,
                        connection,
                    )
                })
            })
        })
        && variables
            .iter()
            .filter_map(|v| v["optionsSql"].as_str())
            .all(|sql| read_only(sql, connection))
}

fn variables_of(dashboard: &Value) -> Vec<Value> {
    dashboard["variables"]
        .as_array()
        .cloned()
        .unwrap_or_default()
}

pub fn list_dashboards(known: &HashMap<String, String>) -> Result<Vec<Value>, String> {
    let config = config::load();
    let mut list = Vec::new();
    for (id, path) in files()? {
        let bytes = match std::fs::read(path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => {
                log::warn!("Dashboard {id} ist nicht lesbar: {error}");
                list.push(json!({"id": id, "stamp": ""}));
                continue;
            }
        };
        let stamp = stamp(&bytes);
        if known.get(&id) == Some(&stamp) {
            list.push(json!({"id": id, "stamp": stamp}));
        } else if let Some(mut value) = parse(&id, &bytes) {
            value["trusted"] = json!(trusted(&value, &config));
            value["stamp"] = json!(stamp);
            list.push(value);
        }
    }
    list.sort_by_key(|value| value["createdAt"].as_i64().unwrap_or(0));
    Ok(list)
}

#[tauri::command]
pub async fn mcp_dashboards(known: HashMap<String, String>) -> Result<Vec<Value>, String> {
    blocking(move || list_dashboards(&known)).await
}

#[tauri::command]
pub fn mcp_dashboard_save(dashboard: Value) -> Result<String, String> {
    let id = dashboard["id"].as_str().unwrap_or("");
    let connection_id = dashboard["connectionId"].as_str().unwrap_or("");
    if connection_id.is_empty()
        || !dashboard["datasets"].is_array()
        || !dashboard["widgets"].is_array()
    {
        return Err("Ungültiges Dashboard-Format".into());
    }
    let own = dashboard["own"] == true;
    let created = std::fs::read(path_of(id)?)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|old| old["createdAt"].as_i64())
        .or_else(|| dashboard["createdAt"].as_i64())
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());
    let design = validate_design(dashboard.get("design"))?;
    let pages = validate_pages(dashboard.get("pages"))?;
    let theme = validate_theme(dashboard.get("theme"))?;
    let mut out = json!({
        "id": id,
        "connectionId": connection_id,
        "name": dashboard["name"].as_str().unwrap_or("Dashboard"),
        "refreshSec": dashboard["refreshSec"].as_u64().unwrap_or(0),
        "createdAt": created,
        "design": design,
        "pages": pages,
        "theme": theme,
        "datasets": dashboard["datasets"],
        "widgets": dashboard["widgets"],
        "variables": dashboard["variables"].as_array().cloned().unwrap_or_default(),
    });
    let compare = sources::clean(&dashboard["compare"]);
    if !compare.is_empty() {
        out["compare"] = json!(compare);
    }
    if own {
        out["own"] = json!(true);
        if let Some(database) = text(&dashboard, "database") {
            out["database"] = json!(database);
        }
    }
    write(&out)
}

#[tauri::command]
pub fn mcp_dashboard_delete(id: String) -> Result<(), String> {
    remove_file(&id)
}

fn validate_design(value: Option<&Value>) -> Result<Value, String> {
    let Some(value) = value.filter(|value| !value.is_null()) else {
        return Ok(Value::Null);
    };
    let css = value["css"]
        .as_str()
        .ok_or("design.css muss ein Text sein.")?;
    let enabled = value["enabled"]
        .as_bool()
        .ok_or("design.enabled muss true/false sein.")?;
    if css.len() > MAX_CSS_BYTES {
        return Err("Das Dashboard-CSS darf höchstens 256 KiB groß sein.".into());
    }
    Ok(json!({"css": css, "enabled": enabled}))
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

pub(super) async fn find_dashboard(
    config: &McpConfig,
    target: &str,
    hint: &str,
) -> Result<(Value, McpConnection), String> {
    let (target, hint) = (target.trim(), hint.trim());
    let mut visible: Vec<(Value, McpConnection)> = load_all()
        .await?
        .into_iter()
        .filter_map(|(value, _)| {
            let connection = dashboard_connection(config, &value)?;
            Some((value, connection))
        })
        .collect();
    let names: Vec<String> = visible
        .iter()
        .map(|(value, _)| value["name"].as_str().unwrap_or("").to_string())
        .collect();
    let known = if names.is_empty() {
        "Es gibt noch keins; action=create legt eins an.".to_string()
    } else {
        format!("Vorhanden: {}.", args::quoted(&names))
    };
    let by_id = |id: &str| visible.iter().position(|(value, _)| value["id"] == id);
    if target.is_empty() {
        let hit = match args::closest(&names, hint)[..] {
            _ if visible.len() == 1 => Some(0),
            _ if server::find_connection(config, hint).is_ok() => None,
            [index] => Some(index),
            _ => by_id(hint),
        };
        return match hit {
            Some(index) => Ok(visible.swap_remove(index)),
            None => Err(format!("dashboard fehlt. {known}")),
        };
    }
    if let Some(index) = by_id(target) {
        return Ok(visible.swap_remove(index));
    }
    let mut hits = args::closest(&names, target);
    if hits.len() != 1 && !hint.is_empty() {
        let near: Vec<usize> = hits
            .iter()
            .copied()
            .filter(|index| {
                let connection = &visible[*index].1;
                connection.id == hint || args::same_name(&connection.name, hint)
            })
            .collect();
        if near.len() == 1 {
            hits = near;
        } else if server::find_connection(config, hint).is_err() {
            hits = args::closest(&names, &format!("{hint} {target}"));
            if hits.is_empty() {
                hits = args::closest(&names, hint);
            }
        }
    }
    if hits.is_empty() {
        hits.extend(renamed(&visible, target));
    }
    match hits.as_slice() {
        [index] => Ok(visible.swap_remove(*index)),
        [] => Err(format!("Dashboard '{target}' nicht gefunden. {known}")),
        many => Err(format!(
            "Name '{target}' ist mehrdeutig, Id angeben: {}",
            many.iter()
                .map(|index| format!(
                    "{} ('{}', {})",
                    visible[*index].0["id"].as_str().unwrap_or(""),
                    names[*index],
                    visible[*index].1.name
                ))
                .collect::<Vec<_>>()
                .join(", ")
        )),
    }
}

fn is_named(id: &Value, name: &str, target: &str) -> bool {
    *id == target.trim() || args::same_name(name, target)
}

fn is_meant(id: &Value, name: &str, target: &str) -> bool {
    is_named(id, name, target) || args::same_words(name, target)
}

static RENAMED: Mutex<Vec<(String, Value)>> = Mutex::new(Vec::new());
const RENAMES_KEPT: usize = 20;
const NEW_CHART: &str = " Soll er neu dazu: denselben Aufruf mit sql und type noch einmal senden, type=stat für eine Zahl, sonst bars, column, line, donut oder table.";

fn remember_name(name: &str, id: &Value) {
    let mut list = RENAMED.lock().unwrap_or_else(|error| error.into_inner());
    list.push((name.to_string(), id.clone()));
    let extra = list.len().saturating_sub(RENAMES_KEPT);
    list.drain(..extra);
}

fn renamed(visible: &[(Value, McpConnection)], target: &str) -> Option<usize> {
    let list = RENAMED.lock().unwrap_or_else(|error| error.into_inner());
    let names: Vec<String> = list.iter().map(|(name, _)| name.clone()).collect();
    let (_, id) = &list[*args::closest(&names, target).last()?];
    visible.iter().position(|(value, _)| value["id"] == *id)
}

fn repeats_name(dashboard: &Value, args: &Value, target: &str) -> bool {
    let wanted = server::arg_str(args, "name");
    let current = dashboard["name"].as_str().unwrap_or("");
    let given = args["charts"].as_array().into_iter().flatten();
    if given.clone().next().is_none() {
        let others = args::SETTINGS.iter().any(|key| args.get(*key).is_some());
        return others && wanted == target && wanted != current;
    }
    same_name(wanted, target)
        || same_name(&format!("{target} {wanted}"), current)
        || args::mistyped(wanted, current)
        || given
            .filter_map(|chart| chart["title"].as_str())
            .chain(chart_titles(dashboard).iter().map(String::as_str))
            .any(|title| same_name(title, wanted))
}

fn unclear_name(dashboard: &Value, args: &Value) -> Option<String> {
    let [chart] = args["charts"].as_array()?.as_slice() else {
        return None;
    };
    let target = ["id", "chart", "title"]
        .iter()
        .find_map(|key| text(chart, key))?;
    let widget = &dashboard["widgets"][find_widget(dashboard, target).ok()?];
    let (name, wanted) = (&dashboard["name"], server::arg_str(args, "name"));
    let title = widget_title(dashboard, widget);
    let single = json!({"action": "update_chart", "dashboard": name, "chart": title, "spec": {"title": wanted}});
    let whole = json!({"action": "update", "dashboard": name, "name": wanted});
    Some(format!(
        "Nichts geändert, weil name das ganze Dashboard umbenennt. Soll der Chart '{title}' so heißen: {single}. Soll das Dashboard so heißen: {whole}, ohne charts."
    ))
}

pub(crate) async fn mentioned(config: &McpConfig, text: &str) -> Option<String> {
    let mut names: Vec<String> = server::exposed(config)
        .map(|connection| connection.name.clone())
        .collect();
    for (dashboard, _) in load_all().await.ok()? {
        if dashboard_connection(config, &dashboard).is_none() {
            continue;
        }
        names.extend(chart_titles(&dashboard));
        names.extend(dashboard["name"].as_str().map(str::to_string));
    }
    args::mentioned(text, names)
}

fn dashboard_connection(config: &McpConfig, value: &Value) -> Option<McpConnection> {
    let id = value["connectionId"].as_str()?;
    let connection = server::exposed(config).find(|connection| connection.id == id)?;
    server::with_database(connection, value).ok()
}

fn compare_of(
    config: &McpConfig,
    home: &McpConnection,
    value: Option<&Value>,
) -> Result<Vec<Value>, String> {
    let all = sources::parse(config, value, sources::MAX_SOURCES, "compare")?;
    let others: Vec<Value> = all
        .into_iter()
        .filter(|source| {
            source["connectionId"] != json!(home.id)
                || source.get("database").is_some()
                || source.get("schema").is_some()
        })
        .collect();
    if others.len() >= sources::MAX_SOURCES {
        return Err(format!(
            "compare: maximal {} weitere Datenbanken.",
            sources::MAX_SOURCES - 1
        ));
    }
    Ok(others)
}

fn sql_connection<'a>(config: &'a McpConfig, target: &str) -> Result<&'a McpConnection, String> {
    let connection = server::find_connection(config, target)?;
    if !server::sql_family(connection.kind) {
        return Err(format!(
            "Dashboards brauchen eine SQL-Verbindung, '{}' ist keine.",
            connection.name
        ));
    }
    Ok(connection)
}

fn chart_titles(dashboard: &Value) -> Vec<String> {
    let widgets = dashboard["widgets"].as_array().into_iter().flatten();
    widgets
        .map(|widget| {
            Some(widget_title(dashboard, widget))
                .filter(|title| !title.is_empty())
                .unwrap_or_else(|| widget["id"].as_str().unwrap_or("").to_string())
        })
        .collect()
}

fn find_widget(dashboard: &Value, target: &str) -> Result<usize, String> {
    let widgets = dashboard["widgets"]
        .as_array()
        .map_or(&[][..], Vec::as_slice);
    let target = target.trim();
    if let Some(index) = widgets
        .iter()
        .position(|w| w["id"].as_str() == Some(target))
    {
        return Ok(index);
    }
    let titles = chart_titles(dashboard);
    let known = if titles.is_empty() {
        "Das Dashboard hat noch keine Charts.".to_string()
    } else {
        format!("Vorhanden: {}.", args::quoted(&titles))
    };
    if target.is_empty() {
        return Err(format!("chart fehlt. {known}"));
    }
    match args::closest(&titles, target).as_slice() {
        [index] => Ok(*index),
        [] => Err(format!("Chart '{target}' nicht gefunden. {known}")),
        many => Err(format!(
            "Titel '{target}' ist mehrdeutig, Chart-Id angeben: {}",
            many.iter()
                .map(|index| format!(
                    "{} ('{}')",
                    widgets[*index]["id"].as_str().unwrap_or(""),
                    titles[*index]
                ))
                .collect::<Vec<_>>()
                .join(", ")
        )),
    }
}

fn new_chart(
    dashboard: &Value,
    target: &str,
    spec: &Map<String, Value>,
    by_title: bool,
) -> Option<Map<String, Value>> {
    let given = |key: &str| spec.get(key).is_some_and(|value| !value.is_null());
    if target.trim().is_empty()
        || !by_title && !given("type")
        || !["sql", "builder", "text", "code"].into_iter().any(given)
    {
        return None;
    }
    let titled = optional_text(spec, "title").ok().flatten();
    if let Ok(index) = find_widget(dashboard, target) {
        let widget = &dashboard["widgets"][index];
        let known = widget_title(dashboard, widget);
        let named = is_meant(&widget["id"], &known, target) || args::mistyped(target, &known);
        if named
            || !titled
                .as_ref()
                .is_some_and(|title| same_name(title, target))
        {
            return None;
        }
    }
    let mut spec = spec.clone();
    if titled.is_none() {
        spec.insert("title".into(), json!(target.trim()));
    }
    Some(spec)
}

fn with_query(config: &McpConfig, dashboard: &Value, target: &str, error: String) -> String {
    if !["SQL-Fehler", FILTER_PLACE, "fehlt im Ergebnis"]
        .iter()
        .any(|part| error.contains(part))
    {
        return error;
    }
    let shown = sources::redacted(config, dashboard);
    let Ok(index) = find_widget(&shown, target) else {
        return error;
    };
    let chart = flatten(&shown, &shown["widgets"][index], &[]);
    let Some((key, query)) = ["sql", "builder"].iter().find_map(|key| {
        chart
            .get(*key)
            .filter(|query| !query.is_null())
            .map(|query| (key, query))
    }) else {
        return error;
    };
    let query = json!({ *key: query }).to_string();
    if query.chars().count() > MAX_SHOWN_QUERY {
        return format!("{error}\nDie bisherige Abfrage zeigt action=get mit chart.");
    }
    format!("{error}\nBisher läuft der Chart mit {query}. Davon nur das Nötige ändern und mit action=update_chart noch einmal senden.")
}

fn dataset_of<'a>(dashboard: &'a Value, widget: &Value) -> Option<&'a Value> {
    let id = widget["datasetId"].as_str()?;
    dashboard["datasets"]
        .as_array()?
        .iter()
        .find(|dataset| dataset["id"].as_str() == Some(id))
}

fn widget_title(dashboard: &Value, widget: &Value) -> String {
    if let Some(title) = text(widget, "title")
        .or_else(|| dataset_of(dashboard, widget).and_then(|d| text(d, "name")))
    {
        return title.to_string();
    }
    block_of(widget)
        .and_then(|block| text(block, "text"))
        .and_then(|body| body.lines().map(str::trim).find(|line| !line.is_empty()))
        .map(|line| {
            line.trim_start_matches(['#', '>', '*', '-', ' '])
                .chars()
                .take(40)
                .collect()
        })
        .unwrap_or_default()
}

struct Shape {
    dimension: Option<String>,
    dimension2: Option<String>,
    metrics: Vec<String>,
    date: bool,
    timed: bool,
}

fn shape_of(dataset: &Value) -> Shape {
    if dataset["mode"] == "expert" {
        let mapping = &dataset["mapping"];
        let dimension = text(mapping, "dimension").map(str::to_string);
        return Shape {
            timed: dimension.is_some(),
            dimension,
            dimension2: text(mapping, "dimension2").map(str::to_string),
            metrics: strings(&mapping["metrics"]),
            date: text(mapping, "dateColumn").is_some(),
        };
    }
    let simple = &dataset["simple"];
    let count = simple["metrics"]
        .as_array()
        .map(|list| {
            list.iter()
                .filter(|m| m["agg"] == "count" || text(m, "column").is_some())
                .count()
        })
        .unwrap_or(0);
    let dimension = simple["dimension"]["column"]
        .as_str()
        .map(|_| "dim".to_string());
    Shape {
        timed: dimension.is_some()
            && text(&simple["dimension"], "bucket").is_some_and(|bucket| bucket != "none"),
        dimension,
        dimension2: text(simple, "dimension2").map(|_| "dim2".to_string()),
        metrics: (0..count).map(|i| format!("m{i}")).collect(),
        date: text(simple, "dateColumn").is_some(),
    }
}

fn strings(value: &Value) -> Vec<String> {
    value
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn check_shape(kind: &Kind, shape: &Shape, period: &str) -> Result<(), String> {
    let name = kind.name;
    match kind.dim {
        "required" if shape.dimension.is_none() => {
            return Err(format!(
                "'{name}' braucht dimension (Kategorie-/Zeitspalte)."
            ))
        }
        "two" if shape.dimension.is_none() || shape.dimension2.is_none() => {
            return Err(format!(
                "'{name}' braucht dimension und dimension2 ({}).",
                if name == "sankey" {
                    "Quelle und Ziel"
                } else {
                    "Zeilen und Spalten"
                }
            ))
        }
        "none" if shape.dimension.is_some() => {
            return Err(format!("'{name}' funktioniert nur ohne dimension."))
        }
        _ => {}
    }
    if name == "kpi" && !shape.timed && !shape.date {
        return Err(
            "'kpi' zeigt immer Sparkline und Trend: setze dimension auf eine Zeitspalte (Tag/Woche/Monat, ORDER BY; im builder {field, bucket}) oder dateColumn. Eine einzelne Zahl ohne Verlauf ist type=stat."
                .into(),
        );
    }
    if shape.dimension2.is_some() && !SERIES_KINDS.contains(&name) {
        return Err(format!(
            "dimension2 wirkt nur bei {}, nicht bei '{name}'.",
            SERIES_KINDS.join(", ")
        ));
    }
    let (min, max) = kind.metrics;
    let count = shape.metrics.len();
    if count < min || count > max {
        return Err(format!(
            "'{name}' braucht {} metrics, erhalten {count}.",
            if min == max {
                min.to_string()
            } else {
                format!("{min} bis {max}")
            }
        ));
    }
    if period != "all" && !shape.date {
        return Err(format!(
            "period '{period}' braucht dateColumn (Datumsspalte im Ergebnis)."
        ));
    }
    Ok(())
}

fn check_options(
    kind: &Kind,
    base: &Map<String, Value>,
    patch: Option<&Value>,
    metrics: &[String],
) -> Result<Map<String, Value>, String> {
    let mut allowed: Vec<&str> = kind.options.split(' ').collect();
    allowed.extend(STYLE_OPTIONS);
    let valid = |key: &str| key == "metricKeys" || allowed.contains(&key);
    let mut options: Map<String, Value> = base
        .iter()
        .filter(|(key, value)| {
            valid(key)
                && (*key != "metricKeys"
                    || strings(value).iter().all(|name| metrics.contains(name)))
        })
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    let patch = match patch {
        None | Some(Value::Null) => Map::new(),
        Some(Value::Object(map)) => map.clone(),
        Some(_) => return Err("options muss ein Objekt sein.".into()),
    };
    for (key, mut value) in patch {
        if value.is_null() {
            options.remove(&key);
            continue;
        }
        if key == "colors" || key == "thresholds" || key == "background" {
            value = check_style_colors(&key, value)?;
        }
        if key == "columns" {
            value = check_columns(value)?;
        }
        if key == "unit" || key == "targetLabel" {
            if let Some(unit) = value.as_str() {
                value = json!(unit.trim());
            }
        }
        if !valid(&key) {
            return Err(format!(
                "Option '{key}' gibt es bei '{}' nicht. Möglich: {}, metricKeys",
                kind.name,
                allowed.join(", ")
            ));
        }
        let ok = match key.as_str() {
            "colorOffset" => value.as_i64().is_some_and(|n| (0..=7).contains(&n)),
            "curve" => matches!(value.as_str(), Some("monotone" | "linear")),
            "align" => matches!(value.as_str(), Some("left" | "center" | "right")),
            "sortBy" => matches!(value.as_str(), Some("none" | "asc" | "desc")),
            "compare" => matches!(value.as_str(), Some("none" | "previous" | "year")),
            "headline" => matches!(
                value.as_str(),
                Some("auto" | "total" | "last" | "average" | "max" | "min")
            ),
            "unit" => value
                .as_str()
                .is_some_and(|unit| (1..=8).contains(&unit.chars().count())),
            "decimals" => value.as_i64().is_some_and(|n| (0..=4).contains(&n)),
            "target" | "yMin" | "yMax" => value.as_f64().is_some_and(f64::is_finite),
            "prefix" => value.as_str().is_some_and(|text| {
                !text.trim().is_empty() && (1..=8).contains(&text.chars().count())
            }),
            "colors" | "thresholds" | "background" | "columns" => true,
            "template" => value
                .as_str()
                .is_some_and(|text| text.chars().count() <= MAX_BLOCK_TEXT),
            "targetLabel" => value
                .as_str()
                .is_some_and(|label| label.chars().count() <= MAX_TARGET_LABEL),
            "metricKeys" => value
                .as_array()
                .is_some_and(|list| !list.is_empty() && list.iter().all(|v| v.is_string())),
            _ => value.is_boolean(),
        };
        if !ok {
            return Err(format!(
                "Option '{key}': {}",
                match key.as_str() {
                    "colorOffset" => "Ganzzahl 0 bis 7 (Startfarbe der Palette)",
                    "curve" => "'monotone' oder 'linear'",
                    "align" => "'left', 'center' oder 'right'",
                    "sortBy" => "'none', 'asc' oder 'desc'",
                    "compare" => "'none', 'previous' oder 'year'",
                    "headline" => "'auto', 'total', 'last', 'average', 'max' oder 'min'",
                    "unit" => "Text mit 1 bis 8 Zeichen",
                    "decimals" => "Ganzzahl 0 bis 4",
                    "target" => "Zahl (Ziel- bzw. Referenzwert)",
                    "yMin" | "yMax" => "Zahl (Grenze der Werteachse)",
                    "prefix" => "Text mit 1 bis 8 Zeichen vor dem Wert",
                    "template" => "Text mit höchstens 20000 Zeichen",
                    "targetLabel" => "Text mit höchstens 40 Zeichen",
                    "metricKeys" => "nicht-leere Liste von metrics",
                    _ => "true oder false",
                }
            ));
        }
        options.insert(key, value);
    }
    if let (Some(low), Some(high)) = (
        options.get("yMin").and_then(Value::as_f64),
        options.get("yMax").and_then(Value::as_f64),
    ) {
        if low >= high {
            return Err(format!("yMin ({low}) muss kleiner als yMax ({high}) sein."));
        }
    }
    if let Some(keys) = options.get("metricKeys") {
        if let Some(missing) = strings(keys).into_iter().find(|k| !metrics.contains(k)) {
            return Err(format!("metricKeys: '{missing}' ist keine der metrics."));
        }
    }
    Ok(options)
}

fn short_text(value: &Value, max: usize) -> Option<String> {
    value
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty() && text.chars().count() <= max)
        .map(str::to_string)
}

const MAX_STAGES: usize = 12;

fn check_columns(value: Value) -> Result<Value, String> {
    let map = value.as_object().ok_or(
        "Option 'columns': Objekt {\"Spalte\": {label, prefix, unit, decimals, thresholds, badges, style, stages, max, sub, row, hidden, detail, total}}",
    )?;
    if map.len() > MAX_COLUMN_FORMATS {
        return Err(format!(
            "Option 'columns': höchstens {MAX_COLUMN_FORMATS} Spalten."
        ));
    }
    let mut out = Map::new();
    for (name, format) in map {
        if name.trim().is_empty() || name.chars().count() > MAX_NAME_CHARS {
            return Err(format!(
                "columns: Spaltenname '{}' muss 1 bis {MAX_NAME_CHARS} Zeichen haben.",
                shorten(name)
            ));
        }
        let fields = format
            .as_object()
            .ok_or_else(|| format!("columns.{name} muss ein Objekt sein."))?;
        let mut clean = Map::new();
        for (key, field) in fields {
            if field.is_null() {
                continue;
            }
            let at = format!("columns.{name}.{key}");
            let checked = match key.as_str() {
                "label" => json!(short_text(field, MAX_PAGE_NAME)
                    .ok_or_else(|| format!("{at}: Text mit 1 bis {MAX_PAGE_NAME} Zeichen"))?),
                "prefix" | "unit" => json!(short_text(field, 8)
                    .ok_or_else(|| format!("{at}: Text mit 1 bis 8 Zeichen"))?),
                "sub" => json!(short_text(field, MAX_NAME_CHARS)
                    .ok_or_else(|| format!("{at}: Name einer Ergebnisspalte"))?),
                "decimals" => json!(field
                    .as_i64()
                    .filter(|n| (0..=4).contains(n))
                    .ok_or_else(|| format!("{at}: Ganzzahl 0 bis 4"))?),
                "style" => match field.as_str() {
                    Some(style @ ("text" | "badge" | "dot" | "steps")) => json!(style),
                    _ => return Err(format!("{at}: 'text', 'badge', 'dot' oder 'steps'")),
                },
                "stages" => {
                    let list = field
                        .as_array()
                        .filter(|list| (1..=MAX_STAGES).contains(&list.len()))
                        .ok_or_else(|| format!("{at}: Liste mit 1 bis {MAX_STAGES} Stufen"))?;
                    json!(list
                        .iter()
                        .map(|stage| short_text(stage, MAX_NAME_CHARS))
                        .collect::<Option<Vec<_>>>()
                        .ok_or_else(|| format!("{at}: jede Stufe als Text"))?)
                }
                "max" => json!(field
                    .as_i64()
                    .filter(|n| (1..=MAX_STAGES as i64).contains(n))
                    .ok_or_else(|| format!("{at}: Ganzzahl 1 bis {MAX_STAGES}"))?),
                "total" => match field.as_str() {
                    Some(total @ ("sum" | "avg" | "min" | "max" | "count")) => json!(total),
                    _ => return Err(format!("{at}: 'sum', 'avg', 'min', 'max' oder 'count'")),
                },
                "row" | "hidden" | "detail" => json!(field
                    .as_bool()
                    .ok_or_else(|| format!("{at}: true oder false"))?),
                "thresholds" => check_style_colors("thresholds", field.clone())
                    .map_err(|error| format!("{at}: {error}"))?,
                "badges" => check_style_colors("colors", field.clone())
                    .map_err(|error| format!("{at} (Wert -> Farbe): {error}"))?,
                other => {
                    return Err(format!(
                        "columns.{name}: Feld '{other}' gibt es nicht. Möglich: label, prefix, unit, decimals, thresholds, badges, style, stages, max, sub, row, hidden, detail, total"
                    ))
                }
            };
            clean.insert(key.clone(), checked);
        }
        out.insert(name.clone(), Value::Object(clean));
    }
    Ok(Value::Object(out))
}

fn check_style_colors(key: &str, value: Value) -> Result<Value, String> {
    match key {
        "background" => Ok(json!(check_color(&value, "background")?)),
        "colors" => {
            let map = value
                .as_object()
                .ok_or("Option 'colors': Objekt {\"Reihen- oder Kategoriename\": Farbe}")?;
            if map.len() > MAX_NAMED_COLORS {
                return Err(format!(
                    "Option 'colors': höchstens {MAX_NAMED_COLORS} Einträge."
                ));
            }
            let mut out = Map::new();
            for (name, color) in map {
                if name.trim().is_empty() || name.chars().count() > MAX_NAME_CHARS {
                    return Err(format!(
                        "Option 'colors': Name '{}' muss 1 bis {MAX_NAME_CHARS} Zeichen haben.",
                        shorten(name)
                    ));
                }
                out.insert(
                    name.clone(),
                    json!(check_color(color, &format!("colors.{name}"))?),
                );
            }
            Ok(Value::Object(out))
        }
        _ => {
            let list = value
                .as_array()
                .ok_or("Option 'thresholds': Liste [{\"value\": Zahl, \"color\": Farbe}]")?;
            if list.len() > MAX_THRESHOLDS {
                return Err(format!(
                    "Option 'thresholds': höchstens {MAX_THRESHOLDS} Schwellwerte."
                ));
            }
            let mut steps = list
                .iter()
                .map(|step| {
                    let value = step["value"]
                        .as_f64()
                        .filter(|n| n.is_finite())
                        .ok_or("thresholds: jeder Eintrag braucht value als Zahl.")?;
                    let color = check_color(&step["color"], "thresholds.color")?;
                    Ok((value, color))
                })
                .collect::<Result<Vec<_>, String>>()?;
            steps.sort_by(|a, b| a.0.total_cmp(&b.0));
            Ok(json!(steps
                .into_iter()
                .map(|(value, color)| json!({"value": value, "color": color}))
                .collect::<Vec<_>>()))
        }
    }
}

fn rect(widget: &Value) -> (i64, i64, i64, i64) {
    let n = |key: &str| widget[key].as_i64().unwrap_or(0);
    (n("x"), n("y"), n("w"), n("h"))
}

fn overlaps(a: (i64, i64, i64, i64), b: (i64, i64, i64, i64)) -> bool {
    a.0 < b.0 + b.2 && a.0 + a.2 > b.0 && a.1 < b.1 + b.3 && a.1 + a.3 > b.1
}

fn free(others: &[Value], area: (i64, i64, i64, i64)) -> bool {
    others.iter().all(|other| !overlaps(area, rect(other)))
}

fn place(others: &[Value], w: i64, h: i64) -> (i64, i64) {
    let bottom = others
        .iter()
        .map(|o| rect(o).1 + rect(o).3)
        .max()
        .unwrap_or(0);
    for y in 0..=bottom {
        for x in 0..=GRID_COLS - w {
            if free(others, (x, y, w, h)) {
                return (x, y);
            }
        }
    }
    (0, bottom)
}

fn layout(
    name: &str,
    (size, (min_w, min_h)): ((i64, i64), (i64, i64)),
    spec: &Map<String, Value>,
    others: &[Value],
    notes: &mut Vec<String>,
) -> Result<(i64, i64, i64, i64), String> {
    let int = |key: &str| -> Result<Option<i64>, String> {
        match spec.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(value) => value
                .as_i64()
                .map(Some)
                .ok_or_else(|| format!("{key} muss eine Ganzzahl sein.")),
        }
    };
    let w = int("w")?.unwrap_or(size.0);
    let h = int("h")?.unwrap_or(size.1);
    if !(min_w..=GRID_COLS).contains(&w) {
        return Err(format!("w für '{name}' muss {min_w} bis {GRID_COLS} sein."));
    }
    if !(min_h..=MAX_H).contains(&h) {
        return Err(format!("h für '{name}' muss {min_h} bis {MAX_H} sein."));
    }
    let (x, y) = match (int("x")?, int("y")?) {
        (None, None) => place(others, w, h),
        (x, y) => {
            let x = x.unwrap_or(0);
            let mut y = y.unwrap_or(0);
            if x < 0 || x + w > GRID_COLS {
                return Err(format!(
                    "x muss 0 bis {} sein (Raster hat {GRID_COLS} Spalten, w={w}).",
                    GRID_COLS - w
                ));
            }
            if !(0..=MAX_Y).contains(&y) {
                return Err(format!("y muss 0 bis {MAX_Y} sein."));
            }
            let wanted = y;
            while !free(others, (x, y, w, h)) {
                y += 1;
            }
            if y != wanted {
                notes.push(format!("überlappte, nach y={y} verschoben"));
            }
            (x, y)
        }
    };
    Ok((x, y, w, h))
}

fn technical(name: &str) -> bool {
    let numbered = name
        .strip_prefix('m')
        .is_some_and(|rest| !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()));
    numbered
        || name.contains('_')
        || ["count", "sum", "avg", "min", "max"]
            .iter()
            .any(|word| name.eq_ignore_ascii_case(word))
}

fn design_notes(
    kind: &Kind,
    rows: Option<usize>,
    expert: bool,
    shape: &Shape,
    period: &str,
    options: &Map<String, Value>,
) -> Vec<String> {
    let mut notes = Vec::new();
    let name = kind.name;
    match rows {
        Some(n) if n > 8 && matches!(name, "donut" | "funnel" | "rings") => notes.push(format!(
            "{n} Kategorien sind für {name} zu viele – besser bars oder Top 6 plus „Sonstige“."
        )),
        Some(n) if n > 15 && name == "bars" => notes.push(format!(
            "{n} Balken sind zu viele – besser Top 12 plus „Sonstige“."
        )),
        _ => {}
    }
    if expert {
        let names: Vec<&str> = shape
            .metrics
            .iter()
            .map(String::as_str)
            .filter(|metric| technical(metric))
            .collect();
        if !names.is_empty() {
            notes.push(format!(
                "Spaltennamen {} wirken technisch – lesbare Aliase wie AS \"Umsatz\" werden zu Legende und Achsen.",
                names.join(", ")
            ));
        }
    }
    if matches!(
        options.get("compare").and_then(Value::as_str),
        Some("previous" | "year")
    ) && (!shape.date || period == "all")
    {
        notes.push("compare wirkt nur mit dateColumn und period ≠ all.".into());
    }
    notes
}

fn arrange_pages(widgets: &[Value], pages: &[Value]) -> Vec<Value> {
    if pages.is_empty() {
        return arrange(widgets);
    }
    page_ids(pages)
        .into_iter()
        .flat_map(|id| {
            let group: Vec<Value> = widgets
                .iter()
                .filter(|widget| page_of(widget, pages).as_deref() == Some(id.as_str()))
                .cloned()
                .collect();
            arrange(&group)
        })
        .collect()
}

fn arrange(widgets: &[Value]) -> Vec<Value> {
    let mut sorted = widgets.to_vec();
    sorted.sort_by_key(|widget| {
        let (x, y, _, _) = rect(widget);
        (y, x)
    });
    let mut out = Vec::new();
    let mut y = 0;
    let mut section = Vec::new();
    for mut widget in sorted {
        if !full_width(&widget) {
            section.push(widget);
            continue;
        }
        y = arrange_section(std::mem::take(&mut section), y, &mut out);
        let min_h = block_kind(&widget).map_or(1, |block| block_sizes(block).1 .1);
        let height = widget["h"].as_i64().unwrap_or(1).clamp(min_h, MAX_H);
        widget["x"] = json!(0);
        widget["y"] = json!(y);
        widget["w"] = json!(GRID_COLS);
        widget["h"] = json!(height);
        y += height;
        out.push(widget);
    }
    arrange_section(section, y, &mut out);
    out
}

fn arrange_section(sorted: Vec<Value>, start: i64, out: &mut Vec<Value>) -> i64 {
    let chart = |widget: &Value| widget["chart"].as_str().unwrap_or("").to_string();
    let (tiles, rest): (Vec<Value>, Vec<Value>) = sorted.into_iter().partition(|widget| {
        block_of(widget).is_some() || matches!(chart(widget).as_str(), "kpi" | "gauge" | "stat")
    });
    let tile_height = |widget: &Value| match block_kind(widget) {
        Some(block) => widget["h"]
            .as_i64()
            .unwrap_or(1)
            .clamp(block_sizes(block).1 .1, MAX_H),
        None if chart(widget) == "stat" => 3,
        None => 4,
    };
    let narrow = |widget: &Value| {
        matches!(
            chart(widget).as_str(),
            "donut" | "rings" | "radar" | "bars" | "score"
        )
    };
    let mut rows: Vec<(Vec<Value>, Vec<i64>, i64)> = Vec::new();
    let total = tiles.len();
    let tile_rows = total.div_ceil(4);
    let mut queue = tiles.into_iter();
    for row in 0..tile_rows {
        let count = total / tile_rows + usize::from(row < total % tile_rows);
        let group: Vec<Value> = queue.by_ref().take(count).collect();
        let widths = vec![GRID_COLS / count as i64; count];
        let height = group.iter().map(tile_height).max().unwrap_or(4);
        rows.push((group, widths, height));
    }
    let mut index = 0;
    while index < rest.len() {
        let left = rest.len() - index;
        let widths: Vec<i64> = if left >= 3 && rest[index..index + 3].iter().all(narrow) {
            vec![4, 4, 4]
        } else if left >= 2 {
            match (narrow(&rest[index]), narrow(&rest[index + 1])) {
                (false, true) => vec![8, 4],
                (true, false) => vec![4, 8],
                _ => vec![6, 6],
            }
        } else {
            vec![GRID_COLS]
        };
        let group = rest[index..index + widths.len()].to_vec();
        let height = group
            .iter()
            .map(|widget| kind(&chart(widget)).map_or(7, |k| k.size.1))
            .max()
            .unwrap_or(7)
            .clamp(7, 9);
        index += widths.len();
        rows.push((group, widths, height));
    }
    let mut y = start;
    for (group, widths, height) in rows {
        let mut x = 0;
        for (mut widget, w) in group.into_iter().zip(widths) {
            widget["x"] = json!(x);
            widget["y"] = json!(y);
            widget["w"] = json!(w);
            widget["h"] = json!(height);
            x += w;
            out.push(widget);
        }
        y += height;
    }
    y
}

fn empty_simple() -> Value {
    json!({
        "schema": "", "table": "", "join": null, "joins": [], "dimension": null,
        "dimension2": null,
        "metrics": [{"id": new_id(), "agg": "count", "column": null, "label": "Anzahl"}],
        "filters": [], "dateColumn": null, "sort": "dimension", "limit": 50
    })
}

fn flatten(dashboard: &Value, widget: &Value, pages: &[Value]) -> Map<String, Value> {
    let dataset = dataset_of(dashboard, widget);
    let mut out = Map::new();
    out.insert("id".into(), widget["id"].clone());
    let block = block_of(widget);
    out.insert(
        "type".into(),
        block.map_or_else(|| widget["chart"].clone(), |b| b["type"].clone()),
    );
    out.insert("title".into(), json!(widget_title(dashboard, widget)));
    if let Some(subtitle) = text(widget, "subtitle") {
        out.insert("subtitle".into(), json!(subtitle));
    }
    if let Some(page) = page_of(widget, pages) {
        out.insert("page".into(), json!(page));
    }
    if let Some(block) = block {
        for key in BLOCK_KEYS {
            let stored = if *key == "targetPage" { "page" } else { key };
            if let Some(value) = block.get(stored).filter(|value| !value.is_null()) {
                let value = match (*key, value.as_str()) {
                    ("src", Some(src)) => json!(compact_image(src)),
                    _ => value.clone(),
                };
                out.insert((*key).into(), value);
            }
        }
        if block["type"] == "app" {
            out.insert("code".into(), app::code_hint(widget));
            out.insert("data".into(), app::describe_data(dashboard, widget));
            out.insert("period".into(), widget["period"].clone());
        }
        for key in ["x", "y", "w", "h"] {
            out.insert(key.into(), widget[key].clone());
        }
        return out;
    }
    match dataset {
        Some(dataset) if dataset["mode"] == "expert" => {
            let mapping = &dataset["mapping"];
            out.insert("sql".into(), dataset["sql"].clone());
            for key in ["dimension", "dimension2", "metrics", "dateColumn"] {
                out.insert(key.into(), mapping[key].clone());
            }
        }
        Some(dataset) => {
            out.insert(
                "builder".into(),
                builder::describe_builder(&dataset["simple"]),
            );
        }
        None => {}
    }
    let mut pinned = dataset
        .map(|dataset| sources::specs(&dataset["sources"]))
        .unwrap_or_default();
    match pinned.len() {
        0 => {}
        1 => {
            out.insert("connection".into(), pinned.remove(0));
        }
        _ => {
            out.insert("connection".into(), json!(pinned));
        }
    }
    out.insert("period".into(), widget["period"].clone());
    out.insert(
        "options".into(),
        widget.get("options").cloned().unwrap_or(json!({})),
    );
    for key in ["x", "y", "w", "h"] {
        out.insert(key.into(), widget[key].clone());
    }
    out
}

struct Built {
    widget: Value,
    datasets: Vec<Value>,
    report: String,
    check: Option<app::Check>,
}

fn cosmetic(key: &str) -> bool {
    let key = key.to_lowercase();
    ["chart_type", "width", "height"].contains(&key.as_str())
        || ["label", "axis", "legend", "tooltip"]
            .iter()
            .any(|word| key.contains(word))
}

fn spec_object(value: &Value, known: Option<&str>) -> Result<Map<String, Value>, String> {
    let mut map = value
        .as_object()
        .cloned()
        .ok_or("Chart-Spezifikation muss ein Objekt sein.")?;
    for (alias, key) in SPEC_ALIASES {
        if !map.contains_key(*key) {
            if let Some(value) = map.remove(*alias) {
                map.insert((*key).into(), value);
            }
        }
    }
    args::apply_filter(&mut map, known);
    for (alias, key, sizes) in [("width", "w", 3..=GRID_COLS), ("height", "h", 5..=MAX_H)] {
        let size = map.get(alias).and_then(Value::as_i64);
        if let Some(size) = size.filter(|size| sizes.contains(size) && !map.contains_key(key)) {
            map.remove(alias);
            map.insert(key.into(), json!(size));
        }
    }
    for (axis, key) in [("x", "dimension"), ("y", "metrics")] {
        let named = match map.get(axis) {
            Some(Value::String(name)) => name.trim().parse::<i64>().is_err(),
            Some(Value::Array(list)) => !list.is_empty() && list.iter().all(Value::is_string),
            _ => false,
        };
        if named && !map.contains_key(key) {
            if let Some(value) = map.remove(axis) {
                map.insert(key.into(), value);
            }
        }
    }
    if let Some(metric @ Value::String(_)) = map.get("metrics") {
        let list = json!([metric]);
        map.insert("metrics".into(), list);
    }
    let flat: Vec<String> = map
        .keys()
        .filter(|key| args::option_field(key))
        .cloned()
        .collect();
    if !flat.is_empty()
        && map
            .get("options")
            .is_none_or(|options| options.is_null() || options.is_object())
    {
        let mut options = match map.remove("options") {
            Some(Value::Object(options)) => options,
            _ => Map::new(),
        };
        for key in flat {
            if let Some(value) = map.remove(&key) {
                options.entry(key).or_insert(value);
            }
        }
        map.insert("options".into(), Value::Object(options));
    }
    if let Some(key) = map
        .keys()
        .find(|key| !SPEC_KEYS.contains(&key.as_str()) && *key != "id" && !cosmetic(key))
    {
        if ["filter", "where", "condition"]
            .iter()
            .any(|word| key.to_lowercase().contains(word))
        {
            return Err(format!(
                "Feld '{key}' gibt es nicht. {FILTER_PLACE}, im builder in builder.filters."
            ));
        }
        return Err(format!(
            "Unbekanntes Feld '{key}'. Erlaubt: {}",
            SPEC_KEYS.join(", ")
        ));
    }
    Ok(map)
}

struct Edit {
    target: String,
    spec: Map<String, Value>,
    by_title: bool,
}

fn chart_edits(args: &Value, dashboard: &Value) -> Result<Vec<Edit>, String> {
    let example =
        json!({"action": "update_chart", "dashboard": "…", "chart": "…", "spec": {"title": "…"}});
    let known = |target: &str| {
        let widget = &dashboard["widgets"][find_widget(dashboard, target).ok()?];
        dataset_of(dashboard, widget)
            .filter(|dataset| dataset["mode"] == "expert")
            .and_then(|dataset| text(dataset, "sql"))
    };
    let Some(list) = args["charts"].as_array().filter(|list| !list.is_empty()) else {
        let target = server::arg_str(args, "chart");
        let spec = match args.get("spec") {
            None | Some(Value::Null) => Map::new(),
            Some(spec) => spec_object(spec, known(target))?,
        };
        if spec.keys().all(|key| cosmetic(key)) {
            return Err(format!(
                "spec mit den zu ändernden Feldern fehlt, z. B. {example}"
            ));
        }
        return Ok(vec![Edit {
            target: target.to_string(),
            spec,
            by_title: false,
        }]);
    };
    list.iter()
        .enumerate()
        .map(|(index, item)| {
            let mut item = item.as_object().cloned().unwrap_or_default();
            let named = ["id", "chart"]
                .iter()
                .filter_map(|key| item.remove(*key))
                .find_map(|name| name.as_str().map(str::to_string));
            let by_title = named.is_none();
            let target = named
                .or_else(|| item.get("title")?.as_str().map(str::to_string))
                .ok_or_else(|| format!(
                    "charts[{index}]: chart (Titel oder Id) fehlt. Je Eintrag chart plus die neuen Werte. Neue Charts fügt action=add_charts hinzu."
                ))?;
            if let Some(Value::Object(spec)) = item.remove("spec") {
                item.extend(spec);
            }
            let spec = spec_object(&Value::Object(item), known(&target))
                .map_err(|error| format!("Chart '{target}': {error}"))?;
            if spec
                .keys()
                .all(|key| cosmetic(key) || by_title && key == "title")
            {
                return Err(format!(
                    "Chart '{target}': neue Werte fehlen. Zum Umbenennen chart (bisheriger Titel) und title (neuer Titel) angeben."
                ));
            }
            Ok(Edit {
                target,
                spec,
                by_title,
            })
        })
        .collect()
}

fn optional_text(spec: &Map<String, Value>, key: &str) -> Result<Option<String>, String> {
    match spec.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if s.trim().is_empty() => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.trim().to_string())),
        Some(_) => Err(format!("{key} muss ein Text sein.")),
    }
}

fn titles(
    spec: &Map<String, Value>,
    base: Option<&Value>,
) -> Result<(String, Option<String>), String> {
    let title = match spec.get("title") {
        Some(_) => optional_text(spec, "title")?.unwrap_or_default(),
        None => base
            .and_then(|w| text(w, "title"))
            .unwrap_or("")
            .to_string(),
    };
    if title.chars().count() > MAX_NAME_CHARS {
        return Err(format!("title ist länger als {MAX_NAME_CHARS} Zeichen."));
    }
    let subtitle = match spec.get("subtitle") {
        Some(_) => optional_text(spec, "subtitle")?,
        None => base.and_then(|w| text(w, "subtitle")).map(str::to_string),
    };
    if subtitle
        .as_ref()
        .is_some_and(|s| s.chars().count() > MAX_NAME_CHARS)
    {
        return Err(format!("subtitle ist länger als {MAX_NAME_CHARS} Zeichen."));
    }
    Ok((title, subtitle))
}

fn widget_page(
    spec: &Map<String, Value>,
    base: Option<&Value>,
    pages: &[Value],
) -> Result<(Option<String>, bool), String> {
    let current = base.and_then(|widget| page_of(widget, pages));
    let first = || page_ids(pages).first().cloned();
    let page = match spec.get("page") {
        Some(value) => resolve_page(pages, value)?.or_else(first),
        None => current.clone().or_else(first),
    };
    let moved =
        base.is_some() && page != current && !spec.contains_key("x") && !spec.contains_key("y");
    Ok((page, moved))
}

fn position(
    spec: &Map<String, Value>,
    base: Option<&Value>,
    (size, min): ((i64, i64), (i64, i64)),
    moved: bool,
) -> Map<String, Value> {
    let mut position = spec.clone();
    let Some(widget) = base else {
        return position;
    };
    for (key, min) in [("w", min.0), ("h", min.1)] {
        if !spec.contains_key(key) {
            let size = widget[key].as_i64().unwrap_or(0).max(min);
            position.insert(key.into(), json!(size));
        }
    }
    if moved {
        return position;
    }
    if !spec.contains_key("y") {
        position.insert("y".into(), widget["y"].clone());
    }
    if !spec.contains_key("x") {
        let w = position.get("w").and_then(Value::as_i64).unwrap_or(size.0);
        let x = widget["x"].as_i64().unwrap_or(0).min(GRID_COLS - w).max(0);
        position.insert("x".into(), json!(x));
    }
    position
}

fn text_tokens(body: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut rest = body;
    while let Some(start) = rest.find("{{") {
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else {
            break;
        };
        let name = after[..end].trim();
        if !name.is_empty()
            && name.chars().all(|c| c.is_alphanumeric() || c == '_')
            && !out.iter().any(|seen| seen == name)
        {
            out.push(name.to_string());
        }
        rest = &after[end + 2..];
    }
    out
}

fn block_fields(block: &str) -> &'static [&'static str] {
    match block {
        "text" => &["text", "align", "variant"],
        "image" => &["text", "src", "fit", "href", "align", "variant"],
        "link" => &["text", "href", "page", "align", "variant"],
        _ => &["text", "align", "variant"],
    }
}

fn spec_key(stored: &str) -> &str {
    if stored == "page" {
        "targetPage"
    } else {
        stored
    }
}

fn build_block(
    block: &'static str,
    spec: &Map<String, Value>,
    base: Option<&Value>,
    peers: &[Value],
    (pages, page): (&[Value], Option<String>),
    moved: bool,
    variables: &[Value],
) -> Result<Built, String> {
    let label = format!("Inhaltsblock '{block}'");
    let data = DATA_KEYS
        .iter()
        .copied()
        .filter(|key| spec.get(*key).is_some_and(|value| !value.is_null()))
        .chain(
            spec.get("options")
                .is_some_and(|o| o.as_object().is_some_and(|m| !m.is_empty()) || o.is_string())
                .then_some("options"),
        )
        .chain(
            spec.get("period")
                .and_then(Value::as_str)
                .filter(|period| *period != "all")
                .map(|_| "period"),
        )
        .collect::<Vec<_>>();
    if !data.is_empty() {
        return Err(format!(
            "{label} zeigt keine Daten: {} weglassen. Für Kennzahlen einen Chart-Typ wählen (chart_types).",
            data.join(", ")
        ));
    }
    let allowed = block_fields(block);
    let mut fields: Map<String, Value> = base
        .and_then(block_of)
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    fields.retain(|key, _| allowed.contains(&key.as_str()));
    let previous_src = fields.get("src").cloned();
    for key in BLOCK_KEYS {
        let stored = if *key == "targetPage" { "page" } else { key };
        let Some(value) = spec.get(*key) else {
            continue;
        };
        if blank(value) {
            fields.remove(stored);
            continue;
        }
        if !allowed.contains(&stored) {
            return Err(format!(
                "Feld '{key}' gibt es bei {label} nicht. Möglich: {}",
                allowed
                    .iter()
                    .map(|key| spec_key(key))
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        let value = if stored == "src" {
            keep_image(value, previous_src.as_ref())
        } else {
            value.clone()
        };
        fields.insert(stored.to_string(), value);
    }
    let mut clean = Map::new();
    clean.insert("type".into(), json!(block));
    for (key, value) in &fields {
        let checked = match key.as_str() {
            "text" => {
                let body = value.as_str().ok_or("text muss ein Text sein.")?;
                let body = if block == "text" {
                    body.trim_matches(['\n', '\r'])
                } else {
                    body.trim()
                };
                let max = if block == "text" {
                    MAX_BLOCK_TEXT
                } else {
                    MAX_NAME_CHARS
                };
                if body.chars().count() > max {
                    return Err(format!("text für {label} ist länger als {max} Zeichen."));
                }
                check_variables(&text_tokens(body), variables)?;
                json!(body)
            }
            "src" => json!(check_image(value, "src")?),
            "href" => json!(check_href(value)?),
            "page" => json!(resolve_page(pages, value)
                .map_err(|e| format!("targetPage: {e}"))?
                .unwrap_or_default()),
            name => {
                let options = BLOCK_CHOICES
                    .iter()
                    .find(|(choice, _)| *choice == name)
                    .map_or(&[][..], |(_, list)| *list);
                let choice = value.as_str().map(str::trim).unwrap_or("");
                if !options.contains(&choice) {
                    return Err(format!("{name} muss {} sein.", options.join(", ")));
                }
                json!(choice)
            }
        };
        clean.insert(key.clone(), checked);
    }
    let has = |key: &str| clean.get(key).is_some_and(|value| !blank(value));
    match block {
        "text" if !has("text") => {
            return Err(format!("{label} braucht text (Markdown)."));
        }
        "image" if !has("src") => {
            return Err(format!(
                "{label} braucht src (data:image/…-URL, z. B. ein SVG-Logo)."
            ));
        }
        "link" if !has("text") || !(has("href") || has("page")) => {
            return Err(format!(
                "{label} braucht text (Beschriftung) und targetPage (Seite des Dashboards) oder href (externe Adresse, beginnt mit https)."
            ));
        }
        _ => {}
    }
    let (title, subtitle) = titles(spec, base)?;
    let sizes = block_sizes(block);
    let position = position(spec, base, sizes, moved);
    let mut notes = Vec::new();
    let (x, y, w, h) = layout(block, sizes, &position, peers, &mut notes)?;
    let id = base
        .and_then(|w| w["id"].as_str())
        .map(str::to_string)
        .unwrap_or_else(new_id);
    let mut widget = json!({
        "id": id,
        "chart": "table",
        "datasetId": null,
        "title": title,
        "period": "all",
        "options": {},
        "x": x, "y": y, "w": w, "h": h,
        "block": clean,
    });
    if let Some(subtitle) = subtitle {
        widget["subtitle"] = json!(subtitle);
    }
    if let Some(page) = &page {
        widget["page"] = json!(page);
    }
    let mut report = format!("\n- block {id} '{title}' {block} at x={x} y={y} w={w} h={h}");
    if let Some(page) = page.filter(|_| pages.len() > 1) {
        report.push_str(&format!(" auf Seite '{}'", page_name(pages, &page)));
    }
    if !notes.is_empty() {
        report.push_str(&format!(" [{}]", notes.join("; ")));
    }
    Ok(Built {
        widget,
        datasets: Vec::new(),
        report,
        check: None,
    })
}

impl Server {
    pub(super) async fn dashboard(
        &mut self,
        config: &McpConfig,
        args: &Value,
    ) -> Result<String, String> {
        let action = server::arg_str(args, "action");
        let started = Instant::now();
        let target = server::arg_str(args, "dashboard");
        let hint = server::arg_str(args, "connection");
        let result = match action {
            "chart_types" if text(args, "chart").and_then(block_type) == Some("app") => {
                return Ok(app::GUIDE.to_string())
            }
            "chart_types" => return Ok(chart_types()),
            "list" if target.trim().is_empty() => return list(config, args).await,
            "get" | "list" => {
                let (dashboard, connection) = match find_dashboard(config, target, hint).await {
                    Err(_) if action == "list" => return list(config, args).await,
                    found => found?,
                };
                if let Some(target) = text(args, "chart") {
                    let widget = &dashboard["widgets"][find_widget(&dashboard, target)?];
                    let code = widget["block"]["code"].as_str().unwrap_or("");
                    return Ok(server::cap(
                        if code.is_empty() {
                            json!(flatten(
                                &sources::redacted(config, &dashboard),
                                widget,
                                &pages_of(&dashboard)
                            ))
                            .to_string()
                        } else {
                            code.to_string()
                        },
                        config.max_chars,
                    ));
                }
                return Ok(server::cap(
                    describe(&sources::redacted(config, &dashboard), &connection),
                    config.max_chars,
                ));
            }
            "create" => self.create(config, args).await,
            "preview" => return self.preview(config, args).await,
            "run" => return self.run_all(config, args).await,
            "joins" => return self.joins(config, args).await,
            "choose" => super::choice::choose(config, args).await,
            edit if EDITS.contains(&edit) => match self.modify(config, args, action).await {
                Err(error) if error == CHANGED => self.modify(config, args, action).await,
                done => done,
            },
            "" => Err(format!("action fehlt. Möglich: {}.", ACTIONS.join(", "))),
            other => Err(format!(
                "Unbekannte action '{other}'. Möglich: {}.",
                ACTIONS.join(", ")
            )),
        };
        match result {
            Ok((connection, name, text)) => {
                let out = Ok(text);
                server::audit(
                    &connection,
                    &format!("dashboard.{action}"),
                    &name,
                    &out,
                    started,
                );
                out
            }
            Err(error) => Err(error),
        }
    }

    async fn create(
        &mut self,
        config: &McpConfig,
        args: &Value,
    ) -> Result<(McpConnection, String, String), String> {
        let name = check_name(server::arg_str(args, "name"))?;
        let hint = server::arg_str(args, "connection").trim();
        let named = text(args, "dashboard");
        let connection = sql_connection(config, hint);
        let split = format!("{hint} {name}");
        let guesses = match named {
            Some(named) => vec![named],
            None if connection.is_err() => vec![split.trim(), name.as_str()],
            None => Vec::new(),
        };
        for known in guesses {
            let Ok((found, _)) = find_dashboard(config, known, "").await else {
                continue;
            };
            let title = found["name"].as_str().unwrap_or("");
            if is_named(&found["id"], title, known) {
                let rename = json!({"action": "update", "dashboard": title, "name": name});
                return Err(format!(
                    "create legt ein neues Dashboard an, '{title}' gibt es schon. Charts hinzufügen: action=add_charts mit dashboard='{title}'.{}",
                    named.map_or(String::new(), |_| format!(
                        " Umbenennen: {rename}. Für ein neues Dashboard dashboard weglassen."
                    ))
                ));
            }
        }
        if let Err(error) = &connection {
            if let Ok((found, _)) = find_dashboard(config, hint, "").await {
                let title = found["name"].as_str().unwrap_or("");
                if is_meant(&found["id"], title, hint) {
                    return Err(format!(
                        "'{hint}' ist ein Dashboard, keine Verbindung. Charts hinzufügen: action=add_charts mit dashboard='{title}'. Für ein neues Dashboard: {error}"
                    ));
                }
            }
        }
        let connection = connection?;
        if load_all().await?.iter().any(|(value, _)| {
            value["connectionId"].as_str() == Some(connection.id.as_str())
                && value["name"].as_str().map(str::to_lowercase) == Some(name.to_lowercase())
        }) {
            return Err(format!(
                "Dashboard '{name}' gibt es für '{}' schon. update/add_charts nutzen oder anderen Namen wählen.",
                connection.name
            ));
        }
        let mut dashboard = json!({
            "id": new_id(),
            "connectionId": connection.id,
            "name": name,
            "refreshSec": refresh(args)?.unwrap_or(0),
            "createdAt": chrono::Utc::now().timestamp_millis(),
            "datasets": [],
            "widgets": [],
            "variables": [],
        });
        dashboard["design"] = validate_design(args.get("design"))?;
        dashboard["pages"] = json!(prepare_pages(args.get("pages"))?);
        let compare = compare_of(config, connection, args.get("compare"))?;
        if !compare.is_empty() {
            dashboard["compare"] = json!(compare);
        }
        let mut theme = args.get("theme").cloned().unwrap_or(Value::Null);
        let remote = text(&theme, "logo").is_some_and(|logo| logo.starts_with("http"));
        if remote {
            theme["logo"] = Value::Null;
        }
        let (theme, mut ignored) = merge_theme(&Value::Null, &theme)?;
        if remote {
            ignored.push("logo (nur data:image/…-URL)".into());
        }
        dashboard["theme"] = theme;
        dashboard["variables"] = json!(
            self.prepare_variables(config, connection, args.get("variables"))
                .await?
        );
        let (reports, checks) = self
            .add_all(config, connection, &mut dashboard, args.get("charts"), true)
            .await?;
        store(dashboard.clone()).await?;
        let rendered = app::render_all(checks, &variables_of(&dashboard)).await;
        Ok((
            connection.clone(),
            name.clone(),
            format!(
                "ok, Dashboard '{name}' angelegt (id {}), {} Charts{}{}. Sichtbar in l8db unter Dashboard von '{}'.{}{}{}{rendered}",
                dashboard["id"].as_str().unwrap_or(""),
                reports.len(),
                match pages_of(&dashboard).len() {
                    0 => String::new(),
                    n => format!(", {n} Seiten ({})", page_list(&pages_of(&dashboard))),
                },
                if compare.is_empty() {
                    String::new()
                } else {
                    format!(
                        ", Vergleich mit {} (action=run prüft jede Datenbank)",
                        sources::labels(&json!(compare))
                    )
                },
                connection.name,
                ignored_note(&ignored),
                if reports.is_empty() {
                    " Es ist noch leer: als Nächstes action=add_charts mit charts=[{type, title, sql}]."
                } else {
                    ""
                },
                reports.join("")
            ),
        ))
    }

    async fn add_all(
        &mut self,
        config: &McpConfig,
        connection: &McpConnection,
        dashboard: &mut Value,
        charts: Option<&Value>,
        optional: bool,
    ) -> Result<(Vec<String>, Vec<app::Check>), String> {
        let specs = match charts {
            None | Some(Value::Null) if optional => Vec::new(),
            Some(Value::Array(list)) if !list.is_empty() || optional => list.clone(),
            _ => {
                return Err(
                    "charts muss eine nicht-leere Liste von Chart-Spezifikationen sein.".into(),
                )
            }
        };
        let current = dashboard["widgets"].as_array().map_or(0, Vec::len);
        if current + specs.len() > MAX_CHARTS {
            return Err(format!("Maximal {MAX_CHARTS} Charts pro Dashboard."));
        }
        let mut reports = Vec::new();
        let mut checks = Vec::new();
        let variables = variables_of(dashboard);
        let pages = pages_of(dashboard);
        for (index, spec) in specs.iter().enumerate() {
            let label = spec
                .get("title")
                .and_then(Value::as_str)
                .filter(|t| !t.trim().is_empty())
                .map(|t| format!("'{t}'"))
                .unwrap_or_else(|| format!("#{}", index + 1));
            let spec = spec_object(spec, None).map_err(|e| format!("Chart {label}: {e}"))?;
            let others = dashboard["widgets"].as_array().cloned().unwrap_or_default();
            let built = if app::is_app(&spec, None) {
                self.build_app(config, connection, dashboard, &spec, None, &others)
                    .await
            } else {
                self.build(config, connection, &spec, None, &others, &variables, &pages)
                    .await
            }
            .map_err(|e| format!("Chart {label}: {e}"))?;
            for dataset in built.datasets {
                push(dashboard, "datasets", dataset);
            }
            push(dashboard, "widgets", built.widget);
            reports.push(built.report);
            checks.extend(built.check);
        }
        Ok((reports, checks))
    }

    async fn build(
        &mut self,
        config: &McpConfig,
        connection: &McpConnection,
        spec: &Map<String, Value>,
        existing: Option<(&Value, Option<&Value>)>,
        others: &[Value],
        variables: &[Value],
        pages: &[Value],
    ) -> Result<Built, String> {
        let base_widget = existing.map(|(widget, _)| widget);
        let base_dataset = existing.and_then(|(_, dataset)| dataset);
        let base_block = base_widget.and_then(block_kind).map(str::to_string);
        let kind_name = optional_text(spec, "type")?
            .or_else(|| base_block.clone())
            .or_else(|| {
                base_widget
                    .and_then(|w| text(w, "chart"))
                    .map(str::to_string)
            })
            .ok_or("type fehlt. Denselben Aufruf mit type noch einmal senden: stat (eine Zahl), bars, column, line, donut oder table; alle zeigt chart_types.")?;
        if let Some(key) = app::KEYS
            .iter()
            .find(|key| spec.get(**key).is_some_and(|value| !value.is_null()))
        {
            return Err(format!(
                "Feld '{key}' gibt es nur bei type app (React oder HTML)."
            ));
        }
        let (page, moved) = widget_page(spec, base_widget, pages)?;
        let peers: Vec<Value> = others
            .iter()
            .filter(|widget| page_of(widget, pages) == page)
            .cloned()
            .collect();
        if let Some(block) = block_type(&kind_name) {
            return build_block(
                block,
                spec,
                base_widget,
                &peers,
                (pages, page),
                moved,
                variables,
            );
        }
        if let Some(key) = BLOCK_KEYS
            .iter()
            .find(|key| spec.get(**key).is_some_and(|value| !value.is_null()))
        {
            return Err(if *key == "align" {
                "align gehört bei Charts in options.align (stat, card).".to_string()
            } else {
                format!(
                    "Feld '{key}' gibt es nur bei Inhaltsblöcken ({}), nicht bei Charts.",
                    block_names().join(", ")
                )
            });
        }
        if base_block.is_some() && !DATA_KEYS.iter().any(|key| spec.contains_key(*key)) {
            return Err(
                "Aus dem Inhaltsblock wird ein Chart: sql oder builder (plus dimension/metrics) mitgeben."
                    .into(),
            );
        }
        let plain_number = kind("stat")?;
        let mut kind = kind(&kind_name)?;
        let (title, subtitle) = titles(spec, base_widget)?;
        let period = match spec.get("period") {
            None => base_widget
                .and_then(|w| text(w, "period"))
                .unwrap_or("all")
                .to_string(),
            Some(_) => optional_text(spec, "period")?.unwrap_or_else(|| "all".into()),
        };
        if !valid_period(&period) {
            return Err(format!(
                "period '{period}' unbekannt. Möglich: {} oder JJJJ-MM-TT..JJJJ-MM-TT",
                PERIODS.join(", ")
            ));
        }
        let data_change = existing.is_none() || DATA_KEYS.iter().any(|key| spec.contains_key(*key));
        let pinned = match spec.get("connection") {
            Some(value) => sources::parse(config, Some(value), sources::MAX_SOURCES, "connection")?,
            None => base_dataset
                .map(|dataset| sources::clean(&dataset["sources"]))
                .unwrap_or_default(),
        };
        let origin = sources::targets(
            config,
            connection,
            &Value::Null,
            &json!({"sources": pinned}),
            false,
        )
        .remove(0);
        let primary = if data_change {
            origin.connection.clone()?
        } else {
            connection.clone()
        };
        let connection = &primary;
        let mut notes = Vec::new();
        let ignored: Vec<&str> = spec
            .keys()
            .map(String::as_str)
            .filter(|key| cosmetic(key))
            .collect();
        if !ignored.is_empty() {
            notes.push(format!("Felder ignoriert: {}", ignored.join(", ")));
        }
        if data_change && !pinned.is_empty() {
            notes.push(format!(
                "Datenbank: {}{}",
                sources::labels(&json!(pinned)),
                if pinned.len() > 1 {
                    ", geprüft wurde die erste, action=run prüft alle"
                } else {
                    ""
                }
            ));
        }
        let mut preview = String::new();
        let mut rows = None;
        let builder_base = base_dataset.filter(|d| {
            d["mode"] == "simple" && d["simple"]["table"].as_str().is_some_and(|t| !t.is_empty())
        });
        let merged = match builder_base {
            Some(base) if !spec.contains_key("sql") && data_change => {
                let mut merged = builder::describe_builder(&base["simple"]);
                if let (Some(target), Some(patch)) = (
                    merged.as_object_mut(),
                    spec.get("builder").and_then(Value::as_object),
                ) {
                    for (key, value) in patch {
                        target.insert(key.clone(), value.clone());
                    }
                }
                for key in ["dimension", "dimension2", "metrics", "dateColumn"] {
                    if let Some(value) = spec.get(key) {
                        merged[key] = value.clone();
                    }
                }
                Some(merged)
            }
            _ => spec
                .get("builder")
                .filter(|value| !value.is_null())
                .cloned(),
        };
        let (dataset, shape) = if let (true, Some(builder_spec)) = (data_change, merged.as_ref()) {
            if spec.contains_key("sql") && spec.contains_key("builder") {
                return Err("Entweder sql oder builder angeben, nicht beides.".into());
            }
            let simple = builder::parse_builder(builder_spec)?;
            let id = base_dataset
                .and_then(|d| d["id"].as_str())
                .map(str::to_string)
                .unwrap_or_else(new_id);
            let dataset = json!({
                "id": id,
                "name": if title.is_empty() { kind.name.to_string() } else { title.clone() },
                "mode": "simple",
                "simple": simple,
                "sql": "",
                "mapping": {"dimension": null, "dimension2": null, "metrics": [], "dateColumn": null},
            });
            check_variables(&builder::dataset_variables(&dataset), variables)?;
            let shape = shape_of(&dataset);
            if kind.name == "kpi" && shape.dimension.is_none() && !shape.date {
                kind = plain_number;
                notes.push(NO_TREND.into());
            }
            check_shape(kind, &shape, &period)?;
            let sql = builder::builder_sql(
                &sources::dataset_for(&dataset, &origin, &origin)["simple"],
                connection.kind,
                variables,
                &Map::new(),
            );
            let mut mapping = Mapping {
                dimension: shape.dimension.clone(),
                dimension2: shape.dimension2.clone(),
                metrics: shape.metrics.clone(),
                date_column: None,
                inherited: Vec::new(),
            };
            let (_, shown, count) = self
                .check_sql(
                    config,
                    connection,
                    kind,
                    &sql,
                    &mut mapping,
                    &mut notes,
                    variables,
                )
                .await?;
            preview = shown;
            rows = Some(count);
            for line in self
                .join_report(config, connection, &dataset["simple"])
                .await
            {
                notes.push(line);
            }
            (Some(dataset), shape)
        } else if data_change {
            let base = base_dataset.filter(|d| d["mode"] == "expert");
            let field = |key: &str| -> Result<Option<String>, String> {
                if spec.contains_key(key) {
                    optional_text(spec, key)
                } else {
                    Ok(base
                        .and_then(|d| text(&d["mapping"], key))
                        .map(str::to_string))
                }
            };
            let sql = match spec.get("sql") {
                Some(_) => optional_text(spec, "sql")?,
                None => base.and_then(|d| text(d, "sql")).map(str::to_string),
            }
            .ok_or(if base_dataset.is_some() && base.is_none() {
                "Chart nutzt den Baukasten der App. builder (Format siehe get) oder sql mitgeben."
            } else {
                "sql fehlt."
            })?;
            let metrics = match spec.get("metrics") {
                None => base
                    .map(|d| strings(&d["mapping"]["metrics"]))
                    .unwrap_or_default(),
                Some(Value::Null) => Vec::new(),
                Some(value @ Value::Array(list)) if list.iter().all(Value::is_string) => {
                    strings(value)
                }
                Some(_) => return Err("metrics muss eine Liste von Spaltennamen sein.".into()),
            };
            let mut mapping = Mapping {
                dimension: field("dimension")?,
                dimension2: field("dimension2")?,
                metrics,
                date_column: field("dateColumn")?,
                inherited: Vec::new(),
            };
            if spec.contains_key("sql") {
                let kept = |key: &str| !spec.contains_key(key);
                mapping.inherited = [
                    mapping.dimension.clone().filter(|_| kept("dimension")),
                    mapping.dimension2.clone().filter(|_| kept("dimension2")),
                ]
                .into_iter()
                .flatten()
                .chain(mapping.metrics.iter().filter(|_| kept("metrics")).cloned())
                .collect();
            }
            let bare =
                kind.name == "kpi" && mapping.dimension.is_none() && mapping.date_column.is_none();
            if !bare && !mapping.needs_inference(kind) {
                check_shape(kind, &mapping.shape(), &period)?;
            }
            check_variables(&builder::tokens(&sql), variables)?;
            let (sql, shown, count) = self
                .check_sql(
                    config,
                    connection,
                    kind,
                    &sql,
                    &mut mapping,
                    &mut notes,
                    variables,
                )
                .await?;
            if bare && count == 1 {
                kind = plain_number;
                notes.push(NO_TREND.into());
            }
            check_shape(kind, &mapping.shape(), &period)?;
            preview = shown;
            rows = Some(count);
            let id = base
                .and_then(|d| d["id"].as_str())
                .map(str::to_string)
                .unwrap_or_else(new_id);
            let dataset = json!({
                "id": id,
                "name": if title.is_empty() { kind.name.to_string() } else { title.clone() },
                "mode": "expert",
                "simple": base.map(|d| d["simple"].clone()).unwrap_or_else(empty_simple),
                "sql": sql,
                "mapping": {
                    "dimension": mapping.dimension,
                    "dimension2": mapping.dimension2,
                    "metrics": mapping.metrics,
                    "dateColumn": mapping.date_column,
                },
            });
            let shape = mapping.shape();
            (Some(dataset), shape)
        } else {
            let dataset = base_dataset.ok_or("Chart hat keinen Datensatz, sql angeben.")?;
            let shape = shape_of(dataset);
            check_shape(kind, &shape, &period)?;
            (None, shape)
        };
        let dataset = dataset.map(|mut dataset| {
            if !pinned.is_empty() {
                dataset["sources"] = json!(pinned);
            }
            dataset
        });
        let base_options = base_widget
            .and_then(|w| w["options"].as_object())
            .cloned()
            .unwrap_or_default();
        let options = check_options(kind, &base_options, spec.get("options"), &shape.metrics)?;
        let position = position(spec, base_widget, (kind.size, min_size(kind)), moved);
        let (x, y, w, h) = layout(
            kind.name,
            (kind.size, min_size(kind)),
            &position,
            &peers,
            &mut notes,
        )?;
        let expert = dataset
            .as_ref()
            .or(base_dataset)
            .is_some_and(|d| d["mode"] == "expert");
        notes.extend(design_notes(kind, rows, expert, &shape, &period, &options));
        let dataset_id = dataset
            .as_ref()
            .map(|d| d["id"].clone())
            .or_else(|| base_widget.map(|w| w["datasetId"].clone()))
            .unwrap_or(Value::Null);
        let id = base_widget
            .and_then(|w| w["id"].as_str())
            .map(str::to_string)
            .unwrap_or_else(new_id);
        let mut widget = json!({
            "id": id,
            "chart": kind.name,
            "datasetId": dataset_id,
            "title": title,
            "period": period,
            "options": options,
            "x": x, "y": y, "w": w, "h": h,
        });
        if let Some(subtitle) = subtitle {
            widget["subtitle"] = json!(subtitle);
        }
        if let Some(page) = &page {
            widget["page"] = json!(page);
        }
        let mut report = format!(
            "\n- chart {id} '{}' {} at x={x} y={y} w={w} h={h}",
            title, kind.name
        );
        if let Some(page) = page.filter(|_| pages.len() > 1) {
            report.push_str(&format!(" auf Seite '{}'", page_name(pages, &page)));
        }
        if !notes.is_empty() {
            report.push_str(&format!(" [{}]", notes.join("; ")));
        }
        if !preview.is_empty() {
            report.push('\n');
            report.push_str(&indent(&preview));
        }
        Ok(Built {
            widget,
            datasets: dataset.into_iter().collect(),
            report,
            check: None,
        })
    }

    async fn check_sql(
        &mut self,
        config: &McpConfig,
        connection: &McpConnection,
        kind: &Kind,
        sql: &str,
        mapping: &mut Mapping,
        notes: &mut Vec<String>,
        variables: &[Value],
    ) -> Result<(String, String, usize), String> {
        let sql = sql
            .trim()
            .trim_end_matches(|c: char| c == ';' || c.is_whitespace())
            .to_string();
        if sql.is_empty() {
            return Err("sql fehlt.".into());
        }
        if sql
            .trim_end_matches(['.', '…', ' '])
            .eq_ignore_ascii_case("select")
        {
            return Err("sql ist nur der Platzhalter aus dem Beispiel, nichts gespeichert. Ein echtes SELECT angeben oder sql weglassen, wenn die Daten gleich bleiben.".into());
        }
        if sql.chars().count() > MAX_SQL_CHARS {
            return Err(format!("sql ist länger als {MAX_SQL_CHARS} Zeichen."));
        }
        let run = builder::substitute(&sql, variables, &Map::new(), connection.kind);
        let redactor = Redactor::new(&config.redaction, &connection.sensitive_columns());
        let index = self.schema_index(config, connection, &redactor).await?;
        server::check_read_sql(&run, connection, &index)?;
        let result = self.run_sql(config, connection, &run).await?;
        mapping.resolve(&result.columns, notes)?;
        mapping.infer(kind, &result, notes);
        check_numeric(&result, &mapping.metrics)?;
        check_trend(kind, &result, mapping)?;
        notes.extend(crowding(kind, &result, mapping));
        if result.rows.is_empty() {
            notes.push("Ergebnis ist aktuell leer".into());
        } else if result.rows.len() > 500 {
            notes.push(format!(
                "{} Zeilen, GROUP BY/LIMIT empfohlen",
                result.rows.len()
            ));
        }
        Ok((
            sql,
            server::format_result(&result, config, &redactor, 3),
            result.rows.len(),
        ))
    }

    async fn run_sql(
        &mut self,
        config: &McpConfig,
        connection: &McpConnection,
        sql: &str,
    ) -> Result<QueryResult, String> {
        let started = Instant::now();
        let adapter = server::open_adapter(connection, &self.pool).await?;
        let result = server::run(config, connection.kind, async {
            adapter.execute_query(sql).await
        })
        .await;
        let logged = result.as_ref().map(|_| String::new()).map_err(Clone::clone);
        server::audit(connection, "dashboard", sql, &logged, started);
        result.map_err(|e| self.with_columns(config, connection, sql, format!("SQL-Fehler: {e}")))
    }

    async fn modify(
        &mut self,
        config: &McpConfig,
        args: &Value,
        action: &str,
    ) -> Result<(McpConnection, String, String), String> {
        let target = server::arg_str(args, "dashboard");
        if action == "delete" && target.trim().is_empty() {
            return Err("dashboard fehlt. Zum Löschen den genauen Namen angeben.".into());
        }
        let hint = server::arg_str(args, "connection");
        let found = find_dashboard(config, target, hint).await;
        let old = args::before_rename(target, server::arg_str(args, "name"));
        let (mut dashboard, home) = match old {
            Some(old) if action == "update" && found.is_err() => {
                find_dashboard(config, old, hint).await?
            }
            _ => found?,
        };
        let before = dashboard.clone();
        let connection = &home;
        let name = dashboard["name"].as_str().unwrap_or("").to_string();
        if matches!(action, "delete" | "remove_chart") {
            if action == "delete" && !is_named(&dashboard["id"], &name, target) {
                return Err(format!(
                    "Dashboard '{target}' nicht gefunden, gemeint ist vielleicht '{name}'. Zum Löschen den genauen Namen angeben."
                ));
            }
            let given = match server::find_connection(config, hint) {
                _ if hint.trim().is_empty() => None,
                Ok(given) => Some(&given.id),
                Err(error) if action == "delete" => return Err(error),
                Err(_) => None,
            };
            if given.is_some_and(|id| dashboard["connectionId"] != *id) {
                return Err(format!(
                    "Dashboard '{name}' gehört zu '{0}', nicht zu '{hint}'. Nur löschen, wenn der Benutzer dieses meint: dann connection='{0}' angeben.",
                    home.name
                ));
            }
        }
        let mut checks = Vec::new();
        let message = match action {
            "delete" => {
                if dashboard["own"] == true && args["confirm"] != true {
                    let charts = chart_titles(&dashboard);
                    let single = json!({"action": "remove_chart", "dashboard": name, "chart": "…"});
                    return Err(format!(
                        "Nichts gelöscht: '{name}' ist ein ganzes Dashboard mit {} Charts, das der Benutzer selbst gebaut hat. Soll nur ein Chart weg: {single}, vorhanden: {}. Nur wenn der Benutzer das ganze Dashboard löschen will: noch einmal mit confirm=true.",
                        charts.len(),
                        args::quoted(&charts)
                    ));
                }
                remove(&dashboard).await?;
                return Ok((
                    home,
                    name.clone(),
                    format!("ok, Dashboard '{name}' gelöscht."),
                ));
            }
            "update" => {
                let given = |key: &str| args.get(key).is_some_and(|value| !args::hollow(value));
                let mut changed = Vec::new();
                let mut lines = String::new();
                if args.get("name").is_some() && !repeats_name(&dashboard, args, target) {
                    if let Some(error) = unclear_name(&dashboard, args) {
                        return Err(error);
                    }
                    let next = check_name(server::arg_str(args, "name"))?;
                    dashboard["name"] = json!(next);
                    changed.push(format!("name='{next}'"));
                }
                if let Some(seconds) = refresh(args)? {
                    dashboard["refreshSec"] = json!(seconds);
                    changed.push(format!("refreshSec={seconds}"));
                }
                if args.get("variables").is_some() {
                    let next = self
                        .prepare_variables(config, connection, args.get("variables"))
                        .await?;
                    for widget in dashboard["widgets"].as_array().into_iter().flatten() {
                        if let Some(dataset) = dataset_of(&dashboard, widget) {
                            check_variables(&builder::dataset_variables(dataset), &next).map_err(
                                |e| format!("Chart '{}': {e}", widget_title(&dashboard, widget)),
                            )?;
                        }
                        app::check_app_variables(&dashboard, widget, &next).map_err(|e| {
                            format!("App '{}': {e}", widget_title(&dashboard, widget))
                        })?;
                    }
                    changed.push(format!("variables={}", next.len()));
                    dashboard["variables"] = json!(next);
                }
                if args.get("compare").is_some() {
                    let next = compare_of(config, connection, args.get("compare"))?;
                    if next.is_empty() {
                        if let Some(object) = dashboard.as_object_mut() {
                            object.remove("compare");
                        }
                        changed.push("compare aus".into());
                    } else {
                        changed.push(format!(
                            "compare={} (action=run prüft jede Datenbank)",
                            sources::labels(&json!(next))
                        ));
                        dashboard["compare"] = json!(next);
                    }
                }
                if args.get("design").is_some() {
                    dashboard["design"] = validate_design(args.get("design"))?;
                    changed.push("design".into());
                }
                if args.get("pages").is_some() {
                    let old = pages_of(&dashboard);
                    let next = prepare_pages(args.get("pages"))?;
                    dashboard["pages"] = json!(next);
                    let moved = reassign_pages(&mut dashboard, &old);
                    let mut note = format!("pages={}", next.len());
                    if !next.is_empty() {
                        note.push_str(&format!(" ({})", page_list(&next)));
                    }
                    if moved > 0 {
                        note.push_str(&format!(
                            ", {moved} Charts auf {} verschoben",
                            next.first()
                                .and_then(|page| page["name"].as_str())
                                .map_or("die einzige Seite".to_string(), |name| format!(
                                    "Seite '{name}'"
                                ))
                        ));
                    }
                    changed.push(note);
                }
                if let Some(patch) = args.get("theme") {
                    let (theme, ignored) = merge_theme(&dashboard["theme"], patch)?;
                    dashboard["theme"] = theme;
                    changed.push(format!("theme{}", ignored_note(&ignored)));
                }
                let listed = given("charts");
                let single = given("chart") && given("spec");
                if listed || single {
                    let (count, report, added) = self
                        .upsert(config, connection, &mut dashboard, args)
                        .await?;
                    changed.push(match count {
                        1 => "1 Chart".to_string(),
                        count => format!("{count} Charts"),
                    });
                    lines = report;
                    checks = added;
                }
                if changed.is_empty() {
                    return Err(
                        "update braucht name, refreshSec, variables, compare, design, pages und/oder theme. Einen Chart ändert action=update_chart mit chart und spec, neue Charts fügt add_charts hinzu."
                            .into(),
                    );
                }
                let left: Vec<&str> = ["chart", "spec"]
                    .into_iter()
                    .filter(|key| given(key) && (listed || !single))
                    .collect();
                format!(
                    "ok, Dashboard '{name}' geändert: {}{}{lines}",
                    changed.join(", "),
                    if left.is_empty() {
                        String::new()
                    } else {
                        format!(
                            ". Nicht übernommen: {}. Neue Charts fügt action=add_charts hinzu, vorhandene ändert action=update_chart.",
                            left.join(", ")
                        )
                    }
                )
            }
            "add_charts" => {
                let (reports, added) = self
                    .add_all(
                        config,
                        connection,
                        &mut dashboard,
                        args.get("charts"),
                        false,
                    )
                    .await?;
                checks = added;
                format!(
                    "ok, {} Charts zu '{name}' hinzugefügt.{}",
                    reports.len(),
                    reports.join("")
                )
            }
            "update_chart" => {
                let (count, lines, added) = self
                    .upsert(config, connection, &mut dashboard, args)
                    .await?;
                checks = added;
                match count {
                    1 => format!("ok, Chart in '{name}' geändert.{lines}"),
                    count => format!("ok, {count} Charts in '{name}' geändert.{lines}"),
                }
            }
            "arrange" => {
                let widgets = dashboard["widgets"].as_array().cloned().unwrap_or_default();
                if widgets.is_empty() {
                    return Err(format!(
                        "Dashboard '{name}' hat keine Charts. Erst add_charts."
                    ));
                }
                let pages = pages_of(&dashboard);
                let (arranged, planned) = match args.get("layout").filter(|v| !v.is_null()) {
                    Some(plan) => {
                        let (arranged, notes) = layout::arrange_layout(&dashboard, plan)?;
                        (arranged, Some(notes))
                    }
                    None => (arrange_pages(&widgets, &pages), None),
                };
                let lines: Vec<String> = arranged
                    .iter()
                    .map(|widget| {
                        let (x, y, w, h) = rect(widget);
                        let page = match page_of(widget, &pages) {
                            Some(page) if pages.len() > 1 => {
                                format!(" (Seite '{}')", page_name(&pages, &page))
                            }
                            _ => String::new(),
                        };
                        format!(
                            "\n- {} '{}' {} x={x} y={y} w={w} h={h}{page}",
                            widget["id"].as_str().unwrap_or(""),
                            widget_title(&dashboard, widget),
                            block_kind(widget).unwrap_or(widget["chart"].as_str().unwrap_or(""))
                        )
                    })
                    .collect();
                dashboard["widgets"] = json!(arranged);
                if let Some(notes) = planned {
                    format!(
                        "ok, {} Charts in '{name}' nach layout angeordnet: lückenlose Zeilen über {GRID_COLS} Spalten, Höhe je Zeile aus dem Inhalt.{}{}",
                        lines.len(),
                        notes.iter().map(|note| format!(" {note}")).collect::<String>(),
                        lines.join("")
                    )
                } else {
                    format!(
                    "ok, {} Charts in '{name}' neu angeordnet: Kacheln (kpi, gauge) oben, danach Zeilen aus breiten und schmalen Charts, Reihenfolge beibehalten.{} Feinschliff mit update_chart (x, y, w, h), Daten prüfen mit action=run.{}",
                    lines.len(),
                    if pages.len() > 1 || arranged.iter().any(|w| block_of(w).is_some()) {
                        " Jede Seite für sich; Trenner und breite Textblöcke bilden eigene Zeilen und beginnen einen Abschnitt, kleine Blöcke laufen wie Kacheln mit."
                    } else {
                        ""
                    },
                    lines.join("")
                )
                }
            }
            _ => {
                let chart = server::arg_str(args, "chart");
                let index = find_widget(&dashboard, chart)?;
                let widget = &dashboard["widgets"][index];
                let title = widget_title(&dashboard, widget);
                if !is_meant(&widget["id"], &title, chart) {
                    return Err(format!(
                        "Chart '{chart}' nicht gefunden, gemeint ist vielleicht '{title}'. Zum Entfernen den genauen Titel angeben."
                    ));
                }
                if let Some(list) = dashboard["widgets"].as_array_mut() {
                    list.remove(index);
                }
                prune(&mut dashboard);
                format!("ok, Chart '{title}' aus '{name}' entfernt.")
            }
        };
        let variables = variables_of(&dashboard);
        let renamed = dashboard["name"] != before["name"];
        replace(&before, dashboard).await?;
        if renamed {
            remember_name(&name, &before["id"]);
        }
        let rendered = app::render_all(checks, &variables).await;
        Ok((home, name, format!("{message}{rendered}")))
    }

    async fn upsert(
        &mut self,
        config: &McpConfig,
        connection: &McpConnection,
        dashboard: &mut Value,
        args: &Value,
    ) -> Result<(usize, String, Vec<app::Check>), String> {
        let edits = chart_edits(args, dashboard).map_err(|error| {
            with_query(config, dashboard, server::arg_str(args, "chart"), error)
        })?;
        let mut lines = String::new();
        let mut checks = Vec::new();
        let several = edits.len() > 1;
        let fail = |error: String| match several {
            true => format!("{error} Nichts wurde gespeichert."),
            false => error,
        };
        for edit in &edits {
            let target = &edit.target;
            if let Some(spec) = new_chart(dashboard, target, &edit.spec, edit.by_title) {
                let (reports, added) = self
                    .add_all(config, connection, dashboard, Some(&json!([spec])), false)
                    .await
                    .map_err(fail)?;
                lines.push_str(&reports.join(""));
                lines.push_str(" (gab es noch nicht, neu hinzugefügt)");
                checks.extend(added);
                continue;
            }
            if let Err(error) = find_widget(dashboard, target) {
                let hint = if error.contains("nicht gefunden") {
                    NEW_CHART
                } else {
                    ""
                };
                return Err(fail(format!("{error}{hint}")));
            }
            let (report, added) = self
                .edit_chart(config, connection, dashboard, target, &edit.spec)
                .await
                .map_err(|error| with_query(config, dashboard, target, error))
                .map_err(|error| match several {
                    true => fail(format!("Chart '{target}': {error}")),
                    false => error,
                })?;
            lines.push_str(&report);
            checks.extend(added);
        }
        prune(dashboard);
        Ok((edits.len(), lines, checks))
    }

    async fn edit_chart(
        &mut self,
        config: &McpConfig,
        connection: &McpConnection,
        dashboard: &mut Value,
        target: &str,
        spec: &Map<String, Value>,
    ) -> Result<(String, Option<app::Check>), String> {
        let index = find_widget(dashboard, target)?;
        let widgets = dashboard["widgets"].as_array().cloned().unwrap_or_default();
        let widget = widgets[index].clone();
        let mut spec = spec.clone();
        let echoed = optional_text(&spec, "title")?.is_some_and(|title| same_name(&title, target));
        if echoed
            && spec.len() > 1
            && !is_named(&widget["id"], &widget_title(dashboard, &widget), target)
        {
            spec.remove("title");
        }
        let spec = &spec;
        let dataset = dataset_of(dashboard, &widget).cloned();
        let others: Vec<Value> = widgets
            .iter()
            .enumerate()
            .filter(|(i, _)| *i != index)
            .map(|(_, w)| w.clone())
            .collect();
        let shared = dataset
            .as_ref()
            .is_some_and(|d| others.iter().any(|w| w["datasetId"] == d["id"]));
        let mut base = dataset.clone();
        if shared && DATA_KEYS.iter().any(|key| spec.contains_key(*key)) {
            if let Some(copy) = base.as_mut() {
                copy["id"] = json!(new_id());
            }
        }
        let built = if app::is_app(spec, Some(&widget)) {
            self.build_app(config, connection, dashboard, spec, Some(&widget), &others)
                .await?
        } else {
            self.build(
                config,
                connection,
                spec,
                Some((&widget, base.as_ref())),
                &others,
                &variables_of(dashboard),
                &pages_of(dashboard),
            )
            .await?
        };
        for next in built.datasets {
            let datasets = dashboard["datasets"]
                .as_array_mut()
                .ok_or("datasets fehlt")?;
            match datasets.iter().position(|d| d["id"] == next["id"]) {
                Some(i) => datasets[i] = next,
                None => datasets.push(next),
            }
        }
        dashboard["widgets"][index] = built.widget;
        Ok((built.report, built.check))
    }

    async fn preview(&mut self, config: &McpConfig, args: &Value) -> Result<String, String> {
        let limit = args
            .get("limit")
            .and_then(Value::as_u64)
            .map_or(20, |n| n as usize)
            .clamp(1, config.max_rows.max(1));
        if text(args, "dashboard").is_some() {
            let (dashboard, connection) = find_dashboard(
                config,
                server::arg_str(args, "dashboard"),
                server::arg_str(args, "connection"),
            )
            .await?;
            let dashboard = sources::redacted(config, &dashboard);
            let index = find_widget(&dashboard, server::arg_str(args, "chart"))?;
            let widget = &dashboard["widgets"][index];
            if block_kind(widget) == Some("app") {
                return Err("Apps prüft action=run, den Code zeigt action=get mit chart.".into());
            }
            if let Some(block) = block_kind(widget) {
                return Err(format!(
                    "'{}' ist ein Inhaltsblock ({block}) ohne Abfrage.",
                    widget_title(&dashboard, widget)
                ));
            }
            let dataset = dataset_of(&dashboard, widget).ok_or("Chart hat keinen Datensatz.")?;
            let origin =
                sources::targets(config, &connection, &dashboard, dataset, false).remove(0);
            if let Some(problem) = sources::fixed_sql(dataset, &origin) {
                return Err(problem);
            }
            let connection = origin.connection.as_ref().map_err(Clone::clone)?;
            let (sql, mut mapping) = dataset_query(
                &sources::dataset_for(dataset, &origin, &origin),
                connection.kind,
                &variables_of(&dashboard),
                &values_of(args),
            );
            return self
                .run_preview(config, connection, &sql, &mut mapping, limit)
                .await;
        }
        let spec = spec_object(args.get("spec").unwrap_or(&Value::Null), None)?;
        let pinned = match spec.get("connection").filter(|value| !value.is_null()) {
            Some(value) => sources::pinned(config, value)?,
            None => None,
        };
        let connection = match &pinned {
            Some(connection) => connection,
            None => sql_connection(config, server::arg_str(args, "connection"))?,
        };
        if optional_text(&spec, "type")?.is_some_and(|name| block_type(&name).is_some()) {
            return Err(format!(
                "Inhaltsblöcke ({}) haben keine Daten für eine Vorschau.",
                block_names().join(", ")
            ));
        }
        let variables = builder::parse_variables(args.get("variables").unwrap_or(&Value::Null))?;
        let (sql, mut mapping, built) = match spec.get("builder").filter(|v| !v.is_null()) {
            Some(raw) => {
                let dataset = json!({"mode": "simple", "simple": builder::parse_builder(raw)?});
                let (sql, mapping) =
                    dataset_query(&dataset, connection.kind, &variables, &values_of(args));
                (sql, mapping, Some(shape_of(&dataset)))
            }
            None => (
                builder::substitute(
                    &optional_text(&spec, "sql")?.ok_or("spec.sql oder spec.builder fehlt.")?,
                    &variables,
                    &values_of(args),
                    connection.kind,
                ),
                Mapping {
                    dimension: optional_text(&spec, "dimension")?,
                    dimension2: optional_text(&spec, "dimension2")?,
                    metrics: strings(spec.get("metrics").unwrap_or(&Value::Null)),
                    date_column: optional_text(&spec, "dateColumn")?,
                    inherited: Vec::new(),
                },
                None,
            ),
        };
        let mut problems = Vec::new();
        if let Some(name) = optional_text(&spec, "type")? {
            let kind = kind(&name)?;
            let period = optional_text(&spec, "period")?.unwrap_or_else(|| "all".into());
            let shape = built.unwrap_or_else(|| mapping.shape());
            if let Err(e) = check_shape(kind, &shape, &period) {
                problems.push(e);
            }
        }
        let mut text = self
            .run_preview(config, connection, &sql, &mut mapping, limit)
            .await?;
        if !problems.is_empty() {
            text.push_str(&format!("\nPassung: {}", problems.join(" ")));
        }
        Ok(text)
    }

    async fn prepare_variables(
        &mut self,
        config: &McpConfig,
        connection: &McpConnection,
        raw: Option<&Value>,
    ) -> Result<Vec<Value>, String> {
        let variables = builder::parse_variables(raw.unwrap_or(&Value::Null))?;
        for variable in &variables {
            let Some(sql) = variable["optionsSql"].as_str() else {
                continue;
            };
            let redactor = Redactor::new(&config.redaction, &connection.sensitive_columns());
            let index = self.schema_index(config, connection, &redactor).await?;
            let label = variable["name"].as_str().unwrap_or("");
            server::check_read_sql(sql, connection, &index)
                .map_err(|e| format!("variable '{label}' optionsSql: {e}"))?;
            self.run_sql(config, connection, sql)
                .await
                .map_err(|e| format!("variable '{label}' optionsSql: {e}"))?;
        }
        Ok(variables)
    }

    async fn join_stats(
        &mut self,
        config: &McpConfig,
        connection: &McpConnection,
        sql: &str,
    ) -> Result<builder::JoinStats, String> {
        let redactor = Redactor::new(&config.redaction, &connection.sensitive_columns());
        let index = self.schema_index(config, connection, &redactor).await?;
        server::check_read_sql(sql, connection, &index)?;
        let result = self.run_sql(config, connection, sql).await?;
        result
            .rows
            .first()
            .and_then(|row| builder::read_join_stats(&result.columns, row))
            .ok_or_else(|| "Tabelle ist leer.".to_string())
    }

    async fn join_report(
        &mut self,
        config: &McpConfig,
        connection: &McpConnection,
        simple: &Value,
    ) -> Vec<String> {
        let mut out = Vec::new();
        for check in builder::join_checks(simple, connection.kind) {
            match self.join_stats(config, connection, &check.sql).await {
                Ok(stats) => out.push(format!("Join {}: {}", check.label, stats.summary())),
                Err(e) => out.push(format!(
                    "Join {}: Trefferquote nicht messbar ({e})",
                    check.label
                )),
            }
        }
        out
    }

    async fn joins(&mut self, config: &McpConfig, args: &Value) -> Result<String, String> {
        let connection = sql_connection(config, server::arg_str(args, "connection"))?;
        let target = text(args, "table")
            .ok_or("table fehlt (Tabelle, zu der Verknüpfungen gesucht werden).")?;
        let limit = args
            .get("limit")
            .and_then(Value::as_u64)
            .map_or(6, |n| n as usize)
            .clamp(1, 15);
        let catalog = self.catalog(config, connection).await?;
        let index = catalog.tables();
        let mut visible: Vec<_> = index
            .list
            .iter()
            .filter(|table| index.visible(table, connection.allowed_schemas()))
            .collect();
        visible.sort_by_key(|table| table.columns[0]);
        let tables: Vec<(String, String, Vec<String>)> = visible
            .into_iter()
            .map(|table| {
                (
                    index.schema(table).to_string(),
                    index.name(table).to_string(),
                    table
                        .columns
                        .iter()
                        .map(|&column| catalog.columns[column as usize].name.clone())
                        .collect(),
                )
            })
            .collect();
        let matches = |schema: &str, table: &str, name: &str| {
            name.eq_ignore_ascii_case(table)
                || name.eq_ignore_ascii_case(&format!("{schema}.{table}"))
        };
        let base = tables
            .iter()
            .find(|(schema, table, _)| matches(schema, table, target))
            .cloned()
            .ok_or_else(|| format!("Tabelle '{target}' nicht gefunden. search zeigt die Namen."))?;
        let wanted: Vec<String> = args["tables"]
            .as_array()
            .map(|list| {
                list.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        let candidates: Vec<(String, String, Vec<String>)> = tables
            .iter()
            .filter(|(schema, table, _)| {
                wanted.is_empty() || wanted.iter().any(|name| matches(schema, table, name))
            })
            .cloned()
            .collect();
        let suggestions = builder::suggest_joins((&base.0, &base.1, &base.2), &candidates, limit);
        if suggestions.is_empty() {
            return Ok(format!(
                "Keine Verknüpfung für {}.{} anhand der Spaltennamen gefunden. Joins lassen sich trotzdem frei angeben: {{\"table\": \"...\", \"on\": \"spalte = spalte\"}}.",
                base.0, base.1
            ));
        }
        let mut out = vec![format!(
            "Vorschläge für {}.{} (gemessen an {} Zeilen, bester zuerst). In builder.joins übernehmen:",
            base.0, base.1, 500
        )];
        for suggestion in suggestions {
            let sql = builder::join_stats_sql(
                connection.kind,
                (&base.0, &base.1),
                (&suggestion.schema, &suggestion.table),
                &[(suggestion.from.clone(), suggestion.to.clone())],
            );
            let measured = match self.join_stats(config, connection, &sql).await {
                Ok(stats) => stats.summary(),
                Err(e) => format!("nicht messbar ({e})"),
            };
            let qualified = if suggestion.schema.is_empty() {
                suggestion.table.clone()
            } else {
                format!("{}.{}", suggestion.schema, suggestion.table)
            };
            out.push(format!(
                "- {} · {} · {}",
                json!({"table": qualified, "on": format!("{} = {}", suggestion.from, suggestion.to)}),
                if suggestion.by_name { "Name passt" } else { "gleiche Spalte" },
                measured
            ));
        }
        Ok(server::cap(out.join("\n"), config.max_chars))
    }

    async fn run_all(&mut self, config: &McpConfig, args: &Value) -> Result<String, String> {
        let (dashboard, home) = find_dashboard(
            config,
            server::arg_str(args, "dashboard"),
            server::arg_str(args, "connection"),
        )
        .await?;
        let connection = &home;
        let dashboard = sources::redacted(config, &dashboard);
        let limit = args
            .get("limit")
            .and_then(Value::as_u64)
            .map_or(5, |n| n as usize)
            .clamp(1, config.max_rows.max(1));
        let only = match text(args, "chart") {
            Some(target) => Some(find_widget(&dashboard, target)?),
            None => None,
        };
        let variables = variables_of(&dashboard);
        let values = values_of(args);
        let widgets = dashboard["widgets"].as_array().cloned().unwrap_or_default();
        let mut out = Vec::new();
        if !variables.is_empty() {
            let shown: Vec<String> = variables
                .iter()
                .map(|v| {
                    let name = v["name"].as_str().unwrap_or("");
                    format!(
                        "{name}='{}'",
                        builder::variable_value(&variables, &values, name).unwrap_or_default()
                    )
                })
                .collect();
            out.push(format!("Variablen: {}", shown.join(", ")));
        }
        let (mut ok, mut failed) = (0, 0);
        for (position, widget) in widgets.iter().enumerate() {
            if only.is_some_and(|i| i != position) {
                continue;
            }
            let title = widget_title(&dashboard, widget);
            if block_kind(widget) == Some("app") {
                let (fine, line) = self
                    .run_app(config, connection, &dashboard, widget, &values, limit)
                    .await;
                if fine {
                    ok += 1;
                } else {
                    failed += 1;
                }
                out.push(line);
                continue;
            }
            if let Some(block) = block_kind(widget) {
                out.push(format!(
                    "· '{title}' (Inhaltsblock {block}, id {}): keine Abfrage",
                    widget["id"].as_str().unwrap_or("")
                ));
                continue;
            }
            let chart = widget["chart"].as_str().unwrap_or("");
            let Some(dataset) = dataset_of(&dashboard, widget) else {
                failed += 1;
                out.push(format!("✗ '{title}' ({chart}): kein Datensatz"));
                continue;
            };
            let targets = sources::targets(config, connection, &dashboard, dataset, false);
            let shape = shape_of(dataset);
            let shape_problem = kind(chart)
                .ok()
                .and_then(|k| check_shape(k, &shape, "all").err())
                .or_else(|| {
                    sources::matrix_problem(chart, shape.dimension2.is_some(), targets.len())
                });
            let labelled = targets.len() > 1 || dataset["sources"].is_array();
            for target in &targets {
                let head = format!(
                    "'{title}' ({chart}, id {}){}",
                    widget["id"].as_str().unwrap_or(""),
                    if labelled {
                        format!(" · {}", target.label)
                    } else {
                        String::new()
                    }
                );
                let run = match &target.connection {
                    Err(error) => Err(error.clone()),
                    Ok(_) if sources::fixed_sql(dataset, target).is_some() => {
                        Err(sources::fixed_sql(dataset, target).unwrap_or_default())
                    }
                    Ok(connection) => {
                        let (sql, mapping) = dataset_query(
                            &sources::dataset_for(dataset, &targets[0], target),
                            connection.kind,
                            &variables,
                            &values,
                        );
                        self.run_checked(config, connection, &sql, limit)
                            .await
                            .map(|(result, shown)| (result, shown, mapping))
                    }
                };
                match run {
                    Ok((result, shown, mut mapping)) => {
                        let mut notes = Vec::new();
                        let mapping_problem = mapping
                            .resolve(&result.columns, &mut notes)
                            .and_then(|()| check_numeric(&result, &mapping.metrics))
                            .and_then(|()| match kind(chart) {
                                Ok(k) => check_trend(k, &result, &mapping),
                                Err(_) => Ok(()),
                            })
                            .err();
                        let problems: Vec<String> = shape_problem
                            .clone()
                            .into_iter()
                            .chain(mapping_problem)
                            .collect();
                        if problems.is_empty() {
                            ok += 1;
                        } else {
                            failed += 1;
                        }
                        out.push(format!(
                            "{} {head}: {} Zeilen{}\n{}",
                            if problems.is_empty() { "✓" } else { "✗" },
                            result.rows.len(),
                            if problems.is_empty() {
                                String::new()
                            } else {
                                format!(" · {}", problems.join("; "))
                            },
                            indent(&shown)
                        ));
                    }
                    Err(error) => {
                        failed += 1;
                        out.push(format!("✗ {head}: {error}"));
                    }
                }
            }
        }
        out.insert(0, format!("{ok} ok, {failed} mit Problemen"));
        Ok(server::cap(out.join("\n"), config.max_chars))
    }

    async fn run_checked(
        &mut self,
        config: &McpConfig,
        connection: &McpConnection,
        sql: &str,
        limit: usize,
    ) -> Result<(QueryResult, String), String> {
        let redactor = Redactor::new(&config.redaction, &connection.sensitive_columns());
        let index = self.schema_index(config, connection, &redactor).await?;
        server::check_read_sql(sql.trim(), connection, &index)?;
        let result = self.run_sql(config, connection, sql.trim()).await?;
        let shown = server::format_result(&result, config, &redactor, limit);
        Ok((result, shown))
    }

    async fn run_preview(
        &mut self,
        config: &McpConfig,
        connection: &McpConnection,
        sql: &str,
        mapping: &mut Mapping,
        limit: usize,
    ) -> Result<String, String> {
        let redactor = Redactor::new(&config.redaction, &connection.sensitive_columns());
        let index = self.schema_index(config, connection, &redactor).await?;
        let sql = sql
            .trim()
            .trim_end_matches(|c: char| c == ';' || c.is_whitespace());
        server::check_read_sql(sql, connection, &index)?;
        let result = self.run_sql(config, connection, sql).await?;
        let mut notes = Vec::new();
        let mut checks = Vec::new();
        if let Err(e) = mapping.resolve(&result.columns, &mut notes) {
            checks.push(e);
        } else if let Err(e) = check_numeric(&result, &mapping.metrics) {
            checks.push(e);
        }
        checks.extend(notes);
        let mut text = server::format_result(&result, config, &redactor, limit);
        text.push_str(&format!(
            "\nMapping: {}",
            if checks.is_empty() {
                "ok".to_string()
            } else {
                checks.join("; ")
            }
        ));
        Ok(server::cap(text, config.max_chars))
    }
}

struct Mapping {
    dimension: Option<String>,
    dimension2: Option<String>,
    metrics: Vec<String>,
    date_column: Option<String>,
    inherited: Vec<String>,
}

impl Mapping {
    fn from(value: &Value) -> Self {
        Self {
            dimension: text(value, "dimension").map(str::to_string),
            dimension2: text(value, "dimension2").map(str::to_string),
            metrics: strings(&value["metrics"]),
            date_column: text(value, "dateColumn").map(str::to_string),
            inherited: Vec::new(),
        }
    }

    fn shape(&self) -> Shape {
        Shape {
            dimension: self.dimension.clone(),
            dimension2: self.dimension2.clone(),
            metrics: self.metrics.clone(),
            date: self.date_column.is_some(),
            timed: self.dimension.is_some(),
        }
    }

    fn resolve(&mut self, columns: &[String], notes: &mut Vec<String>) -> Result<(), String> {
        let gone = |name: &String| {
            self.inherited.contains(name)
                && !columns
                    .iter()
                    .any(|column| column.eq_ignore_ascii_case(name))
        };
        self.dimension = self.dimension.take().filter(|name| !gone(name));
        self.dimension2 = self.dimension2.take().filter(|name| !gone(name));
        self.metrics.retain(|name| !gone(name));
        let fix = |name: &mut String, notes: &mut Vec<String>| -> Result<(), String> {
            if columns.contains(name) {
                return Ok(());
            }
            let matches: Vec<&String> = columns
                .iter()
                .filter(|c| c.eq_ignore_ascii_case(name))
                .collect();
            if let [only] = matches.as_slice() {
                notes.push(format!("'{name}' als '{only}' übernommen"));
                *name = (*only).clone();
                return Ok(());
            }
            Err(format!(
                "Spalte '{name}' fehlt im Ergebnis. Spalten: {}",
                columns.join(", ")
            ))
        };
        for name in [
            &mut self.dimension,
            &mut self.dimension2,
            &mut self.date_column,
        ]
        .into_iter()
        .flatten()
        {
            fix(name, notes)?;
        }
        for name in &mut self.metrics {
            fix(name, notes)?;
        }
        let mut seen = std::collections::HashSet::new();
        if let Some(dup) = self.metrics.iter().find(|m| !seen.insert(m.as_str())) {
            return Err(format!("metrics enthält '{dup}' doppelt."));
        }
        Ok(())
    }

    fn needs_inference(&self, kind: &Kind) -> bool {
        (self.metrics.is_empty() && kind.metrics.0 > 0)
            || self.has_extra_metric(kind)
            || (self.dimension.is_none() && matches!(kind.dim, "required" | "two"))
            || (self.dimension2.is_none() && kind.dim == "two")
    }

    fn has_extra_metric(&self, kind: &Kind) -> bool {
        kind.metrics.1 == 1 && self.metrics.len() == 2
    }

    fn uses(&self, column: &str) -> bool {
        [&self.dimension, &self.dimension2, &self.date_column]
            .into_iter()
            .any(|name| name.as_deref() == Some(column))
            || self.metrics.iter().any(|metric| metric == column)
    }

    fn infer(&mut self, kind: &Kind, result: &QueryResult, notes: &mut Vec<String>) {
        let numeric_column = |column: &str| {
            let mut values = column_values(result, column)
                .filter(|value| !value.is_null())
                .peekable();
            values.peek().is_some() && values.all(numeric)
        };
        let is_text = |metric: &String| column_values(result, metric).any(|value| !numeric(value));
        let (texts, numbers): (Vec<_>, Vec<_>) = self.metrics.iter().cloned().partition(is_text);
        if let [text] = texts.as_slice() {
            let fits = match &self.dimension {
                Some(known) => known == text,
                None => kind.dim != "none",
            };
            if fits && !numbers.is_empty() {
                notes.push(format!("'{text}' ist Text, also dimension statt metric"));
                self.dimension = Some(text.clone());
                self.metrics = numbers;
            }
        }
        let mut free: Vec<&String> = result
            .columns
            .iter()
            .filter(|column| !self.uses(column))
            .collect();
        let take_category = |free: &mut Vec<&String>| {
            let at = free
                .iter()
                .position(|column| !numeric_column(column))
                .or((!free.is_empty()).then_some(0))?;
            Some(free.remove(at).clone())
        };
        let mut filled = Vec::new();
        if matches!(kind.dim, "required" | "two") && self.dimension.is_none() {
            self.dimension = self
                .date_column
                .clone()
                .or_else(|| take_category(&mut free));
            filled.extend(self.dimension.as_ref().map(|c| format!("dimension={c}")));
        }
        if kind.dim == "two" && self.dimension2.is_none() {
            self.dimension2 = take_category(&mut free);
            filled.extend(self.dimension2.as_ref().map(|c| format!("dimension2={c}")));
        }
        if self.metrics.is_empty() && kind.metrics.0 > 0 {
            self.metrics = free
                .into_iter()
                .filter(|column| numeric_column(column))
                .take(kind.metrics.1)
                .cloned()
                .collect();
            if !self.metrics.is_empty() {
                filled.push(format!("metrics={}", self.metrics.join(",")));
            }
        }
        if !filled.is_empty() {
            notes.push(format!("Mapping ergänzt: {}", filled.join(", ")));
        }
    }
}

fn column_values<'a>(result: &'a QueryResult, column: &'a str) -> impl Iterator<Item = &'a Value> {
    let index = result.columns.iter().position(|c| c == column);
    result
        .rows
        .iter()
        .take(200)
        .filter_map(move |row| match row {
            Value::Object(map) => map.get(column),
            Value::Array(list) => index.and_then(|i| list.get(i)),
            _ => None,
        })
}

fn numeric(value: &Value) -> bool {
    match value {
        Value::Null | Value::Number(_) => true,
        Value::String(s) => s.trim().parse::<f64>().is_ok(),
        _ => false,
    }
}

fn check_numeric(result: &QueryResult, metrics: &[String]) -> Result<(), String> {
    for metric in metrics {
        if let Some(value) = column_values(result, metric).find(|value| !numeric(value)) {
            return Err(format!(
                "metric '{metric}' ist nicht numerisch (Wert {}). In SQL casten oder als dimension nutzen.",
                value.to_string().chars().take(40).collect::<String>()
            ));
        }
    }
    Ok(())
}

fn distinct(result: &QueryResult, column: Option<&String>, chars: usize) -> usize {
    column.map_or(0, |column| {
        column_values(result, column)
            .map(|value| match value {
                Value::String(text) => text.chars().take(chars).collect(),
                other => other.to_string(),
            })
            .collect::<std::collections::HashSet<String>>()
            .len()
    })
}

fn check_trend(kind: &Kind, result: &QueryResult, mapping: &Mapping) -> Result<(), String> {
    let time = mapping.dimension.as_ref().or(mapping.date_column.as_ref());
    if kind.name != "kpi" || time.is_none() || result.rows.is_empty() {
        return Ok(());
    }
    if distinct(result, time, 10) >= 2 {
        return Ok(());
    }
    Err(format!(
        "'kpi' braucht einen Verlauf, das Ergebnis hat aber nur einen Zeitpunkt in '{}'. Liefere eine Zeile pro Tag/Woche/Monat (GROUP BY über die Zeitspalte) statt eines vorab berechneten Gesamt- oder Durchschnittswerts; die Kopfzahl rechnet l8db selbst (für Durchschnitte options.headline 'average').",
        time.map(String::as_str).unwrap_or_default()
    ))
}

fn crowding(kind: &Kind, result: &QueryResult, mapping: &Mapping) -> Vec<String> {
    let series = distinct(result, mapping.dimension2.as_ref(), usize::MAX);
    match kind.name {
        "column" | "line" | "area" | "radar" if series > 8 => vec![format!(
            "dimension2 hat {series} Werte: Die App zeigt die 7 größten als eigene Serie und fasst den Rest zu „Weitere“ zusammen. Besser in SQL auf die wichtigsten Gruppen begrenzen."
        )],
        "sankey" => {
            let nodes = series.max(distinct(result, mapping.dimension.as_ref(), usize::MAX));
            if nodes > 12 {
                vec![format!(
                    "{nodes} Knoten auf einer Seite: Fluss zeigt je Seite nur so viele, wie in die Kartenhöhe passen, der Rest wird zu „Weitere“. Besser auf die wichtigsten Quellen/Ziele begrenzen oder die Karte höher machen."
                )]
            } else {
                Vec::new()
            }
        }
        _ => Vec::new(),
    }
}

fn ignored_note(ignored: &[String]) -> String {
    if ignored.is_empty() {
        String::new()
    } else {
        format!(
            " (unbekannte theme-Felder ignoriert: {}; möglich: {})",
            ignored.join(", "),
            theme_keys().join(", ")
        )
    }
}

fn values_of(args: &Value) -> Map<String, Value> {
    args["values"].as_object().cloned().unwrap_or_default()
}

fn dataset_query(
    dataset: &Value,
    kind: crate::db::DatabaseKind,
    variables: &[Value],
    values: &Map<String, Value>,
) -> (String, Mapping) {
    if dataset["mode"] == "expert" {
        return (
            builder::substitute(
                dataset["sql"].as_str().unwrap_or(""),
                variables,
                values,
                kind,
            ),
            Mapping::from(&dataset["mapping"]),
        );
    }
    let shape = shape_of(dataset);
    (
        builder::builder_sql(&dataset["simple"], kind, variables, values),
        Mapping {
            dimension: shape.dimension,
            dimension2: shape.dimension2,
            metrics: shape.metrics,
            date_column: None,
            inherited: Vec::new(),
        },
    )
}

fn check_variables(used: &[String], variables: &[Value]) -> Result<(), String> {
    match used
        .iter()
        .find(|name| !variables.iter().any(|v| v["name"] == name.as_str()))
    {
        Some(name) => Err(format!(
            "Variable {{{{{name}}}}} ist nicht definiert. Erst mit variables anlegen (create/update)."
        )),
        None => Ok(()),
    }
}

fn push(dashboard: &mut Value, key: &str, value: Value) {
    if let Some(list) = dashboard[key].as_array_mut() {
        list.push(value);
    }
}

fn prune(dashboard: &mut Value) {
    let used: Vec<Value> = dashboard["widgets"]
        .as_array()
        .map(|list| {
            list.iter()
                .flat_map(|w| std::iter::once(w["datasetId"].clone()).chain(app::dataset_ids(w)))
                .collect()
        })
        .unwrap_or_default();
    if let Some(list) = dashboard["datasets"].as_array_mut() {
        list.retain(|d| used.contains(&d["id"]));
    }
}

fn indent(text: &str) -> String {
    text.lines()
        .map(|line| format!("  {line}"))
        .collect::<Vec<_>>()
        .join("\n")
}

fn check_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("name fehlt.".into());
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(format!("name ist länger als {MAX_NAME_CHARS} Zeichen."));
    }
    Ok(name.to_string())
}

fn refresh(args: &Value) -> Result<Option<u64>, String> {
    match args.get("refreshSec") {
        None | Some(Value::Null) => Ok(None),
        Some(value) => match value.as_u64() {
            Some(n) if n == 0 || (10..=86_400).contains(&n) => Ok(Some(n)),
            _ => Err(REFRESH_HINT.into()),
        },
    }
}

async fn list(config: &McpConfig, args: &Value) -> Result<String, String> {
    let asked = text(args, "connection");
    let filter = asked
        .and_then(|target| sql_connection(config, target).ok())
        .map(|connection| connection.id.clone());
    let mut hidden = 0;
    let mut lines = Vec::new();
    for (value, _) in load_all().await? {
        let Some(connection) = dashboard_connection(config, &value) else {
            hidden += 1;
            continue;
        };
        if filter.as_ref().is_some_and(|id| *id != connection.id) {
            continue;
        }
        lines.push(format!(
            "{}\t{}\t{}\t{}\t{}\t{}",
            value["id"].as_str().unwrap_or(""),
            value["name"].as_str().unwrap_or(""),
            connection.name,
            value["widgets"].as_array().map_or(0, Vec::len),
            value["refreshSec"].as_u64().unwrap_or(0),
            value["pages"].as_array().map_or(0, Vec::len).max(1)
        ));
    }
    let mut out = if lines.is_empty() {
        "Keine Dashboards gefunden. Selbst gebaute erscheinen hier, sobald l8db einmal geöffnet war. action=create legt ein neues an.".to_string()
    } else {
        format!(
            "id\tname\tconnection\tcharts\trefreshSec\tpages\n{}",
            lines.join("\n")
        )
    };
    if let (Some(asked), None) = (asked, &filter) {
        out.push_str(&format!(
            "\nKeine freigegebene SQL-Verbindung heißt '{asked}', deshalb stehen hier alle Dashboards."
        ));
    }
    if hidden > 0 {
        out.push_str(&format!(
            "\n{hidden} weitere gehören zu Verbindungen, die in l8db unter MCP nicht freigegeben sind."
        ));
    }
    Ok(server::cap(out, config.max_chars))
}

fn describe(dashboard: &Value, connection: &McpConnection) -> String {
    let pages = pages_of(dashboard);
    let charts: Vec<Value> = dashboard["widgets"]
        .as_array()
        .map(|list| {
            list.iter()
                .map(|w| Value::Object(flatten(dashboard, w, &pages)))
                .collect()
        })
        .unwrap_or_default();
    let mut theme = dashboard["theme"].clone();
    if let Some(logo) = theme.get("logo").and_then(Value::as_str) {
        theme["logo"] = json!(compact_image(logo));
    }
    let mut out = json!({
        "id": dashboard["id"],
        "name": dashboard["name"],
        "connection": connection.name,
        "refreshSec": dashboard["refreshSec"],
        "variables": variables_of(dashboard),
        "pages": pages,
        "theme": theme,
        "design": dashboard["design"],
        "charts": charts,
    });
    let compare = sources::specs(&dashboard["compare"]);
    if !compare.is_empty() {
        out["compare"] = json!(compare);
    }
    serde_json::to_string_pretty(&out).unwrap_or_default()
}

fn field_lines(properties: &Value) -> Vec<String> {
    properties
        .as_object()
        .into_iter()
        .flatten()
        .map(|(key, schema)| {
            let kind = match &schema["type"] {
                Value::Array(list) => list
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join("|"),
                other => other.as_str().unwrap_or("").to_string(),
            };
            let mut line = format!("- {key} ({kind})");
            if let Some(values) = schema["enum"]
                .as_array()
                .filter(|values| values.len() <= 12)
            {
                let values: Vec<&str> = values.iter().filter_map(Value::as_str).collect();
                line.push_str(&format!(" {}", values.join("|")));
            }
            let nested = schema
                .get("properties")
                .or_else(|| schema["items"].get("properties"));
            if let Some(fields) = nested.and_then(Value::as_object) {
                let required = schema
                    .get("required")
                    .or_else(|| schema["items"].get("required"))
                    .and_then(Value::as_array);
                let fields: Vec<String> = fields
                    .keys()
                    .map(|field| {
                        let needed = required
                            .is_some_and(|list| list.iter().any(|item| item == field.as_str()));
                        if needed {
                            format!("{field} required")
                        } else {
                            field.clone()
                        }
                    })
                    .collect();
                line.push_str(&format!(" {{{}}}", fields.join(", ")));
            }
            if let Some(text) = schema["description"].as_str() {
                line.push_str(&format!(": {text}"));
            }
            line
        })
        .collect()
}

fn chart_types() -> String {
    let definition = tool_definition();
    let properties = &definition["inputSchema"]["properties"];
    let mut lines = vec![
        "Quick start. Create: {\"action\":\"create\",\"connection\":\"Shop\",\"name\":\"Sales\",\"charts\":[{\"type\":\"column\",\"title\":\"Orders per month\",\"sql\":\"SELECT month, COUNT(*) AS orders FROM orders GROUP BY month ORDER BY month\"}]}. Add: action=add_charts with dashboard and charts. Change: action=update_chart with dashboard, chart and spec {only the fields that change}. Delete: action=delete with the exact name, plus confirm=true when the user built it. Take table and column names from search and describe. The columns of the result are mapped on their own; everything below is optional.".to_string(),
        "Mapping names columns of the chart's SQL result. dimension = category or x-axis (ORDER BY it for time series), dimension2 = second category, metrics = numeric columns, dateColumn = date column that the period filter (7d, 30d, 90d, quarter, year, 12m) applies to. subtitle = line under the title.".to_string(),
        "Options (booleans unless noted): showValue headline number, showDelta trend badge, showPeriod period picker, colorOffset 0-7 start color, compare none|previous|year comparison period (default previous, needs dateColumn and period != all), headline auto|total|last|average|max|min value of the big number, unit text of 1-8 chars after values, decimals 0-4 (default auto), invertDelta lower is better (a falling value shows green), showLegend, stacked, curve monotone|linear, showGrid, labels values on chart, showPercent, sortBy none|asc|desc (by first metric), horizontal bars to the right (column), metricKeys subset of metrics to show. Every chart also takes prefix (text before values), colors {name: color} per series or category, thresholds [{value, color}] conditional colors, hideTitle, transparent, background; line, area and column take yMin/yMax axis bounds.".to_string(),
        "Builder (spec.builder instead of sql, editable in the app): {table, schema?, joins?: [{table, as?, on: \"artikel_id = id AND mandant = mandant\" (left side = parent table, right side = joined table), kind: left|inner, from?: alias of an earlier join for chains}], fields?: [{name, expr, type?: number|text|date, aggregate?}], dimension?: field or {field, bucket: none|day|week|month|quarter|year}, dimension2?, metrics: [\"count\" | \"sum(menge)\" | \"count_distinct(artikel.id)\" | \"<field name>\" | {agg, field, label}], filters?: [{field, op: eq|neq|gt|gte|lt|lte|contains|startsWith|endsWith|in|notIn|isNull|isNotNull, value}], dateColumn?, sort?: dimension|metric_desc|metric_asc, limit?}. Fields are referenced as column (base table), alias.column (joined table, alias defaults to the table name) or the name of a calculated field. In fields.expr write SQL of the connection with [column] / [alias.column] placeholders, e.g. sum([menge]) / nullif(sum([artikel.palettenfaktor]), 0); expressions with sum/avg/count/... are aggregates and become metrics as they are. Result columns are dim, dim2, m0, m1, ... A bare field name in metrics means the raw value (agg none), useful for table charts. Unsure how tables relate? action=joins suggests join columns with measured match rate; every saved join reports its match rate and warns when it multiplies rows. update_chart merges spec.builder into the existing builder, so send only the keys you change (e.g. joins, filters, fields).".to_string(),
        "Variables (create/update variables): [{name, label, type: select|text|number|date, default, options | optionsSql}]. They appear as filter controls above the dashboard. Use {{name}} in sql (replaced by a typed literal, empty = NULL, so write ({{mandant}} IS NULL OR mandant = {{mandant}})) and as builder filter value {\"field\": \"mandant\", \"op\": \"eq\", \"value\": \"{{mandant}}\"} (skipped while empty) or inside fields.expr. preview/run take values: {name: value}.".to_string(),
        "Compare databases (same tables in prod, staging, customer systems): dashboard field compare lists further SQL connections (names or {connection, database?, schema?}, max 5; [] turns it off). Every chart then runs its query once per database and shows them side by side: without dimension one value per database, with dimension one series per database (a table with two databases gets a Δ column), pivot/heatmap/sankey use the database as dimension2. Prefer builder charts: their SQL is generated per dialect and a default schema is mapped (public, dbo, main); sql must run unchanged on every database. A chart spec with connection reads only from that connection, or compares its own list, regardless of compare. Saving checks a chart's first database; action=run reports every database.".to_string(),
        "Design (professional dashboards):".to_string(),
        "- Layout: 2-4 kpi tiles on top, then one wide trend (area/line, w 8) next to a part-of-whole or ranking (donut with <= 6 categories or bars, w 4), then details (column, bars, table). A kpi always shows a sparkline and a trend %, never a bare number, so it needs a time dimension or a dateColumn: time dimension bucketed by day/week/month (ORDER BY it) → big number is the latest value; no dimension + dateColumn → big number is the period total, the sparkline groups by dateColumn (return rows per date, not one sum row). Add a period for the comparison. Call action=arrange after adding charts, then action=run to check plausibility.".to_string(),
        "- Labels: column aliases become legend and axis labels, so alias metrics with readable names in the user's language (SUM(amount) AS \"Umsatz\"). Give every chart a title and a subtitle that says what is measured (\"Summe pro Monat\", \"Anzahl Bestellungen\").".to_string(),
        "- Units: set options.unit (\"€\", \"%\", \"ms\", \"Stk.\") and decimals where it helps; never encode units in titles only. Set invertDelta for metrics where lower is better (costs, latency, cancellations).".to_string(),
        "- Comparison: set dateColumn and a period (7d, 30d, 90d, quarter, year, 12m) so charts compare against the previous period (options.compare previous|year|none, default previous). options.headline picks the big number (auto|total|last|average|max|min): average for averages, last for current state values (stock level, latency).".to_string(),
        "- Categories: keep them few (donut/funnel <= 6, bars <= 12) and fold the rest into \"Sonstige\" in SQL. ORDER BY the date dimension for time series.".to_string(),
        "- Colors: leave colorOffset alone; single-series charts use the connection accent, multi-series charts use a validated palette in fixed order. Use options.colors only for meaningful fixed colors (brand, status like Storno red) and options.thresholds for traffic-light rules (e.g. [{\"value\": 0, \"color\": \"#e11d48\"}, {\"value\": 90, \"color\": \"#f59e0b\"}, {\"value\": 100, \"color\": \"#16a34a\"}]).".to_string(),
        "Pages (create/update pages: [{id?, name, hidden?}], max 30): a dashboard can have several pages shown as tabs or a sidebar (theme.nav). update replaces the list; ids are generated from the name (\"Vertrieb\" -> vertrieb); charts and blocks on removed pages move to the first page. Every chart/block spec takes page (page id or name, default first page); update_chart with page moves it. arrange lays out each page on its own.".to_string(),
        "Theme (create/update theme, branding): {brand, tagline, logo, primary, background, surface, text, muted, border, palette: [1-8 colors], font: system|inter|serif|mono|rounded|condensed, radius: 0-32, card: outlined|elevated|flat|glass|plain (plain: no cards, quiet headlines), density: compact|normal|spacious, header: true shows logo, brand and tagline, nav: tabs|sidebar, timeline: true shows a bar of the last 24 months to pick the period (needs a chart with dateColumn), outline: true lists the charts of the page on the right}. Colors only as #hex or rgb()/rgba()/hsl()/hsla()/oklch()/oklab(). logo is a data:image/(png|jpeg|gif|webp|svg+xml) URL (max 512 KiB); remote image URLs are blocked by the app. update merges key by key, a key set to null or \"\" removes it, theme null resets all. Example: {\"brand\": \"Nordfrost GmbH\", \"tagline\": \"Kennzahlen Logistik\", \"primary\": \"#0f766e\", \"palette\": [\"#0f766e\", \"#f59e0b\", \"#6366f1\", \"#e11d48\"], \"radius\": 12, \"card\": \"elevated\", \"header\": true, \"nav\": \"tabs\"}. theme is the structured way to brand; design.css stays for free CSS on top.".to_string(),
        "Content blocks (chart spec type text|image|link|divider, no sql/builder/metrics/options): text = Markdown in text (headings, lists, bold, links; {{variable}} shows the current filter value, max 20000 chars), default 12x2; image = src data:image URL, fit contain|cover, optional href https://, default 3x3; link = button with text as label and targetPage (page id or name) or href (https://), default 3x1; divider = line with optional section label in text, default 12x1. All take align left|center|right and variant plain|card|accent; blocks may be as small as w 1 x h 1. Examples: {\"type\": \"text\", \"text\": \"# Willkommen\\nAktuelle Zahlen für **{{mandant}}**, täglich aktualisiert.\", \"variant\": \"accent\"} · {\"type\": \"image\", \"src\": \"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40'><circle cx='20' cy='20' r='18' fill='%230f766e'/></svg>\", \"w\": 2, \"h\": 2} · {\"type\": \"link\", \"text\": \"Zu Vertrieb\", \"targetPage\": \"Vertrieb\"} · {\"type\": \"divider\", \"text\": \"Umsatz\"}. update_chart edits block fields, and switches between block and chart (block to chart needs sql or builder).".to_string(),
        "Choosing the chart (vary per question, never default to the same kpi + line + bars page): one current number -> stat (no history) or kpi (with trend); value vs. target -> gauge (one) or score (per category); development over time -> line (few series), area (volume, stacked parts), column (periods to compare); ranking of categories -> bars (long names, many items) or column (few, short); part of a whole -> donut (<= 6 slices), share (spend or status mix as one bar with values), treemap (many parts, hierarchy feel); stages that shrink -> funnel; relation of two or three measures -> scatter; two category axes -> heatmap (pattern) or pivot (exact numbers); flows from source to target -> sankey; profile over several dimensions -> radar; rings for few categories against a common max; exact rows and actions -> table with columns formats; explanation or recommendation -> card. Look at the data first (preview/run): many categories, long labels, negative values, sparse dates or one row change the best choice. Mix 3-6 chart kinds on a page when the questions differ.".to_string(),
        "Variants (action=choose): when two views fit equally well (e.g. a ranking as bars vs. a share bar, a detail table vs. a pivot, a dense KPI strip vs. a narrative card page), build both as separate dashboards (create, same connection, names like \"Vertrieb · Variante A\"), then call choose with variants [{dashboard, label, description}] x2 and a question. l8db opens a modal with both previews side by side; the call waits for the decision (wait, default 300 s), deletes the other variant (discard, default true) and returns which one the user picked. Do this only for real alternatives, not for every chart.".to_string(),
        "Interactions (BI): options.crossFilter (default true) - clicking a category, bar or slice filters every other chart that uses the same column, like Power BI; options.drill (default true) - click offers Details with the underlying rows; options.target + targetLabel - target/reference line on line, area, column, bars and a target marker on kpi; type pivot - cross-tab with rows = dimension, columns = dimension2, cells = metric, totals and dataBars color scale; table also takes totals and dataBars.".to_string(),
        "BI pages like an ad-spend audit or a sales pipeline: a KPI strip of stat tiles (3-5 in one row, w 2-3, h 3; one SQL row each; metrics [value, extra] with columns formatting extra, e.g. 19.7 %; template as caption \"{{sources}} sources, last 30 days\"; thresholds turn alarming numbers red). A wide table without mapping, every SQL column in order, formatted via options.columns: labels, units, thresholds for good/bad values, a status column with style dot or an action column with style badge, sub for a second line (name over location), row: true to highlight rows that need action, style steps with stages for pipeline progress, detail: true for long notes in an expandable row, total sum on money columns. A card on the side for the recommendation (## heading, short sentence, a Markdown table | Fraud clicks | {{fraud}} |) followed by link blocks as buttons. share for a spend breakdown (Good / Suspicious / Fraud) with options.colors per category. Put titles in the user's language and hide titles (hideTitle) only where the content speaks for itself.".to_string(),
        "Layout (action=arrange with layout): rows from top to bottom, e.g. [[\"Umsatz\", \"Marge\"], [{\"chart\": \"Trend\", \"w\": 8}, \"Status\"], {\"charts\": [\"Tabelle\"], \"h\": 10}]. Missing w share the free columns by the chart's default width so every row fills all 12 columns; h per row defaults to the tallest content (stat 3, kpi 4, card by its text lines, charts their default). Charts left out are auto-arranged below. One page per row. think in rows of 12 columns and pass them explicitly instead of x/y per chart. Typical page: row 1 a KPI strip of 3-6 stat/kpi tiles (equal widths, h 3-4); row 2 the main trend wide (w 8) next to a narrow breakdown (donut, bars, share, w 4); row 3 a full-width table or two w 6 charts; a card with the recommendation beside a table (table w 8, card w 4). Narrow charts (donut, gauge, bars with few categories, stat) need 3-4 columns, trends and tables 6-12, sankey and heatmap 8-12. Give h only to make a row taller (long tables 10-14). Inside stat and card, options.align left|center|right aligns the content; center a lone big number, keep strips left-aligned.".to_string(),
        "App (type app): when the user wants something custom, modern, interactive or beyond these charts, write the whole page yourself as React or HTML. Call chart_types with chart=app first; it returns the guide.".to_string(),
        "Design for a company's own page: set theme (brand, logo, primary, palette, font, header true) so the dashboard looks like the company's own page. First page \"Übersicht\": a text block with a Markdown heading and a short intro, then 3-4 kpi tiles, a wide trend and link buttons to the detail pages. Further pages per topic (\"Vertrieb\", \"Finanzen\", \"Logistik\") with dividers labelled as section headers, then charts and a pivot or table for details. Keep cross filtering on so users can click into the data.".to_string(),
        "Grid: 12 columns, row height ~44px. type\tdimension\tmetrics\tdefault w x h\toptions\thint".to_string(),
    ];
    for kind in KINDS {
        let (min, max) = kind.metrics;
        lines.push(format!(
            "{}\t{}\t{}\t{}x{}\t{}\t{}",
            kind.name,
            kind.dim,
            if min == max {
                min.to_string()
            } else {
                format!("{min}-{max}")
            },
            kind.size.0,
            kind.size.1,
            kind.options.replace(' ', ","),
            kind.hint
        ));
    }
    for (name, size, min) in BLOCKS {
        lines.push(format!(
            "{name}\tblock\t0\t{}x{} (min {}x{})\talign,variant\tContent block without data, see Content blocks.",
            size.0, size.1, min.0, min.1
        ));
    }
    lines.push("Chart spec fields (charts items and spec):".into());
    lines.extend(field_lines(&properties["spec"]["properties"]));
    lines.push("Dashboard fields:".into());
    lines.extend(field_lines(&Value::Object(
        properties
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(key, schema)| {
                !["charts", "spec"].contains(&key.as_str()) && schema.get("description").is_some()
            })
            .map(|(key, schema)| (key.clone(), schema.clone()))
            .collect(),
    )));
    lines.join("\n")
}

#[cfg(test)]
#[path = "dashboard_tests.rs"]
mod tests;

#[path = "dashboard_args.rs"]
mod args;

pub(crate) use args::{normalize as normalize_args, same_name};

#[path = "dashboard_layout.rs"]
mod layout;

#[path = "dashboard_sources.rs"]
mod sources;

#[path = "dashboard_app.rs"]
mod app;

pub(crate) use app::request_path as app_request_path;

#[tauri::command]
pub async fn mcp_answer_app_check(id: String, report: Value) -> Result<(), String> {
    app::answer(&id, &report).await
}
