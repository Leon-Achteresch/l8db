use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use super::*;

pub(super) const KEYS: &[&str] = &["code", "data", "edits"];
pub(super) const GUIDE: &str = include_str!("dashboard_app.md");
const MAX_CODE: usize = 256 * 1024;
const MAX_DATA: usize = 12;
const MAX_DATA_NAME: usize = 40;
const SAMPLE_CELLS: usize = 100_000;
const MANY_ROWS: usize = 5000;
const SHOWN_TEXT: usize = 600;
const PICKUP: Duration = Duration::from_millis(2500);
const ANSWER: Duration = Duration::from_secs(20);
const POLL: Duration = Duration::from_millis(60);
const SPEC: &[&str] = &[
    "type", "title", "subtitle", "page", "x", "y", "w", "h", "code", "data", "edits", "variant",
    "period", "id",
];
const DATA: &[&str] = &["sql", "builder", "dateColumn", "connection"];

struct Sample {
    data: Value,
    shown: String,
    rows: usize,
    masked: Vec<String>,
}

pub(super) struct Check {
    title: String,
    code: String,
    samples: BTreeMap<String, Value>,
}

pub(super) fn spec_properties() -> Value {
    json!({
        "code": {"type": "string", "description": "app: React component with export default (Tailwind, motion, lucide-react, l8db) or HTML"},
        "data": {"type": ["object", "null"], "description": "app: {name: {sql | builder, dateColumn?, connection?}}, read with useData(name); update merges, null removes", "additionalProperties": {"type": ["object", "string", "null"]}},
        "edits": {"type": "array", "items": {"type": "object"}, "description": "app: patch the code on update_chart, [{find, replace}], find must be unique"}
    })
}

pub(super) fn is_app(spec: &Map<String, Value>, base: Option<&Value>) -> bool {
    match spec.get("type").and_then(Value::as_str) {
        Some(name) => block_type(name) == Some("app"),
        None => base.and_then(block_kind) == Some("app"),
    }
}

pub(super) fn dataset_ids(widget: &Value) -> Vec<Value> {
    if block_kind(widget) != Some("app") {
        return Vec::new();
    }
    widget["block"]["data"]
        .as_object()
        .map(|data| data.values().cloned().collect())
        .unwrap_or_default()
}

fn datasets<'a>(dashboard: &'a Value, widget: &'a Value) -> Vec<(&'a str, &'a Value)> {
    widget["block"]["data"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(name, id)| {
            dashboard["datasets"]
                .as_array()?
                .iter()
                .find(|dataset| dataset["id"] == *id)
                .map(|dataset| (name.as_str(), dataset))
        })
        .collect()
}

pub(super) fn describe_data(dashboard: &Value, widget: &Value) -> Value {
    let mut out = Map::new();
    for (name, dataset) in datasets(dashboard, widget) {
        let mut entry = if dataset["mode"] == "expert" {
            json!({"sql": dataset["sql"], "dateColumn": dataset["mapping"]["dateColumn"]})
        } else {
            json!({"builder": builder::describe_builder(&dataset["simple"])})
        };
        if let Some(source) = sources::specs(&dataset["sources"]).into_iter().next() {
            entry["connection"] = source;
        }
        out.insert(name.into(), entry);
    }
    Value::Object(out)
}

pub(super) fn code_hint(widget: &Value) -> Value {
    let code = widget["block"]["code"].as_str().unwrap_or("");
    json!(format!(
        "<{} Zeichen, action=get mit chart={} zeigt den Code>",
        code.chars().count(),
        widget["id"].as_str().unwrap_or("")
    ))
}

pub(super) fn check_app_variables(
    dashboard: &Value,
    widget: &Value,
    variables: &[Value],
) -> Result<(), String> {
    for (name, dataset) in datasets(dashboard, widget) {
        check_variables(&builder::dataset_variables(dataset), variables)
            .map_err(|e| format!("Daten '{name}': {e}"))?;
    }
    Ok(())
}

fn valid_name(name: &str) -> bool {
    name.len() <= MAX_DATA_NAME
        && name
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn called(code: &str, function: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for (at, _) in code.match_indices(function) {
        if code[..at]
            .chars()
            .next_back()
            .is_some_and(|c| c.is_alphanumeric() || c == '_')
        {
            continue;
        }
        let Some(rest) = code[at + function.len()..].trim_start().strip_prefix('(') else {
            continue;
        };
        let rest = rest.trim_start();
        let Some(quote) = rest.chars().next().filter(|c| "\"'`".contains(*c)) else {
            continue;
        };
        let Some(end) = rest[1..].find(quote) else {
            continue;
        };
        let name = rest[1..=end].to_string();
        if !out.contains(&name) {
            out.push(name);
        }
    }
    out
}

fn known(names: &[String]) -> String {
    if names.is_empty() {
        "keine".into()
    } else {
        names.join(", ")
    }
}

fn check_names(code: &str, data: &[String], variables: &[Value]) -> Result<Vec<String>, String> {
    let used: Vec<String> = ["useData", "l8db.data", "l8db.onData"]
        .iter()
        .flat_map(|function| called(code, function))
        .collect();
    if let Some(name) = used.iter().find(|name| !data.contains(name)) {
        return Err(format!(
            "Der Code liest Daten '{name}', die es nicht gibt. Vorhanden: {}. Unter data ergänzen.",
            known(data)
        ));
    }
    let filters: Vec<String> = variables
        .iter()
        .filter_map(|variable| variable["name"].as_str().map(str::to_string))
        .collect();
    for function in ["useFilter", "l8db.filter", "l8db.setFilter"] {
        if let Some(name) = called(code, function)
            .into_iter()
            .find(|name| !filters.contains(name))
        {
            return Err(format!(
                "Der Code nutzt den Filter '{name}', den es nicht gibt. Vorhanden: {}. Unter variables des Dashboards anlegen.",
                known(&filters)
            ));
        }
    }
    Ok(data
        .iter()
        .filter(|name| !code.contains(name.as_str()))
        .map(|name| format!("Daten '{name}' werden im Code nicht verwendet"))
        .collect())
}

fn edited(code: &str, edits: &Value) -> Result<String, String> {
    let list = edits
        .as_array()
        .filter(|list| !list.is_empty())
        .ok_or("edits muss eine Liste aus {find, replace} sein.")?;
    let mut out = code.to_string();
    for (index, edit) in list.iter().enumerate() {
        let at = index + 1;
        let find = edit["find"]
            .as_str()
            .filter(|find| !find.is_empty())
            .ok_or(format!("edits #{at}: find fehlt."))?;
        let replace = edit["replace"]
            .as_str()
            .ok_or(format!("edits #{at}: replace fehlt."))?;
        match out.matches(find).count() {
            1 => out = out.replacen(find, replace, 1),
            0 => return Err(format!("edits #{at}: find kommt im Code nicht vor.")),
            n => {
                return Err(format!(
                    "edits #{at}: find kommt {n}-mal vor, mehr Umgebung mitgeben."
                ))
            }
        }
    }
    Ok(out)
}

fn check_code(code: &str) -> Result<(), String> {
    if code.trim().is_empty() {
        return Err("code fehlt: React-Komponente mit export default oder HTML. chart_types mit chart=app zeigt die Anleitung.".into());
    }
    if code.len() > MAX_CODE {
        return Err("code darf höchstens 256 KiB groß sein.".into());
    }
    if !code.trim_start().starts_with('<') && !code.contains("export default") {
        return Err(
            "code braucht 'export default function App()' (React) oder muss mit HTML beginnen."
                .into(),
        );
    }
    Ok(())
}

fn build_data(
    config: &McpConfig,
    name: &str,
    value: &Value,
    base: Option<&Value>,
    variables: &[Value],
) -> Result<Value, String> {
    let entry = match value {
        Value::String(sql) => json!({ "sql": sql }),
        Value::Object(_) => value.clone(),
        _ => return Err("SQL-Text oder {sql | builder, dateColumn, connection} angeben.".into()),
    };
    let spec = entry.as_object().cloned().unwrap_or_default();
    if let Some(key) = spec.keys().find(|key| !DATA.contains(&key.as_str())) {
        return Err(format!(
            "Unbekanntes Feld '{key}'. Erlaubt: {}",
            DATA.join(", ")
        ));
    }
    let raw_builder = spec.get("builder").filter(|value| !value.is_null());
    let sql = optional_text(&spec, "sql")?;
    if raw_builder.is_some() && sql.is_some() {
        return Err("Entweder sql oder builder angeben, nicht beides.".into());
    }
    let mut dataset = base.cloned().unwrap_or_else(|| {
        json!({
            "id": new_id(),
            "mode": "expert",
            "simple": empty_simple(),
            "sql": "",
            "mapping": {"dimension": null, "dimension2": null, "metrics": [], "dateColumn": null},
        })
    });
    dataset["name"] = json!(name);
    if let Some(raw) = raw_builder {
        dataset["mode"] = json!("simple");
        dataset["simple"] = json!(builder::parse_builder(raw)?);
        dataset["sql"] = json!("");
    }
    if let Some(sql) = sql {
        let sql = sql.trim_end_matches(|c: char| c == ';' || c.is_whitespace());
        if sql.chars().count() > MAX_SQL_CHARS {
            return Err(format!("sql ist länger als {MAX_SQL_CHARS} Zeichen."));
        }
        dataset["mode"] = json!("expert");
        dataset["simple"] = empty_simple();
        dataset["sql"] = json!(sql);
    }
    if spec.contains_key("dateColumn") {
        let column = optional_text(&spec, "dateColumn")?;
        if dataset["mode"] == "expert" {
            dataset["mapping"]["dateColumn"] = json!(column);
        } else if column.is_some() {
            return Err("dateColumn gehört beim Baukasten in builder.dateColumn.".into());
        }
    }
    if dataset["mode"] == "expert" && dataset["sql"].as_str().is_none_or(str::is_empty) {
        return Err("sql oder builder fehlt.".into());
    }
    if let Some(value) = spec.get("connection") {
        let pinned = sources::parse(config, Some(value), 1, "connection")?;
        if pinned.is_empty() {
            if let Some(object) = dataset.as_object_mut() {
                object.remove("sources");
            }
        } else {
            dataset["sources"] = json!(pinned);
        }
    }
    check_variables(&builder::dataset_variables(&dataset), variables)?;
    Ok(dataset)
}

fn check_path(id: &str, suffix: &str) -> Option<PathBuf> {
    let valid =
        (1..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    valid.then(|| config::config_path().with_file_name(format!("mcp-app-{id}.{suffix}")))
}

pub(crate) fn request_path(id: &str) -> Option<PathBuf> {
    check_path(id, "ask")
}

pub(super) async fn render_all(checks: Vec<Check>, variables: &[Value]) -> String {
    let single = checks.len() == 1;
    let mut out = String::new();
    for check in checks {
        let (_, text) = render(&check.code, &check.samples, variables).await;
        if single {
            out.push_str(&format!("\n{text}"));
        } else {
            out.push_str(&format!("\n'{}': {text}", check.title));
        }
    }
    out
}

pub(super) async fn answer(id: &str, report: &Value) -> Result<(), String> {
    if !request_path(id).is_some_and(|path| path.exists()) {
        return Err("Diese Prüfung wartet nicht mehr.".into());
    }
    let path = check_path(id, "json").ok_or("Ungültige Prüfung.")?;
    let partial = path.with_extension("part");
    tokio::fs::write(&partial, report.to_string())
        .await
        .map_err(|e| e.to_string())?;
    tokio::fs::rename(&partial, &path)
        .await
        .map_err(|e| e.to_string())
}

fn clip(text: &str, max: usize) -> String {
    let mut out: String = text.chars().take(max).collect();
    if out.len() < text.len() {
        out.push('…');
    }
    out.replace('\n', " | ")
}

fn verdict(report: &Value) -> (bool, String) {
    let list = |key: &str| strings(&report[key]);
    let errors = list("errors");
    let mut notes = list("warnings");
    notes.extend(list("overflow"));
    let notes = if notes.is_empty() {
        String::new()
    } else {
        format!(" Hinweise: {}", notes.join("; "))
    };
    if !errors.is_empty() {
        return (
            false,
            format!(
                "✗ App-Fehler beim Rendern: {}. Mit update_chart und edits beheben.{notes}",
                errors.join("; ")
            ),
        );
    }
    let text = report["text"].as_str().unwrap_or("");
    let elements = report["elements"].as_u64().unwrap_or(0);
    if elements < 2 && text.is_empty() {
        return (false, format!("✗ Die App zeigt nichts an.{notes}"));
    }
    (
        true,
        format!(
            "✓ App in l8db gerendert (1280 px breit): {elements} Elemente, {} px hoch.{notes} Sichtbarer Text: {}",
            report["height"].as_u64().unwrap_or(0),
            clip(text, SHOWN_TEXT)
        ),
    )
}

async fn render(
    code: &str,
    samples: &BTreeMap<String, Value>,
    variables: &[Value],
) -> (bool, String) {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let id = format!(
        "{:x}-{:x}-{:x}",
        now.as_nanos(),
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    let (Some(ask), Some(reply)) = (request_path(&id), check_path(&id, "json")) else {
        return skipped("keine Antwort möglich.");
    };
    let request = json!({
        "kind": "check_app",
        "id": id,
        "code": code,
        "data": samples,
        "variables": variables,
    });
    let result = match send(&id, &ask, &request, now.as_millis() as u64).await {
        Ok(()) => wait_for(&reply).await,
        Err(error) => skipped(&error),
    };
    for path in [ask, reply] {
        match tokio::fs::remove_file(&path).await {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                log::warn!("App-Prüfung {} nicht gelöscht: {error}", path.display());
            }
            _ => {}
        }
    }
    result
}

async fn send(id: &str, ask: &Path, request: &Value, at: u64) -> Result<(), String> {
    tokio::fs::write(ask, "").await.map_err(|e| e.to_string())?;
    config::restrict(ask);
    tokio::fs::write(ask, request.to_string())
        .await
        .map_err(|e| e.to_string())?;
    crate::mcp::open::push(json!({"kind": "check_app", "id": id, "at": at}))
}

fn skipped(reason: &str) -> (bool, String) {
    (true, format!("App nicht gerendert geprüft: {reason}"))
}

async fn wait_for(reply: &Path) -> (bool, String) {
    let started = Instant::now();
    loop {
        if let Ok(raw) = tokio::fs::read_to_string(reply).await {
            return match serde_json::from_str::<Value>(&raw) {
                Ok(report) => verdict(&report),
                Err(error) => skipped(&error.to_string()),
            };
        }
        let waited = started.elapsed();
        if waited > PICKUP && crate::mcp::open::pending() {
            return skipped("l8db ist nicht geöffnet.");
        }
        if waited > ANSWER {
            return (
                false,
                "✗ Die App hat beim Rendern nicht geantwortet (Endlosschleife?).".into(),
            );
        }
        tokio::time::sleep(POLL).await;
    }
}

impl Server {
    async fn app_sample(
        &mut self,
        config: &McpConfig,
        home: &McpConnection,
        dataset: &Value,
        variables: &[Value],
        values: &Map<String, Value>,
        limit: usize,
    ) -> Result<Sample, String> {
        let origin = sources::targets(config, home, &Value::Null, dataset, false).remove(0);
        if let Some(problem) = sources::fixed_sql(dataset, &origin) {
            return Err(problem);
        }
        let connection = origin.connection.as_ref().map_err(Clone::clone)?;
        let (sql, _) = dataset_query(
            &sources::dataset_for(dataset, &origin, &origin),
            connection.kind,
            variables,
            values,
        );
        let (result, shown) = self.run_checked(config, connection, &sql, limit).await?;
        if let Some(column) = text(&dataset["mapping"], "dateColumn") {
            if dataset["mode"] == "expert" && !result.columns.iter().any(|name| name == column) {
                return Err(format!(
                    "dateColumn '{column}' fehlt im Ergebnis. Spalten: {}",
                    result.columns.join(", ")
                ));
            }
        }
        let redactor = Redactor::new(&config.redaction, &connection.sensitive_columns());
        let sensitive = redactor.sensitive(&result.columns);
        let rows: Vec<Value> = result
            .rows
            .iter()
            .take(MANY_ROWS.min(SAMPLE_CELLS / result.columns.len().max(1)))
            .map(|row| {
                Value::Object(
                    result
                        .columns
                        .iter()
                        .enumerate()
                        .map(|(index, column)| {
                            let value = server::cell(row, column, index);
                            (
                                column.clone(),
                                redactor.masked(sensitive[index], value).into_owned(),
                            )
                        })
                        .collect(),
                )
            })
            .collect();
        Ok(Sample {
            data: json!({"dataset": dataset, "columns": result.columns, "rows": rows}),
            shown,
            rows: result.rows.len(),
            masked: result
                .columns
                .iter()
                .zip(&sensitive)
                .filter(|(_, hidden)| **hidden)
                .map(|(column, _)| column.clone())
                .collect(),
        })
    }

    pub(super) async fn build_app(
        &mut self,
        config: &McpConfig,
        connection: &McpConnection,
        dashboard: &Value,
        spec: &Map<String, Value>,
        base: Option<&Value>,
        others: &[Value],
    ) -> Result<Built, String> {
        if let Some(key) = spec
            .iter()
            .find(|(key, value)| !SPEC.contains(&key.as_str()) && !blank(value))
            .map(|(key, _)| key)
        {
            return Err(format!(
                "Feld '{key}' gibt es bei type app nicht. Möglich: {}. Abfragen gehören in data: {{name: {{sql}}}}.",
                SPEC.join(", ")
            ));
        }
        let variables = variables_of(dashboard);
        let pages = pages_of(dashboard);
        let base_app = base.filter(|widget| block_kind(widget) == Some("app"));
        let current = base_app
            .and_then(|widget| widget["block"]["code"].as_str())
            .unwrap_or("");
        let mut code = match spec.get("code").filter(|value| !value.is_null()) {
            Some(value) => value
                .as_str()
                .ok_or("code muss ein Text sein.")?
                .to_string(),
            None => current.to_string(),
        };
        if let Some(edits) = spec.get("edits").filter(|value| !value.is_null()) {
            code = edited(&code, edits)?;
        }
        check_code(&code)?;
        let mut entries: BTreeMap<String, (Value, bool)> = base_app
            .map(|widget| {
                datasets(dashboard, widget)
                    .into_iter()
                    .map(|(name, dataset)| (name.to_string(), (dataset.clone(), false)))
                    .collect()
            })
            .unwrap_or_default();
        match spec.get("data") {
            None => {}
            Some(Value::Null) => entries.clear(),
            Some(Value::Object(data)) => {
                for (name, value) in data {
                    if value.is_null() {
                        entries.remove(name);
                        continue;
                    }
                    if !valid_name(name) {
                        return Err(format!(
                            "data '{name}': Namen beginnen mit einem Buchstaben und enthalten nur A-Z, a-z, 0-9 und _ (max. {MAX_DATA_NAME})."
                        ));
                    }
                    let dataset = build_data(
                        config,
                        name,
                        value,
                        entries.get(name).map(|entry| &entry.0),
                        &variables,
                    )
                    .map_err(|e| format!("data '{name}': {e}"))?;
                    entries.insert(name.clone(), (dataset, true));
                }
            }
            Some(_) => return Err("data muss ein Objekt {name: {sql}} sein.".into()),
        }
        if entries.len() > MAX_DATA {
            return Err(format!("Maximal {MAX_DATA} Datenquellen pro App."));
        }
        let names: Vec<String> = entries.keys().cloned().collect();
        let mut notes = check_names(&code, &names, &variables)?;
        let (title, subtitle) = titles(spec, base)?;
        let period = match spec.get("period") {
            None => base_app
                .and_then(|widget| text(widget, "period"))
                .unwrap_or("all")
                .to_string(),
            Some(_) => optional_text(spec, "period")?.unwrap_or_else(|| "all".into()),
        };
        if !valid_period(&period) {
            return Err(format!("period '{period}' unbekannt."));
        }
        let mut samples = BTreeMap::new();
        let mut shown = String::new();
        let visible = sources::redacted(config, dashboard);
        let kept: BTreeMap<&str, &Value> = base_app
            .map(|widget| datasets(&visible, widget).into_iter().collect())
            .unwrap_or_default();
        for (name, (dataset, changed)) in &entries {
            let probe = match kept.get(name.as_str()) {
                Some(dataset) if !changed => *dataset,
                _ => dataset,
            };
            let sample = match self
                .app_sample(config, connection, probe, &variables, &Map::new(), 3)
                .await
            {
                Ok(sample) => sample,
                Err(error) if *changed => return Err(format!("data '{name}': {error}")),
                Err(error) => {
                    notes.push(format!(
                        "Daten '{name}' unverändert, aber nicht lesbar: {error}"
                    ));
                    continue;
                }
            };
            if !sample.masked.is_empty() {
                notes.push(format!(
                    "Daten '{name}': {} kommt in der Prüfung maskiert als Text an",
                    sample.masked.join(", ")
                ));
            }
            if sample.rows == 0 {
                notes.push(format!("Daten '{name}' sind aktuell leer"));
            } else if sample.rows > MANY_ROWS {
                notes.push(format!(
                    "Daten '{name}' liefern {} Zeilen, besser im SQL zusammenfassen",
                    sample.rows
                ));
            }
            if *changed {
                shown.push_str(&format!(
                    "\n  {name}: {} Zeilen\n{}",
                    sample.rows,
                    indent(&sample.shown)
                ));
            }
            samples.insert(name.clone(), sample.data);
        }
        let (page, moved) = widget_page(spec, base, &pages)?;
        let peers: Vec<Value> = others
            .iter()
            .filter(|widget| page_of(widget, &pages) == page)
            .cloned()
            .collect();
        let sizes = block_sizes("app");
        let position = position(spec, base, sizes, moved);
        let (x, y, w, h) = layout("app", sizes, &position, &peers, &mut notes)?;
        let id = base
            .and_then(|widget| widget["id"].as_str())
            .map(str::to_string)
            .unwrap_or_else(new_id);
        let mut block = json!({
            "type": "app",
            "code": code,
            "data": entries
                .iter()
                .map(|(name, (dataset, _))| (name.clone(), dataset["id"].clone()))
                .collect::<Map<String, Value>>(),
        });
        let variant = match spec.get("variant") {
            Some(_) => optional_text(spec, "variant")?,
            None => base_app
                .and_then(|widget| text(&widget["block"], "variant"))
                .map(str::to_string),
        };
        if let Some(variant) = variant {
            if !["plain", "card"].contains(&variant.as_str()) {
                return Err("variant muss bei type app plain oder card sein.".into());
            }
            block["variant"] = json!(variant);
        }
        let mut widget = json!({
            "id": id,
            "chart": "table",
            "datasetId": null,
            "title": title,
            "period": period,
            "options": {},
            "x": x, "y": y, "w": w, "h": h,
            "block": block,
        });
        if let Some(subtitle) = subtitle {
            widget["subtitle"] = json!(subtitle);
        }
        if let Some(page) = &page {
            widget["page"] = json!(page);
        }
        let mut report = format!("\n- app {id} '{title}' at x={x} y={y} w={w} h={h}");
        if peers.is_empty() && w == GRID_COLS {
            report.push_str(", füllt die ganze Seite");
        }
        if let Some(page) = page.filter(|_| pages.len() > 1) {
            report.push_str(&format!(" auf Seite '{}'", page_name(&pages, &page)));
        }
        if !notes.is_empty() {
            report.push_str(&format!(" [{}]", notes.join("; ")));
        }
        report.push_str(&shown);
        let check = (samples.len() == entries.len()).then(|| Check {
            title: title.clone(),
            code: widget["block"]["code"].as_str().unwrap_or("").to_string(),
            samples,
        });
        Ok(Built {
            widget,
            datasets: entries.into_values().map(|(dataset, _)| dataset).collect(),
            report,
            check,
        })
    }

    pub(super) async fn run_app(
        &mut self,
        config: &McpConfig,
        connection: &McpConnection,
        dashboard: &Value,
        widget: &Value,
        values: &Map<String, Value>,
        limit: usize,
    ) -> (bool, String) {
        let variables = variables_of(dashboard);
        let mut ok = true;
        let mut lines = vec![format!(
            "'{}' (app, id {})",
            widget_title(dashboard, widget),
            widget["id"].as_str().unwrap_or("")
        )];
        let mut samples = BTreeMap::new();
        for (name, dataset) in datasets(dashboard, widget) {
            match self
                .app_sample(config, connection, dataset, &variables, values, limit)
                .await
            {
                Ok(sample) => {
                    lines.push(format!(
                        "  {name}: {} Zeilen\n{}",
                        sample.rows,
                        indent(&sample.shown)
                    ));
                    samples.insert(name.to_string(), sample.data);
                }
                Err(error) => {
                    ok = false;
                    lines.push(format!("  ✗ {name}: {error}"));
                }
            }
        }
        if ok {
            let (rendered, text) = render(
                widget["block"]["code"].as_str().unwrap_or(""),
                &samples,
                &variables,
            )
            .await;
            ok = rendered;
            lines.push(format!("  {text}"));
        }
        (
            ok,
            format!("{} {}", if ok { "✓" } else { "✗" }, lines.join("\n")),
        )
    }
}
