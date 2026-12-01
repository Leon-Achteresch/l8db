use super::*;
use crate::db::provider::DatabaseKind;

pub(super) const MAX_ACTIONS: usize = 30;
const MAX_ACTION_NAME: usize = 60;
const MAX_PARAMS: usize = 20;
const MAX_OPTIONS: usize = 200;
const MAX_ROW_ACTIONS: usize = 6;
const PARAM_TYPES: &[&str] = &["text", "number", "date", "select"];
const STATEMENT_WORDS: &[&str] = &[
    "insert", "update", "delete", "merge", "drop", "create", "alter", "truncate", "exec",
    "execute", "grant", "revoke", "deny", "shutdown", "kill", "backup", "restore", "dbcc", "bulk",
    "waitfor", "use", "declare",
];

fn identifier(name: &str) -> bool {
    let mut chars = name.chars();
    chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
        && name.len() <= 64
}

pub(super) fn check_write_sql(sql: &str, kind: DatabaseKind) -> Result<(), String> {
    let statements = match kind {
        DatabaseKind::Oracle => crate::db::oracle::statement_count(sql),
        _ => redact::statement_count(sql),
    };
    if statements != 1 {
        return Err("sql muss genau eine Anweisung sein.".into());
    }
    let words = redact::word_depths(sql, matches!(kind, DatabaseKind::Mysql));
    let first = words.first().map(|(word, _)| word.as_str()).unwrap_or("");
    if !matches!(first, "insert" | "update" | "delete" | "merge") {
        return Err("sql einer Aktion beginnt mit INSERT, UPDATE, DELETE oder MERGE.".into());
    }
    if matches!(first, "update" | "delete")
        && !words
            .iter()
            .any(|(word, depth)| *depth == 0 && word == "where")
    {
        return Err(format!(
            "{} ohne WHERE ist als Aktion nicht erlaubt.",
            first.to_uppercase()
        ));
    }
    if matches!(
        kind,
        DatabaseKind::Mssql | DatabaseKind::Odbc | DatabaseKind::Jdbc
    ) && words.iter().enumerate().skip(1).any(|(index, (word, _))| {
        STATEMENT_WORDS.contains(&word.as_str())
            && !(first == "merge" && words[index - 1].0 == "then")
    }) {
        return Err("sql muss genau eine Anweisung sein.".into());
    }
    Ok(())
}

fn param(raw: &Value, at: &str) -> Result<Value, String> {
    let object = raw
        .as_object()
        .ok_or(format!("{at}: Parameter muss ein Objekt sein."))?;
    let name = object
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if !identifier(name) {
        return Err(format!(
            "{at}: Parametername '{name}' muss mit Buchstabe oder _ beginnen und nur A-Z, 0-9, _ enthalten."
        ));
    }
    let kind = object.get("type").and_then(Value::as_str).unwrap_or("text");
    if !PARAM_TYPES.contains(&kind) {
        return Err(format!(
            "{at}: type von '{name}' muss {} sein.",
            PARAM_TYPES.join(", ")
        ));
    }
    let mut out = json!({"name": name, "type": kind});
    if let Some(label) = object.get("label").and_then(Value::as_str).map(str::trim) {
        if label.chars().count() > 120 {
            return Err(format!(
                "{at}: label von '{name}' ist länger als 120 Zeichen."
            ));
        }
        if !label.is_empty() {
            out["label"] = json!(label);
        }
    }
    let options: Vec<String> = object
        .get("options")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|v| match v {
                    Value::String(text) => Some(text.trim().to_string()),
                    Value::Number(n) => Some(n.to_string()),
                    _ => None,
                })
                .filter(|text| !text.is_empty())
                .collect()
        })
        .unwrap_or_default();
    if kind == "select" && options.is_empty() {
        return Err(format!("{at}: '{name}' ist select und braucht options."));
    }
    if options.len() > MAX_OPTIONS {
        return Err(format!("{at}: höchstens {MAX_OPTIONS} options."));
    }
    if !options.is_empty() {
        out["options"] = json!(options);
    }
    match object.get("default") {
        Some(Value::String(text)) if !text.is_empty() => out["default"] = json!(text),
        Some(Value::Number(n)) => out["default"] = json!(n.to_string()),
        _ => {}
    }
    if object.get("optional") == Some(&Value::Bool(true)) {
        out["optional"] = json!(true);
    }
    Ok(out)
}

fn unique_id(name: &str, taken: &[String]) -> String {
    let base = slug(name);
    let mut id = base.clone();
    let mut n = 2;
    while taken.contains(&id) {
        id = format!("{base}-{n}");
        n += 1;
    }
    id
}

pub(super) fn prepare(
    raw: Option<&Value>,
    current: &[Value],
    variables: &[Value],
    kind: DatabaseKind,
) -> Result<Vec<Value>, String> {
    let list = match raw {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(list)) => list,
        Some(_) => return Err("actions muss eine Liste sein.".into()),
    };
    if list.len() > MAX_ACTIONS {
        return Err(format!("Höchstens {MAX_ACTIONS} actions."));
    }
    let mut out: Vec<Value> = Vec::new();
    let mut ids: Vec<String> = Vec::new();
    for (index, entry) in list.iter().enumerate() {
        let object = entry
            .as_object()
            .ok_or(format!("actions[{index}] muss ein Objekt sein."))?;
        let name = object
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let at = format!("Aktion '{name}'");
        if name.is_empty() || name.chars().count() > MAX_ACTION_NAME {
            return Err(format!(
                "actions[{index}]: name (Button-Beschriftung) mit 1 bis {MAX_ACTION_NAME} Zeichen fehlt."
            ));
        }
        if out
            .iter()
            .any(|other| other["name"].as_str().map(str::to_lowercase) == Some(name.to_lowercase()))
        {
            return Err(format!("{at} gibt es doppelt."));
        }
        let sql = object
            .get("sql")
            .and_then(Value::as_str)
            .map(|sql| {
                sql.trim()
                    .trim_end_matches(|c: char| c == ';' || c.is_whitespace())
            })
            .unwrap_or("");
        if sql.is_empty() {
            return Err(format!("{at}: sql fehlt."));
        }
        if sql.chars().count() > MAX_SQL_CHARS {
            return Err(format!("{at}: sql ist länger als {MAX_SQL_CHARS} Zeichen."));
        }
        check_write_sql(sql, kind).map_err(|e| format!("{at}: {e}"))?;
        let tokens = text_tokens(sql);
        let filters: Vec<&str> = variables
            .iter()
            .filter_map(|v| v["name"].as_str())
            .collect();
        let params: Vec<Value> = match object.get("params") {
            Some(Value::Array(list)) => list
                .iter()
                .enumerate()
                .map(|(i, raw)| param(raw, &format!("{at} params[{i}]")))
                .collect::<Result<_, _>>()?,
            None | Some(Value::Null) => tokens
                .iter()
                .filter(|token| !filters.contains(&token.as_str()))
                .map(|token| {
                    if identifier(token) {
                        Ok(json!({"name": token, "type": "text"}))
                    } else {
                        Err(format!(
                            "{at}: Platzhalter {{{{{token}}}}} muss mit Buchstabe oder _ beginnen und nur A-Z, 0-9, _ enthalten."
                        ))
                    }
                })
                .collect::<Result<_, _>>()?,
            Some(_) => return Err(format!("{at}: params muss eine Liste sein.")),
        };
        if params.len() > MAX_PARAMS {
            return Err(format!("{at}: höchstens {MAX_PARAMS} params."));
        }
        let names: Vec<&str> = params.iter().filter_map(|p| p["name"].as_str()).collect();
        if let Some(name) = names
            .iter()
            .enumerate()
            .find(|(i, name)| names[..*i].contains(name))
            .map(|(_, name)| name)
        {
            return Err(format!("{at}: Parameter '{name}' doppelt."));
        }
        if let Some(missing) = names.iter().find(|name| !tokens.iter().any(|t| t == *name)) {
            return Err(format!(
                "{at}: Parameter '{missing}' kommt in sql nicht vor. Platzhalter {{{{{missing}}}}} ohne Anführungszeichen einsetzen."
            ));
        }
        if let Some(unknown) = tokens
            .iter()
            .find(|t| !names.contains(&t.as_str()) && !filters.contains(&t.as_str()))
        {
            return Err(format!(
                "{at}: Platzhalter {{{{{unknown}}}}} ist weder Parameter noch Filter."
            ));
        }
        let id = object
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(str::to_string)
            .or_else(|| {
                current
                    .iter()
                    .find(|old| {
                        old["name"].as_str().map(str::to_lowercase) == Some(name.to_lowercase())
                    })
                    .and_then(|old| old["id"].as_str().map(str::to_string))
            })
            .filter(|id| !ids.contains(id))
            .unwrap_or_else(|| unique_id(name, &ids));
        if id.chars().count() > 64 {
            return Err(format!("{at}: id ist länger als 64 Zeichen."));
        }
        ids.push(id.clone());
        let mut action = json!({"id": id, "name": name, "sql": sql});
        if !params.is_empty() {
            action["params"] = json!(params);
        }
        if object.get("danger") == Some(&Value::Bool(true)) {
            action["danger"] = json!(true);
        }
        out.push(action);
    }
    Ok(out)
}

pub(super) fn keep(raw: &Value) -> Vec<Value> {
    raw.as_array()
        .into_iter()
        .flatten()
        .filter(|action| {
            let text = |key: &str, max: usize| {
                action[key]
                    .as_str()
                    .is_some_and(|value| !value.trim().is_empty() && value.chars().count() <= max)
            };
            text("id", 64) && text("name", MAX_ACTION_NAME) && text("sql", MAX_SQL_CHARS)
        })
        .take(MAX_ACTIONS)
        .cloned()
        .collect()
}

fn resolve(actions: &[Value], reference: &str) -> Option<String> {
    let lower = reference.trim().to_lowercase();
    actions
        .iter()
        .find(|action| action["id"].as_str() == Some(reference.trim()))
        .or_else(|| {
            actions.iter().find(|action| {
                action["name"].as_str().map(str::to_lowercase) == Some(lower.clone())
            })
        })
        .and_then(|action| action["id"].as_str().map(str::to_string))
}

fn names(actions: &[Value]) -> String {
    let list: Vec<&str> = actions
        .iter()
        .filter_map(|action| action["name"].as_str())
        .collect();
    if list.is_empty() {
        "keine, erst mit actions anlegen (create/update)".into()
    } else {
        list.join(", ")
    }
}

pub(super) fn link(dashboard: &mut Value, prune: bool) -> Result<usize, String> {
    let actions = dashboard["actions"].as_array().cloned().unwrap_or_default();
    let mut dropped = 0;
    let Some(widgets) = dashboard["widgets"].as_array_mut() else {
        return Ok(0);
    };
    for widget in widgets {
        let title = widget["title"].as_str().unwrap_or("").to_string();
        if let Some(list) = widget["options"]["rowActions"].as_array().cloned() {
            if list.len() > MAX_ROW_ACTIONS && !prune {
                return Err(format!(
                    "Chart '{title}': höchstens {MAX_ROW_ACTIONS} rowActions."
                ));
            }
            let mut ids: Vec<String> = Vec::new();
            for reference in list.iter().filter_map(Value::as_str) {
                match resolve(&actions, reference) {
                    Some(id) if !ids.contains(&id) => ids.push(id),
                    Some(_) => {}
                    None if prune => dropped += 1,
                    None => {
                        return Err(format!(
                            "Chart '{title}': rowActions '{reference}' gibt es nicht. Aktionen: {}",
                            names(&actions)
                        ))
                    }
                }
            }
            dropped += ids.len().saturating_sub(MAX_ROW_ACTIONS);
            ids.truncate(MAX_ROW_ACTIONS);
            if ids.is_empty() {
                if let Some(options) = widget["options"].as_object_mut() {
                    options.remove("rowActions");
                }
            } else {
                widget["options"]["rowActions"] = json!(ids);
            }
        }
        if let Some(reference) = widget["block"]["action"].as_str().map(str::to_string) {
            match resolve(&actions, &reference) {
                Some(id) => widget["block"]["action"] = json!(id),
                None if prune => {
                    dropped += 1;
                    if let Some(block) = widget["block"].as_object_mut() {
                        block.remove("action");
                    }
                }
                None => {
                    return Err(format!(
                        "Button: action '{reference}' gibt es nicht. Aktionen: {}",
                        names(&actions)
                    ))
                }
            }
        }
    }
    Ok(dropped)
}
