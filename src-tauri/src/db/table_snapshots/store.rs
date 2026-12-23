use crate::branching::vault;
use serde::{Deserialize, Serialize};
use std::io::BufRead;
use std::path::{Path, PathBuf};

pub(super) const FORMAT: u32 = 1;

pub(super) const MAX_META_BYTES: u64 = 4 * 1024 * 1024;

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
    pub server: String,
    pub has_triggers: bool,
    pub cascades: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotScope {
    pub connection_id: String,
    pub database: Option<String>,
    pub schema: String,
    pub table: String,
}

#[derive(Debug, Default, Serialize)]
pub struct SnapshotUsage {
    pub count: usize,
    pub bytes: u64,
}

pub(super) type Cells = Vec<Option<String>>;

pub(super) fn storage_error(error: impl std::fmt::Display) -> String {
    format!("Schnappschuss konnte nicht gespeichert werden: {error}")
}

pub(super) fn rows_path(root: &Path, id: &str) -> PathBuf {
    root.join(format!("{id}.rows"))
}

pub(super) fn meta_path(root: &Path, id: &str) -> PathBuf {
    root.join(format!("{id}.json"))
}

pub(super) fn remove(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(format!(
            "Schnappschuss konnte nicht gelöscht werden: {error}"
        )),
        _ => Ok(()),
    }
}

pub(super) fn delete(root: &Path, id: &str) -> Result<(), String> {
    let id = vault::valid_id(id)?;
    remove(&meta_path(root, id))?;
    remove(&rows_path(root, id))
}

pub(super) fn files(root: &Path) -> Result<Vec<PathBuf>, String> {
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

pub(super) fn load(root: &Path, id: &str) -> Result<SnapshotMeta, String> {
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

pub(super) fn load_all(root: &Path) -> Result<Vec<SnapshotMeta>, String> {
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

pub(super) fn list(root: &Path, scope: &SnapshotScope) -> Result<Vec<SnapshotMeta>, String> {
    let mut found = load_all(root)?;
    found.retain(|meta| !meta.temporary && scope_of(meta) == *scope);
    found.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(found)
}

pub(super) fn scope_of(meta: &SnapshotMeta) -> SnapshotScope {
    SnapshotScope {
        connection_id: meta.connection_id.clone(),
        database: meta.database.clone(),
        schema: meta.schema.clone(),
        table: meta.table.clone(),
    }
}

pub(super) fn usage(root: &Path) -> Result<SnapshotUsage, String> {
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

fn raw_meta(path: &Path) -> Option<serde_json::Value> {
    let bytes = vault::read_limited(path, MAX_META_BYTES).ok()?;
    serde_json::from_slice(&bytes).ok()
}

pub(super) fn clear(root: &Path, connection_id: Option<&str>) -> Result<(), String> {
    for path in files(root)? {
        let selected = match (
            path.extension().and_then(|extension| extension.to_str()),
            connection_id,
        ) {
            (Some("part"), _) => false,
            (_, None) => !path.is_dir(),
            (Some("json"), Some(id)) => {
                raw_meta(&path).is_some_and(|meta| meta["connectionId"] == id)
            }
            _ => false,
        };
        if selected {
            if path
                .extension()
                .is_some_and(|extension| extension == "json")
            {
                remove(&path.with_extension("rows"))?;
            }
            remove(&path)?;
        }
    }
    Ok(())
}

fn is_temporary(path: &Path) -> bool {
    raw_meta(path).is_some_and(|meta| meta["temporary"] == true)
}

pub(super) fn clean(root: &Path) -> Result<(), String> {
    for path in files(root)? {
        if path.is_dir() {
            continue;
        }
        let stale = match path.extension().and_then(|extension| extension.to_str()) {
            Some("json") => is_temporary(&path),
            Some("rows") => {
                let meta = path.with_extension("json");
                !meta.exists() || is_temporary(&meta)
            }
            _ => true,
        };
        if stale {
            if let Err(error) = remove(&path) {
                log::warn!("{error}");
            }
        }
    }
    Ok(())
}

pub(super) struct Reader {
    pub meta: SnapshotMeta,
    pub keys: Vec<usize>,
    lines: std::io::BufReader<std::fs::File>,
    rows: u64,
    pub current: Option<Cells>,
}

impl Reader {
    pub fn open(root: &Path, id: &str) -> Result<Self, String> {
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

    pub fn advance(&mut self) -> Result<Option<Cells>, String> {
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

pub(super) fn commit(root: &Path, part: &Path, meta: &SnapshotMeta) -> Result<(), String> {
    let saved = std::fs::rename(part, rows_path(root, &meta.id))
        .map_err(|error| error.to_string())
        .and_then(|_| serde_json::to_vec(meta).map_err(|error| error.to_string()))
        .and_then(|json| vault::write_private(&meta_path(root, &meta.id), &json));
    if let Err(error) = saved {
        remove(part)?;
        delete(root, &meta.id)?;
        return Err(storage_error(error));
    }
    Ok(())
}
