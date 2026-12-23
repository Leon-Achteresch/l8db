use crate::branching::vault;
use serde::de::{DeserializeSeed, SeqAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize};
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
    #[derive(Deserialize)]
    struct Flags {
        temporary: bool,
    }
    vault::read_limited(path, MAX_META_BYTES)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Flags>(&bytes).ok())
        .is_some_and(|flags| flags.temporary)
}

pub(super) fn clean(root: &Path) -> Result<(), String> {
    for path in files(root)? {
        if path.is_dir() {
            continue;
        }
        let removed = match path.extension().and_then(|extension| extension.to_str()) {
            Some("json") if !is_temporary(&path) => continue,
            Some("json") => remove(&path).and_then(|_| remove(&path.with_extension("rows"))),
            Some("rows") if path.with_extension("json").exists() => continue,
            _ => remove(&path),
        };
        if let Err(error) = removed {
            log::warn!("{error}");
        }
    }
    Ok(())
}

#[derive(Default)]
pub(super) struct Row {
    text: String,
    cells: Vec<Option<(usize, usize)>>,
}

impl Row {
    pub fn get(&self, index: usize) -> Option<&str> {
        self.cells[index].map(|(start, end)| &self.text[start..end])
    }

    fn push(&mut self, cell: Option<&str>) {
        self.cells.push(cell.map(|cell| {
            let start = self.text.len();
            self.text.push_str(cell);
            (start, self.text.len())
        }));
    }
}

struct EachCell<'a, F>(&'a mut F);

impl<'de, F: FnMut(Option<&str>)> DeserializeSeed<'de> for EachCell<'_, F> {
    type Value = ();

    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
        deserializer.deserialize_option(self)
    }
}

impl<'de, F: FnMut(Option<&str>)> Visitor<'de> for EachCell<'_, F> {
    type Value = ();

    fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
        formatter.write_str("Text oder null")
    }

    fn visit_none<E>(self) -> Result<(), E> {
        (self.0)(None);
        Ok(())
    }

    fn visit_some<D: Deserializer<'de>>(self, deserializer: D) -> Result<(), D::Error> {
        deserializer.deserialize_str(self)
    }

    fn visit_str<E>(self, text: &str) -> Result<(), E> {
        (self.0)(Some(text));
        Ok(())
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut cells: A) -> Result<(), A::Error> {
        while cells.next_element_seed(EachCell(self.0))?.is_some() {}
        Ok(())
    }
}

fn each_cell(line: &[u8], mut visit: impl FnMut(Option<&str>)) -> serde_json::Result<()> {
    let mut deserializer = serde_json::Deserializer::from_slice(line);
    deserializer.deserialize_seq(EachCell(&mut visit))?;
    deserializer.end()
}

fn damaged() -> String {
    "Der Schnappschuss ist beschädigt.".into()
}

pub(super) struct Reader {
    pub meta: SnapshotMeta,
    pub keys: Vec<usize>,
    lines: std::io::BufReader<std::fs::File>,
    rows: u64,
    line: Vec<u8>,
    row: Row,
    parsed: bool,
}

impl Reader {
    pub fn open(root: &Path, id: &str) -> Result<Self, String> {
        let meta = load(root, id)?;
        let keys = meta
            .key_columns
            .iter()
            .map(|key| meta.columns.iter().position(|column| column.name == *key))
            .collect::<Option<Vec<_>>>()
            .ok_or_else(damaged)?;
        let file = std::fs::File::open(rows_path(root, id)).map_err(|error| error.to_string())?;
        let mut reader = Self {
            meta,
            keys,
            lines: std::io::BufReader::with_capacity(256 * 1024, file),
            rows: 0,
            line: Vec::new(),
            row: Row::default(),
            parsed: false,
        };
        reader.advance()?;
        reader.current()?;
        Ok(reader)
    }

    pub fn advance(&mut self) -> Result<(), String> {
        self.line.clear();
        self.parsed = false;
        self.lines
            .read_until(b'\n', &mut self.line)
            .map_err(|error| error.to_string())?;
        if !self.line.is_empty() {
            self.rows += 1;
        } else if self.rows != self.meta.rows {
            return Err(damaged());
        }
        Ok(())
    }

    pub fn current(&mut self) -> Result<Option<&Row>, String> {
        if self.line.is_empty() {
            return Ok(None);
        }
        if !self.parsed {
            let row = &mut self.row;
            row.text.clear();
            row.cells.clear();
            each_cell(&self.line, |cell| row.push(cell)).map_err(|_| damaged())?;
            if row.cells.len() != self.meta.columns.len() {
                return Err(damaged());
            }
            self.parsed = true;
        }
        Ok(Some(&self.row))
    }

    pub fn same_line(&self, other: &Self) -> Result<bool, String> {
        if self.line.is_empty() || self.line != other.line {
            return Ok(false);
        }
        if !self.parsed {
            let mut cells = 0;
            each_cell(&self.line, |_| cells += 1).map_err(|_| damaged())?;
            if cells != self.meta.columns.len() {
                return Err(damaged());
            }
        }
        Ok(true)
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
