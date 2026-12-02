use super::types::Message;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const MAX_BYTES: usize = 3_000_000;
pub const MAX_SENT: usize = 5;

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct ImageRef {
    pub id: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Clone)]
pub struct Image {
    pub mime: &'static str,
    pub path: PathBuf,
    pub data: String,
}

impl Image {
    pub fn acp(&self) -> Value {
        json!({"type": "image", "mimeType": self.mime, "data": self.data})
    }

    pub fn anthropic(&self) -> Value {
        json!({"type": "image", "source": {"type": "base64", "media_type": self.mime, "data": self.data}})
    }

    pub fn wire(&self) -> Value {
        json!({"mime": self.mime, "data": self.data})
    }
}

pub fn dir() -> PathBuf {
    crate::mcp::config::config_dir().join("ai-images")
}

fn kind(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some(("image/png", "png"))
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some(("image/jpeg", "jpg"))
    } else {
        None
    }
}

pub fn valid_id(id: &str) -> bool {
    id.split_once('.').is_some_and(|(hash, extension)| {
        hash.len() == 32
            && hash
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
            && matches!(extension, "png" | "jpg")
    })
}

pub fn save(dir: &Path, bytes: &[u8]) -> Result<Value, String> {
    if bytes.len() > MAX_BYTES {
        return Err("Bild ist zu groß (max. 3 MB)".into());
    }
    let (mime, extension) = kind(bytes).ok_or("Nur PNG- und JPEG-Bilder werden unterstützt")?;
    let hash = Sha256::digest(bytes);
    let id = format!(
        "{}.{extension}",
        hash[..16]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    );
    std::fs::create_dir_all(dir).map_err(|_| "Bildordner konnte nicht erstellt werden")?;
    let path = dir.join(&id);
    if let Ok(file) = std::fs::File::options().append(true).open(&path) {
        let _ = file.set_modified(std::time::SystemTime::now());
    } else {
        let temporary = dir.join(format!(".{id}.{}.tmp", super::new_id()));
        std::fs::write(&temporary, bytes)
            .and_then(|_| std::fs::rename(&temporary, &path))
            .map_err(|_| {
                let _ = std::fs::remove_file(&temporary);
                "Bild konnte nicht gespeichert werden"
            })?;
    }
    Ok(json!({"id": id, "mime": mime, "size": bytes.len()}))
}

fn read(dir: &Path, id: &str) -> Result<Vec<u8>, String> {
    if !valid_id(id) {
        return Err("Ungültige Bild-ID".into());
    }
    let bytes = std::fs::read(dir.join(id)).map_err(|_| "Bild nicht gefunden")?;
    let extension = id.rsplit('.').next().unwrap_or("");
    if bytes.len() > MAX_BYTES || kind(&bytes).map(|(_, ext)| ext) != Some(extension) {
        return Err("Bild ist beschädigt".into());
    }
    Ok(bytes)
}

pub fn attach(dir: &Path, messages: &mut [Message]) -> Result<(), String> {
    let last = messages.len().saturating_sub(1);
    let mut count = 0;
    for (index, message) in messages.iter_mut().enumerate().rev() {
        message.loaded.clear();
        if message.role != "user" {
            continue;
        }
        for image in &message.images {
            if count >= MAX_SENT {
                if index == last {
                    return Err(format!("Höchstens {MAX_SENT} Bilder pro Nachricht"));
                }
                break;
            }
            let bytes = match read(dir, &image.id) {
                Ok(bytes) => bytes,
                Err(error) if index == last => {
                    let name = if image.name.trim().is_empty() {
                        "Bild"
                    } else {
                        image.name.as_str()
                    };
                    return Err(format!("{name}: {error}"));
                }
                Err(_) => continue,
            };
            count += 1;
            message.loaded.push(Image {
                mime: kind(&bytes).map(|(mime, _)| mime).unwrap_or("image/png"),
                path: dir.join(&image.id),
                data: base64::engine::general_purpose::STANDARD.encode(&bytes),
            });
        }
    }
    Ok(())
}

pub fn prune(dir: &Path, keep: &HashSet<String>, min_age: Duration) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    entries
        .flatten()
        .filter(|entry| {
            let name = entry.file_name().to_string_lossy().to_string();
            let ours = valid_id(&name) || (name.starts_with('.') && name.ends_with(".tmp"));
            ours && !keep.contains(&name)
                && entry
                    .metadata()
                    .and_then(|metadata| metadata.modified())
                    .ok()
                    .and_then(|modified| modified.elapsed().ok())
                    .is_some_and(|age| age >= min_age)
        })
        .filter(|entry| std::fs::remove_file(entry.path()).is_ok())
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nfixture";

    fn message(role: &str, ids: &[&str]) -> Message {
        Message {
            role: role.into(),
            text: "fixture".into(),
            images: ids
                .iter()
                .map(|id| ImageRef {
                    id: (*id).into(),
                    name: format!("{id}.png"),
                })
                .collect(),
            ..Default::default()
        }
    }

    #[test]
    fn save_validates_type_size_and_deduplicates_by_content() {
        let dir = tempfile::tempdir().unwrap();
        let first = save(dir.path(), PNG).unwrap();
        let second = save(dir.path(), PNG).unwrap();
        assert_eq!(first["id"], second["id"]);
        assert_eq!(first["mime"], "image/png");
        assert!(valid_id(first["id"].as_str().unwrap()));
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
        assert!(save(dir.path(), b"GIF89a").is_err());
        assert!(save(dir.path(), &[0xff, 0xd8, 0xff, 0]).is_ok());
        let mut large = PNG.to_vec();
        large.resize(MAX_BYTES + 1, 0);
        assert!(save(dir.path(), &large).is_err());
    }

    #[test]
    fn read_rejects_traversal_and_mismatched_content() {
        let dir = tempfile::tempdir().unwrap();
        let id = save(dir.path(), PNG).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        assert_eq!(read(dir.path(), &id).unwrap(), PNG);
        for id in ["../secret.png", "a.png", &id.replace(".png", ".txt"), ""] {
            assert!(read(dir.path(), id).is_err(), "{id}");
        }
        let fake = format!("{}.jpg", "0".repeat(32));
        std::fs::write(dir.path().join(&fake), PNG).unwrap();
        assert!(read(dir.path(), &fake).is_err());
    }

    #[test]
    fn attach_keeps_newest_images_and_fails_only_for_the_current_message() {
        let dir = tempfile::tempdir().unwrap();
        let ids: Vec<String> = (0..7u8)
            .map(|index| {
                let mut bytes = PNG.to_vec();
                bytes.push(index);
                save(dir.path(), &bytes).unwrap()["id"]
                    .as_str()
                    .unwrap()
                    .to_string()
            })
            .collect();
        let missing = format!("{}.png", "f".repeat(32));
        let mut messages = vec![
            message("user", &[&ids[0], &ids[1], &missing]),
            message("assistant", &[&ids[2]]),
            message("user", &[&ids[3], &ids[4]]),
            message("user", &[&ids[5], &ids[6]]),
        ];
        attach(dir.path(), &mut messages).unwrap();
        assert_eq!(messages[3].loaded.len(), 2);
        assert_eq!(messages[2].loaded.len(), 2);
        assert_eq!(messages[1].loaded.len(), 0);
        assert_eq!(messages[0].loaded.len(), 1);
        assert_eq!(messages[3].loaded[0].mime, "image/png");
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(&messages[3].loaded[0].data)
                .unwrap()[..PNG.len()],
            *PNG
        );
        let mut current = vec![message("user", &[&missing])];
        assert!(attach(dir.path(), &mut current).is_err());
        let mut crowded = vec![message(
            "user",
            &ids.iter().map(String::as_str).collect::<Vec<_>>(),
        )];
        assert!(attach(dir.path(), &mut crowded).is_err());
    }

    #[test]
    fn prune_removes_only_old_unreferenced_images() {
        let dir = tempfile::tempdir().unwrap();
        let kept = save(dir.path(), PNG).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        let dropped = save(dir.path(), &[0xff, 0xd8, 0xff, 1]).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        std::fs::write(dir.path().join("notes.txt"), "keep").unwrap();
        let keep = HashSet::from([kept.clone()]);
        assert_eq!(prune(dir.path(), &keep, Duration::from_secs(3600)), 0);
        assert_eq!(prune(dir.path(), &keep, Duration::ZERO), 1);
        assert!(dir.path().join(&kept).is_file());
        assert!(!dir.path().join(&dropped).exists());
        assert!(dir.path().join("notes.txt").is_file());
    }
}
