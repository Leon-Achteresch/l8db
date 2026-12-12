use async_trait::async_trait;
use serde_json::{json, Map, Value};
use std::collections::HashMap;

use super::{
    ColumnInfo, CreateTableRequest, DatabaseAdapter, DetailedColumnInfo, IndexInfo, QueryResult,
    RowCount, TableData, TableInfo,
};
use crate::convex_studio::{data, deployment, ConvexDeploymentAccess};

pub(crate) const SCHEMA_NAME: &str = "convex";
const MAX_ROWS: usize = 10_000;
const COUNT_LIMIT: i64 = 10_000;
const READ_ONLY: &str =
    "Lesemodus: Diese Verbindung ist schreibgeschützt. Modus in den Verbindungseinstellungen ändern und neu verbinden.";

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Target {
    pub profile: String,
    pub project: u64,
    pub deployment: String,
    pub read_only: bool,
}

fn decode(value: &str) -> String {
    percent_encoding::percent_decode_str(value)
        .decode_utf8()
        .map(|value| value.into_owned())
        .unwrap_or_else(|_| value.to_string())
}

pub(crate) fn parse_connection(raw: &str) -> Result<Target, String> {
    let invalid = || {
        "Ungültige Convex-Verbindung: convex://profil-id/projekt-id/deployment erwartet."
            .to_string()
    };
    let rest = raw.trim().strip_prefix("convex://").ok_or_else(invalid)?;
    let path = rest.split(['?', '#']).next().unwrap_or("");
    let parts: Vec<String> = path.split('/').map(decode).collect();
    let [profile, project, deployment] = parts.as_slice() else {
        return Err(invalid());
    };
    let project: u64 = project.parse().map_err(|_| invalid())?;
    if profile.is_empty() || (deployment.is_empty() && project != 0) {
        return Err(invalid());
    }
    Ok(Target {
        profile: profile.clone(),
        project,
        deployment: deployment.clone(),
        read_only: super::connection::connection_string_is_read_only(raw),
    })
}

fn clause(index: usize, field: &str, op: &str, value: Value) -> Value {
    json!({"id": index.to_string(), "field": field, "op": op, "value": value, "enabled": true})
}

pub(crate) fn filter_clauses(filter: Option<&str>) -> Result<Vec<Value>, String> {
    let text = filter.map(str::trim).unwrap_or("");
    if text.is_empty() {
        return Ok(Vec::new());
    }
    let Ok(Value::Object(fields)) = serde_json::from_str::<Value>(text) else {
        return Err("Der Filter muss ein JSON-Objekt sein, z. B. {\"status\": \"active\"}.".into());
    };
    let mut clauses = Vec::new();
    for (field, value) in fields {
        match value {
            Value::Object(ops) if ops.keys().any(|key| key.starts_with('$')) => {
                for (op, value) in ops {
                    let op = match op.as_str() {
                        "$eq" => "eq",
                        "$ne" => "neq",
                        "$gt" => "gt",
                        "$gte" => "gte",
                        "$lt" => "lt",
                        "$lte" => "lte",
                        "$in" => "anyOf",
                        "$nin" => "noneOf",
                        _ => return Err(format!("Convex-Filter unterstützt {op} nicht.")),
                    };
                    clauses.push(clause(clauses.len(), &field, op, value));
                }
            }
            value => clauses.push(clause(clauses.len(), &field, "eq", value)),
        }
    }
    Ok(clauses)
}

pub(crate) fn encoded_filter(filter: Option<&str>, descending: bool) -> Result<Value, String> {
    let value = json!({
        "clauses": filter_clauses(filter)?,
        "order": if descending { "desc" } else { "asc" },
    });
    data::encode_filter(&value)?;
    Ok(value)
}

fn accepts(validator: &Value, kind: &str) -> bool {
    match validator.get("type").and_then(Value::as_str) {
        Some("any") => true,
        Some("literal") => match kind {
            "string" => validator.get("value").is_some_and(Value::is_string),
            _ => validator.get("value").is_some_and(Value::is_null),
        },
        Some("union") => validator
            .get("value")
            .and_then(Value::as_array)
            .is_some_and(|members| members.iter().any(|member| accepts(member, kind))),
        Some(other) => other == kind,
        None => false,
    }
}

pub(crate) fn string_hint(field: Option<&Value>) -> Option<bool> {
    let validator = field?.get("fieldType")?;
    match validator.get("type")?.as_str()? {
        "any" => None,
        _ if !accepts(validator, "string") => Some(false),
        _ if only_strings(validator) => Some(true),
        _ => None,
    }
}

fn only_strings(validator: &Value) -> bool {
    match validator.get("type").and_then(Value::as_str) {
        Some("string") => true,
        Some("literal") => validator.get("value").is_some_and(Value::is_string),
        Some("union") => validator
            .get("value")
            .and_then(Value::as_array)
            .is_some_and(|members| members.iter().all(only_strings)),
        _ => false,
    }
}

pub(crate) fn parse_edited_value(
    text: &str,
    original: Option<&Value>,
    string: Option<bool>,
) -> Value {
    let is_string = string.unwrap_or(matches!(original, Some(Value::String(_))));
    if is_string {
        return Value::String(text.to_string());
    }
    serde_json::from_str(text).unwrap_or_else(|_| Value::String(text.to_string()))
}

#[derive(Debug, PartialEq)]
pub(crate) struct FunctionCall {
    pub kind: &'static str,
    pub path: String,
    pub args: Value,
}

pub(crate) fn parse_function_call(text: &str) -> Result<FunctionCall, String> {
    let text = text.trim().trim_end_matches(';').trim();
    let (kind, rest) = match text.split_once(char::is_whitespace) {
        Some(("query", rest)) => ("query", rest.trim_start()),
        Some(("mutation", rest)) => ("mutation", rest.trim_start()),
        Some(("action", rest)) => ("action", rest.trim_start()),
        _ => ("query", text),
    };
    let (path, args) = rest
        .split_once(char::is_whitespace)
        .map(|(path, args)| (path, args.trim()))
        .unwrap_or((rest, ""));
    let valid = !path.is_empty()
        && path.len() <= 256
        && path
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_-./:".contains(&byte));
    if !valid {
        return Err("Convex-Funktion als Pfad angeben, z. B. messages:list {\"limit\": 10} oder mutation messages:send {\"body\": \"Hallo\"}.".into());
    }
    let args = if args.is_empty() {
        json!({})
    } else {
        match serde_json::from_str::<Value>(args) {
            Ok(value @ Value::Object(_)) => value,
            _ => return Err("Argumente müssen ein JSON-Objekt sein.".into()),
        }
    };
    Ok(FunctionCall {
        kind,
        path: path.to_string(),
        args,
    })
}

pub(crate) fn is_schema_change(text: &str) -> bool {
    const DOCUMENT_WRITES: [&str; 4] = [
        "addDocument",
        "patchDocumentsFields",
        "deleteDocuments",
        "replaceDocument",
    ];
    parse_function_call(text).is_ok_and(|call| {
        let path = call.path.split(':').next().unwrap_or_default();
        call.kind != "query"
            && path.starts_with("_system/")
            && !DOCUMENT_WRITES.contains(&path.rsplit('/').next().unwrap_or_default())
    })
}

fn push_column(columns: &mut Vec<String>, name: &str) {
    if !columns.iter().any(|column| column == name) {
        columns.push(name.to_string());
    }
}

fn document_columns(documents: &[Value]) -> Vec<String> {
    let mut columns = Vec::new();
    for system in ["_id", "_creationTime"] {
        if documents
            .iter()
            .any(|document| document.get(system).is_some())
        {
            push_column(&mut columns, system);
        }
    }
    for document in documents {
        if let Value::Object(map) = document {
            map.keys().for_each(|key| push_column(&mut columns, key));
        }
    }
    columns
}

pub(crate) fn result_rows(value: Value, cap: usize) -> (Vec<String>, Vec<Value>, bool) {
    let wrap = |value: Value| json!({ "value": value });
    match value {
        Value::Array(items) if !items.is_empty() && items.iter().all(Value::is_object) => {
            let truncated = items.len() > cap;
            let items: Vec<Value> = items.into_iter().take(cap).collect();
            (document_columns(&items), items, truncated)
        }
        Value::Array(items) => {
            let truncated = items.len() > cap;
            let rows = items.into_iter().take(cap).map(wrap).collect();
            (vec!["value".into()], rows, truncated)
        }
        value => (vec!["value".into()], vec![wrap(value)], false),
    }
}

fn json_type(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

fn validator_type(validator: &Value) -> String {
    match validator
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("any")
    {
        "id" => format!(
            "Id<{}>",
            validator
                .get("tableName")
                .and_then(Value::as_str)
                .unwrap_or("")
        ),
        other => other.to_string(),
    }
}

fn schema_fields<'a>(schema: Option<&'a Value>, table: &str) -> Option<&'a Map<String, Value>> {
    let document = schema?
        .get("tables")?
        .as_array()?
        .iter()
        .find(|item| item.get("tableName").and_then(Value::as_str) == Some(table))?
        .get("documentType")?;
    (document.get("type").and_then(Value::as_str) == Some("object"))
        .then(|| document.get("value")?.as_object())
        .flatten()
}

fn field<'a>(validators: Option<&'a Map<String, Value>>, name: &str) -> Option<&'a Value> {
    validators?.get(name)
}

pub(crate) enum Cleared {
    Remove,
    Null,
}

pub(crate) fn cleared_field(name: &str, field: Option<&Value>) -> Result<Cleared, String> {
    let Some(field) = field else {
        return Ok(Cleared::Remove);
    };
    if field.get("optional").and_then(Value::as_bool) == Some(true) {
        return Ok(Cleared::Remove);
    }
    match field.get("fieldType") {
        Some(validator) if accepts(validator, "null") => Ok(Cleared::Null),
        _ => Err(format!(
            "Das Feld {name} darf nicht leer sein: Das Schema erlaubt weder null noch Weglassen."
        )),
    }
}

enum Walked {
    Complete,
    More,
    Capped,
}

const MAX_WALK_CALLS: usize = 60;
const MAX_WALK_TIME: std::time::Duration = std::time::Duration::from_secs(20);
const WALK_CAPPED: &str =
    "Convex musste für diesen Filter zu viele Dokumente durchsuchen. Bitte enger filtern oder weniger weit blättern.";
const NO_ROLLBACK: &str =
    "Convex speichert jede Änderung sofort. Bereits ausgeführte Änderungen lassen sich nicht zurückrollen.";

enum Pending {
    Update(String, String, HashMap<String, Option<String>>),
    Delete(String, String),
}

pub struct ConvexTx {
    adapter: ConvexAdapter,
    written: std::sync::atomic::AtomicBool,
    pending: tokio::sync::Mutex<Vec<Pending>>,
}

impl ConvexTx {
    pub fn new(connection_string: &str) -> Result<Self, String> {
        Ok(Self {
            adapter: ConvexAdapter::new(connection_string)?,
            written: Default::default(),
            pending: Default::default(),
        })
    }

    pub fn adapter(&self) -> &ConvexAdapter {
        &self.adapter
    }

    pub fn wrote<T>(&self, result: Result<T, String>) -> Result<T, String> {
        if result.is_ok() {
            self.written
                .store(true, std::sync::atomic::Ordering::SeqCst);
        }
        result
    }

    pub async fn execute(&self, sql: &str) -> Result<QueryResult, String> {
        let result = self.adapter.execute_query(sql).await;
        if parse_function_call(sql).is_ok_and(|call| call.kind == "query") {
            result
        } else {
            self.wrote(result)
        }
    }

    pub async fn update(
        &self,
        table: &str,
        ctid: &str,
        updates: &HashMap<String, Option<String>>,
    ) -> Result<String, String> {
        self.adapter.writable()?;
        data::validate_table(table)?;
        self.pending.lock().await.push(Pending::Update(
            table.to_string(),
            ctid.to_string(),
            updates.clone(),
        ));
        Ok(ctid.to_string())
    }

    pub async fn delete(&self, table: &str, ctid: &str) -> Result<(), String> {
        self.adapter.writable()?;
        data::validate_table(table)?;
        self.pending
            .lock()
            .await
            .push(Pending::Delete(table.to_string(), ctid.to_string()));
        Ok(())
    }

    pub async fn commit(&self) -> Result<(), String> {
        let pending = std::mem::take(&mut *self.pending.lock().await);
        for change in pending {
            match change {
                Pending::Update(table, ctid, updates) => {
                    self.wrote(self.adapter.update(&table, &ctid, &updates).await)?;
                }
                Pending::Delete(table, ctid) => {
                    self.wrote(self.adapter.delete_row(&table, &ctid).await)?;
                }
            }
        }
        self.written
            .store(false, std::sync::atomic::Ordering::SeqCst);
        Ok(())
    }

    pub async fn rollback(&self) -> Result<(), String> {
        self.pending.lock().await.clear();
        if self
            .written
            .swap(false, std::sync::atomic::Ordering::SeqCst)
        {
            Err(NO_ROLLBACK.into())
        } else {
            Ok(())
        }
    }
}

fn with_ctid(mut row: Value) -> Value {
    if let Value::Object(map) = &mut row {
        if let Some(id) = map.get("_id").cloned() {
            map.insert("__ctid__".into(), id);
        }
    }
    row
}

fn column(name: &str, data_type: String, nullable: bool, position: usize) -> DetailedColumnInfo {
    DetailedColumnInfo {
        name: name.to_string(),
        data_type,
        is_nullable: nullable,
        column_default: None,
        is_primary_key: name == "_id",
        ordinal_position: position as i32 + 1,
        character_maximum_length: None,
        comment: None,
    }
}

pub(crate) fn table_columns(
    table: &str,
    schema: Option<&Value>,
    samples: &[Value],
) -> Vec<DetailedColumnInfo> {
    let mut fields: Vec<(String, String, bool)> = vec![
        ("_id".into(), format!("Id<{table}>"), false),
        ("_creationTime".into(), "number".into(), false),
    ];
    if let Some(validators) = schema_fields(schema, table) {
        for (name, field) in validators {
            fields.push((
                name.clone(),
                field
                    .get("fieldType")
                    .map(validator_type)
                    .unwrap_or_else(|| "any".into()),
                field
                    .get("optional")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
            ));
        }
    } else {
        let mut seen: Vec<(String, String, usize)> = Vec::new();
        for document in samples.iter().filter_map(Value::as_object) {
            for (name, value) in document {
                if name.starts_with('_') {
                    continue;
                }
                match seen.iter_mut().find(|(seen, _, _)| seen == name) {
                    Some((_, kind, count)) => {
                        *count += 1;
                        if kind != json_type(value) {
                            *kind = "any".into();
                        }
                    }
                    None => seen.push((name.clone(), json_type(value).into(), 1)),
                }
            }
        }
        let total = samples.len();
        fields.extend(
            seen.into_iter()
                .map(|(name, kind, count)| (name, kind, count < total)),
        );
    }
    fields
        .into_iter()
        .enumerate()
        .map(|(position, (name, kind, nullable))| column(&name, kind, nullable, position))
        .collect()
}

pub(crate) fn index_infos(table: &str, indexes: &[Value]) -> Vec<IndexInfo> {
    let system = |name: &str, field: &str, primary: bool| IndexInfo {
        name: name.into(),
        is_unique: primary,
        is_primary: primary,
        columns: vec![field.into()],
        index_type: "system".into(),
        definition: field.into(),
    };
    let mut infos = vec![
        system("by_id", "_id", true),
        system("by_creation_time", "_creationTime", false),
    ];
    for index in indexes
        .iter()
        .filter(|index| index.get("table").and_then(Value::as_str) == Some(table))
    {
        let fields = index.get("fields").cloned().unwrap_or(Value::Null);
        let (columns, kind) = match &fields {
            Value::Array(items) => (
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect(),
                "database",
            ),
            Value::Object(map) => {
                let (key, kind) = if map.contains_key("vectorField") {
                    ("vectorField", "vector")
                } else {
                    ("searchField", "search")
                };
                (
                    map.get(key)
                        .and_then(Value::as_str)
                        .map(str::to_string)
                        .into_iter()
                        .collect(),
                    kind,
                )
            }
            _ => (Vec::new(), "database"),
        };
        infos.push(IndexInfo {
            name: index
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            is_unique: false,
            is_primary: false,
            columns,
            index_type: kind.into(),
            definition: fields.to_string(),
        });
    }
    infos
}

pub struct ConvexAdapter {
    target: Target,
}

impl ConvexAdapter {
    pub fn new(connection_string: &str) -> Result<Self, String> {
        Ok(Self {
            target: parse_connection(connection_string)?,
        })
    }

    async fn access(&self) -> Result<ConvexDeploymentAccess, String> {
        deployment(
            &self.target.profile,
            self.target.project,
            &self.target.deployment,
        )
        .await
    }

    pub(crate) fn writable(&self) -> Result<(), String> {
        if self.target.read_only {
            Err(READ_ONLY.into())
        } else {
            Ok(())
        }
    }

    async fn walk(
        &self,
        table: &str,
        filter: &Value,
        wanted: usize,
        mut visit: impl FnMut(Vec<Value>),
    ) -> Result<Walked, String> {
        let access = self.access().await?;
        let started = std::time::Instant::now();
        let (mut cursor, mut seen) = (None, 0usize);
        for _ in 0..MAX_WALK_CALLS {
            let size = (wanted - seen).clamp(1, data::MAX_PAGE_SIZE as usize) as u32;
            let page = data::documents(&access, table, filter, cursor, size).await?;
            seen += page.documents.len();
            visit(page.documents);
            if !page.has_more || page.cursor.is_none() {
                return Ok(Walked::Complete);
            }
            if seen >= wanted {
                return Ok(Walked::More);
            }
            if started.elapsed() > MAX_WALK_TIME {
                return Ok(Walked::Capped);
            }
            cursor = page.cursor;
        }
        Ok(Walked::Capped)
    }

    pub(crate) async fn update(
        &self,
        table: &str,
        ctid: &str,
        updates: &HashMap<String, Option<String>>,
    ) -> Result<String, String> {
        self.writable()?;
        data::validate_table(table)?;
        if updates.keys().any(|key| key.starts_with('_')) {
            return Err("Systemfelder wie _id und _creationTime sind nicht änderbar.".into());
        }
        let access = self.access().await?;
        let (schema, original) =
            tokio::join!(data::active_schema(&access), data::get_by_id(&access, ctid));
        let (schema, original) = (schema?, original?);
        if original.is_null() {
            return Err("Die Zeile existiert nicht mehr.".into());
        }
        let validators = schema_fields(schema.as_ref(), table);
        let (mut fields, mut removed) = (Map::new(), Vec::new());
        for (name, text) in updates {
            let field = field(validators, name);
            match text {
                Some(text) => {
                    fields.insert(
                        name.clone(),
                        parse_edited_value(text, original.get(name), string_hint(field)),
                    );
                }
                None => match cleared_field(name, field)? {
                    Cleared::Remove => removed.push(name.clone()),
                    Cleared::Null => {
                        fields.insert(name.clone(), Value::Null);
                    }
                },
            }
        }
        if removed.is_empty() {
            if !fields.is_empty() {
                data::patch(
                    &access,
                    table,
                    vec![ctid.to_string()],
                    Value::Object(fields),
                )
                .await?;
            }
        } else {
            let Value::Object(mut document) = original else {
                return Err("Die Zeile existiert nicht mehr.".into());
            };
            document.extend(fields);
            for name in &removed {
                document.remove(name);
            }
            data::replace(&access, ctid, Value::Object(document)).await?;
        }
        Ok(ctid.to_string())
    }

    async fn insert_document(
        &self,
        access: &ConvexDeploymentAccess,
        table: &str,
        document: Map<String, Value>,
    ) -> Result<Value, String> {
        let inserted = data::insert(access, table, Value::Object(document.clone())).await?;
        let id = match &inserted {
            Value::String(id) => Some(id.clone()),
            Value::Array(items) => items.first().and_then(Value::as_str).map(str::to_string),
            _ => None,
        };
        match id {
            Some(id) => Ok(with_ctid(data::get_by_id(access, &id).await?)),
            None => Ok(Value::Object(document)),
        }
    }

    pub(crate) async fn insert_row(
        &self,
        table: &str,
        values: &HashMap<String, Option<String>>,
    ) -> Result<Value, String> {
        self.writable()?;
        data::validate_table(table)?;
        let access = self.access().await?;
        let schema = data::active_schema(&access).await?;
        let validators = schema_fields(schema.as_ref(), table);
        let values: Vec<(&String, &str)> = values
            .iter()
            .filter(|(name, _)| !matches!(name.as_str(), "_id" | "_creationTime"))
            .filter_map(|(name, text)| Some((name, text.as_deref()?)))
            .collect();
        let sampled = if values
            .iter()
            .any(|(name, _)| string_hint(field(validators, name)).is_none())
        {
            table_columns(table, None, &self.samples(&access, table).await)
        } else {
            Vec::new()
        };
        let document: Map<String, Value> = values
            .into_iter()
            .map(|(name, text)| {
                let hint = string_hint(field(validators, name)).unwrap_or_else(|| {
                    sampled
                        .iter()
                        .find(|column| &column.name == name)
                        .is_none_or(|column| matches!(column.data_type.as_str(), "string" | "any"))
                });
                (name.clone(), parse_edited_value(text, None, Some(hint)))
            })
            .collect();
        self.insert_document(&access, table, document).await
    }

    pub(crate) async fn duplicate_row(&self, table: &str, ctid: &str) -> Result<Value, String> {
        self.writable()?;
        data::validate_table(table)?;
        let access = self.access().await?;
        let Value::Object(mut document) = data::get_by_id(&access, ctid).await? else {
            return Err("Die Zeile existiert nicht mehr.".into());
        };
        document.remove("_id");
        document.remove("_creationTime");
        self.insert_document(&access, table, document).await
    }

    pub(crate) async fn delete_row(&self, table: &str, ctid: &str) -> Result<(), String> {
        self.writable()?;
        data::delete(&self.access().await?, table, vec![ctid.to_string()])
            .await
            .map(|_| ())
    }

    async fn samples(&self, access: &ConvexDeploymentAccess, table: &str) -> Vec<Value> {
        access
            .run_function(
                "query",
                "_system/frontend/listTableScan",
                json!({"table": table, "limit": data::SAMPLE_DOCUMENTS}),
            )
            .await
            .ok()
            .and_then(|value| value.as_array().cloned())
            .unwrap_or_default()
    }

    async fn columns_of(
        &self,
        access: &ConvexDeploymentAccess,
        schema: Option<&Value>,
        table: &str,
    ) -> Vec<DetailedColumnInfo> {
        let samples = if schema_fields(schema, table).is_some() {
            Vec::new()
        } else {
            self.samples(access, table).await
        };
        table_columns(table, schema, &samples)
    }

    async fn count_matching(
        &self,
        table: &str,
        filter: Option<&str>,
        cap: i64,
    ) -> Result<RowCount, String> {
        if filter.is_none_or(|text| filter_clauses(Some(text)).is_ok_and(|c| c.is_empty())) {
            let size = self
                .access()
                .await?
                .run_function(
                    "query",
                    "_system/frontend/tableSize:default",
                    json!({"tableName": data::validate_table(table)?}),
                )
                .await?;
            return size
                .as_f64()
                .map(|count| RowCount::exact(count as i64))
                .ok_or_else(|| "Convex hat keine Anzahl geliefert.".to_string());
        }
        let cap = cap.clamp(0, COUNT_LIMIT);
        let filter = encoded_filter(filter, false)?;
        let mut count = 0i64;
        let walked = self
            .walk(table, &filter, cap as usize + 1, |documents| {
                count += documents.len() as i64
            })
            .await?;
        Ok(match walked {
            Walked::Complete if count <= cap => RowCount::exact(count),
            Walked::Capped => RowCount {
                count: count.min(cap),
                exact: false,
                estimate: None,
            },
            _ => RowCount {
                count: cap.saturating_add(1),
                exact: false,
                estimate: None,
            },
        })
    }
}

#[async_trait]
impl DatabaseAdapter for ConvexAdapter {
    async fn test_connection(&self) -> Result<(), String> {
        data::table_names(&self.access().await?).await.map(|_| ())
    }

    async fn list_databases(&self) -> Result<Vec<String>, String> {
        Ok(Vec::new())
    }

    async fn list_schemas(&self) -> Result<Vec<String>, String> {
        Ok(vec![SCHEMA_NAME.to_string()])
    }

    async fn list_tables(&self, _schema: Option<&str>) -> Result<Vec<TableInfo>, String> {
        let (mut names, _) = data::table_names(&self.access().await?).await?;
        names.sort();
        Ok(names
            .into_iter()
            .map(|name| TableInfo {
                schema: SCHEMA_NAME.to_string(),
                name,
            })
            .collect())
    }

    async fn list_columns(
        &self,
        _schema: Option<&str>,
        table: Option<&str>,
        _table_type: Option<&str>,
    ) -> Result<Vec<ColumnInfo>, String> {
        let access = self.access().await?;
        let schema = data::active_schema(&access).await?;
        let tables = match table {
            Some(table) => vec![table.to_string()],
            None => data::table_names(&access).await?.0,
        };
        let mut columns = Vec::new();
        for name in tables {
            let details = if table.is_some() {
                self.columns_of(&access, schema.as_ref(), &name).await
            } else {
                table_columns(&name, schema.as_ref(), &[])
            };
            columns.extend(details.into_iter().map(|column| ColumnInfo {
                schema: SCHEMA_NAME.to_string(),
                table: name.clone(),
                name: column.name,
                data_type: column.data_type,
            }));
        }
        Ok(columns)
    }

    async fn list_table_columns_detailed(
        &self,
        _schema: &str,
        table: &str,
    ) -> Result<Vec<DetailedColumnInfo>, String> {
        data::validate_table(table)?;
        let access = self.access().await?;
        let schema = data::active_schema(&access).await?;
        Ok(self.columns_of(&access, schema.as_ref(), table).await)
    }

    async fn fetch_rows(
        &self,
        _schema: &str,
        table: &str,
        filter: Option<&str>,
        limit: i64,
        offset: i64,
        order_by: Option<&str>,
        order_desc: bool,
        _is_view: bool,
        _allow_raw_filter: bool,
    ) -> Result<TableData, String> {
        data::validate_table(table)?;
        if let Some(column) = order_by.map(str::trim).filter(|column| !column.is_empty()) {
            if column != "_creationTime" {
                return Err("Convex sortiert Tabellen nur nach _creationTime.".into());
            }
        }
        let limit = limit.clamp(1, MAX_ROWS as i64) as usize;
        let offset = offset.max(0) as usize;
        let window = offset.saturating_add(limit);
        if window > MAX_ROWS {
            return Err(format!(
                "Convex blättert per Cursor: Blättern ist bis Zeile {MAX_ROWS} möglich. Bitte filtern."
            ));
        }
        let filter = encoded_filter(filter, order_desc)?;
        let mut documents = Vec::new();
        if let Walked::Capped = self
            .walk(table, &filter, window, |page| documents.extend(page))
            .await?
        {
            return Err(WALK_CAPPED.into());
        }
        let rows: Vec<Value> = documents
            .into_iter()
            .skip(offset)
            .take(limit)
            .map(with_ctid)
            .collect();
        let mut columns = document_columns(&rows);
        columns.retain(|column| column != "__ctid__");
        if rows.is_empty() {
            columns = self
                .list_table_columns_detailed(SCHEMA_NAME, table)
                .await
                .map(|details| details.into_iter().map(|column| column.name).collect())
                .unwrap_or_else(|_| vec!["_id".into(), "_creationTime".into()]);
        }
        Ok(TableData { columns, rows })
    }

    async fn count_rows(
        &self,
        _schema: &str,
        table: &str,
        filter: Option<&str>,
        _allow_raw_filter: bool,
    ) -> Result<i64, String> {
        let count = self.count_matching(table, filter, COUNT_LIMIT).await?;
        if count.exact {
            Ok(count.count)
        } else {
            Err(format!(
                "Convex zählt gefilterte Zeilen nur bis {COUNT_LIMIT}. Bitte enger filtern."
            ))
        }
    }

    async fn count_rows_capped(
        &self,
        _schema: &str,
        table: &str,
        filter: Option<&str>,
        _allow_raw_filter: bool,
        cap: i64,
    ) -> Result<RowCount, String> {
        self.count_matching(table, filter, cap).await
    }

    async fn update_row(
        &self,
        _schema: &str,
        table: &str,
        ctid: &str,
        updates: &HashMap<String, Option<String>>,
    ) -> Result<(), String> {
        self.update(table, ctid, updates).await.map(|_| ())
    }

    async fn execute_query(&self, sql: &str) -> Result<QueryResult, String> {
        let started = std::time::Instant::now();
        let call = parse_function_call(sql)?;
        if call.kind != "query" {
            self.writable()?;
        }
        let value = self
            .access()
            .await?
            .run_function(call.kind, &call.path, call.args)
            .await?;
        let (columns, rows, truncated) =
            result_rows(value, super::execution::result_row_cap(MAX_ROWS));
        Ok(QueryResult {
            columns,
            rows,
            rows_affected: None,
            execution_time_ms: started.elapsed().as_millis() as u64,
            truncated,
        })
    }

    async fn drop_table(&self, _schema: &str, table: &str) -> Result<(), String> {
        self.writable()?;
        data::delete_table(&self.access().await?, table).await
    }

    async fn truncate_table(&self, _schema: &str, table: &str) -> Result<(), String> {
        self.writable()?;
        data::clear(&self.access().await?, table).await.map(|_| ())
    }

    async fn create_table(&self, req: &CreateTableRequest) -> Result<(), String> {
        self.writable()?;
        data::create_table(&self.access().await?, &req.name).await
    }

    async fn list_indexes(&self, _schema: &str, table: &str) -> Result<Vec<IndexInfo>, String> {
        let indexes = self
            .access()
            .await?
            .json(reqwest::Method::GET, "api/get_indexes", None)
            .await?;
        let indexes = indexes
            .get("indexes")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        Ok(index_infos(table, &indexes))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_schema_mutations_count_as_ddl() {
        assert!(is_schema_change(
            "mutation _system/frontend/createTable {\"table\":\"x\"}"
        ));
        assert!(is_schema_change("mutation _system/frontend/clearTablePage"));
        assert!(!is_schema_change("mutation _system/frontend/addDocument"));
        assert!(!is_schema_change("_system/frontend/createTable"));
        assert!(!is_schema_change("mutation messages:send"));
    }

    #[test]
    fn connection_urls_resolve_profile_project_and_deployment() {
        let target =
            parse_connection("convex://team%20a/42/happy-otter-123?read_only=true").unwrap();
        assert_eq!(
            target,
            Target {
                profile: "team a".into(),
                project: 42,
                deployment: "happy-otter-123".into(),
                read_only: true,
            }
        );
        assert!(!parse_connection("convex://p/0/local").unwrap().read_only);
        assert_eq!(parse_connection("convex://p/0/").unwrap().deployment, "");
        for bad in [
            "convex://p/x/dep",
            "convex://p/1",
            "convex://p/1/",
            "convex:///1/dep",
            "http://p/1/dep",
            "convex://p/1/dep/x",
        ] {
            assert!(parse_connection(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn json_filters_become_convex_clauses() {
        assert!(filter_clauses(Some("  ")).unwrap().is_empty());
        let clauses =
            filter_clauses(Some(r#"{"status":"active","age":{"$gte":18,"$in":[1,2]}}"#)).unwrap();
        assert_eq!(
            clauses,
            vec![
                json!({"id":"0","field":"status","op":"eq","value":"active","enabled":true}),
                json!({"id":"1","field":"age","op":"gte","value":18,"enabled":true}),
                json!({"id":"2","field":"age","op":"anyOf","value":[1,2],"enabled":true}),
            ]
        );
        assert!(filter_clauses(Some("[1]")).is_err());
        assert!(filter_clauses(Some(r#"{"a":{"$regex":"x"}}"#)).is_err());
        let encoded = encoded_filter(Some(r#"{"a":1}"#), true).unwrap();
        assert_eq!(encoded["order"], "desc");
    }

    #[test]
    fn edited_values_follow_schema_or_original_type() {
        assert_eq!(
            parse_edited_value("12", Some(&json!("a")), None),
            json!("12")
        );
        assert_eq!(parse_edited_value("12", Some(&json!(1)), None), json!(12));
        assert_eq!(parse_edited_value("12", None, Some(true)), json!("12"));
        assert_eq!(
            parse_edited_value("{\"a\":1}", None, Some(false)),
            json!({"a":1})
        );
        assert_eq!(
            parse_edited_value("hallo", Some(&json!(1)), None),
            json!("hallo")
        );
        let field = |validator: Value, optional: bool| json!({"fieldType": validator, "optional": optional});
        let union = json!({"type": "union", "value": [{"type": "number"}, {"type": "string"}]});
        assert_eq!(string_hint(Some(&field(union, false))), None);
        assert_eq!(parse_edited_value("13", Some(&json!(12)), None), json!(13));
        let strings = json!({"type": "union", "value": [{"type": "string"}, {"type": "literal", "value": "x"}]});
        assert_eq!(string_hint(Some(&field(strings, false))), Some(true));
        let literal = json!({"type": "literal", "value": "open"});
        assert_eq!(string_hint(Some(&field(literal, false))), Some(true));
        assert_eq!(
            string_hint(Some(&field(json!({"type": "number"}), false))),
            Some(false)
        );
        assert_eq!(
            string_hint(Some(&field(json!({"type": "any"}), false))),
            None
        );
        assert_eq!(string_hint(None), None);
        assert!(matches!(cleared_field("a", None), Ok(Cleared::Remove)));
        assert!(matches!(
            cleared_field("a", Some(&field(json!({"type": "string"}), true))),
            Ok(Cleared::Remove)
        ));
        let nullable = json!({"type": "union", "value": [{"type": "string"}, {"type": "null"}]});
        assert!(matches!(
            cleared_field("a", Some(&field(nullable, false))),
            Ok(Cleared::Null)
        ));
        assert!(cleared_field("a", Some(&field(json!({"type": "string"}), false))).is_err());
    }

    #[test]
    fn query_text_names_kind_path_and_args() {
        assert_eq!(
            parse_function_call("messages:list {\"limit\": 10};").unwrap(),
            FunctionCall {
                kind: "query",
                path: "messages:list".into(),
                args: json!({"limit": 10})
            }
        );
        assert_eq!(
            parse_function_call("mutation  messages:send").unwrap(),
            FunctionCall {
                kind: "mutation",
                path: "messages:send".into(),
                args: json!({})
            }
        );
        assert_eq!(
            parse_function_call("action api/run:go {}").unwrap().kind,
            "action"
        );
        assert!(parse_function_call("").is_err());
        assert!(parse_function_call("messages:list [1]").is_err());
        assert!(parse_function_call("SELECT * FROM x").is_err());
    }

    #[test]
    fn results_become_rows_with_system_columns_first() {
        let (columns, rows, truncated) =
            result_rows(json!([{"b":1,"_creationTime":2,"_id":"x"},{"a":true}]), 1);
        assert_eq!(columns, vec!["_id", "_creationTime", "b"]);
        assert_eq!(rows.len(), 1);
        assert!(truncated);
        let (columns, rows, _) = result_rows(json!(5), 10);
        assert_eq!(
            (columns, rows),
            (vec!["value".to_string()], vec![json!({"value": 5})])
        );
    }

    #[test]
    fn columns_come_from_schema_or_samples() {
        let schema = json!({"tables":[{"tableName":"users","documentType":{"type":"object","value":{
            "name":{"fieldType":{"type":"string"},"optional":false},
            "team":{"fieldType":{"type":"id","tableName":"teams"},"optional":true}}}}]});
        let columns = table_columns("users", Some(&schema), &[]);
        let names: Vec<_> = columns
            .iter()
            .map(|c| (c.name.as_str(), c.data_type.as_str(), c.is_nullable))
            .collect();
        assert_eq!(
            names,
            vec![
                ("_id", "Id<users>", false),
                ("_creationTime", "number", false),
                ("name", "string", false),
                ("team", "Id<teams>", true),
            ]
        );
        assert!(columns[0].is_primary_key);
        let samples = [json!({"_id":"a","x":1,"y":"s"}), json!({"_id":"b","x":"t"})];
        let columns = table_columns("other", Some(&schema), &samples);
        let names: Vec<_> = columns
            .iter()
            .map(|c| (c.name.as_str(), c.data_type.as_str(), c.is_nullable))
            .collect();
        assert_eq!(&names[2..], &[("x", "any", false), ("y", "string", true)]);
    }

    #[tokio::test]
    async fn paging_and_counting_stay_within_request_and_row_bounds() {
        const TOTAL: usize = 25_000;
        let server = crate::db::http_mock::start(|request| {
            let body = request.json();
            let args = &body["args"];
            let value = match body["path"].as_str().unwrap_or("") {
                "_system/frontend/paginatedTableDocuments" => {
                    let start: usize = args["paginationOpts"]["cursor"]
                        .as_str()
                        .and_then(|cursor| cursor.parse().ok())
                        .unwrap_or(0);
                    let size = args["paginationOpts"]["numItems"].as_u64().unwrap() as usize;
                    let end = (start + size).min(TOTAL);
                    let page: Vec<Value> = (start..end)
                        .map(|i| json!({"_id": format!("id{i}"), "_creationTime": i, "n": i}))
                        .collect();
                    json!({"page": page, "isDone": end >= TOTAL, "continueCursor": end.to_string()})
                }
                "_system/frontend/tableSize:default" => json!(TOTAL),
                _ => Value::Null,
            };
            (
                200,
                json!({"status": "success", "value": value})
                    .to_string()
                    .into_bytes(),
            )
        });
        crate::convex_studio::seed_access("perf", 1, "dep", &format!("{}/", server.base));
        let adapter = ConvexAdapter::new("convex://perf/1/dep").unwrap();
        let mut timings = Vec::new();
        for _ in 0..5 {
            let before = server.requests().len();
            let started = std::time::Instant::now();
            let page = adapter
                .fetch_rows(
                    SCHEMA_NAME,
                    "items",
                    None,
                    100,
                    9_900,
                    Some("_creationTime"),
                    false,
                    false,
                    false,
                )
                .await
                .unwrap();
            timings.push(started.elapsed());
            assert_eq!(page.rows.len(), 100);
            assert_eq!(page.rows[0]["__ctid__"], json!("id9900"));
            assert_eq!(
                &page.columns[..2],
                &["_id".to_string(), "_creationTime".to_string()]
            );
            assert_eq!(server.requests().len() - before, 50);
        }
        timings.sort();
        assert!(
            timings[2] < std::time::Duration::from_secs(2),
            "{timings:?}"
        );
        assert!(
            timings[4] < std::time::Duration::from_secs(4),
            "{timings:?}"
        );
        let before = server.requests().len();
        assert!(adapter
            .fetch_rows(
                SCHEMA_NAME,
                "items",
                None,
                100,
                9_950,
                None,
                false,
                false,
                false
            )
            .await
            .is_err());
        assert!(adapter
            .fetch_rows(
                SCHEMA_NAME,
                "items",
                None,
                10,
                0,
                Some("n"),
                false,
                false,
                false
            )
            .await
            .is_err());
        assert_eq!(server.requests().len(), before);
        assert_eq!(
            adapter
                .count_rows(SCHEMA_NAME, "items", None, false)
                .await
                .unwrap(),
            TOTAL as i64
        );
        let before = server.requests().len();
        let capped = adapter
            .count_rows_capped(
                SCHEMA_NAME,
                "items",
                Some(r#"{"n":{"$gte":0}}"#),
                false,
                1_000,
            )
            .await
            .unwrap();
        assert_eq!((capped.count, capped.exact), (1_001, false));
        assert!(server.requests().len() - before <= 6);
    }

    #[tokio::test]
    async fn grid_transactions_insert_update_and_delete_documents() {
        const ID: &str = "j57cb52st5g78d9rmyjy0sb8m58gs6m2";
        let server = crate::db::http_mock::start(|request| {
            let body = request.json();
            let value = match body["path"].as_str().unwrap_or("") {
                "_system/frontend/addDocument" => json!([ID]),
                "_system/frontend/listTableScan" => json!([{"_id": ID, "a": 3, "b": "y"}]),
                "_system/frontend/paginatedTableDocuments" if body["args"]["table"] == "sparse" => {
                    json!({"page": [], "isDone": false, "continueCursor": "next"})
                }
                "_system/frontend/paginatedTableDocuments" => json!({
                    "page": [{"_id": ID, "_creationTime": 1.0, "a": 1, "b": "x"}],
                    "isDone": true,
                    "continueCursor": null,
                }),
                "_system/frontend/getById" => {
                    json!({"_id": ID, "_creationTime": 1.0, "a": 1, "b": "x"})
                }
                _ => Value::Null,
            };
            (
                200,
                json!({"status": "success", "value": value})
                    .to_string()
                    .into_bytes(),
            )
        });
        crate::convex_studio::seed_access("tx", 0, "", &format!("{}/", server.base));
        let manager = crate::db::transaction::create_transaction_state();
        let pool = crate::db::pool::create_pool_state();
        let url = "convex://tx/0/";
        let tx = manager
            .begin(crate::db::DatabaseKind::Convex, url, None, &pool)
            .await
            .unwrap();
        let values = HashMap::from([
            ("a".to_string(), Some("1".to_string())),
            ("b".to_string(), Some("x".to_string())),
            ("c".to_string(), None),
            ("_id".to_string(), None),
        ]);
        let row = manager
            .insert_row(&tx, SCHEMA_NAME, "items", &values)
            .await
            .unwrap();
        assert_eq!(row["__ctid__"], ID);
        let updates = HashMap::from([("a".to_string(), Some("2".to_string()))]);
        assert_eq!(
            manager
                .update_row(&tx, SCHEMA_NAME, "items", ID, &updates)
                .await
                .unwrap(),
            ID
        );
        manager
            .delete_row(&tx, SCHEMA_NAME, "items", ID)
            .await
            .unwrap();
        manager.commit(&tx).await.unwrap();
        let failed = manager
            .begin(crate::db::DatabaseKind::Convex, url, None, &pool)
            .await
            .unwrap();
        manager.rollback(&failed).await.unwrap();
        let cancelled = manager
            .begin(crate::db::DatabaseKind::Convex, url, None, &pool)
            .await
            .unwrap();
        let sent = server.requests().len();
        manager
            .delete_row(&cancelled, SCHEMA_NAME, "items", ID)
            .await
            .unwrap();
        manager.rollback(&cancelled).await.unwrap();
        assert_eq!(server.requests().len(), sent);
        let written = manager
            .begin(crate::db::DatabaseKind::Convex, url, None, &pool)
            .await
            .unwrap();
        manager
            .insert_row(&written, SCHEMA_NAME, "items", &values)
            .await
            .unwrap();
        assert!(manager.rollback(&written).await.is_err());
        assert!(manager.commit(&written).await.is_err());
        let adapter = ConvexAdapter::new(url).unwrap();
        let before = server.requests().len();
        let sparse = adapter
            .count_rows_capped(SCHEMA_NAME, "sparse", Some(r#"{"a":1}"#), false, 1_000)
            .await
            .unwrap();
        assert_eq!((sparse.count, sparse.exact), (0, false));
        assert!(adapter
            .count_rows(SCHEMA_NAME, "sparse", Some(r#"{"a":1}"#), false)
            .await
            .is_err());
        assert!(adapter
            .fetch_rows(
                SCHEMA_NAME,
                "sparse",
                Some(r#"{"a":1}"#),
                10,
                0,
                None,
                false,
                false,
                false
            )
            .await
            .is_err());
        assert!(server.requests().len() - before <= 3 * MAX_WALK_CALLS * 10);
        let calls: Vec<Value> = server
            .requests()
            .iter()
            .map(|request| request.json())
            .collect();
        let call = |path: &str| {
            calls
                .iter()
                .find(|call| call["path"] == path)
                .unwrap()
                .clone()
        };
        assert_eq!(
            call("_system/frontend/addDocument")["args"]["documents"],
            json!([{"a": 1, "b": "x"}])
        );
        assert_eq!(
            call("_system/frontend/patchDocumentsFields")["args"]["fields"],
            json!({"a": 2})
        );
        assert_eq!(
            call("_system/frontend/deleteDocuments")["args"]["toDelete"],
            json!([{"id": ID, "tableName": "items"}])
        );
        let read_only = manager
            .begin(
                crate::db::DatabaseKind::Convex,
                "convex://tx/0/?read_only=true",
                None,
                &pool,
            )
            .await
            .unwrap();
        assert!(manager
            .delete_row(&read_only, SCHEMA_NAME, "items", ID)
            .await
            .is_err());
    }

    #[tokio::test]
    #[ignore]
    async fn convex_adapter_live() {
        use crate::baas_self_hosted_live_tests::{env, isolate_secrets, latency};
        let (Some(url), Some(key)) = (env("L8DB_E2E_CONVEX_URL"), env("L8DB_E2E_CONVEX_KEY"))
        else {
            return;
        };
        let _secrets = isolate_secrets();
        let profile = crate::convex::convex_connect_self_hosted(url, key)
            .await
            .unwrap();
        let adapter = ConvexAdapter::new(&format!("convex://{}/0/", profile.id)).unwrap();
        adapter.test_connection().await.unwrap();
        let tables = adapter.list_tables(None).await.unwrap();
        assert!(tables.iter().any(|table| table.name == "messages"));
        let first = adapter
            .fetch_rows(
                SCHEMA_NAME,
                "messages",
                None,
                20,
                0,
                None,
                false,
                false,
                false,
            )
            .await
            .unwrap();
        assert_eq!(first.rows.len(), 20);
        let second = adapter
            .fetch_rows(
                SCHEMA_NAME,
                "messages",
                None,
                20,
                20,
                None,
                false,
                false,
                false,
            )
            .await
            .unwrap();
        assert_ne!(first.rows[0]["_id"], second.rows[0]["_id"]);
        latency("convex adapter page", 500, || async {
            adapter
                .fetch_rows(
                    SCHEMA_NAME,
                    "messages",
                    None,
                    50,
                    0,
                    None,
                    true,
                    false,
                    false,
                )
                .await
                .unwrap();
        })
        .await;
        let grace = adapter
            .fetch_rows(
                SCHEMA_NAME,
                "messages",
                Some(r#"{"author":"Grace"}"#),
                50,
                0,
                None,
                false,
                false,
                false,
            )
            .await
            .unwrap();
        assert!(grace.rows.iter().all(|row| row["author"] == "Grace"));
        let columns = adapter
            .list_table_columns_detailed(SCHEMA_NAME, "messages")
            .await
            .unwrap();
        assert!(columns.iter().any(|column| column.name == "author"));
        assert!(adapter
            .list_indexes(SCHEMA_NAME, "messages")
            .await
            .unwrap()
            .iter()
            .any(|index| index.name == "search_body"));

        let scratch = format!(
            "l8db_scratch_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_millis()
        );
        adapter
            .create_table(&CreateTableRequest {
                schema: SCHEMA_NAME.into(),
                name: scratch.clone(),
                columns: Vec::new(),
                if_not_exists: false,
                primary_key_name: None,
                constraints: Vec::new(),
            })
            .await
            .unwrap();
        let inserted = adapter
            .insert_row(
                &scratch,
                &HashMap::from([
                    ("a".to_string(), Some("1".to_string())),
                    ("b".to_string(), Some("x".to_string())),
                    ("_id".to_string(), None),
                ]),
            )
            .await
            .unwrap();
        assert_eq!(inserted["a"], 1.0);
        let ctid = inserted["__ctid__"].as_str().unwrap().to_string();
        adapter
            .update(
                &scratch,
                &ctid,
                &HashMap::from([("a".to_string(), Some("2".to_string()))]),
            )
            .await
            .unwrap();
        let copy = adapter.duplicate_row(&scratch, &ctid).await.unwrap();
        assert_eq!(copy["a"], 2.0);
        assert_eq!(
            adapter
                .count_rows(SCHEMA_NAME, &scratch, None, false)
                .await
                .unwrap(),
            2
        );
        adapter.delete_row(&scratch, &ctid).await.unwrap();
        let result = adapter
            .execute_query("_system/frontend/tableSize:default {\"tableName\":\"messages\"}")
            .await
            .unwrap();
        assert_eq!(result.columns, vec!["value"]);
        adapter.truncate_table(SCHEMA_NAME, &scratch).await.unwrap();
        adapter.drop_table(SCHEMA_NAME, &scratch).await.unwrap();
        crate::convex::convex_disconnect(profile.id).await.unwrap();
    }
}
