use super::{execution, literal, map_pg_err, quote_ident, quote_literal, DatabaseKind};
use crate::branching::vault;
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::fmt::Write as _;
use std::io::BufRead;
use std::path::{Path, PathBuf};
use tokio::io::AsyncWriteExt;
use tokio_postgres::SimpleQueryMessage;
use tokio_util::sync::CancellationToken;

const FORMAT: u32 = 1;
const MAX_ROWS: u64 = 1_000_000;
const MAX_BYTES: u64 = 256 * 1024 * 1024;
const MAX_TOTAL_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_SCRIPT_BYTES: usize = 5 * 1024 * 1024;
const MAX_META_BYTES: u64 = 4 * 1024 * 1024;
const DETAIL_ROWS: usize = 1_000;
const DETAIL_BYTES: usize = 4 * 1024 * 1024;
const CELL_CHARS: usize = 400;
const CONTEXT_CHARS: usize = 40;
const OUTPUT_SETTINGS: [(&str, &str); 6] = [
    ("DateStyle", "ISO, MDY"),
    ("TimeZone", "UTC"),
    ("IntervalStyle", "postgres"),
    ("bytea_output", "hex"),
    ("extra_float_digits", "1"),
    ("lc_monetary", "C"),
];
const CANCELLED: &str = "Vergleich abgebrochen; kein vollständiges Ergebnis.";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotColumn {
    pub name: String,
    pub data_type: String,
    pub generated: bool,
    pub identity_always: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotMeta {
    pub format: u32,
    pub id: String,
    pub name: String,
    pub connection_id: String,
    pub database: Option<String>,
    pub schema: String,
    pub table: String,
    pub partitioned: bool,
    pub columns: Vec<SnapshotColumn>,
    pub key_columns: Vec<String>,
    pub created_at: String,
    pub rows: u64,
    pub bytes: u64,
    pub temporary: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotScope {
    pub connection_id: String,
    pub database: Option<String>,
    pub schema: String,
    pub table: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRequest {
    pub scope: SnapshotScope,
    pub name: String,
    pub temporary: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotList {
    pub snapshots: Vec<SnapshotMeta>,
    pub max_rows: u64,
    pub max_bytes: u64,
}

#[derive(Debug, Default, Serialize)]
pub struct SnapshotUsage {
    pub count: usize,
    pub bytes: u64,
}

#[derive(Debug, Default, Serialize)]
pub struct DiffCounts {
    pub added: u64,
    pub removed: u64,
    pub changed: u64,
    pub equal: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffKind {
    Added,
    Removed,
    Changed,
}

#[derive(Debug, Serialize)]
pub struct DiffRow {
    pub kind: DiffKind,
    pub cells: Vec<Option<String>>,
    pub before: Vec<(usize, Option<String>)>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffColumn {
    pub name: String,
    pub data_type: String,
    pub key: bool,
}

#[derive(Debug, Serialize)]
pub struct SnapshotDiff {
    pub columns: Vec<DiffColumn>,
    pub counts: DiffCounts,
    pub rows: Vec<DiffRow>,
    pub truncated: bool,
    pub notes: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct RestoreScript {
    pub sql: String,
    pub notes: Vec<String>,
}

type Cells = Vec<Option<String>>;

struct Limits {
    rows: u64,
    bytes: u64,
}

struct Layout {
    columns: Vec<SnapshotColumn>,
    keys: Vec<usize>,
    partitioned: bool,
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

fn storage_error(error: impl std::fmt::Display) -> String {
    format!("Schnappschuss konnte nicht gespeichert werden: {error}")
}

fn rows_path(root: &Path, id: &str) -> PathBuf {
    root.join(format!("{id}.rows"))
}

fn meta_path(root: &Path, id: &str) -> PathBuf {
    root.join(format!("{id}.json"))
}

fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("App-Datenordner nicht verfügbar: {error}"))?
        .join("table-snapshots"))
}

fn remove(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(format!(
            "Schnappschuss konnte nicht gelöscht werden: {error}"
        )),
        _ => Ok(()),
    }
}

fn delete(root: &Path, id: &str) -> Result<(), String> {
    let id = vault::valid_id(id)?;
    remove(&meta_path(root, id))?;
    remove(&rows_path(root, id))
}

fn files(root: &Path) -> Result<Vec<PathBuf>, String> {
    let entries = match std::fs::read_dir(root) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Schnappschüsse sind nicht lesbar: {error}")),
    };
    entries
        .map(|entry| {
            entry
                .map(|entry| entry.path())
                .map_err(|error| error.to_string())
        })
        .collect()
}

fn load(root: &Path, id: &str) -> Result<SnapshotMeta, String> {
    let id = vault::valid_id(id)?;
    let bytes = vault::read_limited(&meta_path(root, id), MAX_META_BYTES)
        .map_err(|_| "Der Schnappschuss ist nicht mehr vorhanden.".to_string())?;
    let meta: SnapshotMeta = serde_json::from_slice(&bytes)
        .map_err(|_| "Der Schnappschuss ist beschädigt.".to_string())?;
    if meta.format != FORMAT || meta.id != id {
        return Err("Der Schnappschuss hat ein unbekanntes Format.".into());
    }
    let length = std::fs::metadata(rows_path(root, id)).map_or(0, |file| file.len());
    if length != meta.bytes {
        return Err("Der Schnappschuss ist unvollständig und wird nicht verwendet.".into());
    }
    Ok(meta)
}

fn load_all(root: &Path) -> Result<Vec<SnapshotMeta>, String> {
    Ok(files(root)?
        .iter()
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "json")
        })
        .filter_map(|path| path.file_stem()?.to_str())
        .filter_map(|id| load(root, id).ok())
        .collect())
}

fn list(root: &Path, scope: &SnapshotScope) -> Result<Vec<SnapshotMeta>, String> {
    let mut found = load_all(root)?;
    found.retain(|meta| !meta.temporary && scope_of(meta) == *scope);
    found.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(found)
}

fn scope_of(meta: &SnapshotMeta) -> SnapshotScope {
    SnapshotScope {
        connection_id: meta.connection_id.clone(),
        database: meta.database.clone(),
        schema: meta.schema.clone(),
        table: meta.table.clone(),
    }
}

fn usage(root: &Path) -> Result<SnapshotUsage, String> {
    let mut usage = SnapshotUsage::default();
    for path in files(root)? {
        usage.bytes += std::fs::metadata(&path).map_or(0, |file| file.len());
        usage.count += usize::from(
            path.extension()
                .is_some_and(|extension| extension == "json"),
        );
    }
    Ok(usage)
}

fn clear(root: &Path, connection_id: Option<&str>) -> Result<(), String> {
    if let Some(connection_id) = connection_id {
        for meta in load_all(root)? {
            if meta.connection_id == connection_id {
                delete(root, &meta.id)?;
            }
        }
        return Ok(());
    }
    for path in files(root)? {
        if path.extension().is_none_or(|extension| extension != "part") {
            remove(&path)?;
        }
    }
    Ok(())
}

fn is_temporary(path: &Path) -> bool {
    vault::read_limited(path, MAX_META_BYTES)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .is_some_and(|meta| meta["temporary"] == true)
}

fn clean(root: &Path) -> Result<(), String> {
    for path in files(root)? {
        let stale = match path.extension().and_then(|extension| extension.to_str()) {
            Some("json") => is_temporary(&path),
            Some("rows") => {
                let meta = path.with_extension("json");
                !meta.exists() || is_temporary(&meta)
            }
            _ => true,
        };
        if stale {
            remove(&path)?;
        }
    }
    Ok(())
}

async fn ready(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    static CLEANED: tokio::sync::OnceCell<()> = tokio::sync::OnceCell::const_new();
    let root = root(app)?;
    let target = root.clone();
    CLEANED
        .get_or_try_init(|| blocking(move || clean(&target)))
        .await?;
    Ok(root)
}

pub fn spawn_cleanup(app: tauri::AppHandle) {
    tauri::async_runtime::spawn(async move {
        if let Err(error) = ready(&app).await {
            log::warn!("Schnappschüsse nicht aufgeräumt: {error}");
        }
    });
}

async fn layout(client: &tokio_postgres::Client, scope: &SnapshotScope) -> Result<Layout, String> {
    let server = client
        .query_one(
            "SELECT version(), current_setting('server_version_num')::int",
            &[],
        )
        .await
        .map_err(map_pg_err)?;
    let version: String = server.get(0);
    let number: i32 = server.get(1);
    if number < 120_000
        || !version.starts_with("PostgreSQL ")
        || ["-YB-", "Redshift", "Greenplum", "CockroachDB"]
            .iter()
            .any(|name| version.contains(name))
    {
        return Err("Schnappschüsse sind nur für PostgreSQL ab Version 12 freigegeben.".into());
    }
    let rows = client
        .query(
            "SELECT a.attname::text, format_type(a.atttypid, a.atttypmod), a.attgenerated <> '', a.attidentity = 'a', c.relkind = 'p', k.position
             FROM pg_attribute a
             JOIN pg_class c ON c.oid = a.attrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
             LEFT JOIN pg_index i ON i.indrelid = c.oid AND i.indisprimary
             LEFT JOIN LATERAL (SELECT u.position FROM unnest(i.indkey::int2[]) WITH ORDINALITY u(attnum, position) WHERE u.attnum = a.attnum AND u.position <= i.indnkeyatts) k ON true
             WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
             ORDER BY a.attnum",
            &[&scope.schema, &scope.table],
        )
        .await
        .map_err(map_pg_err)?;
    if rows.is_empty() {
        return Err("Schnappschüsse gibt es nur für Tabellen mit mindestens einer Spalte.".into());
    }
    let mut keys: Vec<(i64, usize)> = rows
        .iter()
        .enumerate()
        .filter_map(|(index, row)| {
            row.get::<_, Option<i64>>(5)
                .map(|position| (position, index))
        })
        .collect();
    keys.sort_unstable();
    if keys.is_empty() {
        return Err("Diese Tabelle hat keinen Primärschlüssel. Ohne ihn lassen sich Zeilen zwischen zwei Ständen nicht eindeutig zuordnen.".into());
    }
    Ok(Layout {
        partitioned: rows.first().is_some_and(|row| row.get(4)),
        columns: rows
            .iter()
            .map(|row| SnapshotColumn {
                name: row.get(0),
                data_type: row.get(1),
                generated: row.get(2),
                identity_always: row.get(3),
            })
            .collect(),
        keys: keys.into_iter().map(|(_, index)| index).collect(),
    })
}

fn target(schema: &str, table: &str, partitioned: bool) -> String {
    format!(
        "{}{}.{}",
        if partitioned { "" } else { "ONLY " },
        quote_ident(schema),
        quote_ident(table)
    )
}

fn select_sql(scope: &SnapshotScope, layout: &Layout, limit: u64) -> String {
    let columns: Vec<String> = layout
        .columns
        .iter()
        .map(|column| quote_ident(&column.name))
        .collect();
    let order: Vec<String> = layout
        .keys
        .iter()
        .map(|&index| format!("format('%s', {}) COLLATE \"C\"", columns[index]))
        .collect();
    format!(
        "SELECT {} FROM {} ORDER BY {} LIMIT {}",
        columns.join(", "),
        target(&scope.schema, &scope.table, layout.partitioned),
        order.join(", "),
        limit + 1
    )
}

fn compare_keys(
    left: &Cells,
    left_keys: &[usize],
    right: &Cells,
    right_keys: &[usize],
) -> Ordering {
    left_keys
        .iter()
        .zip(right_keys)
        .map(|(&l, &r)| left[l].cmp(&right[r]))
        .find(|order| order.is_ne())
        .unwrap_or(Ordering::Equal)
}

fn read_error(error: tokio_postgres::Error) -> String {
    let message = map_pg_err(error);
    if message.contains("row-level security") {
        return "Für diese Tabelle blendet Row-Level Security Zeilen aus. Der Schnappschuss wäre unvollständig und wurde nicht angelegt.".into();
    }
    message
}

async fn write_rows(
    client: &tokio_postgres::Client,
    request: &CaptureRequest,
    path: &Path,
    limits: &Limits,
) -> Result<(Layout, u64, u64), String> {
    let mut settings = String::from("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL row_security = off; SET LOCAL search_path = pg_catalog;");
    for (name, value) in OUTPUT_SETTINGS {
        let _ = write!(settings, " SET LOCAL {name} = {};", quote_literal(value));
    }
    client.batch_execute(&settings).await.map_err(map_pg_err)?;
    let layout = layout(client, &request.scope).await?;
    let mut options = tokio::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = tokio::io::BufWriter::new(options.open(path).await.map_err(storage_error)?);
    let messages = client
        .simple_query_raw(&select_sql(&request.scope, &layout, limits.rows))
        .await
        .map_err(read_error)?;
    futures_util::pin_mut!(messages);
    let (mut rows, mut bytes) = (0u64, 0u64);
    let mut previous: Option<Cells> = None;
    let order: Vec<usize> = (0..layout.keys.len()).collect();
    while let Some(message) = messages.try_next().await.map_err(read_error)? {
        let SimpleQueryMessage::Row(row) = message else {
            continue;
        };
        let cells = (0..layout.columns.len())
            .map(|index| row.try_get(index))
            .collect::<Result<Vec<Option<&str>>, _>>()
            .map_err(map_pg_err)?;
        let key: Cells = layout
            .keys
            .iter()
            .map(|&index| cells[index].map(str::to_string))
            .collect();
        if previous
            .as_ref()
            .is_some_and(|last| compare_keys(last, &order, &key, &order).is_ge())
        {
            return Err("Der Primärschlüssel lässt sich nicht eindeutig sortieren. Es wurde kein Schnappschuss angelegt.".into());
        }
        previous = Some(key);
        let mut line = serde_json::to_vec(&cells).map_err(|error| error.to_string())?;
        line.push(b'\n');
        rows += 1;
        bytes += line.len() as u64;
        if rows > limits.rows {
            return Err(format!(
                "Die Tabelle hat mehr als {} Zeilen. Es wurde kein Schnappschuss angelegt.",
                limits.rows
            ));
        }
        if bytes > limits.bytes {
            return Err(format!(
                "Die Tabelle ist größer als {} MB. Es wurde kein Schnappschuss angelegt.",
                limits.bytes / (1024 * 1024)
            ));
        }
        file.write_all(&line).await.map_err(storage_error)?;
        if rows.is_multiple_of(1000) {
            execution::progress(rows);
        }
    }
    file.flush().await.map_err(storage_error)?;
    file.get_ref().sync_all().await.map_err(storage_error)?;
    execution::progress(rows);
    Ok((layout, rows, bytes))
}

async fn capture(
    root: &Path,
    connection_string: &str,
    request: CaptureRequest,
    limits: Limits,
) -> Result<SnapshotMeta, String> {
    let name: String = request
        .name
        .trim()
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(120)
        .collect();
    if name.is_empty() {
        return Err("Bitte einen Namen für den Schnappschuss eingeben.".into());
    }
    let folder = root.to_path_buf();
    let used = blocking(move || {
        vault::private_dir(&folder).map_err(storage_error)?;
        usage(&folder)
    })
    .await?
    .bytes;
    if used >= MAX_TOTAL_BYTES {
        return Err(
            "Alle Schnappschüsse zusammen belegen bereits 2 GB. Bitte zuerst alte löschen.".into(),
        );
    }
    let limits = Limits {
        bytes: limits.bytes.min(MAX_TOTAL_BYTES - used),
        ..limits
    };
    let (config, ssl) =
        super::connection::parse_connection(connection_string, request.scope.database.as_deref())?;
    let client = execution::connect_postgres(&config, &ssl).await?;
    let id = vault::new_id()?;
    let part = root.join(format!("{id}.part"));
    let created_at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let mut result = execution::postgres(
        &client,
        &ssl,
        None,
        write_rows(&client, &request, &part, &limits),
    )
    .await;
    drop(client);
    if execution::cancellation_token().is_cancelled() {
        result = Err("Schnappschuss abgebrochen.".into());
    }
    let folder = root.to_path_buf();
    blocking(move || {
        let (layout, rows, bytes) = match result {
            Ok(done) => done,
            Err(error) => {
                remove(&part)?;
                return Err(error);
            }
        };
        let meta = SnapshotMeta {
            format: FORMAT,
            name,
            connection_id: request.scope.connection_id,
            database: request.scope.database,
            schema: request.scope.schema,
            table: request.scope.table,
            partitioned: layout.partitioned,
            key_columns: layout
                .keys
                .iter()
                .map(|&index| layout.columns[index].name.clone())
                .collect(),
            columns: layout.columns,
            created_at,
            rows,
            bytes,
            temporary: request.temporary,
            id,
        };
        let saved = std::fs::rename(&part, rows_path(&folder, &meta.id))
            .map_err(|error| error.to_string())
            .and_then(|_| serde_json::to_vec(&meta).map_err(|error| error.to_string()))
            .and_then(|json| vault::write_private(&meta_path(&folder, &meta.id), &json));
        if let Err(error) = saved {
            remove(&part)?;
            delete(&folder, &meta.id)?;
            return Err(storage_error(error));
        }
        Ok(meta)
    })
    .await
}

struct Reader {
    meta: SnapshotMeta,
    keys: Vec<usize>,
    lines: std::io::BufReader<std::fs::File>,
    rows: u64,
    current: Option<Cells>,
}

impl Reader {
    fn open(root: &Path, id: &str) -> Result<Self, String> {
        let meta = load(root, id)?;
        let keys = meta
            .key_columns
            .iter()
            .map(|key| meta.columns.iter().position(|column| column.name == *key))
            .collect::<Option<Vec<_>>>()
            .ok_or("Der Schnappschuss ist beschädigt.")?;
        let file = std::fs::File::open(rows_path(root, id)).map_err(|error| error.to_string())?;
        let mut reader = Self {
            meta,
            keys,
            lines: std::io::BufReader::with_capacity(256 * 1024, file),
            rows: 0,
            current: None,
        };
        reader.advance()?;
        Ok(reader)
    }

    fn advance(&mut self) -> Result<Option<Cells>, String> {
        let damaged = || "Der Schnappschuss ist beschädigt.".to_string();
        let mut line = Vec::new();
        self.lines
            .read_until(b'\n', &mut line)
            .map_err(|error| error.to_string())?;
        let next = if line.is_empty() {
            if self.rows != self.meta.rows {
                return Err(damaged());
            }
            None
        } else {
            let cells: Cells = serde_json::from_slice(&line).map_err(|_| damaged())?;
            if cells.len() != self.meta.columns.len() {
                return Err(damaged());
            }
            self.rows += 1;
            Some(cells)
        };
        Ok(std::mem::replace(&mut self.current, next))
    }
}

struct Pair {
    older: Reader,
    newer: Reader,
    shared: Vec<(usize, usize)>,
    notes: Vec<String>,
}

fn open_pair(root: &Path, older: &str, newer: &str) -> Result<Pair, String> {
    let (older, newer) = (Reader::open(root, older)?, Reader::open(root, newer)?);
    if scope_of(&older.meta) != scope_of(&newer.meta) {
        return Err("Die Schnappschüsse gehören zu verschiedenen Tabellen.".into());
    }
    if older.meta.key_columns != newer.meta.key_columns {
        return Err("Der Primärschlüssel wurde zwischen den beiden Ständen geändert. Ein Vergleich ist nicht möglich.".into());
    }
    let mut shared = Vec::new();
    let mut notes = Vec::new();
    for (l, column) in older.meta.columns.iter().enumerate() {
        let Some(r) = newer
            .meta
            .columns
            .iter()
            .position(|other| other.name == column.name)
        else {
            notes.push(format!(
                "Spalte {} gibt es nur im älteren Stand.",
                column.name
            ));
            continue;
        };
        let new_type = &newer.meta.columns[r].data_type;
        if *new_type != column.data_type {
            notes.push(format!(
                "Spalte {} hat den Typ gewechselt: {} → {new_type}.",
                column.name, column.data_type
            ));
        }
        shared.push((l, r));
    }
    for column in &newer.meta.columns {
        if !older.meta.columns.iter().any(|old| old.name == column.name) {
            notes.push(format!(
                "Spalte {} gibt es nur im neueren Stand.",
                column.name
            ));
        }
    }
    Ok(Pair {
        older,
        newer,
        shared,
        notes,
    })
}

fn walk(
    pair: &mut Pair,
    cancel: &CancellationToken,
    mut visit: impl FnMut(Option<Cells>, Option<Cells>) -> Result<(), String>,
) -> Result<(), String> {
    let Pair { older, newer, .. } = pair;
    let mut steps = 0u32;
    loop {
        steps = steps.wrapping_add(1);
        if steps.is_multiple_of(1024) && cancel.is_cancelled() {
            return Err(CANCELLED.into());
        }
        let order = match (&older.current, &newer.current) {
            (None, None) => return Ok(()),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (Some(left), Some(right)) => compare_keys(left, &older.keys, right, &newer.keys),
        };
        let left = if order.is_le() {
            older.advance()?
        } else {
            None
        };
        let right = if order.is_ge() {
            newer.advance()?
        } else {
            None
        };
        visit(left, right)?;
    }
}

fn clip(text: &str, from: usize) -> String {
    let total = text.chars().count();
    if total <= CELL_CHARS {
        return text.to_string();
    }
    let start = from.saturating_sub(CONTEXT_CHARS).min(total - CELL_CHARS);
    let part: String = text.chars().skip(start).take(CELL_CHARS).collect();
    format!(
        "{}{part}… ({total} Zeichen)",
        if start > 0 { "…" } else { "" }
    )
}

fn difference(left: &Option<String>, right: &Option<String>) -> usize {
    match (left, right) {
        (Some(left), Some(right)) => left
            .chars()
            .zip(right.chars())
            .take_while(|(l, r)| l == r)
            .count(),
        _ => 0,
    }
}

fn detail(pair: &[(usize, usize)], left: Option<&Cells>, right: Option<&Cells>) -> Option<DiffRow> {
    let shown = |cell: &Option<String>, from| cell.as_deref().map(|text| clip(text, from));
    let (Some(old), Some(new)) = (left, right) else {
        let (kind, cells) = match (left, right) {
            (Some(old), _) => (
                DiffKind::Removed,
                pair.iter().map(|&(l, _)| shown(&old[l], 0)).collect(),
            ),
            (_, Some(new)) => (
                DiffKind::Added,
                pair.iter().map(|&(_, r)| shown(&new[r], 0)).collect(),
            ),
            _ => return None,
        };
        return Some(DiffRow {
            kind,
            cells,
            before: Vec::new(),
        });
    };
    let mut cells = Vec::with_capacity(pair.len());
    let mut before = Vec::new();
    for (index, &(l, r)) in pair.iter().enumerate() {
        if old[l] == new[r] {
            cells.push(shown(&new[r], 0));
            continue;
        }
        let from = difference(&old[l], &new[r]);
        cells.push(shown(&new[r], from));
        before.push((index, shown(&old[l], from)));
    }
    Some(DiffRow {
        kind: DiffKind::Changed,
        cells,
        before,
    })
}

fn unchanged(shared: &[(usize, usize)], left: &Cells, right: &Cells) -> bool {
    shared.iter().all(|&(l, r)| left[l] == right[r])
}

fn compare(
    root: &Path,
    older: &str,
    newer: &str,
    cancel: &CancellationToken,
) -> Result<SnapshotDiff, String> {
    let mut pair = open_pair(root, older, newer)?;
    let shared = pair.shared.clone();
    let columns = shared
        .iter()
        .map(|&(_, r)| {
            let column = &pair.newer.meta.columns[r];
            DiffColumn {
                name: column.name.clone(),
                data_type: column.data_type.clone(),
                key: pair.newer.keys.contains(&r),
            }
        })
        .collect();
    let mut counts = DiffCounts::default();
    let mut rows = Vec::new();
    let mut truncated = false;
    let mut used = [(0usize, 0usize); 3];
    walk(&mut pair, cancel, |left, right| {
        let slot = match (&left, &right) {
            (Some(old), Some(new)) if unchanged(&shared, old, new) => {
                counts.equal += 1;
                return Ok(());
            }
            (Some(_), Some(_)) => {
                counts.changed += 1;
                0
            }
            (Some(_), None) => {
                counts.removed += 1;
                1
            }
            _ => {
                counts.added += 1;
                2
            }
        };
        let (count, bytes) = &mut used[slot];
        if *count >= DETAIL_ROWS || *bytes >= DETAIL_BYTES {
            truncated = true;
            return Ok(());
        }
        if let Some(row) = detail(&shared, left.as_ref(), right.as_ref()) {
            *count += 1;
            *bytes += row
                .cells
                .iter()
                .chain(row.before.iter().map(|(_, cell)| cell))
                .map(|cell| cell.as_ref().map_or(4, String::len))
                .sum::<usize>();
            rows.push(row);
        }
        Ok(())
    })?;
    Ok(SnapshotDiff {
        columns,
        counts,
        rows,
        truncated,
        notes: pair.notes,
    })
}

fn value(cell: &Option<String>) -> String {
    cell.as_deref().map_or_else(
        || "NULL".into(),
        |text| literal(DatabaseKind::Postgres, text),
    )
}

fn guard(column: &SnapshotColumn, cell: &Option<String>) -> String {
    let name = quote_ident(&column.name);
    match cell.as_deref() {
        None => format!("{name} IS NULL"),
        Some(_) if column.data_type.starts_with("reg") => {
            format!("{name} IS NOT DISTINCT FROM {}", value(cell))
        }
        Some("") => format!("{name} IS NOT NULL AND format('%s', {name}) = ''"),
        Some(_) => format!("format('%s', {name}) = {}", value(cell)),
    }
}

fn restore_script(root: &Path, older: &str, newer: &str) -> Result<RestoreScript, String> {
    let mut pair = open_pair(root, older, newer)?;
    let shared = pair.shared.clone();
    let meta = pair.newer.meta.clone();
    let keys = pair.newer.keys.clone();
    let mut notes = std::mem::take(&mut pair.notes);
    let relation = target(&meta.schema, &meta.table, meta.partitioned);
    let writable: Vec<(usize, usize)> = shared
        .iter()
        .copied()
        .filter(|&(_, r)| !meta.columns[r].generated)
        .collect();
    let insert = format!(
        "INSERT INTO {}.{} ({}){} VALUES (",
        quote_ident(&meta.schema),
        quote_ident(&meta.table),
        writable
            .iter()
            .map(|&(_, r)| quote_ident(&meta.columns[r].name))
            .collect::<Vec<_>>()
            .join(", "),
        if writable
            .iter()
            .any(|&(_, r)| meta.columns[r].identity_always)
        {
            " OVERRIDING SYSTEM VALUE"
        } else {
            ""
        }
    );
    let checked = |row: &Cells| {
        let key: Vec<String> = keys
            .iter()
            .map(|&index| {
                format!(
                    "{}={}",
                    meta.columns[index].name,
                    row[index].as_deref().unwrap_or("NULL")
                )
            })
            .collect();
        format!(
            "  IF NOT FOUND THEN RAISE EXCEPTION USING MESSAGE = {}; END IF;\n",
            literal(
                DatabaseKind::Postgres,
                &format!(
                    "Zeile wurde seit dem Vergleich geändert: {}",
                    clip(&key.join(", "), 0)
                )
            )
        )
    };
    let matching = |row: &Cells| -> Vec<String> {
        keys.iter()
            .map(|&index| {
                format!(
                    "{} = {}",
                    quote_ident(&meta.columns[index].name),
                    value(&row[index])
                )
            })
            .collect()
    };
    let (mut deletes, mut updates, mut inserts) = (String::new(), String::new(), String::new());
    let mut skipped: Vec<usize> = Vec::new();
    walk(&mut pair, &CancellationToken::new(), |left, right| {
        match (left, right) {
            (Some(old), Some(new)) => {
                let mut assignments = Vec::new();
                let mut conditions = matching(&new);
                for &(l, r) in &writable {
                    if old[l] == new[r] {
                        continue;
                    }
                    if meta.columns[r].identity_always {
                        if !skipped.contains(&r) {
                            skipped.push(r);
                        }
                        continue;
                    }
                    assignments.push(format!(
                        "{} = {}",
                        quote_ident(&meta.columns[r].name),
                        value(&old[l])
                    ));
                    conditions.push(guard(&meta.columns[r], &new[r]));
                }
                if !assignments.is_empty() {
                    let _ = writeln!(
                        updates,
                        "  UPDATE {relation}\n     SET {}\n   WHERE {};",
                        assignments.join(",\n         "),
                        conditions.join("\n     AND ")
                    );
                    updates.push_str(&checked(&new));
                }
            }
            (Some(old), None) => {
                let values: Vec<String> = writable.iter().map(|&(l, _)| value(&old[l])).collect();
                let _ = writeln!(inserts, "  {insert}{});", values.join(", "));
            }
            (None, Some(new)) => {
                let mut conditions = matching(&new);
                conditions.extend(
                    writable
                        .iter()
                        .filter(|(_, r)| !keys.contains(r))
                        .map(|&(_, r)| guard(&meta.columns[r], &new[r])),
                );
                let _ = writeln!(
                    deletes,
                    "  DELETE FROM {relation}\n   WHERE {};",
                    conditions.join("\n     AND ")
                );
                deletes.push_str(&checked(&new));
            }
            (None, None) => {}
        }
        if deletes.len() + updates.len() + inserts.len() > MAX_SCRIPT_BYTES {
            return Err("Das Rückdreh-SQL wäre größer als 5 MB. Es wurde nicht erzeugt, damit kein unvollständiges Skript entsteht.".into());
        }
        Ok(())
    })?;
    for index in skipped {
        notes.push(format!(
            "Spalte {} ist GENERATED ALWAYS AS IDENTITY und wird nicht zurückgesetzt.",
            meta.columns[index].name
        ));
    }
    let statements = format!("{deletes}{updates}{inserts}");
    if statements.is_empty() {
        return Err("Es gibt keine Unterschiede, die sich zurückdrehen lassen.".into());
    }
    let mut tag = "$l8db_restore$".to_string();
    let mut suffix = 2;
    while statements.contains(&tag) {
        tag = format!("$l8db_restore_{suffix}$");
        suffix += 1;
    }
    let mut sql = String::new();
    let title = format!(
        "{}.{} zurück auf „{}“ ({})",
        meta.schema, meta.table, pair.older.meta.name, pair.older.meta.created_at
    );
    for line in std::iter::once(&title).chain(&notes) {
        let line: String = line
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .collect();
        let _ = writeln!(sql, "-- {line}");
    }
    let _ = writeln!(sql, "DO {tag}\nBEGIN");
    for (name, setting) in OUTPUT_SETTINGS {
        let _ = writeln!(sql, "  SET LOCAL {name} = {};", quote_literal(setting));
    }
    let _ = writeln!(sql, "{statements}END\n{tag};");
    Ok(RestoreScript { sql, notes })
}

#[tauri::command]
pub async fn table_snapshot_list(
    app: tauri::AppHandle,
    scope: SnapshotScope,
) -> Result<SnapshotList, String> {
    let root = ready(&app).await?;
    Ok(SnapshotList {
        snapshots: blocking(move || list(&root, &scope)).await?,
        max_rows: MAX_ROWS,
        max_bytes: MAX_BYTES,
    })
}

#[tauri::command]
pub async fn table_snapshot_create(
    app: tauri::AppHandle,
    kind: DatabaseKind,
    connection_string: String,
    request: CaptureRequest,
    options: Option<execution::ExecutionOptions>,
) -> Result<SnapshotMeta, String> {
    use tauri::Emitter;
    if kind != DatabaseKind::Postgres {
        return Err("Schnappschüsse sind nur für PostgreSQL verfügbar.".into());
    }
    let root = ready(&app).await?;
    let job_id = options.as_ref().and_then(|options| options.job_id.clone());
    let limits = Limits {
        rows: MAX_ROWS,
        bytes: MAX_BYTES,
    };
    execution::with_progress(
        move |rows| {
            let _ = app.emit(
                "table-snapshot-progress",
                serde_json::json!({ "jobId": job_id, "rows": rows }),
            );
        },
        execution::run(
            options,
            true,
            capture(&root, &connection_string, request, limits),
        ),
    )
    .await
}

#[tauri::command]
pub async fn table_snapshot_delete(app: tauri::AppHandle, id: String) -> Result<(), String> {
    let root = ready(&app).await?;
    blocking(move || delete(&root, &id)).await
}

#[tauri::command]
pub async fn table_snapshot_compare(
    app: tauri::AppHandle,
    older: String,
    newer: String,
    options: Option<execution::ExecutionOptions>,
) -> Result<SnapshotDiff, String> {
    let root = ready(&app).await?;
    execution::run(options, true, async {
        let cancel = execution::cancellation_token();
        blocking(move || compare(&root, &older, &newer, &cancel)).await
    })
    .await
}

#[tauri::command]
pub async fn table_snapshot_restore_sql(
    app: tauri::AppHandle,
    older: String,
    newer: String,
) -> Result<RestoreScript, String> {
    let root = ready(&app).await?;
    blocking(move || restore_script(&root, &older, &newer)).await
}

#[tauri::command]
pub async fn table_snapshot_usage(app: tauri::AppHandle) -> Result<SnapshotUsage, String> {
    let root = ready(&app).await?;
    blocking(move || usage(&root)).await
}

#[tauri::command]
pub async fn table_snapshot_clear(
    app: tauri::AppHandle,
    connection_id: Option<String>,
) -> Result<(), String> {
    let root = ready(&app).await?;
    blocking(move || clear(&root, connection_id.as_deref())).await
}

#[cfg(test)]
#[path = "table_snapshots_tests.rs"]
mod tests;
