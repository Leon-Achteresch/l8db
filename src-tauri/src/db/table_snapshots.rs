mod diff;
mod store;

use super::{execution, map_pg_err, quote_ident, quote_literal, DatabaseKind};
use crate::branching::vault;
use diff::{compare, restore_script, target, RestoreScript, SnapshotDiff, OUTPUT_SETTINGS};
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use store::{
    clean, clear, commit, delete, list, remove, storage_error, usage, SnapshotColumn, SnapshotMeta,
    SnapshotScope, SnapshotUsage, FORMAT,
};
use tokio::io::AsyncWriteExt;
use tokio_postgres::{SimpleQueryMessage, SimpleQueryRow};

const MAX_ROWS: u64 = 1_000_000;

const MAX_BYTES: u64 = 256 * 1024 * 1024;

const WRITE_BUFFER: usize = 256 * 1024;

const MAX_TOTAL_BYTES: u64 = 2 * 1024 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRequest {
    pub scope: SnapshotScope,
    pub name: String,
    pub temporary: bool,
    pub server: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotList {
    pub snapshots: Vec<SnapshotMeta>,
    pub max_rows: u64,
    pub max_bytes: u64,
}

struct Limits {
    rows: u64,
    bytes: u64,
}

struct Layout {
    columns: Vec<SnapshotColumn>,
    keys: Vec<usize>,
    partitioned: bool,
    server: Option<String>,
    has_triggers: bool,
    cascades: bool,
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|error| format!("App-Datenordner nicht verfügbar: {error}"))?
        .join("table-snapshots"))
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
            "SELECT version(), current_setting('server_version_num')::int, has_function_privilege('pg_control_system()', 'execute')",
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
    let identity = if server.get(2) {
        let row = client
            .query_one(
                "SELECT system_identifier::text FROM pg_control_system()",
                &[],
            )
            .await
            .map_err(map_pg_err)?;
        Some(row.get(0))
    } else {
        None
    };
    let rows = client
        .query(
            "SELECT a.attname::text, format_type(a.atttypid, a.atttypmod), a.attgenerated <> '', a.attidentity = 'a', c.relkind = 'p', k.position, row_security_active(c.oid),
                    c.relkind = 'r' AND EXISTS (SELECT 1 FROM pg_inherits h WHERE h.inhparent = c.oid),
                    EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND NOT t.tgisinternal AND t.tgenabled <> 'D'),
                    EXISTS (SELECT 1 FROM pg_constraint f WHERE f.confrelid = c.oid AND f.contype = 'f' AND (f.confdeltype IN ('c', 'n', 'd') OR f.confupdtype IN ('c', 'n', 'd')))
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
    if rows.first().is_some_and(|row| row.get(6)) {
        return Err("Für diese Tabelle blendet Row-Level Security Zeilen aus. Der Schnappschuss wäre unvollständig und wurde nicht angelegt.".into());
    }
    if rows.first().is_some_and(|row| row.get(7)) {
        return Err("Von dieser Tabelle erben andere Tabellen. Solche Tabellen werden nicht unterstützt, weil Zeilen fehlen würden.".into());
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
        has_triggers: rows.first().is_some_and(|row| row.get(8)),
        cascades: rows.first().is_some_and(|row| row.get(9)),
        server: identity,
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

fn cell(row: &SimpleQueryRow, index: usize) -> Result<Option<&str>, String> {
    row.try_get(index).map_err(map_pg_err)
}

fn follows(last: &SimpleQueryRow, row: &SimpleQueryRow, keys: &[usize]) -> Result<bool, String> {
    for &key in keys {
        let order = cell(last, key)?.cmp(&cell(row, key)?);
        if order.is_ne() {
            return Ok(order.is_lt());
        }
    }
    Ok(false)
}

fn append_row<'a>(
    buffer: &mut Vec<u8>,
    columns: usize,
    cell: impl Fn(usize) -> Result<Option<&'a str>, String>,
) -> Result<(), String> {
    for index in 0..columns {
        buffer.push(if index == 0 { b'[' } else { b',' });
        serde_json::to_writer(&mut *buffer, &cell(index)?).map_err(|error| error.to_string())?;
    }
    buffer.extend_from_slice(b"]\n");
    Ok(())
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
    let _ = write!(
        settings,
        " LOCK TABLE {} IN ACCESS SHARE MODE;",
        target(&request.scope.schema, &request.scope.table, true)
    );
    client.batch_execute(&settings).await.map_err(map_pg_err)?;
    let layout = layout(client, &request.scope).await?;
    let mut options = tokio::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.open(path).await.map_err(storage_error)?;
    let messages = client
        .simple_query_raw(&select_sql(&request.scope, &layout, limits.rows))
        .await
        .map_err(map_pg_err)?;
    futures_util::pin_mut!(messages);
    let (mut rows, mut bytes) = (0u64, 0u64);
    let mut previous: Option<SimpleQueryRow> = None;
    let mut buffer = Vec::with_capacity(WRITE_BUFFER);
    while let Some(message) = messages.try_next().await.map_err(map_pg_err)? {
        let SimpleQueryMessage::Row(row) = message else {
            continue;
        };
        if let Some(last) = &previous {
            if !follows(last, &row, &layout.keys)? {
                return Err("Der Primärschlüssel lässt sich nicht eindeutig sortieren. Es wurde kein Schnappschuss angelegt.".into());
            }
        }
        let start = buffer.len();
        append_row(&mut buffer, layout.columns.len(), |index| cell(&row, index))?;
        previous = Some(row);
        rows += 1;
        bytes += (buffer.len() - start) as u64;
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
        if buffer.len() >= WRITE_BUFFER {
            file.write_all(&buffer).await.map_err(storage_error)?;
            buffer.clear();
        }
        if rows.is_multiple_of(1000) {
            execution::progress(rows);
        }
    }
    file.write_all(&buffer).await.map_err(storage_error)?;
    file.flush().await.map_err(storage_error)?;
    file.sync_all().await.map_err(storage_error)?;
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
            server: format!("{}|{}", request.server, layout.server.unwrap_or_default()),
            has_triggers: layout.has_triggers,
            cascades: layout.cascades,
            id,
        };
        commit(&folder, &part, &meta)?;
        Ok(meta)
    })
    .await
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
    let job_id = options.as_ref().and_then(|options| options.job_id.clone());
    let limits = Limits {
        rows: MAX_ROWS,
        bytes: MAX_BYTES,
    };
    let emitter = app.clone();
    execution::with_progress(
        move |rows| {
            let _ = emitter.emit(
                "table-snapshot-progress",
                serde_json::json!({ "jobId": job_id, "rows": rows }),
            );
        },
        execution::run(options, true, async {
            let root = ready(&app).await?;
            capture(&root, &connection_string, request, limits).await
        }),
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
mod tests;
