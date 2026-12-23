use super::store::{scope_of, Reader, Row, SnapshotColumn, SnapshotMeta};
use crate::db::{literal, quote_ident, quote_literal, DatabaseKind};
use serde::Serialize;
use std::cmp::Ordering;
use std::fmt::Write as _;
use std::path::Path;
use tokio_util::sync::CancellationToken;

pub(super) const MAX_SCRIPT_BYTES: usize = 5 * 1024 * 1024;

pub(super) const DETAIL_ROWS: usize = 1_000;

pub(super) const DETAIL_BYTES: usize = 4 * 1024 * 1024;

pub(super) const CELL_CHARS: usize = 400;

pub(super) const CONTEXT_CHARS: usize = 40;

pub(super) const OUTPUT_SETTINGS: [(&str, &str); 8] = [
    ("DateStyle", "ISO, MDY"),
    ("TimeZone", "UTC"),
    ("IntervalStyle", "postgres"),
    ("bytea_output", "hex"),
    ("extra_float_digits", "1"),
    ("lc_monetary", "C"),
    ("array_nulls", "on"),
    ("xmloption", "content"),
];

pub(super) const CANCELLED: &str = "Vergleich abgebrochen; kein vollständiges Ergebnis.";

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

pub(super) fn target(schema: &str, table: &str, partitioned: bool) -> String {
    format!(
        "{}{}.{}",
        if partitioned { "" } else { "ONLY " },
        quote_ident(schema),
        quote_ident(table)
    )
}

pub(super) fn compare_keys(
    left: &Row,
    left_keys: &[usize],
    right: &Row,
    right_keys: &[usize],
) -> Ordering {
    left_keys
        .iter()
        .zip(right_keys)
        .map(|(&l, &r)| left.get(l).cmp(&right.get(r)))
        .find(|order| order.is_ne())
        .unwrap_or(Ordering::Equal)
}

pub(super) struct Pair {
    older: Reader,
    newer: Reader,
    shared: Vec<(usize, usize)>,
    notes: Vec<String>,
}

pub(super) fn open_pair(root: &Path, older: &str, newer: &str) -> Result<Pair, String> {
    let (older, newer) = (Reader::open(root, older)?, Reader::open(root, newer)?);
    if scope_of(&older.meta) != scope_of(&newer.meta) {
        return Err("Die Schnappschüsse gehören zu verschiedenen Tabellen.".into());
    }
    if older.meta.server != newer.meta.server {
        return Err("Die beiden Stände stammen von verschiedenen Servern. Die Verbindung wurde seit dem Schnappschuss geändert.".into());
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

pub(super) fn walk(
    pair: &mut Pair,
    cancel: &CancellationToken,
    mut visit: impl FnMut(Option<&Row>, Option<&Row>) -> Result<(), String>,
) -> Result<u64, String> {
    let same_layout = pair.shared.len() == pair.older.meta.columns.len()
        && pair.shared.len() == pair.newer.meta.columns.len()
        && pair.shared.iter().all(|(l, r)| l == r);
    let (older_keys, newer_keys) = (pair.older.keys.clone(), pair.newer.keys.clone());
    let Pair { older, newer, .. } = pair;
    let mut identical = 0;
    let mut steps = 0u32;
    loop {
        steps = steps.wrapping_add(1);
        if steps.is_multiple_of(1024) && cancel.is_cancelled() {
            return Err(CANCELLED.into());
        }
        if same_layout && older.same_line(newer)? {
            identical += 1;
            older.advance()?;
            newer.advance()?;
            continue;
        }
        let (left, right) = (older.current()?, newer.current()?);
        let order = match (left, right) {
            (None, None) => return Ok(identical),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (Some(left), Some(right)) => compare_keys(left, &older_keys, right, &newer_keys),
        };
        visit(
            left.filter(|_| order.is_le()),
            right.filter(|_| order.is_ge()),
        )?;
        if order.is_le() {
            older.advance()?;
        }
        if order.is_ge() {
            newer.advance()?;
        }
    }
}

pub(super) fn clip(text: &str, from: usize) -> String {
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

pub(super) fn difference(left: Option<&str>, right: Option<&str>) -> usize {
    match (left, right) {
        (Some(left), Some(right)) => left
            .chars()
            .zip(right.chars())
            .take_while(|(l, r)| l == r)
            .count(),
        _ => 0,
    }
}

pub(super) fn detail(
    pair: &[(usize, usize)],
    left: Option<&Row>,
    right: Option<&Row>,
) -> Option<DiffRow> {
    let shown = |cell: Option<&str>, from| cell.map(|text| clip(text, from));
    let (Some(old), Some(new)) = (left, right) else {
        let (kind, cells) = match (left, right) {
            (Some(old), _) => (
                DiffKind::Removed,
                pair.iter().map(|&(l, _)| shown(old.get(l), 0)).collect(),
            ),
            (_, Some(new)) => (
                DiffKind::Added,
                pair.iter().map(|&(_, r)| shown(new.get(r), 0)).collect(),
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
        if old.get(l) == new.get(r) {
            cells.push(shown(new.get(r), 0));
            continue;
        }
        let from = difference(old.get(l), new.get(r));
        cells.push(shown(new.get(r), from));
        before.push((index, shown(old.get(l), from)));
    }
    Some(DiffRow {
        kind: DiffKind::Changed,
        cells,
        before,
    })
}

pub(super) fn unchanged(shared: &[(usize, usize)], left: &Row, right: &Row) -> bool {
    shared.iter().all(|&(l, r)| left.get(l) == right.get(r))
}

pub(super) fn compare(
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
    let identical = walk(&mut pair, cancel, |left, right| {
        let slot = match (left, right) {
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
        if let Some(row) = detail(&shared, left, right) {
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
    counts.equal += identical;
    let mut notes = pair.notes;
    if counts.added + counts.removed + counts.changed > 0 {
        notes.extend(side_effects(&pair.newer.meta));
    }
    Ok(SnapshotDiff {
        columns,
        counts,
        rows,
        truncated,
        notes,
    })
}

pub(super) fn value(cell: Option<&str>) -> String {
    cell.map_or_else(
        || "NULL".into(),
        |text| literal(DatabaseKind::Postgres, text),
    )
}

fn side_effects(meta: &SnapshotMeta) -> Vec<String> {
    let mut notes = Vec::new();
    if meta.has_triggers {
        notes.push("Die Tabelle hat Trigger. Sie laufen beim Zurückdrehen mit und können Werte zusätzlich ändern.".to_string());
    }
    if meta.cascades {
        notes.push("Andere Tabellen hängen per Fremdschlüssel mit CASCADE oder SET NULL daran. Zurückdrehen kann auch dort Zeilen ändern oder löschen.".to_string());
    }
    notes
}

pub(super) fn guard(column: &SnapshotColumn, cell: Option<&str>) -> String {
    let name = quote_ident(&column.name);
    match cell {
        None => format!("{name} IS NULL"),
        Some(_) if column.data_type.starts_with("reg") => {
            format!(
                "{name} IS NOT DISTINCT FROM {}::{}",
                value(cell),
                column.data_type
            )
        }
        Some("") => format!("{name} IS NOT NULL AND format('%s', {name}) = ''"),
        Some(_) => format!("format('%s', {name}) = {}", value(cell)),
    }
}

pub(super) fn restore_script(
    root: &Path,
    older: &str,
    newer: &str,
) -> Result<RestoreScript, String> {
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
    let checked = |row: &Row| {
        let key: Vec<String> = keys
            .iter()
            .map(|&index| {
                format!(
                    "{}={}",
                    meta.columns[index].name,
                    row.get(index).unwrap_or("NULL")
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
    let matching = |row: &Row| -> Vec<String> {
        keys.iter()
            .map(|&index| {
                format!(
                    "{} = {}",
                    quote_ident(&meta.columns[index].name),
                    value(row.get(index))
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
                let mut conditions = matching(new);
                for &(l, r) in &writable {
                    if old.get(l) == new.get(r) {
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
                        value(old.get(l))
                    ));
                    conditions.push(guard(&meta.columns[r], new.get(r)));
                }
                if !assignments.is_empty() {
                    let _ = writeln!(
                        updates,
                        "  UPDATE {relation}\n     SET {}\n   WHERE {};",
                        assignments.join(",\n         "),
                        conditions.join("\n     AND ")
                    );
                    updates.push_str(&checked(new));
                }
            }
            (Some(old), None) => {
                let values: Vec<String> =
                    writable.iter().map(|&(l, _)| value(old.get(l))).collect();
                let _ = writeln!(inserts, "  {insert}{});", values.join(", "));
            }
            (None, Some(new)) => {
                let mut conditions = matching(new);
                conditions.extend(
                    writable
                        .iter()
                        .filter(|(_, r)| !keys.contains(r))
                        .map(|&(_, r)| guard(&meta.columns[r], new.get(r))),
                );
                let _ = writeln!(
                    deletes,
                    "  DELETE FROM {relation}\n   WHERE {};",
                    conditions.join("\n     AND ")
                );
                deletes.push_str(&checked(new));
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
    notes.extend(side_effects(&meta));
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
    let current: Vec<String> = OUTPUT_SETTINGS
        .iter()
        .map(|(name, _)| format!("current_setting({})", quote_literal(name)))
        .collect();
    let _ = writeln!(
        sql,
        "DO {tag}\n#variable_conflict use_column\nDECLARE\n  l8db_settings text[] := ARRAY[{}];\nBEGIN",
        current.join(", ")
    );
    for (name, setting) in OUTPUT_SETTINGS {
        let _ = writeln!(sql, "  SET LOCAL {name} = {};", quote_literal(setting));
    }
    sql.push_str(&statements);
    for (index, (name, _)) in OUTPUT_SETTINGS.iter().enumerate() {
        let _ = writeln!(
            sql,
            "  PERFORM set_config({}, l8db_settings[{}], true);",
            quote_literal(name),
            index + 1
        );
    }
    let _ = writeln!(sql, "END\n{tag};");
    Ok(RestoreScript { sql, notes })
}
