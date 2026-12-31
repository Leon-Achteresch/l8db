use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::config::{self, McpConfig, McpConnection};
use super::dashboard::{find_dashboard, remove};

const DEFAULT_WAIT_SECS: u64 = 300;
const MAX_WAIT_SECS: u64 = 900;
const POLL: Duration = Duration::from_millis(400);
const MAX_QUESTION: usize = 200;
const MAX_LABEL: usize = 60;
const MAX_DESCRIPTION: usize = 300;

fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

fn answer_path(id: &str) -> PathBuf {
    config::config_path().with_file_name(format!("mcp-choice-{id}.json"))
}

fn now() -> Duration {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
}

#[tauri::command]
pub fn mcp_answer_choice(id: String, choice: Option<usize>) -> Result<(), String> {
    if !valid_id(&id) || choice.is_some_and(|index| index > 1) {
        return Err("Ungültige Auswahl.".into());
    }
    let path = answer_path(&id);
    let partial = path.with_extension("part");
    fs::write(&partial, json!({ "choice": choice }).to_string()).map_err(|e| e.to_string())?;
    fs::rename(&partial, &path).map_err(|e| e.to_string())
}

fn text(value: &Value, key: &str, max: usize) -> Result<Option<String>, String> {
    match value.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(text)) if text.trim().chars().count() <= max => {
            Ok(Some(text.trim().to_string()).filter(|text| !text.is_empty()))
        }
        Some(_) => Err(format!("{key}: Text mit höchstens {max} Zeichen.")),
    }
}

struct Variant {
    dashboard: Value,
    id: String,
    name: String,
    connection: McpConnection,
    label: String,
    description: Option<String>,
}

pub(super) async fn choose(
    config: &McpConfig,
    args: &Value,
) -> Result<(McpConnection, String, String), String> {
    let list = args
        .get("variants")
        .and_then(Value::as_array)
        .filter(|list| list.len() == 2)
        .ok_or("variants: genau zwei Einträge {dashboard, label, description}, je ein fertiges Dashboard.")?;
    let mut variants = Vec::new();
    for entry in list {
        let target = entry
            .as_str()
            .or_else(|| entry["dashboard"].as_str())
            .ok_or("variants: jeder Eintrag braucht dashboard (Name oder Id).")?;
        let (dashboard, connection) = find_dashboard(config, target, "").await?;
        let name = dashboard["name"].as_str().unwrap_or_default().to_string();
        variants.push(Variant {
            id: dashboard["id"].as_str().unwrap_or_default().to_string(),
            label: text(entry, "label", MAX_LABEL)?.unwrap_or_else(|| name.clone()),
            description: text(entry, "description", MAX_DESCRIPTION)?,
            connection,
            name,
            dashboard,
        });
    }
    if variants[0].id == variants[1].id {
        return Err("variants: zwei verschiedene Dashboards angeben.".into());
    }
    if variants[0].connection.id != variants[1].connection.id {
        return Err("variants: beide Dashboards müssen zur selben Verbindung gehören.".into());
    }
    let question = text(args, "question", MAX_QUESTION)?
        .unwrap_or_else(|| "Welche Ansicht passt besser?".into());
    let wait = args
        .get("wait")
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_WAIT_SECS)
        .clamp(1, MAX_WAIT_SECS);
    let discard = args.get("discard").and_then(Value::as_bool).unwrap_or(true);
    let stamp = now();
    let id = format!("{:x}-{:x}", stamp.as_nanos(), std::process::id());
    let path = answer_path(&id);
    super::open::push(json!({
        "kind": "choose",
        "id": id,
        "connectionId": variants[0].connection.id,
        "question": question,
        "variants": variants.iter().map(|variant| json!({
            "id": variant.id,
            "name": variant.name,
            "label": variant.label,
            "description": variant.description,
        })).collect::<Vec<_>>(),
        "at": stamp.as_millis(),
    }))?;
    let connection = variants[0].connection.clone();
    let subject = format!("{} / {}", variants[0].name, variants[1].name);
    let deadline = Instant::now() + Duration::from_secs(wait);
    let answer = loop {
        if let Ok(raw) = tokio::fs::read_to_string(&path).await {
            if let Err(error) = tokio::fs::remove_file(&path).await {
                log::warn!("Auswahl-Antwort {} nicht gelöscht: {error}", path.display());
            }
            break serde_json::from_str::<Value>(&raw).ok();
        }
        if Instant::now() >= deadline {
            let _ = super::open::push(json!({ "kind": "choose_closed", "id": id }));
            return Ok((
                connection,
                subject,
                format!(
                    "Keine Auswahl nach {wait} s (l8db geschlossen oder der Nutzer hat nicht entschieden). Beide Varianten bleiben erhalten; frage im Chat nach oder rufe choose erneut auf."
                ),
            ));
        }
        tokio::time::sleep(POLL).await;
    };
    let Some(index) = answer
        .as_ref()
        .and_then(|answer| answer["choice"].as_u64())
        .map(|index| index as usize)
        .filter(|index| *index < 2)
    else {
        return Ok((
            connection,
            subject,
            "Der Nutzer hat keine der beiden Ansichten genommen. Beide Varianten bleiben erhalten."
                .into(),
        ));
    };
    let chosen = &variants[index];
    let other = &variants[1 - index];
    let removed =
        discard && other.dashboard["own"] != true && remove(&other.dashboard).await.is_ok();
    let text = format!(
        "Der Nutzer hat '{}' gewählt (Dashboard '{}', id {}).{}",
        chosen.label,
        chosen.name,
        chosen.id,
        if removed {
            format!(" Die andere Variante '{}' wurde gelöscht.", other.name)
        } else {
            String::new()
        }
    );
    Ok((connection, subject, text))
}
