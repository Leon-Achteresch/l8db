use serde_json::{json, Value};

use super::{sql_connection, text};
use crate::db::DatabaseKind;
use crate::mcp::config::{McpConfig, McpConnection};
use crate::mcp::server;

const HIDDEN: &str = "verborgen";

pub(super) const MAX_SOURCES: usize = 6;
const MAX_FIELD_CHARS: usize = 200;

pub(super) struct Target {
    pub label: String,
    pub connection: Result<McpConnection, String>,
    schema: Option<String>,
    default: Option<String>,
}

fn key(source: &Value) -> String {
    format!(
        "{}\u{0}{}\u{0}{}",
        text(source, "connectionId").unwrap_or(""),
        text(source, "database").unwrap_or(""),
        text(source, "schema").unwrap_or("")
    )
}

fn unique(sources: Vec<Value>) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for source in sources {
        if out.len() < MAX_SOURCES && !out.iter().any(|other| key(other) == key(&source)) {
            out.push(source);
        }
    }
    out
}

pub(super) fn clean(value: &Value) -> Vec<Value> {
    let field = |source: &Value, name: &str| {
        text(source, name)
            .filter(|value| value.chars().count() <= MAX_FIELD_CHARS)
            .map(str::to_string)
    };
    unique(
        value
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|source| {
                let mut out = json!({"connectionId": field(source, "connectionId")?});
                for name in ["database", "schema", "name"] {
                    if let Some(value) = field(source, name) {
                        out[name] = json!(value);
                    }
                }
                Some(out)
            })
            .collect(),
    )
}

pub(super) fn parse(
    config: &McpConfig,
    value: Option<&Value>,
    max: usize,
    field: &str,
) -> Result<Vec<Value>, String> {
    let items: Vec<&Value> = match value {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(list)) => list.iter().collect(),
        Some(other) => vec![other],
    };
    let mut out = Vec::new();
    for item in items {
        let target = match item {
            Value::String(name) => Some(name.trim()).filter(|name| !name.is_empty()),
            Value::Object(_) => text(item, "connection"),
            _ => None,
        }
        .ok_or_else(|| {
            format!("{field} erwartet Verbindungsnamen oder {{connection, database?, schema?}}.")
        })?;
        let connection = sql_connection(config, target)?;
        let mut source = json!({"connectionId": connection.id, "name": connection.name});
        if let Some(database) = text(item, "database") {
            server::with_database(connection, &json!({"database": database}))?;
            source["database"] = json!(database);
        }
        if let Some(schema) = text(item, "schema") {
            source["schema"] = json!(schema);
        }
        out.push(source);
    }
    let out = clean(&json!(out));
    if out.len() > max {
        return Err(format!("{field}: maximal {max} Datenbanken."));
    }
    Ok(out)
}

fn spec(source: &Value) -> Value {
    let name = text(source, "name")
        .or(text(source, "connectionId"))
        .unwrap_or("");
    let mut out = json!({"connection": name});
    for field in ["database", "schema"] {
        if let Some(value) = text(source, field) {
            out[field] = json!(value);
        }
    }
    if out.as_object().is_some_and(|object| object.len() == 1) {
        json!(name)
    } else {
        out
    }
}

pub(super) fn redacted(config: &McpConfig, dashboard: &Value) -> Value {
    let hide = |value: &Value| -> Value {
        json!(clean(value)
            .into_iter()
            .map(|source| {
                let id = text(&source, "connectionId").unwrap_or("");
                if server::exposed(config).any(|connection| connection.id == id) {
                    source
                } else {
                    json!({"connectionId": id, "name": HIDDEN})
                }
            })
            .collect::<Vec<_>>())
    };
    let mut out = dashboard.clone();
    if out["compare"].is_array() {
        out["compare"] = hide(&dashboard["compare"]);
    }
    if let Some(datasets) = out["datasets"].as_array_mut() {
        for dataset in datasets
            .iter_mut()
            .filter(|dataset| dataset["sources"].is_array())
        {
            dataset["sources"] = hide(&dataset["sources"]);
        }
    }
    out
}

pub(super) fn specs(value: &Value) -> Vec<Value> {
    clean(value).iter().map(spec).collect()
}

fn label(source: &Value) -> String {
    let name = text(source, "name")
        .or(text(source, "connectionId"))
        .unwrap_or("");
    match text(source, "database").or(text(source, "schema")) {
        Some(scope) => format!("{name} ({scope})"),
        None => name.to_string(),
    }
}

pub(super) fn labels(value: &Value) -> String {
    clean(value)
        .iter()
        .map(label)
        .collect::<Vec<_>>()
        .join(", ")
}

fn default_schema(connection: &McpConnection) -> Option<String> {
    if connection.kind.capabilities().database_is_schema {
        return connection
            .database
            .clone()
            .or_else(|| server::configured_database(&connection.connection_string));
    }
    match connection.kind {
        DatabaseKind::Postgres => Some("public".into()),
        DatabaseKind::Mssql => Some("dbo".into()),
        DatabaseKind::Sqlite | DatabaseKind::SqliteHttp | DatabaseKind::Duckdb => {
            Some("main".into())
        }
        DatabaseKind::Oracle => url::Url::parse(&connection.connection_string)
            .ok()
            .and_then(|url| oracle_login(url.username())),
        _ => None,
    }
}

fn oracle_login(user: &str) -> Option<String> {
    let user = percent_encoding::percent_decode_str(user).decode_utf8_lossy();
    let user = user.trim();
    let lower = user.to_ascii_lowercase();
    let user = match lower.rfind(" as ") {
        Some(at) if lower[at + 4..].chars().all(|c| c.is_ascii_alphanumeric()) => user[..at].trim(),
        _ => user,
    };
    let login = user
        .strip_suffix(']')
        .and_then(|rest| rest.rsplit_once('[').map(|(_, inner)| inner))
        .unwrap_or(user)
        .trim();
    Some(login.to_uppercase()).filter(|login| !login.is_empty())
}

fn resolve(config: &McpConfig, source: &Value, known: bool) -> Result<McpConnection, String> {
    let id = text(source, "connectionId").unwrap_or("");
    let name = text(source, "name");
    let usable = |connection: &&McpConnection| {
        server::sql_family(connection.kind)
            && (known || server::exposed(config).any(|other| other.id == connection.id))
    };
    let found = match config
        .connections
        .iter()
        .find(|connection| connection.id == id)
    {
        Some(connection) => Some(connection).filter(usable),
        None => config
            .connections
            .iter()
            .filter(usable)
            .find(|connection| Some(connection.name.as_str()) == name),
    }
    .ok_or_else(|| {
        format!(
            "Verbindung '{}' ist für MCP nicht freigegeben.",
            name.unwrap_or(id)
        )
    })?;
    match text(source, "database") {
        Some(database) => server::with_database(found, &json!({"database": database})),
        None => Ok(found.clone()),
    }
}

pub(super) fn targets(
    config: &McpConfig,
    home: &McpConnection,
    dashboard: &Value,
    dataset: &Value,
    known: bool,
) -> Vec<Target> {
    let own = clean(&dataset["sources"]);
    let sources = if own.is_empty() {
        let mut all = vec![json!({"connectionId": home.id, "name": home.name})];
        all.extend(clean(&dashboard["compare"]));
        unique(all)
    } else {
        own
    };
    sources
        .iter()
        .map(|source| {
            let plain = text(source, "database").is_none();
            let connection = if plain && text(source, "connectionId") == Some(home.id.as_str()) {
                Ok(home.clone())
            } else {
                resolve(config, source, known)
            };
            Target {
                label: label(source),
                schema: text(source, "schema").map(str::to_string),
                default: connection.as_ref().ok().and_then(default_schema),
                connection,
            }
        })
        .collect()
}

pub(super) fn fixed_sql(dataset: &Value, target: &Target) -> Option<String> {
    target
        .schema
        .as_ref()
        .filter(|_| dataset["mode"] != "simple")
        .map(|schema| format!("Eigenes SQL lässt sich nicht auf das Schema '{schema}' umstellen."))
}

pub(super) fn pinned(config: &McpConfig, value: &Value) -> Result<Option<McpConnection>, String> {
    parse(config, Some(value), MAX_SOURCES, "connection")?
        .first()
        .map(|source| resolve(config, source, false))
        .transpose()
}

pub(super) fn dataset_for(dataset: &Value, origin: &Target, target: &Target) -> Value {
    if dataset["mode"] != "simple" {
        return dataset.clone();
    }
    let from = dataset["simple"]["schema"]
        .as_str()
        .unwrap_or("")
        .to_string();
    let origin_default = origin.schema.as_ref().or(origin.default.as_ref());
    let to = if from.is_empty() {
        target.schema.clone()
    } else if origin_default == Some(&from) {
        target.schema.clone().or_else(|| target.default.clone())
    } else {
        None
    }
    .unwrap_or_else(|| from.clone());
    if to == from {
        return dataset.clone();
    }
    let mut out = dataset.clone();
    out["simple"]["schema"] = json!(to);
    if !out["simple"]["schemaOrigin"].is_string() {
        out["simple"]["schemaOrigin"] = json!(from);
    }
    let moved = |join: &mut Value| {
        if join.is_object() && join["schema"].as_str().unwrap_or("") == from {
            join["schema"] = json!(to);
        }
    };
    moved(&mut out["simple"]["join"]);
    if let Some(joins) = out["simple"]["joins"].as_array_mut() {
        joins.iter_mut().for_each(moved);
    }
    out
}

pub(super) fn matrix_problem(chart: &str, dimension2: bool, count: usize) -> Option<String> {
    (count > 1 && dimension2 && matches!(chart, "pivot" | "heatmap" | "sankey")).then(|| {
        "Der Datenbank-Vergleich belegt dimension2; dimension2 entfernen oder column nutzen."
            .to_string()
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn oracle_login_matches_the_frontend_rule() {
        for (user, expected) in [
            ("scott", Some("SCOTT")),
            ("sys%20as%20sysdba", Some("SYS")),
            ("proxy%5Bapp_owner%5D", Some("APP_OWNER")),
            ("ProxyUser[Hr] as SYSOPER", Some("HR")),
            ("", None),
        ] {
            assert_eq!(super::oracle_login(user).as_deref(), expected, "{user}");
        }
    }
}
