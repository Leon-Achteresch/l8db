use super::{deployment, ConvexDeploymentAccess};
use base64::Engine;
use futures_util::{stream, StreamExt};
use serde::Serialize;
use serde_json::{json, Map, Value};

const MAX_TABLES: usize = 1000;
pub(crate) const MAX_PAGE_SIZE: u32 = 200;
const MAX_PAGE_REQUESTS: usize = 10;
const MAX_FILTER_BYTES: usize = 64 * 1024;
const MAX_FILTER_CLAUSES: usize = 50;
const MAX_DOCUMENT_BYTES: usize = 1024 * 1024;
const MAX_BATCH_DOCUMENTS: usize = 1000;
const MAX_CLEAR_PAGES: usize = 100_000;
pub(crate) const SAMPLE_DOCUMENTS: u32 = 200;
const ID_ALPHABET: &[u8] = b"0123456789abcdefghjkmnpqrstvwxyz";

#[derive(Serialize)]
pub struct ConvexDataTable {
    pub(crate) name: String,
    pub(crate) documents: Option<f64>,
}

#[derive(Serialize)]
pub struct ConvexDataTables {
    tables: Vec<ConvexDataTable>,
    has_more: bool,
}

pub(crate) struct ConvexDataPage {
    pub(crate) documents: Vec<Value>,
    pub(crate) cursor: Option<String>,
    pub(crate) has_more: bool,
}

pub(crate) fn validate_table(table: &str) -> Result<&str, String> {
    let valid = !table.is_empty()
        && table.len() <= 64
        && table.as_bytes()[0].is_ascii_alphabetic()
        && table
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_');
    if valid {
        Ok(table)
    } else {
        Err("Ungültiger Tabellenname: nur Buchstaben, Ziffern und _ (max. 64 Zeichen), beginnend mit einem Buchstaben.".into())
    }
}

pub(crate) fn decode_table_number(id: &str) -> Option<u64> {
    if !(20..=64).contains(&id.len()) {
        return None;
    }
    let mut bytes = Vec::with_capacity(id.len() * 5 / 8);
    let (mut buffer, mut bits) = (0u64, 0u32);
    for character in id.bytes() {
        let digit = ID_ALPHABET.iter().position(|item| *item == character)? as u64;
        buffer = (buffer << 5) | digit;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            bytes.push((buffer >> bits) as u8);
            buffer &= (1 << bits) - 1;
        }
    }
    let (mut number, mut shift) = (0u64, 0u32);
    for (index, byte) in bytes.iter().enumerate() {
        if shift > 28 {
            return None;
        }
        number |= u64::from(byte & 0x7f) << shift;
        shift += 7;
        if byte & 0x80 == 0 {
            return (bytes.len() == index + 1 + 18).then_some(number);
        }
    }
    None
}

pub(crate) fn validate_document_id(id: &str) -> Result<&str, String> {
    decode_table_number(id)
        .map(|_| id)
        .ok_or_else(|| "Ungültige Convex-Dokument-ID.".to_string())
}

fn validate_ids(ids: &[String]) -> Result<(), String> {
    if ids.is_empty() {
        return Err("Keine Dokumente ausgewählt.".into());
    }
    if ids.len() > MAX_BATCH_DOCUMENTS {
        return Err(format!(
            "Höchstens {MAX_BATCH_DOCUMENTS} Dokumente pro Vorgang."
        ));
    }
    ids.iter()
        .try_for_each(|id| validate_document_id(id).map(|_| ()))
}

pub(crate) fn user_document(value: Value) -> Result<Map<String, Value>, String> {
    let Value::Object(mut map) = value else {
        return Err("Ein Dokument muss ein JSON-Objekt sein.".into());
    };
    map.remove("_id");
    map.remove("_creationTime");
    if let Some(key) = map.keys().find(|key| key.starts_with('_')) {
        return Err(format!(
            "Feldnamen mit _ am Anfang sind für Systemfelder reserviert: {key}"
        ));
    }
    if serde_json::to_vec(&map).map_or(0, |bytes| bytes.len()) > MAX_DOCUMENT_BYTES {
        return Err("Ein Dokument darf höchstens 1 MiB groß sein.".into());
    }
    Ok(map)
}

pub(crate) fn encode_filter(filter: &Value) -> Result<String, String> {
    let Value::Object(map) = filter else {
        return Err("Ungültiger Filter.".into());
    };
    let text = serde_json::to_string(filter).map_err(|error| error.to_string())?;
    if text.len() > MAX_FILTER_BYTES {
        return Err("Der Filter ist zu groß.".into());
    }
    if let Some(order) = map.get("order") {
        if !matches!(order.as_str(), Some("asc" | "desc")) {
            return Err("Ungültige Sortierung.".into());
        }
    }
    let clauses = map.get("clauses").and_then(Value::as_array);
    if clauses.is_some_and(|items| items.len() > MAX_FILTER_CLAUSES) {
        return Err(format!("Höchstens {MAX_FILTER_CLAUSES} Filterbedingungen."));
    }
    const OPS: [&str; 10] = [
        "eq", "neq", "gt", "gte", "lt", "lte", "type", "notype", "anyOf", "noneOf",
    ];
    for clause in clauses.into_iter().flatten() {
        let op = clause.get("op").and_then(Value::as_str).unwrap_or("");
        if !OPS.contains(&op) || clause.get("field").and_then(Value::as_str).is_none() {
            return Err("Ungültige Filterbedingung.".into());
        }
    }
    if let Some(index) = map.get("index").filter(|index| !index.is_null()) {
        let name = index.get("name").and_then(Value::as_str).unwrap_or("");
        if name.is_empty() || name.len() > 64 {
            return Err("Ungültiger Indexname.".into());
        }
        if index.get("search").is_some() && map.get("order").and_then(Value::as_str) != Some("asc")
        {
            return Err("Volltextsuche benötigt aufsteigende Sortierung.".into());
        }
    }
    Ok(base64::engine::general_purpose::STANDARD.encode(text))
}

pub(crate) fn page_error(documents: &[Value]) -> Option<String> {
    documents.iter().find_map(|document| {
        (document.get("_id").is_none() && document.get("filter").is_some())
            .then(|| document.get("error").and_then(Value::as_str))
            .flatten()
            .map(|message| format!("Filter ungültig: {message}"))
    })
}

pub(crate) async fn table_names(
    access: &ConvexDeploymentAccess,
) -> Result<(Vec<String>, bool), String> {
    let page = access
        .run_function(
            "query",
            "_system/cli/tables",
            json!({"paginationOpts": {"numItems": MAX_TABLES, "cursor": null}}),
        )
        .await?;
    let names = page
        .get("page")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.get("name").and_then(Value::as_str))
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    Ok((
        names,
        page.get("isDone").and_then(Value::as_bool) == Some(false),
    ))
}

pub(crate) async fn active_schema(
    access: &ConvexDeploymentAccess,
) -> Result<Option<Value>, String> {
    Ok(access
        .run_function("query", "_system/frontend/getSchemas", json!({}))
        .await?
        .get("active")
        .and_then(Value::as_str)
        .and_then(|text| serde_json::from_str::<Value>(text).ok()))
}

#[tauri::command]
pub async fn convex_studio_data_tables(
    id: String,
    project_id: u64,
    deployment_name: String,
) -> Result<ConvexDataTables, String> {
    let access = deployment(&id, project_id, &deployment_name).await?;
    let (names, has_more) = table_names(&access).await?;
    let access = &access;
    let mut tables: Vec<ConvexDataTable> = stream::iter(names)
        .map(|name| async move {
            let documents = access
                .run_function(
                    "query",
                    "_system/frontend/tableSize:default",
                    json!({"tableName": name}),
                )
                .await
                .ok()
                .and_then(|value| value.as_f64());
            ConvexDataTable { name, documents }
        })
        .buffer_unordered(8)
        .collect()
        .await;
    tables.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(ConvexDataTables { tables, has_more })
}

pub(crate) async fn documents(
    access: &ConvexDeploymentAccess,
    table: &str,
    filter: &Value,
    cursor: Option<String>,
    size: u32,
) -> Result<ConvexDataPage, String> {
    validate_table(table)?;
    let filters = encode_filter(filter)?;
    if cursor.as_ref().is_some_and(|cursor| cursor.len() > 4096) {
        return Err("Ungültiger Cursor.".into());
    }
    let size = size.clamp(1, MAX_PAGE_SIZE) as usize;
    let (mut documents, mut cursor, mut has_more) = (Vec::new(), cursor, true);
    for _ in 0..MAX_PAGE_REQUESTS {
        let result = access
            .run_function(
                "query",
                "_system/frontend/paginatedTableDocuments",
                json!({
                    "paginationOpts": {"numItems": size - documents.len(), "cursor": cursor},
                    "table": table,
                    "filters": filters,
                    "componentId": null,
                }),
            )
            .await?;
        let page = result
            .get("page")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if let Some(message) = page_error(&page) {
            return Err(message);
        }
        documents.extend(page);
        has_more = result.get("isDone").and_then(Value::as_bool) == Some(false);
        cursor = result
            .get("continueCursor")
            .and_then(Value::as_str)
            .filter(|_| has_more)
            .map(str::to_string);
        if !has_more || documents.len() >= size {
            break;
        }
    }
    Ok(ConvexDataPage {
        documents,
        cursor,
        has_more,
    })
}

pub(crate) async fn get_by_id(access: &ConvexDeploymentAccess, id: &str) -> Result<Value, String> {
    validate_document_id(id)?;
    access
        .run_function("query", "_system/frontend/getById", json!({"id": id}))
        .await
}

pub(crate) async fn insert(
    access: &ConvexDeploymentAccess,
    table: &str,
    document: Value,
) -> Result<Value, String> {
    validate_table(table)?;
    let document = user_document(document)?;
    access
        .run_function(
            "mutation",
            "_system/frontend/addDocument",
            json!({"table": table, "documents": [document]}),
        )
        .await
}

pub(crate) async fn replace(
    access: &ConvexDeploymentAccess,
    id: &str,
    document: Value,
) -> Result<(), String> {
    validate_document_id(id)?;
    let document = user_document(document)?;
    access
        .run_function(
            "mutation",
            "_system/frontend/replaceDocument",
            json!({"id": id, "document": document}),
        )
        .await
        .map(|_| ())
}

pub(crate) async fn patch(
    access: &ConvexDeploymentAccess,
    table: &str,
    ids: Vec<String>,
    fields: Value,
) -> Result<(), String> {
    validate_table(table)?;
    validate_ids(&ids)?;
    let fields = user_document(fields)?;
    if fields.is_empty() {
        return Err("Keine Felder angegeben.".into());
    }
    access
        .run_function(
            "mutation",
            "_system/frontend/patchDocumentsFields",
            json!({"table": table, "ids": ids, "fields": fields}),
        )
        .await
        .map(|_| ())
}

pub(crate) async fn delete(
    access: &ConvexDeploymentAccess,
    table: &str,
    ids: Vec<String>,
) -> Result<usize, String> {
    validate_table(table)?;
    validate_ids(&ids)?;
    let to_delete: Vec<Value> = ids
        .iter()
        .map(|id| json!({"id": id, "tableName": table}))
        .collect();
    access
        .run_function(
            "mutation",
            "_system/frontend/deleteDocuments",
            json!({"toDelete": to_delete}),
        )
        .await?;
    Ok(ids.len())
}

pub(crate) async fn clear(access: &ConvexDeploymentAccess, table: &str) -> Result<u64, String> {
    validate_table(table)?;
    let (mut cursor, mut deleted) = (Value::Null, 0u64);
    for _ in 0..MAX_CLEAR_PAGES {
        let page = access
            .run_function(
                "mutation",
                "_system/frontend/clearTablePage",
                json!({"tableName": table, "cursor": cursor}),
            )
            .await?;
        deleted += page.get("deleted").and_then(Value::as_f64).unwrap_or(0.0) as u64;
        if page.get("hasMore").and_then(Value::as_bool) != Some(true) {
            return Ok(deleted);
        }
        cursor = page.get("continueCursor").cloned().unwrap_or(Value::Null);
    }
    Err("Die Tabelle konnte nicht vollständig geleert werden.".into())
}

pub(crate) async fn create_table(
    access: &ConvexDeploymentAccess,
    table: &str,
) -> Result<(), String> {
    validate_table(table)?;
    access
        .run_function(
            "mutation",
            "_system/frontend/createTable",
            json!({"table": table}),
        )
        .await
        .map(|_| ())
}

pub(crate) async fn delete_table(
    access: &ConvexDeploymentAccess,
    table: &str,
) -> Result<(), String> {
    validate_table(table)?;
    access
        .json(
            reqwest::Method::POST,
            "api/delete_tables",
            Some(&json!({"tableNames": [table], "componentId": null})),
        )
        .await
        .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tables_are_validated() {
        assert!(validate_table("messages").is_ok());
        assert!(validate_table("user_2").is_ok());
        assert!(validate_table("_storage").is_err());
        assert!(validate_table("2x").is_err());
        assert!(validate_table("a-b").is_err());
        assert!(validate_table("").is_err());
        assert!(validate_table(&"a".repeat(65)).is_err());
    }

    #[test]
    fn ids_decode_to_table_numbers() {
        assert_eq!(
            decode_table_number("j57cb52st5g78d9rmyjy0sb8m58gs6m2"),
            Some(10001)
        );
        assert_eq!(decode_table_number("j57cb52st5g78d9rmyjy0sb8m58gs6m"), None);
        assert_eq!(
            decode_table_number("j57cb52st5g78d9rmyjy0sb8m58gs6mi"),
            None
        );
        assert_eq!(decode_table_number("hello"), None);
        assert!(validate_ids(&[]).is_err());
        assert!(validate_ids(&["x".into()]).is_err());
        assert!(validate_ids(&["j57cb52st5g78d9rmyjy0sb8m58gs6m2".into()]).is_ok());
    }

    #[test]
    fn user_documents_drop_system_fields() {
        let map = user_document(json!({"_id": "x", "_creationTime": 1, "a": 1})).unwrap();
        assert_eq!(Value::Object(map), json!({"a": 1}));
        assert!(user_document(json!([1])).is_err());
        assert!(user_document(json!({"_secret": 1})).is_err());
        assert!(user_document(json!({"a": "x".repeat(MAX_DOCUMENT_BYTES)})).is_err());
    }

    #[test]
    fn filters_are_checked_and_encoded() {
        let filter = json!({"clauses": [{"op": "gte", "field": "likes", "value": 5, "enabled": true, "id": "0"}], "order": "desc"});
        let encoded = encode_filter(&filter).unwrap();
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&decoded).unwrap(), filter);
        assert!(encode_filter(&json!([])).is_err());
        assert!(encode_filter(&json!({"order": "up"})).is_err());
        assert!(encode_filter(&json!({"clauses": [{"op": "drop", "field": "a"}]})).is_err());
        assert!(encode_filter(
            &json!({"order": "desc", "index": {"name": "search_body", "search": "x", "clauses": []}})
        )
        .is_err());
        assert!(encode_filter(
            &json!({"order": "asc", "index": {"name": "search_body", "search": "x", "clauses": []}})
        )
        .is_ok());
    }

    #[test]
    fn page_errors_are_detected() {
        assert_eq!(
            page_error(&[json!({"error": "boom", "filter": -1})]).as_deref(),
            Some("Filter ungültig: boom")
        );
        assert!(page_error(&[json!({"_id": "x", "filter": 1})]).is_none());
    }
}
