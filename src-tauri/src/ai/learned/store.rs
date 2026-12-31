use super::{Routine, Status};
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;

const MAX_ROUTINES: usize = 500;

static LOCK: Mutex<()> = Mutex::new(());

type All = BTreeMap<String, Vec<Routine>>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    id: String,
    title: String,
    sql: String,
    status: Status,
    uses: u64,
    learned_at: u64,
}

pub(super) fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|time| time.as_millis() as u64)
        .unwrap_or_default()
}

fn path() -> PathBuf {
    #[cfg(test)]
    return std::env::temp_dir().join(format!("l8db-learned-{}.json", std::process::id()));
    #[cfg(not(test))]
    crate::mcp::config::config_dir().join("ai-learned.json")
}

fn read() -> Result<All, String> {
    match std::fs::read(path()) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|error| format!("Gelernte Fragen sind beschädigt: {error}")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(All::new()),
        Err(error) => Err(format!("Gelernte Fragen lesen: {error}")),
    }
}

fn write(all: &All) -> Result<(), String> {
    let path = path();
    let parent = path.parent().ok_or("Ungültiger Config-Pfad")?;
    std::fs::create_dir_all(parent).map_err(|error| format!("Config-Ordner: {error}"))?;
    let mut file = tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
    let json = serde_json::to_vec(all).map_err(|error| error.to_string())?;
    std::io::Write::write_all(&mut file, &json)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|error| format!("Gelernte Fragen speichern: {error}"))?;
    crate::mcp::config::restrict(file.path());
    file.persist(&path)
        .map_err(|error| format!("Gelernte Fragen speichern: {}", error.error))?;
    Ok(())
}

fn change<T>(
    connection_id: &str,
    apply: impl FnOnce(&mut Vec<Routine>) -> Result<T, String>,
) -> Result<T, String> {
    super::super::validate_id(connection_id)?;
    let _guard = LOCK.lock().map_err(|_| "Gelernte Fragen nicht verfügbar")?;
    let mut all = read()?;
    let routines = all.entry(connection_id.to_string()).or_default();
    let result = apply(routines)?;
    if routines.is_empty() {
        all.remove(connection_id);
    }
    write(&all)?;
    Ok(result)
}

pub(super) fn load(connection_id: &str) -> Vec<Routine> {
    let _guard = LOCK.lock();
    read()
        .ok()
        .and_then(|mut all| all.remove(connection_id))
        .unwrap_or_default()
}

pub(super) fn add(
    connection_id: &str,
    routine: Routine,
    fresh: bool,
) -> Result<(String, Status), String> {
    change(connection_id, |routines| {
        if let Some(known) = routines.iter_mut().find(|known| {
            known.pattern == routine.pattern
                && known.slots == routine.slots
                && known.scope == routine.scope
        }) {
            let same = known.steps == routine.steps && known.database == routine.database;
            match (known.status, same) {
                (Status::Blocked, true) => return Err("Dieser Ablauf ist gesperrt".into()),
                (Status::Candidate, true) if fresh => known.status = Status::Active,
                (_, true) => {}
                (_, false) => *known = routine,
            }
            return Ok((known.id.clone(), known.status));
        }
        if routines.len() >= MAX_ROUTINES {
            let oldest = routines
                .iter()
                .enumerate()
                .min_by_key(|(_, known)| {
                    (
                        known.status == Status::Active,
                        known.status == Status::Blocked,
                        known.learned_at,
                    )
                })
                .map(|(index, _)| index);
            if let Some(index) = oldest {
                routines.remove(index);
            }
        }
        let added = (routine.id.clone(), routine.status);
        routines.push(routine);
        Ok(added)
    })
}

fn edit(connection_id: &str, id: &str, apply: impl FnOnce(&mut Routine)) -> Result<(), String> {
    change(connection_id, |routines| {
        let routine = routines
            .iter_mut()
            .find(|routine| routine.id == id)
            .ok_or("Gelernte Frage gibt es nicht mehr")?;
        apply(routine);
        Ok(())
    })
}

pub(super) fn set(connection_id: &str, id: &str, status: Status) -> Result<(), String> {
    edit(connection_id, id, |routine| routine.status = status)
}

pub(super) fn used(connection_id: &str, id: &str) -> Result<(), String> {
    edit(connection_id, id, |routine| routine.uses += 1)
}

#[tauri::command]
pub fn ai_learned_list(connection_id: String) -> Result<Vec<Entry>, String> {
    super::super::validate_id(&connection_id)?;
    Ok(load(&connection_id)
        .into_iter()
        .map(|routine| Entry {
            sql: routine.outline(),
            id: routine.id,
            title: routine.title,
            status: routine.status,
            uses: routine.uses,
            learned_at: routine.learned_at,
        })
        .collect())
}

#[tauri::command]
pub fn ai_learned_set(connection_id: String, id: String, status: Status) -> Result<(), String> {
    set(&connection_id, &id, status)
}

#[tauri::command]
pub fn ai_learned_delete(connection_id: String, id: String) -> Result<(), String> {
    change(&connection_id, |routines| {
        routines.retain(|routine| routine.id != id);
        Ok(())
    })
}
