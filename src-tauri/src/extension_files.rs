use base64::Engine;
use serde::Serialize;
use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

const MAX_ENTRIES: usize = 5000;
const MAX_DEPTH: usize = 6;
const MAX_RANGE: u64 = 4 * 1024 * 1024;
const MAX_VISITED: usize = 50_000;
const MAX_SCAN_TIME: Duration = Duration::from_secs(2);
const MAX_QUEUE_TIME: Duration = Duration::from_secs(6);
const MAX_ACTIVE_SCANS: usize = 4;
const MAX_SCAN_REQUESTS: usize = 64;
const SCAN_LIMIT_ERROR: &str = "Directory scan limit reached; choose a smaller directory";
const SCAN_CANCELLED: &str = "Directory scan cancelled";
static SCAN_SLOTS: LazyLock<Arc<Semaphore>> =
    LazyLock::new(|| Arc::new(Semaphore::new(MAX_ACTIVE_SCANS)));
static SCANS: LazyLock<Mutex<HashMap<String, CancellationToken>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

struct ActiveScan {
    id: String,
    token: CancellationToken,
}

impl Drop for ActiveScan {
    fn drop(&mut self) {
        self.token.cancel();
        if let Ok(mut scans) = SCANS.lock() {
            scans.remove(&self.id);
        }
    }
}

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

fn resolve_granted(path: &Path, folders: &[String]) -> Result<(PathBuf, PathBuf), String> {
    let resolved = path.canonicalize().map_err(|error| error.to_string())?;
    let root = folders
        .iter()
        .filter_map(|folder| checked(folder).ok()?.canonicalize().ok())
        .filter(|root| resolved.starts_with(root))
        .min_by_key(|root| root.components().count())
        .ok_or("Path resolves outside the granted folders")?;
    Ok((resolved, root))
}

fn modified(time: Option<SystemTime>) -> Option<f64> {
    time.and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as f64)
}

fn entry(path: &Path, meta: &fs::Metadata, time: Option<SystemTime>) -> FileEntry {
    FileEntry {
        path: path.to_string_lossy().into_owned(),
        name: path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        size: meta.len(),
        modified: modified(time),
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

fn compile_patterns(patterns: &str) -> Vec<Vec<char>> {
    patterns
        .split([';', ','])
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .map(|p| p.chars().collect())
        .collect()
}

struct Candidate {
    time: Option<SystemTime>,
    entry: FileEntry,
}

impl Ord for Candidate {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .time
            .cmp(&self.time)
            .then_with(|| self.entry.name.cmp(&other.entry.name))
            .then_with(|| self.entry.path.cmp(&other.entry.path))
    }
}

impl PartialOrd for Candidate {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl PartialEq for Candidate {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}

impl Eq for Candidate {}

struct DirectoryScan<'a> {
    root: PathBuf,
    patterns: Vec<Vec<char>>,
    name: Vec<char>,
    recursive: bool,
    limit: usize,
    remaining: usize,
    deadline: Instant,
    cancel: &'a CancellationToken,
    newest: BinaryHeap<Candidate>,
}

impl DirectoryScan<'_> {
    fn check(&self) -> Result<(), String> {
        if self.cancel.is_cancelled() {
            return Err(SCAN_CANCELLED.into());
        }
        if Instant::now() >= self.deadline {
            return Err(SCAN_LIMIT_ERROR.into());
        }
        Ok(())
    }

    fn walk(&mut self, dir: fs::ReadDir, display_dir: &Path, depth: usize) -> Result<(), String> {
        self.check()?;
        for item in dir {
            self.check()?;
            self.remaining = self.remaining.checked_sub(1).ok_or(SCAN_LIMIT_ERROR)?;
            let Ok(item) = item else { continue };
            let Ok(kind) = item.file_type() else { continue };
            if kind.is_dir() {
                if self.recursive && depth < MAX_DEPTH {
                    let children = item
                        .path()
                        .canonicalize()
                        .ok()
                        .filter(|path| path.starts_with(&self.root))
                        .and_then(|path| fs::read_dir(path).ok());
                    if let Some(children) = children {
                        self.walk(children, &display_dir.join(item.file_name()), depth + 1)?;
                    }
                }
                continue;
            }
            let name = item.file_name();
            if !self.patterns.is_empty() {
                self.name.clear();
                self.name.extend(name.to_string_lossy().chars());
                if !self.patterns.iter().any(|p| glob_match(p, &self.name)) {
                    continue;
                }
            }
            let meta = if kind.is_symlink() {
                let Ok(path) = item.path().canonicalize() else {
                    continue;
                };
                if !path.starts_with(&self.root) {
                    continue;
                }
                fs::metadata(path)
            } else if kind.is_file() {
                item.metadata()
            } else {
                continue;
            };
            let Ok(meta) = meta else { continue };
            if !meta.is_file() && !meta.is_dir() {
                continue;
            }
            let time = meta.modified().ok();
            if self.newest.len() == self.limit
                && self.newest.peek().is_some_and(|item| time < item.time)
            {
                continue;
            }
            let candidate = Candidate {
                time,
                entry: entry(&display_dir.join(name), &meta, time),
            };
            if self.newest.len() < self.limit {
                self.newest.push(candidate);
            } else if let Some(mut worst) = self.newest.peek_mut() {
                if candidate < *worst {
                    *worst = candidate;
                }
            }
        }
        self.check()
    }
}

fn list_directory(
    path: &str,
    folders: &[String],
    pattern: &str,
    recursive: bool,
    limit: usize,
    deadline: Instant,
    cancel: &CancellationToken,
) -> Result<Vec<FileEntry>, String> {
    if cancel.is_cancelled() {
        return Err(SCAN_CANCELLED.into());
    }
    let display = checked(path)?;
    let (dir, root) = resolve_granted(&display, folders)?;
    let mut scan = DirectoryScan {
        root,
        patterns: compile_patterns(pattern),
        name: Vec::new(),
        recursive,
        limit: limit.clamp(1, MAX_ENTRIES),
        remaining: MAX_VISITED,
        deadline,
        cancel,
        newest: BinaryHeap::new(),
    };
    scan.check()?;
    let entries = fs::read_dir(dir).map_err(|error| error.to_string())?;
    scan.walk(entries, &display, 0)?;
    Ok(scan
        .newest
        .into_sorted_vec()
        .into_iter()
        .map(|item| item.entry)
        .collect())
}

fn open_granted_file(path: &str, folders: &[String]) -> Result<fs::File, String> {
    let (resolved, _) = resolve_granted(&checked(path)?, folders)?;
    if !resolved.metadata().map_err(|e| e.to_string())?.is_file() {
        return Err("Path is not a regular file".into());
    }
    fs::File::open(resolved).map_err(|e| e.to_string())
}

fn read_range(
    path: &str,
    folders: &[String],
    offset: u64,
    length: u64,
) -> Result<FileRange, String> {
    let mut file = open_granted_file(path, folders)?;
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
        modified: modified(meta.modified().ok()),
    })
}

#[tauri::command]
pub async fn extension_list_directory(
    path: String,
    folders: Vec<String>,
    pattern: Option<String>,
    recursive: Option<bool>,
    limit: Option<usize>,
    request_id: String,
) -> Result<Vec<FileEntry>, String> {
    let token = CancellationToken::new();
    {
        let mut scans = SCANS.lock().map_err(|err| err.to_string())?;
        if scans.contains_key(&request_id) {
            return Err("Duplicate directory scan".into());
        }
        if scans.len() >= MAX_SCAN_REQUESTS {
            return Err("Directory scan queue is full".into());
        }
        scans.insert(request_id.clone(), token.clone());
    }
    let active = ActiveScan {
        id: request_id,
        token,
    };
    let permit = tokio::select! {
        biased;
        _ = active.token.cancelled() => return Err(SCAN_CANCELLED.into()),
        permit = tokio::time::timeout(MAX_QUEUE_TIME, Arc::clone(&SCAN_SLOTS).acquire_owned()) => {
            permit
                .map_err(|_| "Directory scan timed out in queue")?
                .map_err(|error| error.to_string())?
        }
    };
    let deadline = Instant::now() + MAX_SCAN_TIME;
    let scan_token = active.token.clone();
    let task = tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        list_directory(
            &path,
            &folders,
            pattern.as_deref().unwrap_or(""),
            recursive.unwrap_or(false),
            limit.unwrap_or(MAX_ENTRIES),
            deadline,
            &scan_token,
        )
    });
    tokio::select! {
        _ = active.token.cancelled() => Err(SCAN_CANCELLED.into()),
        _ = tokio::time::sleep_until(deadline.into()) => Err(SCAN_LIMIT_ERROR.into()),
        result = task => result.map_err(|error| error.to_string()).and_then(|value| value),
    }
}

#[tauri::command]
pub fn extension_cancel_list_directory(request_id: String) {
    if let Ok(scans) = SCANS.lock() {
        if let Some(token) = scans.get(&request_id) {
            token.cancel();
        }
    }
}

#[tauri::command(async)]
pub fn extension_stat_file(path: String, folders: Vec<String>) -> Result<FileEntry, String> {
    let file_path = checked(&path)?;
    let (resolved, _) = resolve_granted(&file_path, &folders)?;
    let meta = fs::metadata(resolved).map_err(|e| e.to_string())?;
    Ok(entry(&file_path, &meta, meta.modified().ok()))
}

#[tauri::command(async)]
pub fn extension_read_file_range(
    path: String,
    folders: Vec<String>,
    offset: u64,
    length: u64,
) -> Result<FileRange, String> {
    read_range(&path, &folders, offset, length)
}

#[tauri::command(async)]
pub fn extension_read_text_file(path: String, folders: Vec<String>) -> Result<String, String> {
    let mut bytes = Vec::new();
    open_granted_file(&path, &folders)?
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    let mut text = match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(error) => String::from_utf8_lossy(error.as_bytes()).into_owned(),
    };
    if text.starts_with('\u{feff}') {
        text.drain(..'\u{feff}'.len_utf8());
    }
    Ok(text)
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

    fn scan(
        dir: &Path,
        pattern: &str,
        recursive: bool,
        limit: usize,
    ) -> Result<Vec<FileEntry>, String> {
        let path = dir.to_str().unwrap();
        list_directory(
            path,
            &[path.to_owned()],
            pattern,
            recursive,
            limit,
            Instant::now() + MAX_SCAN_TIME,
            &CancellationToken::new(),
        )
    }

    #[test]
    fn glob_patterns_match_case_insensitive_lists() {
        let matches_pattern = |pattern, name: &str| {
            let patterns = compile_patterns(pattern);
            let name: Vec<_> = name.chars().collect();
            patterns.is_empty() || patterns.iter().any(|pattern| glob_match(pattern, &name))
        };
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
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let folders = [dir.to_str().unwrap().to_owned()];
        let file = dir.join("dienst.05f");
        fs::write(&file, b"0123456789").unwrap();
        fs::write(dir.join("other.txt"), b"x").unwrap();
        let range = read_range(file.to_str().unwrap(), &folders, 2, 4).unwrap();
        assert_eq!(range.size, 10);
        assert_eq!(range.length, 4);
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(range.data)
                .unwrap(),
            b"2345"
        );
        let tail = read_range(file.to_str().unwrap(), &folders, 50, 4).unwrap();
        assert_eq!(tail.length, 0);
        let listed = scan(dir, "dienst.*", false, 10).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, "dienst.05f");
    }

    #[test]
    fn granted_text_files_replace_invalid_utf8_like_dialog_files() {
        let temp = tempfile::tempdir().unwrap();
        let folders = vec![temp.path().to_str().unwrap().to_owned()];
        let file = temp.path().join("legacy.log");
        for bytes in [
            b"caf\xe9\r\nutf8: \xc3\xa9".as_slice(),
            b"\xef\xbb\xbfcaf\xe9\r\nutf8: \xc3\xa9".as_slice(),
        ] {
            fs::write(&file, bytes).unwrap();
            assert_eq!(
                extension_read_text_file(file.to_str().unwrap().to_owned(), folders.clone())
                    .unwrap(),
                "caf\u{fffd}\r\nutf8: é"
            );
        }
    }

    #[tokio::test]
    async fn concurrent_directory_scans_queue_and_cancel() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().to_str().unwrap().to_owned();
        let directories: Vec<_> = (0..8)
            .map(|index| {
                let folder = temp.path().join(format!("folder-{index}"));
                fs::create_dir(&folder).unwrap();
                for file in 0..2000 {
                    fs::File::create(folder.join(format!("log-{file}.txt"))).unwrap();
                }
                folder.into_os_string().into_string().unwrap()
            })
            .collect();
        let all_slots = Arc::clone(&SCAN_SLOTS)
            .acquire_many_owned(MAX_ACTIVE_SCANS as u32)
            .await
            .unwrap();
        let spawn = |index: usize, path: String| {
            let root = root.clone();
            tokio::spawn(async move {
                let start = Instant::now();
                let result = extension_list_directory(
                    path,
                    vec![root],
                    Some("*.txt".into()),
                    Some(false),
                    Some(5),
                    format!("scan-queue-test-{index}"),
                )
                .await;
                (result, start.elapsed())
            })
        };
        let scans: Vec<_> = directories
            .iter()
            .cloned()
            .enumerate()
            .map(|(index, path)| spawn(index, path))
            .collect();
        let cancelled = spawn(8, directories[0].clone());
        tokio::time::timeout(Duration::from_secs(2), async {
            while SCANS
                .lock()
                .unwrap()
                .keys()
                .filter(|id| id.starts_with("scan-queue-test-"))
                .count()
                < 9
            {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert!(scans.iter().all(|task| !task.is_finished()));
        extension_cancel_list_directory("scan-queue-test-8".into());
        assert_eq!(cancelled.await.unwrap().0.unwrap_err(), SCAN_CANCELLED);
        drop(all_slots);
        let mut timings = Vec::new();
        for task in scans {
            let (result, elapsed) = task.await.unwrap();
            assert_eq!(result.unwrap().len(), 5);
            timings.push(elapsed);
        }
        timings.sort_unstable();
        let median = (timings[3] + timings[4]) / 2;
        let p95 = timings[7];
        eprintln!(
            "8 concurrent 2,000-file scans: median {:.1} ms, p95 {:.1} ms",
            median.as_secs_f64() * 1000.0,
            p95.as_secs_f64() * 1000.0
        );
        assert!(p95 < Duration::from_secs(2));
        assert!(SCANS
            .lock()
            .unwrap()
            .keys()
            .all(|id| !id.starts_with("scan-queue-test-")));
        assert_eq!(SCAN_SLOTS.available_permits(), MAX_ACTIVE_SCANS);
    }

    #[test]
    fn returns_the_newest_matches_across_directories() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let nested = dir.join("nested");
        fs::create_dir(&nested).unwrap();
        for index in (0..50).map(|index| (index * 17) % 50) {
            let parent = if index % 2 == 0 { dir } else { &nested };
            fs::File::create(parent.join(format!("log{index:02}")))
                .unwrap()
                .set_times(
                    fs::FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_secs(index + 1)),
                )
                .unwrap();
        }
        let entries = scan(dir, "log*", true, 5).unwrap();
        assert_eq!(
            entries
                .iter()
                .map(|item| item.name.as_str())
                .collect::<Vec<_>>(),
            ["log49", "log48", "log47", "log46", "log45"]
        );
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn rejects_symlinks_outside_the_grant_and_reports_inside_targets() {
        #[cfg(unix)]
        use std::os::unix::fs::{symlink as symlink_dir, symlink as symlink_file};
        #[cfg(windows)]
        use std::os::windows::fs::{symlink_dir, symlink_file};
        let temp = tempfile::tempdir().unwrap();
        let granted = temp.path().join("granted");
        let outside = temp.path().join("outside");
        let nested = granted.join("nested");
        fs::create_dir_all(&nested).unwrap();
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("secret.txt"), "secret").unwrap();
        let inside = nested.join("inside.txt");
        fs::write(&inside, "inside").unwrap();
        let link = symlink_dir(&outside, granted.join("outside-link"));
        #[cfg(windows)]
        if link
            .as_ref()
            .is_err_and(|error| error.raw_os_error() == Some(1314))
        {
            eprintln!("Windows symlink privileges unavailable");
            return;
        }
        link.unwrap();
        symlink_file(outside.join("secret.txt"), granted.join("secret-link")).unwrap();
        symlink_file(&inside, granted.join("file-link")).unwrap();
        symlink_dir(&nested, granted.join("dir-link")).unwrap();
        let entries = scan(&granted, "", false, 10).unwrap();
        assert_eq!(entries.len(), 2);
        assert!(entries
            .iter()
            .any(|entry| entry.name == "file-link" && entry.size == 6));
        assert!(entries
            .iter()
            .any(|entry| entry.name == "dir-link" && entry.directory));
        let escaped = granted
            .join("outside-link/secret.txt")
            .to_str()
            .unwrap()
            .to_owned();
        let folders = [granted.to_str().unwrap().to_owned()];
        assert!(read_range(&escaped, &folders, 0, 6).is_err());
        assert!(extension_stat_file(escaped.clone(), folders.to_vec()).is_err());
        assert!(extension_read_text_file(escaped, folders.to_vec()).is_err());
        assert!(list_directory(
            granted.join("outside-link").to_str().unwrap(),
            &folders,
            "",
            false,
            10,
            Instant::now() + MAX_SCAN_TIME,
            &CancellationToken::new(),
        )
        .is_err());
    }

    #[test]
    fn directory_scan_performance_and_limits() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        for directory in 0..240 {
            let nested = dir.join(format!("day-{directory}"));
            fs::create_dir(&nested).unwrap();
            for file in 0..50 {
                fs::File::create(nested.join(format!("log-{file}.txt"))).unwrap();
            }
        }
        for (pattern, expected, p95_budget) in [("*.trc", 0, 500), ("*.txt", 5, 1200)] {
            let mut timings = Vec::new();
            for _ in 0..7 {
                let start = Instant::now();
                let entries = scan(dir, pattern, true, 5).unwrap();
                timings.push(start.elapsed());
                assert_eq!(entries.len(), expected);
            }
            timings.sort_unstable();
            let median_ms = timings[timings.len() / 2].as_secs_f64() * 1000.0;
            let p95 = *timings.last().unwrap();
            eprintln!(
                "12,000 files, {pattern}: median {median_ms:.1} ms, p95 {:.1} ms (budget {p95_budget} ms)",
                p95.as_secs_f64() * 1000.0,
            );
            assert!(p95 < Duration::from_millis(p95_budget));
        }
        let token = CancellationToken::new();
        let mut scan = DirectoryScan {
            root: dir.canonicalize().unwrap(),
            patterns: compile_patterns("*.trc"),
            name: Vec::new(),
            recursive: true,
            limit: 5,
            remaining: 100,
            deadline: Instant::now() + MAX_SCAN_TIME,
            cancel: &token,
            newest: BinaryHeap::new(),
        };
        assert_eq!(
            scan.walk(fs::read_dir(dir).unwrap(), dir, 0).unwrap_err(),
            SCAN_LIMIT_ERROR
        );
        assert!(scan.newest.is_empty());
        scan.patterns.clear();
        scan.remaining = MAX_VISITED;
        scan.deadline = Instant::now() + MAX_SCAN_TIME;
        scan.walk(fs::read_dir(dir).unwrap(), dir, 0).unwrap();
        assert_eq!(scan.newest.len(), 5);
        assert!(scan.newest.capacity() <= 8);
        scan.deadline = Instant::now();
        assert_eq!(scan.check().unwrap_err(), SCAN_LIMIT_ERROR);
        token.cancel();
        let remaining = scan.remaining;
        assert_eq!(
            scan.walk(fs::read_dir(dir).unwrap(), dir, 0).unwrap_err(),
            SCAN_CANCELLED
        );
        assert_eq!(scan.remaining, remaining);
    }
}
