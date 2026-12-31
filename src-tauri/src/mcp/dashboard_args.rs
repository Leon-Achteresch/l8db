use serde_json::{json, Map, Value};

use super::{KINDS, SPEC_ALIASES, SPEC_KEYS, STYLE_OPTIONS};

pub(super) const SETTINGS: &[&str] = &[
    "refreshSec",
    "design",
    "pages",
    "theme",
    "compare",
    "variables",
];
const SHARED: &[&str] = &["connection", "chart", "name", "values"];
const FILTERS: &[&str] = &["filter", "filters", "where", "condition"];
const COMPOUND: &[&str] = &["with", "union", "intersect", "except", "minus"];
const AFTER_WHERE: &[&str] = &[
    "group", "having", "window", "qualify", "order", "limit", "offset", "fetch", "for", "option",
];
const TYPO_MIN: usize = 8;
const FILLER: &[&str] = &[
    "dashboard",
    "dashboards",
    "board",
    "chart",
    "charts",
    "diagramm",
    "diagramme",
    "diagram",
    "das",
    "die",
    "der",
    "den",
    "dem",
    "mit",
    "im",
    "the",
    "with",
    "mein",
    "meine",
    "my",
];

pub(super) fn hollow(value: &Value) -> bool {
    match value {
        Value::Null => true,
        Value::String(text) => text.trim().is_empty(),
        Value::Array(list) => list.is_empty(),
        Value::Object(map) => map.is_empty(),
        _ => false,
    }
}

fn spec_field(key: &str) -> bool {
    SPEC_KEYS.contains(&key) || SPEC_ALIASES.iter().any(|(alias, _)| *alias == key)
}

pub(super) fn option_field(key: &str) -> bool {
    !SPEC_KEYS.contains(&key)
        && (key == "metricKeys"
            || STYLE_OPTIONS.contains(&key)
            || KINDS
                .iter()
                .any(|kind| kind.options.split(' ').any(|option| option == key)))
}

pub(crate) fn normalize(args: Value) -> Value {
    let Value::Object(mut args) = args else {
        return args;
    };
    let Some(action) = args
        .get("action")
        .and_then(Value::as_str)
        .map(|action| action.trim().to_lowercase())
    else {
        return Value::Object(args);
    };
    drop_form_filler(&mut args, &action);
    let has = |args: &Map<String, Value>, key: &str| args.get(key).is_some_and(|v| !hollow(v));
    if let (false, Some(list @ Value::Array(_))) = (
        has(&args, "charts"),
        args.get("spec")
            .and_then(|spec| spec.get("charts"))
            .cloned(),
    ) {
        args.remove("spec");
        args.insert("charts".into(), list);
    }
    let settings = SETTINGS.iter().any(|key| has(&args, key));
    let layout = has(&args, "layout");
    let refresh = args.get("refreshSec").and_then(Value::as_u64) > Some(0);
    let action = match action.as_str() {
        "delete" if has(&args, "chart") => "remove_chart".to_string(),
        "update" if has(&args, "chart") && !settings => "update_chart".to_string(),
        "update" if !settings => charts_action(&args).unwrap_or("update").to_string(),
        "get" | "run" if layout => "arrange".to_string(),
        "get" | "run" if refresh => {
            args.retain(|key, _| matches!(key.as_str(), "dashboard" | "connection" | "refreshSec"));
            "update".to_string()
        }
        _ => action,
    };
    args.insert("action".into(), json!(action));
    match action.as_str() {
        "create" if !has(&args, "name") => rename(&mut args, "dashboard", "name"),
        "get" | "run" | "arrange" | "add_charts" | "remove_chart" | "delete"
            if !has(&args, "dashboard") =>
        {
            rename(&mut args, "name", "dashboard")
        }
        _ => {}
    }
    match action.as_str() {
        "update_chart" if !has(&args, "charts") || has(&args, "chart") => patch(&mut args),
        "create" | "add_charts" if !has(&args, "charts") => gather(&mut args),
        _ => {}
    }
    Value::Object(args)
}

fn charts_action(args: &Map<String, Value>) -> Option<&'static str> {
    let renamed = args
        .get("name")
        .is_some_and(|name| !hollow(name) && Some(name) != args.get("dashboard"));
    let list = args
        .get("charts")?
        .as_array()
        .filter(|list| !list.is_empty() && !renamed)?;
    let all = |keys: &[&str]| {
        list.iter()
            .all(|chart| keys.iter().any(|key| chart.get(*key).is_some()))
    };
    if all(&["chart", "id", "title"]) {
        Some("update_chart")
    } else if all(&["sql", "query", "builder"]) {
        Some("add_charts")
    } else {
        None
    }
}

fn drop_form_filler(args: &mut Map<String, Value>, action: &str) {
    let expected = |key: &str| {
        SETTINGS.contains(&key)
            || matches!(key, "name" | "dashboard")
            || match action {
                "arrange" => key == "layout",
                "create" | "add_charts" => key == "charts",
                "update_chart" => matches!(key, "chart" | "spec" | "charts"),
                "remove_chart" => key == "chart",
                _ => false,
            }
    };
    if !args
        .iter()
        .any(|(key, value)| hollow(value) && !expected(key) && !spec_only(key))
    {
        return;
    }
    let only_refresh = action == "update"
        && !args.iter().any(|(key, value)| {
            !hollow(value)
                && key != "refreshSec"
                && (SETTINGS.contains(&key.as_str())
                    || matches!(key.as_str(), "name" | "chart" | "charts" | "spec"))
        });
    args.retain(|key, value| {
        let unused = match key.as_str() {
            "limit" | "wait" => true,
            "refreshSec" => !only_refresh,
            _ => false,
        };
        !(hollow(value) || unused && *value == json!(0))
    });
}

fn spec_only(key: &str) -> bool {
    FILTERS.contains(&key) || spec_field(key) && !SHARED.contains(&key)
}

pub(super) fn apply_filter(spec: &mut Map<String, Value>, known: Option<&str>) {
    let Some((key, filter)) = FILTERS
        .iter()
        .find_map(|key| Some((*key, spec.get(*key)?.as_str()?)))
    else {
        return;
    };
    let sql = match spec.get("sql") {
        Some(sql) => sql.as_str(),
        None => known,
    };
    if let Some(sql) = sql.and_then(|sql| with_filter(sql, filter)) {
        spec.remove(key);
        spec.insert("sql".into(), json!(sql));
    }
}

fn clauses(sql: &str) -> Vec<(usize, String)> {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut depth = 0i32;
    let mut quote = None;
    for (at, c) in sql.char_indices().chain([(sql.len(), ' ')]) {
        if let Some(end) = quote {
            if c == end {
                quote = None;
            }
            continue;
        }
        if c.is_alphanumeric() || matches!(c, '_' | '$' | '.') {
            word.push(c);
            continue;
        }
        if depth == 0 && !word.is_empty() {
            words.push((at - word.len(), word.to_lowercase()));
        }
        word.clear();
        match c {
            '\'' | '"' | '`' => quote = Some(c),
            '[' => quote = Some(']'),
            '{' => quote = Some('}'),
            '(' => depth += 1,
            ')' => depth -= 1,
            _ => {}
        }
    }
    words
}

pub(super) fn with_filter(sql: &str, filter: &str) -> Option<String> {
    let sql = sql.trim_end_matches(|c: char| c == ';' || c.is_whitespace());
    let filter = filter.trim();
    let filter = match filter.get(..6) {
        Some(start) if start.eq_ignore_ascii_case("where ") => filter[6..].trim(),
        _ => filter,
    };
    let unclear = ["--", "/*", "#", "\\"]
        .iter()
        .any(|part| sql.contains(part) || filter.contains(part));
    let words = clauses(sql);
    let count = |wanted: &str| words.iter().filter(|(_, word)| word == wanted).count();
    if filter.is_empty()
        || unclear
        || words.first()?.1 != "select"
        || count("select") != 1
        || COMPOUND.iter().any(|word| count(word) > 0)
    {
        return None;
    }
    let from = words.iter().position(|(_, word)| word == "from")?;
    let rest = &words[from..];
    let end = rest
        .iter()
        .find(|(_, word)| AFTER_WHERE.contains(&word.as_str()))
        .map_or(sql.len(), |(at, _)| *at);
    let tail = &sql[end..];
    let changed = match rest.iter().find(|(at, word)| *at < end && word == "where") {
        Some((at, _)) => {
            let known = sql[at + 5..end].trim();
            if known == filter || known.ends_with(&format!("AND ({filter})")) {
                return Some(sql.to_string());
            }
            format!("{}WHERE ({known}) AND ({filter}) {tail}", &sql[..*at])
        }
        None => format!("{} WHERE {filter} {tail}", sql[..end].trim_end()),
    };
    Some(changed.trim_end().to_string())
}

fn rename(args: &mut Map<String, Value>, from: &str, to: &str) {
    if let Some(value) = args.remove(from).filter(|value| !hollow(value)) {
        args.insert(to.into(), value);
    }
}

fn loose(args: &mut Map<String, Value>) -> Map<String, Value> {
    let keys: Vec<String> = args
        .keys()
        .filter(|key| spec_only(key) || option_field(key) && !SETTINGS.contains(&key.as_str()))
        .cloned()
        .collect();
    keys.into_iter()
        .filter_map(|key| args.remove(&key).map(|value| (key, value)))
        .collect()
}

fn patch(args: &mut Map<String, Value>) {
    if let (Some(Value::Array(list)), true) =
        (args.get("charts"), args.get("spec").is_none_or(hollow))
    {
        if let [Value::Object(only)] = list.as_slice() {
            let only = only.clone();
            args.insert("spec".into(), Value::Object(only));
            args.remove("charts");
        }
    }
    let mut spec = match args.get("spec") {
        None | Some(Value::Null) => Map::new(),
        Some(Value::Object(spec)) => spec.clone(),
        Some(_) => return,
    };
    if spec.is_empty() {
        if let Some(Value::Object(values)) = args.get("values") {
            if values
                .keys()
                .any(|key| spec_field(key) || option_field(key))
            {
                spec = values.clone();
                args.remove("values");
            }
        }
    }
    for (key, value) in loose(args) {
        spec.entry(key).or_insert(value);
    }
    let placed = args.get("dashboard").is_some_and(|value| !hollow(value));
    let named = ["dashboard", "chart"]
        .iter()
        .any(|key| args.get(*key) == args.get("name"));
    if !placed && !spec.is_empty() {
        rename(args, "name", "dashboard");
    } else if !named && !["title", "name"].iter().any(|key| spec.contains_key(*key)) {
        if let Some(name) = args.remove("name").filter(|name| !hollow(name)) {
            spec.insert("title".into(), name);
        }
    }
    if !spec.is_empty() {
        args.insert("spec".into(), Value::Object(spec));
    }
}

fn embedded(value: Option<&Value>) -> Option<Value> {
    let spec = match value? {
        Value::String(text) => serde_json::from_str(text.trim()).ok()?,
        other => other.clone(),
    };
    (spec.is_object() && !hollow(&spec)).then_some(spec)
}

fn gather(args: &mut Map<String, Value>) {
    if let Some(spec) = embedded(args.get("chart")) {
        args.remove("chart");
        args.insert("charts".into(), json!([spec]));
        return;
    }
    let spec = match args.get("spec") {
        Some(Value::Object(spec)) if !spec.is_empty() => spec.clone(),
        _ => {
            let content = ["sql", "query", "type", "builder", "code", "text"];
            let described =
                |map: &Map<String, Value>| map.keys().any(|key| content.contains(&key.as_str()));
            let mut spec = match args.get("values").and_then(Value::as_object).cloned() {
                Some(values) if described(&values) => {
                    args.remove("values");
                    values
                }
                _ if described(args) => Map::new(),
                _ => return,
            };
            for (key, value) in loose(args) {
                spec.entry(key).or_insert(value);
            }
            let free = ["title", "type"]
                .into_iter()
                .find(|key| !spec.contains_key(*key));
            if let (Some(chart), Some(key)) = (args.remove("chart"), free) {
                spec.insert(key.into(), chart);
            }
            spec
        }
    };
    args.remove("spec");
    args.insert("charts".into(), json!([spec]));
}

fn words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty() && !FILLER.contains(word))
        .map(str::to_string)
        .collect()
}

fn alike(asked: &str, known: &str) -> bool {
    let (length, limit) = (asked.chars().count(), known.chars().count());
    asked == known
        || length.min(limit) >= 4
            && (known.contains(asked) || asked.starts_with(known) && length <= limit + 2)
}

fn squash(text: &str) -> String {
    text.to_lowercase()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect()
}

pub(crate) fn same_name(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
        || !squash(a).is_empty() && squash(a) == squash(b)
}

pub(super) fn same_words(a: &str, b: &str) -> bool {
    let known = words(a);
    !known.is_empty() && known == words(b)
}

pub(super) fn before_rename<'a>(target: &'a str, name: &str) -> Option<&'a str> {
    let (target, name) = (target.trim(), name.trim());
    let at = target.len().checked_sub(name.len())?;
    let (start, end) = (target.get(..at)?, target.get(at..)?);
    let (old, link) = start.trim_end().rsplit_once(char::is_whitespace)?;
    let joined = ["in", "to", "zu", "nach", "auf", "als", "into", "->", "→"];
    (!name.is_empty()
        && end.to_lowercase() == name.to_lowercase()
        && joined.contains(&link.to_lowercase().as_str()))
    .then_some(old)
}

pub(super) fn mentioned(text: &str, names: Vec<String>) -> Option<String> {
    let fold = |text: &str| squash(text).replace(['ä', 'ö'], "ü");
    let text = fold(text);
    names.into_iter().find(|name| {
        let known = fold(name);
        words(name).len() > 1 && known.chars().count() >= TYPO_MIN && text.contains(&known)
    })
}

pub(super) fn mistyped(asked: &str, known: &str) -> bool {
    let digits = |text: &str| -> String { text.chars().filter(|c| c.is_numeric()).collect() };
    let (asked, known) = (squash(asked), squash(known));
    let a: Vec<char> = asked.chars().collect();
    let b: Vec<char> = known.chars().collect();
    let start = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let end = a[start..]
        .iter()
        .rev()
        .zip(b[start..].iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    a.len().min(b.len()) >= TYPO_MIN
        && a.len().max(b.len()) - start - end <= 1
        && digits(&asked) == digits(&known)
}

pub(super) fn closest(names: &[String], wanted: &str) -> Vec<usize> {
    let lower = wanted.trim().to_lowercase();
    let asked = words(wanted);
    let hits = |fits: &dyn Fn(&str) -> bool| -> Vec<usize> {
        names
            .iter()
            .enumerate()
            .filter(|(_, name)| fits(name))
            .map(|(index, _)| index)
            .collect()
    };
    let exact = hits(&|name| name.to_lowercase() == lower);
    if !exact.is_empty() {
        return exact;
    }
    let same = hits(&|name| same_name(name, wanted));
    if !same.is_empty() || asked.is_empty() {
        return same;
    }
    let plain = hits(&|name| words(name) == asked);
    if !plain.is_empty() {
        return plain;
    }
    let near = hits(&|name| {
        let known = words(name);
        asked
            .iter()
            .all(|word| known.iter().any(|other| alike(word, other)))
    });
    if !near.is_empty() {
        return near;
    }
    hits(&|name| mistyped(wanted, name))
}

pub(super) fn quoted(names: &[String]) -> String {
    const SHOWN: usize = 20;
    let mut out = names
        .iter()
        .take(SHOWN)
        .map(|name| format!("'{name}'"))
        .collect::<Vec<_>>()
        .join(", ");
    if names.len() > SHOWN {
        out.push_str(&format!(" und {} weitere", names.len() - SHOWN));
    }
    out
}
