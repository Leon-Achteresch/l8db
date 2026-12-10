mod artifact;
pub mod control;
pub mod delivery;
pub mod forge;
pub mod metadata;
mod production;
pub mod runner;
pub mod seeds;
pub mod snapshot;
mod team;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs,
    path::{Component, Path, PathBuf},
    process::Stdio,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};
use tokio::process::Command;

static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static SERIAL: AtomicU64 = AtomicU64::new(0);
const LIMIT: usize = 16 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub action: String,
    pub repo: String,
    pub path: Option<String>,
    pub content: Option<String>,
    pub expected: Option<String>,
    pub revision: Option<String>,
    pub name: Option<String>,
    pub paths: Option<Vec<String>>,
    pub base: Option<String>,
    pub incoming: Option<String>,
    pub limit: Option<u32>,
}

fn git_command() -> Command {
    crate::db::backup_tools::command(Path::new("git"))
}

fn git_spawn_error(error: std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::NotFound {
        "Git wurde nicht gefunden. Bitte Git installieren und l8db neu starten.".into()
    } else {
        format!("Git konnte nicht gestartet werden: {error}")
    }
}

fn git_error(stderr: &str) -> String {
    let message = stderr.trim();
    let lower = message.to_lowercase();
    let hint = if lower.contains("terminal prompts disabled")
        || lower.contains("could not read username")
        || lower.contains("authentication failed")
        || lower.contains("permission denied (publickey")
    {
        Some("Anmeldung am Remote fehlgeschlagen. Zugangsdaten im Credential-Helper oder SSH-Agent hinterlegen.")
    } else if lower.contains("non-fast-forward") || lower.contains("fetch first") {
        Some("Der Remote-Branch ist weiter. Zuerst Änderungen holen (Pull) und dann erneut pushen.")
    } else if lower.contains("could not resolve host") || lower.contains("unable to access") {
        Some("Remote nicht erreichbar. Netzwerk und Remote-URL prüfen.")
    } else {
        None
    };
    match hint {
        Some(hint) => format!("{hint}\n{message}"),
        None => message.to_string(),
    }
}

async fn git(root: &Path, args: &[&str]) -> Result<String, String> {
    let mut command = git_command();
    command
        .current_dir(root)
        .args(["--no-pager", "--literal-pathspecs"])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    let output = tokio::time::timeout(Duration::from_secs(60), command.output())
        .await
        .map_err(|_| "Git-Zeitlimit erreicht")?
        .map_err(git_spawn_error)?;
    if output.stdout.len() > LIMIT || output.stderr.len() > LIMIT {
        return Err("Git-Ausgabe zu groß".into());
    }
    if !output.status.success() {
        return Err(git_error(&String::from_utf8_lossy(&output.stderr)));
    }
    String::from_utf8(output.stdout).map_err(|_| "Git-Ausgabe ist kein UTF-8".into())
}

fn relative(value: &str) -> Result<(), String> {
    if value.len() > 240
        || !value.starts_with("database/")
        || value.contains(['\\', '\0', ':'])
        || value
            .split('/')
            .any(|p| p.is_empty() || p == "." || p == ".." || p.starts_with('.'))
        || Path::new(value)
            .components()
            .any(|p| !matches!(p, Component::Normal(_)))
    {
        return Err("Nur reguläre Dateien unter database/ sind zulässig".into());
    }
    if !["sql", "json", "pks", "pkb", "md"].contains(&value.rsplit('.').next().unwrap_or("")) {
        return Err("Nicht unterstützter Dateityp".into());
    }
    Ok(())
}

fn safe_file(root: &Path, value: &str) -> Result<PathBuf, String> {
    relative(value)?;
    let mut path = root.to_path_buf();
    for part in value.split('/') {
        path.push(part);
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err("Symbolische Links sind nicht zulässig".into())
            }
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(path)
}

fn read(path: &Path) -> Result<Option<String>, String> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
        Ok(meta) => {
            if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > LIMIT as u64 {
                return Err("Ungültige oder zu große Datei".into());
            }
            fs::read_to_string(path)
                .map(Some)
                .map_err(|e| e.to_string())
        }
    }
}

fn write(path: &Path, content: &str, expected: Option<&str>) -> Result<(), String> {
    if content.len() > LIMIT || content.contains('\0') {
        return Err("Ungültiger oder zu großer Inhalt".into());
    }
    if read(path)?.as_deref() != expected {
        return Err("Datei wurde inzwischen geändert. Bitte neu laden.".into());
    }
    let parent = path.parent().ok_or("Ungültiger Pfad")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let temp = parent.join(format!(
        ".l8db-{}-{}.tmp",
        std::process::id(),
        SERIAL.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| {
        use std::io::Write;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|e| e.to_string())?;
        file.write_all(content.as_bytes())
            .map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        fs::rename(&temp, path).map_err(|e| e.to_string())
    })();
    if let Err(error) = fs::remove_file(&temp) {
        if error.kind() != std::io::ErrorKind::NotFound {
            log::warn!("{}: {error}", temp.display());
        }
    }
    result
}

fn has_conflict_markers(content: &str) -> bool {
    content.lines().any(|line| {
        let line = line.trim_end_matches('\r');
        line.starts_with("<<<<<<< ") || line.starts_with("||||||| ") || line.starts_with(">>>>>>> ")
    })
}

fn list(root: &Path, dir: &Path, files: &mut Vec<String>) -> Result<(), String> {
    if !dir.exists() {
        return Ok(());
    }
    if fs::symlink_metadata(dir)
        .map_err(|e| e.to_string())?
        .file_type()
        .is_symlink()
    {
        return Err("Symbolische Links sind nicht zulässig".into());
    }
    for item in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let item = item.map_err(|e| e.to_string())?;
        let kind = item.file_type().map_err(|e| e.to_string())?;
        if kind.is_symlink() {
            return Err("Symbolische Links sind nicht zulässig".into());
        }
        if kind.is_dir() {
            list(root, &item.path(), files)?;
        } else if kind.is_file() {
            let path = item
                .path()
                .strip_prefix(root)
                .map_err(|e| e.to_string())?
                .to_string_lossy()
                .replace('\\', "/");
            if relative(&path).is_ok() {
                files.push(path);
            }
        }
        if files.len() > 10000 {
            return Err("Zu viele Projektdateien".into());
        }
    }
    Ok(())
}

async fn revision(root: &Path, value: &str) -> Result<String, String> {
    if value.is_empty()
        || value.len() > 200
        || value.starts_with('-')
        || value.contains(['\0', '\n'])
    {
        return Err("Ungültige Revision".into());
    }
    Ok(git(
        root,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{value}^{{commit}}"),
        ],
    )
    .await?
    .trim()
    .into())
}

pub async fn handle(request: Request) -> Result<Value, String> {
    let _lock = LOCK.lock().await;
    let directory = fs::canonicalize(&request.repo).map_err(|e| e.to_string())?;
    if !directory.is_dir() {
        return Err("Bitte einen Repository-Ordner auswählen".into());
    }
    if request.action == "init" {
        git(&directory, &["init"]).await?;
    }
    let root = PathBuf::from(
        git(&directory, &["rev-parse", "--show-toplevel"])
            .await?
            .trim(),
    );
    let common = PathBuf::from(
        git(
            &root,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
        )
        .await?
        .trim(),
    );
    let lock_path = common.join("l8db-operation.lock");
    if fs::symlink_metadata(&lock_path).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err("Ungültige Repository-Sperre".into());
    }
    let operation_lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(lock_path)
        .map_err(|e| e.to_string())?;
    operation_lock.try_lock().map_err(|_| {
        "Eine andere l8db-Instanz bearbeitet dieses Repository. Bitte erneut versuchen."
    })?;
    let path = request.path.as_deref().unwrap_or("");
    match request.action.as_str() {
        "files" => {
            let commit =
                revision(&root, request.revision.as_deref().ok_or("Revision fehlt")?).await?;
            let names = git(
                &root,
                &[
                    "ls-tree",
                    "-r",
                    "--name-only",
                    "-z",
                    &commit,
                    "--",
                    "database/",
                ],
            )
            .await?;
            let files: Vec<_> = names
                .split('\0')
                .filter(|path| relative(path).is_ok())
                .collect();
            if files.len() > 10000 {
                return Err("Zu viele Projektdateien".into());
            }
            Ok(json!(files))
        }
        "init" | "status" => {
            let mut files = Vec::new();
            list(&root, &root.join("database"), &mut files)?;
            let tracked = git(&root, &["ls-files", "-z", "--", "database/"]).await?;
            files.extend(
                tracked
                    .split('\0')
                    .filter(|path| relative(path).is_ok())
                    .map(str::to_owned),
            );
            files.sort();
            files.dedup();
            let head = revision(&root, "HEAD").await.ok();
            let branch = git(&root, &["symbolic-ref", "--quiet", "--short", "HEAD"])
                .await
                .ok()
                .map(|v| v.trim().to_string());
            let branches = git(
                &root,
                &["for-each-ref", "--format=%(refname:short)", "refs/heads/"],
            )
            .await?;
            let changes = git(
                &root,
                &[
                    "status",
                    "--porcelain=v1",
                    "-z",
                    "--untracked-files=all",
                    "--",
                    "database/",
                ],
            )
            .await?;
            let history = if head.is_some() {
                git(
                    &root,
                    &["log", "-30", "--format=%H%x09%s", "--", "database/"],
                )
                .await?
            } else {
                String::new()
            };
            Ok(
                json!({"repo":root,"head":head,"branch":branch,"branches":branches.lines().collect::<Vec<_>>(),"files":files,"changes":changes,"history":history}),
            )
        }
        "read" => {
            let file = safe_file(&root, path)?;
            if let Some(value) = request.revision {
                let commit = revision(&root, &value).await?;
                Ok(json!(
                    git(&root, &["show", &format!("{commit}:{path}")]).await?
                ))
            } else {
                Ok(json!(read(&file)?))
            }
        }
        "blame" => {
            safe_file(&root, path)?;
            if revision(&root, "HEAD").await.is_err()
                || git(&root, &["ls-files", "-z", "--", path])
                    .await?
                    .is_empty()
            {
                return Ok(Value::Null);
            }
            Ok(json!(
                git(&root, &["blame", "--porcelain", "--", path]).await?
            ))
        }
        "read-many" => {
            let paths = request.paths.ok_or("Dateiliste fehlt")?;
            if paths.len() > 20_000 {
                return Err("Zu viele Dateien".into());
            }
            let mut total = 0usize;
            let mut files = serde_json::Map::new();
            for path in paths {
                let content = read(&safe_file(&root, &path)?)?;
                total += content.as_ref().map_or(0, String::len);
                if total > 8 * LIMIT {
                    return Err("Die Projektdateien sind zusammen zu groß".into());
                }
                files.insert(path, json!(content));
            }
            Ok(Value::Object(files))
        }
        "drift-cache-read" | "drift-cache-write" => {
            let file = common.join("l8db-drift-cache.json");
            if fs::symlink_metadata(&file).is_ok_and(|m| m.file_type().is_symlink()) {
                return Err("Symbolische Links sind nicht zulässig".into());
            }
            if request.action == "drift-cache-read" {
                return Ok(json!(read(&file).ok().flatten()));
            }
            let content = request.content.ok_or("Inhalt fehlt")?;
            if content.len() > 4 * 1024 * 1024 {
                return Err("Prüf-Cache ist zu groß".into());
            }
            serde_json::from_str::<Value>(&content).map_err(|e| e.to_string())?;
            let current = read(&file).ok().flatten();
            write(&file, &content, current.as_deref())?;
            Ok(Value::Null)
        }
        "write" => {
            if path.starts_with("database/releases/")
                && !git(&root, &["log", "-1", "--format=%H", "--", path])
                    .await
                    .unwrap_or_default()
                    .trim()
                    .is_empty()
            {
                return Err(
                    "Commitete Releases sind unveränderlich. Bitte einen neuen Release anlegen."
                        .into(),
                );
            }
            let file = safe_file(&root, path)?;
            write(
                &file,
                request.content.as_deref().ok_or("Inhalt fehlt")?,
                request.expected.as_deref(),
            )?;
            Ok(Value::Null)
        }
        "delete" => {
            if path.starts_with("database/releases/")
                && !git(&root, &["log", "-1", "--format=%H", "--", path])
                    .await
                    .unwrap_or_default()
                    .trim()
                    .is_empty()
            {
                return Err(
                    "Commitete Releases sind unveränderlich. Bitte einen neuen Release anlegen."
                        .into(),
                );
            }
            let file = safe_file(&root, path)?;
            if read(&file)?.as_deref() != request.expected.as_deref() {
                return Err("Datei wurde inzwischen geändert".into());
            }
            fs::remove_file(file).map_err(|e| e.to_string())?;
            Ok(Value::Null)
        }
        "diff" => {
            safe_file(&root, path)?;
            let original = if revision(&root, "HEAD").await.is_ok() {
                git(&root, &["show", &format!("HEAD:{path}")]).await.ok()
            } else {
                None
            };
            Ok(
                json!({"original":original.unwrap_or_default(),"modified":read(&safe_file(&root,path)?)?.unwrap_or_default()}),
            )
        }
        "commit" => {
            let paths = request.paths.ok_or("Dateiauswahl fehlt")?;
            if paths.is_empty() || paths.len() > 10000 {
                return Err("Bitte Dateien auswählen".into());
            }
            for path in &paths {
                let file = safe_file(&root, path)?;
                if read(&file)?.as_deref().is_some_and(has_conflict_markers) {
                    return Err(format!(
                        "{path} enthält ungelöste Merge-Konflikte. Bitte vor dem Commit auflösen."
                    ));
                }
            }
            if !git(&root, &["ls-files", "-u", "--", "database/"])
                .await?
                .is_empty()
            {
                return Err(
                    "Git enthält ungelöste Merge-Konflikte unter database/. Bitte zuerst auflösen."
                        .into(),
                );
            }
            let name = request.name.ok_or("Commit-Nachricht fehlt")?;
            if name.trim().is_empty() || name.len() > 4000 {
                return Err("Ungültige Commit-Nachricht".into());
            }
            let mut args = vec!["add", "--"];
            args.extend(paths.iter().map(String::as_str));
            git(&root, &args).await?;
            let mut args = vec!["commit", "--only", "-m", &name, "--"];
            args.extend(paths.iter().map(String::as_str));
            git(&root, &args).await?;
            Ok(json!(revision(&root, "HEAD").await?))
        }
        "branch" | "checkout" => {
            let name = request.name.ok_or("Branchname fehlt")?;
            if name.starts_with('-') || name == "HEAD" {
                return Err("Ungültiger Branchname".into());
            }
            git(&root, &["check-ref-format", &format!("refs/heads/{name}")]).await?;
            if !git(&root, &["status", "--porcelain"]).await?.is_empty() {
                return Err("Branchwechsel benötigt einen sauberen Arbeitsbaum, einschließlich anderer Projektdateien".into());
            }
            let args = if request.action == "branch" {
                let start = match request.revision.as_deref() {
                    Some(value) => Some(revision(&root, value).await?),
                    None => None,
                };
                if let Some(start) = start {
                    git(&root, &["switch", "-c", &name, &start]).await?;
                    return Ok(Value::Null);
                }
                vec!["switch", "-c", &name]
            } else {
                vec!["switch", &name]
            };
            git(&root, &args).await?;
            Ok(Value::Null)
        }
        "merge-base" => {
            let name = request.name.ok_or("Quell-Branch fehlt")?;
            if name.starts_with('-') || name == "HEAD" {
                return Err("Ungültiger Branchname".into());
            }
            git(&root, &["check-ref-format", &format!("refs/heads/{name}")]).await?;
            let head = revision(&root, "HEAD").await?;
            let incoming = revision(&root, &format!("refs/heads/{name}")).await?;
            if head == incoming {
                return Err("Beide Branches zeigen auf denselben Commit.".into());
            }
            let base = git(&root, &["merge-base", &head, &incoming])
                .await
                .map_err(|_| "Die Branches haben keine gemeinsame Basis.".to_string())?;
            if base.trim() == incoming {
                return Err("Der Quell-Branch ist bereits im aktuellen Branch enthalten.".into());
            }
            if let Some(path) = request.path.as_deref() {
                safe_file(&root, path)?;
                for commit in [base.trim(), incoming.as_str()] {
                    let entry = git(&root, &["ls-tree", "-z", commit, "--", path]).await?;
                    if !entry.starts_with("100644 blob ") && !entry.starts_with("100755 blob ") {
                        return Err(format!(
                            "{path} ist in der gemeinsamen Basis oder im Quell-Branch keine reguläre Datei."
                        ));
                    }
                }
            }
            Ok(json!({"head":head,"base":base.trim(),"incoming":incoming}))
        }
        "graph" => {
            if revision(&root, "HEAD").await.is_err() {
                return Ok(json!(""));
            }
            let count = format!("-{}", request.limit.unwrap_or(120).clamp(1, 5000));
            Ok(json!(
                git(
                    &root,
                    &[
                        "log",
                        "--all",
                        "--topo-order",
                        &count,
                        "--format=%H%x09%P%x09%D%x09%cI%x09%s"
                    ]
                )
                .await?
            ))
        }
        "show" => {
            let commit =
                revision(&root, request.revision.as_deref().ok_or("Revision fehlt")?).await?;
            let meta = git(&root, &["show", "-s", "--format=%an%x00%aI%x00%B", &commit]).await?;
            let mut parts = meta.splitn(3, '\0');
            let author = parts.next().unwrap_or_default();
            let date = parts.next().unwrap_or_default();
            let message = parts.next().unwrap_or_default().trim_end();
            let patch = git(
                &root,
                &[
                    "show",
                    "--format=",
                    "--patch",
                    "--no-color",
                    "--no-ext-diff",
                    "-m",
                    "--first-parent",
                    "-M",
                    &commit,
                ],
            )
            .await?;
            Ok(json!({"id":commit,"author":author,"date":date,"message":message,"patch":patch}))
        }
        "release-commits" => {
            if revision(&root, "HEAD").await.is_err() {
                return Ok(json!(""));
            }
            Ok(json!(
                git(
                    &root,
                    &[
                        "log",
                        "--all",
                        "--diff-filter=A",
                        "--format=%x00%H",
                        "--name-only",
                        "--",
                        "database/releases/",
                    ],
                )
                .await?
            ))
        }
        "delete-branch" => {
            let name = request.name.ok_or("Branchname fehlt")?;
            if name.starts_with('-') || !seeds::allowed_branch(&name) {
                return Err("Dieser Branch darf nicht gelöscht werden.".into());
            }
            git(&root, &["check-ref-format", &format!("refs/heads/{name}")]).await?;
            let default = git(
                &root,
                &[
                    "symbolic-ref",
                    "--quiet",
                    "--short",
                    "refs/remotes/origin/HEAD",
                ],
            )
            .await
            .ok();
            if default
                .as_deref()
                .and_then(|value| value.trim().strip_prefix("origin/"))
                == Some(name.as_str())
            {
                return Err("Der Standardbranch darf nicht gelöscht werden.".into());
            }
            git(&root, &["branch", "--delete", &name]).await?;
            Ok(Value::Null)
        }
        "merge-branch" => {
            let name = request.name.ok_or("Quell-Branch fehlt")?;
            if name.starts_with('-') || name == "HEAD" {
                return Err("Ungültiger Branchname".into());
            }
            git(&root, &["check-ref-format", &format!("refs/heads/{name}")]).await?;
            let incoming = revision(&root, &format!("refs/heads/{name}")).await?;
            if !git(&root, &["status", "--porcelain"]).await?.is_empty() {
                return Err("Vor dem Merge alle Änderungen committen oder sichern.".into());
            }
            git(&root, &["symbolic-ref", "--quiet", "HEAD"]).await?;
            let base = git(&root, &["merge-base", "HEAD", &incoming]).await?;
            if !git(
                &root,
                &[
                    "diff",
                    "--name-only",
                    "--no-renames",
                    "--diff-filter=MDT",
                    base.trim(),
                    &incoming,
                    "--",
                    "database/releases/",
                ],
            )
            .await?
            .is_empty()
            {
                return Err("Der Quell-Branch verändert bereits commitete Releases. Einen neuen Release anlegen.".into());
            }
            if let Err(error) = git(&root, &["merge", "--no-edit", &incoming]).await {
                if git(&root, &["rev-parse", "--verify", "MERGE_HEAD"])
                    .await
                    .is_ok()
                {
                    git(&root, &["merge", "--abort"]).await.map_err(|abort| {
                        format!("Merge fehlgeschlagen: {error}. Abbruch fehlgeschlagen: {abort}")
                    })?;
                }
                return Err(format!("Branch konnte nicht zusammengeführt werden. Konflikte im Dateieditor mit Drei-Wege-Merge auflösen: {error}"));
            }
            Ok(Value::Null)
        }
        "fetch" | "pull" | "push" => {
            if request.action != "fetch"
                && !git(&root, &["status", "--porcelain"]).await?.is_empty()
            {
                return Err("Bitte vor der Synchronisierung alle Änderungen committen oder außerhalb von l8db sichern.".into());
            }
            let result = match request.action.as_str() {
                "fetch" => {
                    let fetched = git(&root, &["fetch", "--prune", "origin"]).await;
                    if fetched.is_ok() {
                        let _ = git(&root, &["remote", "set-head", "origin", "--auto"]).await;
                    }
                    fetched
                }
                "pull" => git(&root, &["pull", "--ff-only"]).await,
                _ => {
                    let branch =
                        git(&root, &["symbolic-ref", "--quiet", "--short", "HEAD"]).await?;
                    git(&root, &["push", "--set-upstream", "origin", branch.trim()]).await
                }
            };
            result.map_err(|_| "Git-Synchronisierung fehlgeschlagen. Remote, Berechtigungen und Git-Anmeldung prüfen; Pull benötigt einen konfliktfreien Fast-forward.".to_string())?;
            Ok(Value::Null)
        }
        "remote" => {
            let Ok(url) = git(&root, &["remote", "get-url", "origin"]).await else {
                return Ok(json!({"configured": false}));
            };
            let url = url.trim();
            let remote = forge::parse_remote(url).ok();
            let integration = delivery::integration(&root).await?;
            let head = revision(&root, "HEAD").await.ok();
            let branch = git(&root, &["symbolic-ref", "--quiet", "--short", "HEAD"])
                .await
                .ok()
                .map(|value| value.trim().to_string());
            let (ahead, behind) = match (&integration, &head) {
                (Some(integration), Some(head)) => {
                    let counts = git(
                        &root,
                        &[
                            "rev-list",
                            "--left-right",
                            "--count",
                            &format!("{head}...{}", integration.commit),
                        ],
                    )
                    .await?;
                    let mut parts = counts
                        .split_whitespace()
                        .map(|value| value.parse::<u64>().unwrap_or(0));
                    (parts.next(), parts.next())
                }
                _ => (None, None),
            };
            Ok(json!({
                "configured": true,
                "identity": delivery::identity(url).ok(),
                "web": remote.as_ref().map(|remote| remote.web.clone()),
                "kind": remote.as_ref().and_then(|remote| remote.kind),
                "defaultBranch": integration.as_ref().map(|integration| integration.branch.clone()),
                "defaultCommit": integration.as_ref().map(|integration| integration.commit.clone()),
                "head": head,
                "branch": branch,
                "ahead": ahead,
                "behind": behind,
            }))
        }
        "between" => {
            let base = revision(&root, request.base.as_deref().ok_or("Basis fehlt")?).await?;
            let head = revision(&root, request.incoming.as_deref().ok_or("Quelle fehlt")?).await?;
            let start = git(&root, &["merge-base", &base, &head])
                .await
                .map_err(|_| "Die Branches haben keine gemeinsame Basis.".to_string())?;
            let output = git(
                &root,
                &[
                    "diff",
                    "--name-status",
                    "-z",
                    "--no-renames",
                    start.trim(),
                    &head,
                    "--",
                    "database/",
                ],
            )
            .await?;
            let mut parts = output.split('\0').filter(|part| !part.is_empty());
            let mut files = Vec::new();
            while let (Some(status), Some(path)) = (parts.next(), parts.next()) {
                if files.len() >= 2000 {
                    return Err("Zu viele geänderte Dateien".into());
                }
                files.push(json!({"status": status, "path": path}));
            }
            Ok(json!({"base": start.trim(), "head": head, "files": files}))
        }
        "merge" => {
            let values = [
                request.content.ok_or("Kundentext fehlt")?,
                request.base.ok_or("Basis fehlt")?,
                request.incoming.ok_or("Produkttext fehlt")?,
            ];
            if values.iter().any(|v| v.len() > LIMIT || v.contains('\0')) {
                return Err("Ungültiger Merge-Inhalt".into());
            }
            let dir = std::env::temp_dir().join(format!(
                "l8db-merge-{}-{}",
                std::process::id(),
                SERIAL.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir(&dir).map_err(|e| e.to_string())?;
            let result = async {
                for (name, value) in ["customer", "base", "product"].iter().zip(values.iter()) {
                    fs::write(dir.join(name), value).map_err(|e| e.to_string())?;
                }
                let output = tokio::time::timeout(
                    Duration::from_secs(30),
                    git_command()
                        .current_dir(&dir)
                        .args([
                            "merge-file",
                            "--diff3",
                            "-p",
                            "-L",
                            "Aktueller Branch",
                            "-L",
                            "Gemeinsame Basis",
                            "-L",
                            "Quell-Branch",
                            "customer",
                            "base",
                            "product",
                        ])
                        .stdin(Stdio::null())
                        .kill_on_drop(true)
                        .output(),
                )
                .await
                .map_err(|_| "Merge-Zeitlimit erreicht")?
                .map_err(git_spawn_error)?;
                let code = output.status.code().ok_or("Merge wurde abgebrochen")?;
                if !(0..=127).contains(&code) {
                    return Err(String::from_utf8_lossy(&output.stderr).into_owned());
                }
                let content = String::from_utf8(output.stdout).map_err(|e| e.to_string())?;
                Ok(json!({"content":content,"conflicts":code != 0}))
            }
            .await;
            if let Err(error) = tokio::fs::remove_dir_all(&dir).await {
                log::warn!("{}: {error}", dir.display());
            }
            result
        }
        "local-read" | "local-write" | "targets-write" => {
            let common = PathBuf::from(
                git(
                    &root,
                    &["rev-parse", "--path-format=absolute", "--git-common-dir"],
                )
                .await?
                .trim(),
            );
            let file = common.join("l8db-targets.json");
            if request.action == "targets-write" {
                team::write(
                    &root,
                    &common,
                    &request.content.ok_or("Inhalt fehlt")?,
                    request.expected.as_deref(),
                )?;
                return Ok(Value::Null);
            }
            if request.action == "local-read" {
                return Ok(json!(read(&file)?));
            }
            let content = request.content.ok_or("Inhalt fehlt")?;
            serde_json::from_str::<Value>(&content).map_err(|e| e.to_string())?;
            write(&file, &content, request.expected.as_deref())?;
            Ok(Value::Null)
        }
        _ => Err("Unbekannte Versionierungsaktion".into()),
    }
}

#[tauri::command]
pub async fn versioning_repository(request: Request) -> Result<Value, String> {
    handle(request).await
}

#[tauri::command]
pub async fn versioning_oracle_timeout(
    tx_id: String,
    milliseconds: u64,
    state: tauri::State<'_, crate::db::transaction::TransactionState>,
) -> Result<(), String> {
    state.versioning_oracle_timeout(&tx_id, milliseconds).await
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod browser_tests;

#[cfg(test)]
mod enterprise_tests;
