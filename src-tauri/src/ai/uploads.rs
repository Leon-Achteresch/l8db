use super::documents;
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
pub const MAX_DOCUMENTS: usize = 5;
const MAX_DOCUMENT_TEXT: usize = 300_000;

pub fn document_budget(profile: &super::types::Profile) -> usize {
    if super::is_cli(&profile.provider) {
        MAX_DOCUMENT_TEXT
    } else {
        super::harness::Budget::for_profile(profile, 0).soft / 2
    }
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub struct FileRef {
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
    crate::mcp::config::config_dir().join("ai-uploads")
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
            && matches!(extension, "png" | "jpg" | "txt")
    })
}

fn store(dir: &Path, bytes: &[u8], extension: &str) -> Result<String, String> {
    let hash = Sha256::digest(bytes);
    let id = format!(
        "{}.{extension}",
        hash[..16]
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<String>()
    );
    std::fs::create_dir_all(dir).map_err(|_| "Ablageordner konnte nicht erstellt werden")?;
    let path = dir.join(&id);
    if let Ok(file) = std::fs::File::options().append(true).open(&path) {
        let _ = file.set_modified(std::time::SystemTime::now());
    } else {
        let temporary = dir.join(format!(".{id}.{}.tmp", super::new_id()));
        std::fs::write(&temporary, bytes)
            .and_then(|_| std::fs::rename(&temporary, &path))
            .map_err(|_| {
                if let Err(error) = std::fs::remove_file(&temporary) {
                    log::warn!("Temporärer Anhang konnte nicht entfernt werden: {error}");
                }
                "Anhang konnte nicht gespeichert werden"
            })?;
    }
    Ok(id)
}

pub fn save(dir: &Path, bytes: &[u8]) -> Result<Value, String> {
    if bytes.len() > MAX_BYTES {
        return Err("Bild ist zu groß (max. 3 MB)".into());
    }
    let (mime, extension) = kind(bytes).ok_or("Nur PNG- und JPEG-Bilder werden unterstützt")?;
    let id = store(dir, bytes, extension)?;
    Ok(json!({"id": id, "mime": mime, "size": bytes.len()}))
}

pub fn save_document(dir: &Path, document: documents::Extracted) -> Result<Value, String> {
    let id = store(dir, document.text.as_bytes(), "txt")?;
    Ok(json!({
        "id": id,
        "format": document.format,
        "chars": document.text.chars().count(),
        "pages": document.pages,
        "truncated": document.truncated,
    }))
}

fn read(dir: &Path, id: &str, text: bool) -> Result<Vec<u8>, String> {
    if !valid_id(id) || id.ends_with(".txt") != text {
        return Err("Ungültige Anhang-ID".into());
    }
    let bytes = std::fs::read(dir.join(id)).map_err(|_| "Anhang nicht gefunden")?;
    let valid = match id.rsplit('.').next().unwrap_or("") {
        "txt" => bytes.len() <= documents::MAX_TEXT_BYTES && std::str::from_utf8(&bytes).is_ok(),
        extension => {
            bytes.len() <= MAX_BYTES && kind(&bytes).map(|(_, ext)| ext) == Some(extension)
        }
    };
    if !valid {
        return Err("Anhang ist beschädigt".into());
    }
    Ok(bytes)
}

fn label(file: &FileRef, fallback: &'static str) -> String {
    let name = file.name.trim();
    if name.is_empty() {
        fallback.into()
    } else {
        name.replace(['"', '<', '>'], "'")
    }
}

pub fn attach(dir: &Path, messages: &mut [Message], mut budget: usize) -> Result<(), String> {
    let last = messages.len().saturating_sub(1);
    let mut count = 0;
    for (index, message) in messages.iter_mut().enumerate().rev() {
        message.loaded.clear();
        if message.role != "user" {
            continue;
        }
        if index == last && message.documents.len() > MAX_DOCUMENTS {
            return Err(format!("Höchstens {MAX_DOCUMENTS} Dokumente pro Nachricht"));
        }
        let mut blocks = Vec::new();
        for document in message.documents.iter().take(MAX_DOCUMENTS) {
            let name = label(document, "Dokument");
            if budget == 0 {
                blocks.push(format!(
                    "<document name=\"{name}\">[not included: context budget reached]</document>"
                ));
                continue;
            }
            let bytes = match read(dir, &document.id, true) {
                Ok(bytes) => bytes,
                Err(error) if index == last => return Err(format!("{name}: {error}")),
                Err(_) => continue,
            };
            let text = String::from_utf8(bytes).unwrap_or_default();
            let mut end = text.len().min(budget);
            while !text.is_char_boundary(end) {
                end -= 1;
            }
            if end == 0 {
                budget = 0;
                blocks.push(format!(
                    "<document name=\"{name}\">[not included: context budget reached]</document>"
                ));
                continue;
            }
            budget -= end;
            let cut = if end < text.len() {
                "\n[truncated]"
            } else {
                ""
            };
            blocks.push(format!(
                "<document name=\"{name}\">\n{}{cut}\n</document>",
                &text[..end]
            ));
        }
        if !blocks.is_empty() {
            message.text = format!("{}\n\n{}", message.text, blocks.join("\n\n"));
        }
        for image in &message.images {
            if count >= MAX_SENT {
                if index == last {
                    return Err(format!("Höchstens {MAX_SENT} Bilder pro Nachricht"));
                }
                break;
            }
            let bytes = match read(dir, &image.id, false) {
                Ok(bytes) => bytes,
                Err(error) if index == last => {
                    return Err(format!("{}: {error}", label(image, "Bild")))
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
                .map(|id| FileRef {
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
        assert_eq!(read(dir.path(), &id, false).unwrap(), PNG);
        assert!(read(dir.path(), &id, true).is_err());
        for id in ["../secret.png", "a.png", &id.replace(".png", ".txt"), ""] {
            assert!(read(dir.path(), id, false).is_err(), "{id}");
        }
        let fake = format!("{}.jpg", "0".repeat(32));
        std::fs::write(dir.path().join(&fake), PNG).unwrap();
        assert!(read(dir.path(), &fake, false).is_err());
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
        attach(dir.path(), &mut messages, MAX_DOCUMENT_TEXT).unwrap();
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
        assert!(attach(dir.path(), &mut current, MAX_DOCUMENT_TEXT).is_err());
        let mut crowded = vec![message(
            "user",
            &ids.iter().map(String::as_str).collect::<Vec<_>>(),
        )];
        assert!(attach(dir.path(), &mut crowded, MAX_DOCUMENT_TEXT).is_err());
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

    fn document(dir: &Path, name: &str, text: &str) -> FileRef {
        FileRef {
            id: save_document(dir, documents::extract(name, text.as_bytes()).unwrap()).unwrap()
                ["id"]
                .as_str()
                .unwrap()
                .to_string(),
            name: name.into(),
        }
    }

    #[test]
    fn documents_are_prepended_within_a_shared_budget() {
        let dir = tempfile::tempdir().unwrap();
        let saved = save_document(
            dir.path(),
            documents::extract("notiz.md", "# Titel".as_bytes()).unwrap(),
        )
        .unwrap();
        assert_eq!(saved["format"], "md");
        assert_eq!(saved["chars"], 7);
        assert_eq!(saved["truncated"], false);
        assert!(saved["id"].as_str().unwrap().ends_with(".txt"));
        let large = "x".repeat(documents::MAX_TEXT_BYTES);
        let old = document(dir.path(), "alt.txt", "alter Inhalt");
        let first = document(dir.path(), "a\"<b>.txt", &large);
        let second = document(dir.path(), "b.sql", &format!("y{large}"));
        let missing = FileRef {
            id: format!("{}.txt", "e".repeat(32)),
            name: "weg.txt".into(),
        };
        let mut messages = vec![
            Message {
                role: "user".into(),
                text: "Frage alt".into(),
                documents: vec![old, missing.clone()],
                ..Default::default()
            },
            Message {
                role: "assistant".into(),
                text: "Antwort".into(),
                ..Default::default()
            },
            Message {
                role: "user".into(),
                text: "Frage neu".into(),
                documents: vec![first, second],
                ..Default::default()
            },
        ];
        attach(dir.path(), &mut messages, MAX_DOCUMENT_TEXT).unwrap();
        let current = &messages[2].text;
        assert!(current.starts_with("Frage neu\n\n<document name=\"a''b'.txt\">\nxxx"));
        assert!(current.ends_with("[truncated]\n</document>"));
        assert!(current.contains("<document name=\"b.sql\">\ny"));
        assert!(current.len() < MAX_DOCUMENT_TEXT + 500);
        assert_eq!(
            messages[0].text,
            "Frage alt\n\n<document name=\"alt.txt\">[not included: context budget reached]</document>\n\n<document name=\"weg.txt\">[not included: context budget reached]</document>"
        );
        assert_eq!(messages[1].text, "Antwort");
        let mut tight = vec![Message {
            role: "user".into(),
            text: "/review".into(),
            documents: vec![document(dir.path(), "ä.md", "äb")],
            ..Default::default()
        }];
        attach(dir.path(), &mut tight, 1).unwrap();
        assert_eq!(
            tight[0].text,
            "/review\n\n<document name=\"ä.md\">[not included: context budget reached]</document>"
        );
        let profile = |provider: &str| -> super::super::types::Profile {
            serde_json::from_value(json!({"id": "p", "provider": provider})).unwrap()
        };
        assert_eq!(document_budget(&profile("claude")), MAX_DOCUMENT_TEXT);
        assert_eq!(document_budget(&profile("anthropic")), 60_000);
        assert!(document_budget(&profile("ollama")) < 30_000);
        let mut gone = vec![Message {
            role: "user".into(),
            text: "x".into(),
            documents: vec![missing],
            ..Default::default()
        }];
        assert!(attach(dir.path(), &mut gone, MAX_DOCUMENT_TEXT).is_err());
        let many = (0..6)
            .map(|index| document(dir.path(), &format!("{index}.txt"), &index.to_string()))
            .collect();
        let mut crowded = vec![Message {
            role: "user".into(),
            text: "x".into(),
            documents: many,
            ..Default::default()
        }];
        assert!(attach(dir.path(), &mut crowded, MAX_DOCUMENT_TEXT).is_err());
        let image = save(dir.path(), PNG).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        let mut swapped = vec![Message {
            role: "user".into(),
            text: "x".into(),
            documents: vec![FileRef {
                id: image,
                name: "x.png".into(),
            }],
            ..Default::default()
        }];
        assert!(attach(dir.path(), &mut swapped, MAX_DOCUMENT_TEXT).is_err());
    }
}
