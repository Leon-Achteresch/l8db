use base64::Engine;
use serde::Serialize;
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;
use std::time::UNIX_EPOCH;

const MAX_ENTRIES: usize = 5000;
const MAX_DEPTH: usize = 6;
const MAX_RANGE: u64 = 4 * 1024 * 1024;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub modified: Option<f64>,
    pub directory: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FileRange {
    pub data: String,
    pub offset: u64,
    pub length: u64,
    pub size: u64,
    pub modified: Option<f64>,
}

fn checked(path: &str) -> Result<PathBuf, String> {
    if path.is_empty() || path.len() > 4096 || path.contains('\0') {
        return Err("Invalid path".into());
    }
    let buf = PathBuf::from(path);
    if !buf.is_absolute() {
        return Err("Path must be absolute".into());
    }
    if buf.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("Parent traversal is not allowed".into());
    }
    Ok(buf)
}

fn modified(meta: &fs::Metadata) -> Option<f64> {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as f64)
}

fn entry(path: &Path, meta: &fs::Metadata) -> FileEntry {
    FileEntry {
        path: path.to_string_lossy().into_owned(),
        name: path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        size: meta.len(),
        modified: modified(meta),
        directory: meta.is_dir(),
    }
}

fn glob_match(pattern: &[char], name: &[char]) -> bool {
    let (mut p, mut n) = (0, 0);
    let (mut star, mut mark) = (None, 0);
    while n < name.len() {
        if p < pattern.len() && (pattern[p] == '?' || pattern[p].eq_ignore_ascii_case(&name[n])) {
            p += 1;
            n += 1;
        } else if p < pattern.len() && pattern[p] == '*' {
            star = Some(p);
            mark = n;
            p += 1;
        } else if let Some(s) = star {
            p = s + 1;
            mark += 1;
            n = mark;
        } else {
            return false;
        }
    }
    while p < pattern.len() && pattern[p] == '*' {
        p += 1;
    }
    p == pattern.len()
}

pub fn matches_pattern(patterns: &str, name: &str) -> bool {
    let name: Vec<char> = name.chars().collect();
    let list: Vec<&str> = patterns
        .split([';', ','])
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .collect();
    list.is_empty()
        || list
            .iter()
            .any(|p| glob_match(&p.chars().collect::<Vec<_>>(), &name))
}

fn walk(
    dir: &Path,
    pattern: &str,
    recursive: bool,
    depth: usize,
    limit: usize,
    out: &mut Vec<FileEntry>,
) -> Result<(), String> {
    let read = fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    for item in read.flatten() {
        if out.len() >= limit {
            return Ok(());
        }
        let path = item.path();
        let Ok(meta) = item.metadata() else { continue };
        if meta.is_dir() {
            if recursive && depth < MAX_DEPTH && !meta.file_type().is_symlink() {
                let _ = walk(&path, pattern, recursive, depth + 1, limit, out);
            }
            continue;
        }
        let name = item.file_name().to_string_lossy().into_owned();
        if matches_pattern(pattern, &name) {
            out.push(entry(&path, &meta));
        }
    }
    Ok(())
}

pub fn list_directory(
    path: &str,
    pattern: &str,
    recursive: bool,
    limit: usize,
) -> Result<Vec<FileEntry>, String> {
    let dir = checked(path)?;
    let mut out = Vec::new();
    walk(
        &dir,
        pattern,
        recursive,
        0,
        limit.clamp(1, MAX_ENTRIES),
        &mut out,
    )?;
    out.sort_by(|a, b| {
        b.modified
            .partial_cmp(&a.modified)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(out)
}

pub fn read_range(path: &str, offset: u64, length: u64) -> Result<FileRange, String> {
    let file_path = checked(path)?;
    let mut file = fs::File::open(&file_path).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    if meta.is_dir() {
        return Err("Path is a directory".into());
    }
    let size = meta.len();
    let start = offset.min(size);
    let wanted = length.min(MAX_RANGE).min(size - start);
    file.seek(SeekFrom::Start(start))
        .map_err(|e| e.to_string())?;
    let mut buffer = vec![0u8; wanted as usize];
    let mut read = 0;
    while read < buffer.len() {
        let n = file.read(&mut buffer[read..]).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        read += n;
    }
    buffer.truncate(read);
    Ok(FileRange {
        data: base64::engine::general_purpose::STANDARD.encode(&buffer),
        offset: start,
        length: read as u64,
        size,
        modified: modified(&meta),
    })
}

#[tauri::command(async)]
pub fn extension_list_directory(
    path: String,
    pattern: Option<String>,
    recursive: Option<bool>,
    limit: Option<usize>,
) -> Result<Vec<FileEntry>, String> {
    list_directory(
        &path,
        pattern.as_deref().unwrap_or(""),
        recursive.unwrap_or(false),
        limit.unwrap_or(MAX_ENTRIES),
    )
}

#[tauri::command(async)]
pub fn extension_stat_file(path: String) -> Result<FileEntry, String> {
    let file_path = checked(&path)?;
    let meta = fs::metadata(&file_path).map_err(|e| e.to_string())?;
    Ok(entry(&file_path, &meta))
}

#[tauri::command(async)]
pub fn extension_read_file_range(
    path: String,
    offset: u64,
    length: u64,
) -> Result<FileRange, String> {
    read_range(&path, offset, length)
}

static FIELD: LazyLock<regex::Regex> = LazyLock::new(|| {
    regex::Regex::new(r#"(?m)^(\s*(?:-->\s*)?)([A-Za-z_][\w$#.]*)(\s*[:=]\s*)(.+)$"#)
        .expect("valid field regex")
});

pub fn redact_with_columns(redactor: &crate::mcp::redact::Redactor, text: &str) -> String {
    let masked = FIELD.replace_all(text, |caps: &regex::Captures| {
        let name = &caps[2];
        let column = name.rsplit('.').next().unwrap_or(name);
        if redactor.column_is_sensitive(column) {
            format!("{}{}{}{}", &caps[1], name, &caps[3], redactor.replacement())
        } else {
            caps[0].to_string()
        }
    });
    redactor.redact_text(&masked)
}

#[tauri::command(async)]
pub fn extension_redact_text(connection_id: Option<String>, text: String) -> String {
    let config = crate::mcp::config::load();
    let columns = connection_id
        .and_then(|id| config.connections.iter().find(|c| c.id == id))
        .map(|connection| connection.sensitive_columns())
        .unwrap_or_default();
    let redactor = crate::mcp::redact::Redactor::new(&config.redaction, &columns);
    redact_with_columns(&redactor, &text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glob_patterns_match_case_insensitive_lists() {
        assert!(matches_pattern("dienst.*;*.log", "DIENST.04f"));
        assert!(matches_pattern("*.log", "a.log"));
        assert!(matches_pattern("", "anything"));
        assert!(matches_pattern("trace_??.trc", "trace_01.trc"));
        assert!(!matches_pattern("*.log", "a.txt"));
    }

    #[test]
    fn rejects_relative_and_parent_paths() {
        assert!(checked("relative/file").is_err());
        assert!(checked("/tmp/../etc/passwd").is_err());
    }

    #[test]
    fn reads_byte_ranges_and_lists_directories() {
        let dir = std::env::temp_dir().join(format!("l8db-ext-files-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("dienst.05f");
        fs::write(&file, b"0123456789").unwrap();
        fs::write(dir.join("other.txt"), b"x").unwrap();
        let range = read_range(file.to_str().unwrap(), 2, 4).unwrap();
        assert_eq!(range.size, 10);
        assert_eq!(range.length, 4);
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(range.data)
                .unwrap(),
            b"2345"
        );
        let tail = read_range(file.to_str().unwrap(), 50, 4).unwrap();
        assert_eq!(tail.length, 0);
        let listed = list_directory(dir.to_str().unwrap(), "dienst.*", false, 10).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, "dienst.05f");
        fs::remove_dir_all(&dir).unwrap();
    }
}
