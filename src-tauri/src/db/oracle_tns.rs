use std::path::{Path, PathBuf};

const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_INCLUDE_DEPTH: u8 = 5;

#[derive(serde::Serialize, Clone, Debug, PartialEq)]
pub struct TnsEntry {
    pub alias: String,
    pub address: String,
    pub descriptor: String,
}

#[derive(serde::Serialize, Debug)]
pub struct TnsFile {
    pub path: String,
    pub active: bool,
    pub domain: Option<String>,
    pub directory: bool,
    pub entries: Vec<TnsEntry>,
}

fn without_comments(text: &str) -> String {
    text.lines()
        .map(|line| line.split('#').next().unwrap_or(""))
        .collect::<Vec<_>>()
        .join("\n")
}

fn statements(text: &str) -> Vec<(String, String)> {
    let text = without_comments(text);
    let mut found = Vec::new();
    let mut rest = text.as_str();
    while let Some((names, tail)) = rest.split_once('=') {
        let value = tail.trim_start();
        let end = if value.starts_with('(') {
            let mut depth = 0usize;
            value
                .char_indices()
                .find_map(|(index, ch)| {
                    match ch {
                        '(' => depth += 1,
                        ')' => depth = depth.saturating_sub(1),
                        _ => {}
                    }
                    (depth == 0).then_some(index + 1)
                })
                .unwrap_or(value.len())
        } else {
            value.find('\n').unwrap_or(value.len())
        };
        found.push((names.trim().to_string(), value[..end].trim().to_string()));
        rest = &value[end..];
    }
    found
}

fn values<'a>(descriptor: &'a str, key: &str) -> Vec<&'a str> {
    descriptor
        .split('(')
        .filter_map(|part| part.split_once('='))
        .filter(|(name, _)| name.trim().eq_ignore_ascii_case(key))
        .map(|(_, value)| {
            value
                .split(')')
                .next()
                .unwrap_or("")
                .trim()
                .trim_matches('"')
        })
        .filter(|value| !value.is_empty())
        .collect()
}

fn address(descriptor: &str) -> String {
    let hosts = values(descriptor, "HOST");
    let Some(host) = hosts.first() else {
        return String::new();
    };
    let port = values(descriptor, "PORT")
        .first()
        .copied()
        .unwrap_or("1521");
    let target = values(descriptor, "SERVICE_NAME")
        .first()
        .or(values(descriptor, "SID").first())
        .copied()
        .unwrap_or("");
    let more = hosts.len() - 1;
    let suffix = if more > 0 {
        format!(" +{more}")
    } else {
        String::new()
    };
    format!("{host}:{port}/{target}{suffix}")
}

fn read_text(path: &Path) -> Result<String, String> {
    let size = std::fs::metadata(path)
        .map_err(|error| format!("{}: {error}", path.display()))?
        .len();
    if size > MAX_FILE_BYTES {
        return Err(format!("{} ist zu groß.", path.display()));
    }
    std::fs::read(path)
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .map_err(|error| format!("{}: {error}", path.display()))
}

fn collect(path: &Path, depth: u8, entries: &mut Vec<TnsEntry>) -> Result<(), String> {
    for (names, value) in statements(&read_text(path)?) {
        if names.eq_ignore_ascii_case("ifile") {
            if depth < MAX_INCLUDE_DEPTH {
                let include = PathBuf::from(value.trim_matches(['"', '\'']));
                let include = path
                    .parent()
                    .map(|dir| dir.join(&include))
                    .unwrap_or(include);
                if let Err(error) = collect(&include, depth + 1, entries) {
                    log::warn!("tnsnames.ora: IFILE nicht lesbar: {error}");
                }
            }
            continue;
        }
        if !value.starts_with('(') {
            continue;
        }
        for alias in names.split(',').map(str::trim) {
            if !alias.is_empty() && !alias.contains(char::is_whitespace) {
                entries.push(TnsEntry {
                    alias: alias.to_string(),
                    address: address(&value),
                    descriptor: value.split_whitespace().collect::<Vec<_>>().join(" "),
                });
            }
        }
    }
    Ok(())
}

fn sqlnet(dir: &Path) -> (Option<String>, bool) {
    let Ok(text) = read_text(&dir.join("sqlnet.ora")) else {
        return (None, false);
    };
    let settings = statements(&text);
    let setting = |key: &str| {
        settings
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(key))
            .map(|(_, value)| value.trim_matches('"').to_string())
    };
    (
        setting("NAMES.DEFAULT_DOMAIN").filter(|domain| !domain.is_empty()),
        setting("NAMES.DIRECTORY_PATH").is_some_and(|path| path.to_uppercase().contains("LDAP")),
    )
}

fn load(path: &Path, active: bool) -> Result<TnsFile, String> {
    let mut entries = Vec::new();
    collect(path, 0, &mut entries)?;
    let (domain, directory) = path.parent().map(sqlnet).unwrap_or_default();
    Ok(TnsFile {
        path: path.to_string_lossy().into_owned(),
        active,
        domain,
        directory,
        entries,
    })
}

pub(super) fn network_dirs(client: &Path) -> Vec<PathBuf> {
    let mut dirs = vec![client.join("network").join("admin")];
    if client
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case("bin") || name.eq_ignore_ascii_case("lib"))
    {
        dirs.extend(
            client
                .parent()
                .map(|home| home.join("network").join("admin")),
        );
    }
    dirs
}

fn toad_dirs(program_files: &Path) -> Vec<PathBuf> {
    let Ok(children) = std::fs::read_dir(program_files.join("Quest Software")) else {
        return Vec::new();
    };
    let mut dirs: Vec<PathBuf> = children
        .flatten()
        .filter(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with("Toad for Oracle")
        })
        .map(|entry| entry.path())
        .collect();
    dirs.sort();
    dirs.reverse();
    dirs
}

#[derive(Default)]
struct RegistryDirs {
    admin: Vec<PathBuf>,
    homes: Vec<PathBuf>,
}

#[cfg(windows)]
fn registry_dirs() -> RegistryDirs {
    use crate::group_policy::{read_machine_key, RegistryValue};
    let mut dirs = RegistryDirs::default();
    for root in [r"SOFTWARE\ORACLE", r"SOFTWARE\WOW6432Node\ORACLE"] {
        let Ok(Some(key)) = read_machine_key(root) else {
            continue;
        };
        let homes = key
            .subkeys
            .iter()
            .filter_map(|name| read_machine_key(&format!(r"{root}\{name}")).ok().flatten());
        for (name, value) in std::iter::once(key.values.clone())
            .chain(homes.map(|home| home.values))
            .flatten()
        {
            let RegistryValue::Text(dir) = value else {
                continue;
            };
            if name.eq_ignore_ascii_case("TNS_ADMIN") {
                dirs.admin.push(PathBuf::from(dir));
            } else if name.eq_ignore_ascii_case("ORACLE_HOME") {
                dirs.homes
                    .push(PathBuf::from(dir).join("network").join("admin"));
            }
        }
    }
    dirs
}

#[cfg(not(windows))]
fn registry_dirs() -> RegistryDirs {
    RegistryDirs::default()
}

pub(super) fn other_tools_dirs() -> Vec<PathBuf> {
    let RegistryDirs { admin, homes } = registry_dirs();
    let mut dirs = admin;
    dirs.extend(homes);
    for var in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(root) = std::env::var_os(var) {
            dirs.extend(toad_dirs(Path::new(&root)));
        }
    }
    dirs
}

#[tauri::command(async)]
pub fn oracle_tns_files() -> Vec<TnsFile> {
    let used_by_client: Vec<PathBuf> = std::env::var_os("TNS_ADMIN")
        .map(|dir| vec![PathBuf::from(dir)])
        .or_else(|| {
            registry_dirs().admin.is_empty().then(|| {
                super::oracle::find_client_lib_dir()
                    .map(|dir| network_dirs(&dir))
                    .unwrap_or_default()
            })
        })
        .unwrap_or_default();
    let mut seen = std::collections::HashSet::new();
    let mut files = Vec::new();
    for path in super::oracle::tnsnames_candidates() {
        if !path.is_file() || !seen.insert(path.canonicalize().unwrap_or_else(|_| path.clone())) {
            continue;
        }
        let active = files.is_empty()
            && path
                .parent()
                .is_some_and(|dir| used_by_client.iter().any(|used| used == dir));
        match load(&path, active) {
            Ok(file) => files.push(file),
            Err(error) => log::warn!("tnsnames.ora: {error}"),
        }
    }
    files
}

#[tauri::command(async)]
pub fn oracle_read_tns_file(path: PathBuf) -> Result<TnsFile, String> {
    load(&path, false)
}

#[tauri::command(async)]
pub fn oracle_use_client_dir(path: PathBuf) -> Result<(), String> {
    super::oracle::use_client_lib_dir(&path)
}

#[tauri::command(async)]
pub fn oracle_client_download_bytes() -> Option<u64> {
    let file = if cfg!(windows) {
        PathBuf::from(std::env::var_os("USERPROFILE")?)
            .join("l8db-ic")
            .join("ic.zip")
    } else {
        PathBuf::from("/tmp/l8db-ic/ic.dmg")
    };
    std::fs::metadata(file).ok().map(|meta| meta.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: &str = "# comment = (ignored)\nORCL_TEST, orcl_alt =\n  (DESCRIPTION =\n    (ADDRESS = (PROTOCOL = TCP)(HOST = db.example.com)(PORT = 1521)) # inline\n    (CONNECT_DATA = (SERVER = DEDICATED)(SERVICE_NAME = ORCL)))\nIFILE = more.ora\nOLD.WORLD=(DESCRIPTION=(ADDRESS=(HOST=old.example.com))(CONNECT_DATA=(SID=OLD)))\nRAC=(DESCRIPTION=(ADDRESS_LIST=(ADDRESS=(HOST=a.example.com)(PORT=1600))(ADDRESS=(HOST=b.example.com)(PORT=1600)))(CONNECT_DATA=(SERVICE_NAME=RAC)))\n";

    #[test]
    fn reads_addresses_includes_and_sqlnet() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("tnsnames.ora"), FILE).unwrap();
        std::fs::write(
            dir.path().join("more.ora"),
            "IFILE=tnsnames.ora\nMORE=(DESCRIPTION=(ADDRESS=(HOST=more.example.com)(PORT=1))(CONNECT_DATA=(SERVICE_NAME=M)))",
        )
        .unwrap();
        std::fs::write(
            dir.path().join("sqlnet.ora"),
            "NAMES.DEFAULT_DOMAIN = world\nNAMES.DIRECTORY_PATH= (TNSNAMES, LDAP)\n",
        )
        .unwrap();
        let file = load(&dir.path().join("tnsnames.ora"), true).unwrap();
        assert_eq!(file.domain.as_deref(), Some("world"));
        assert!(file.directory);
        let find = |alias: &str| {
            file.entries
                .iter()
                .find(|entry| entry.alias == alias)
                .map(|entry| entry.address.as_str())
        };
        assert_eq!(find("ORCL_TEST"), Some("db.example.com:1521/ORCL"));
        assert_eq!(find("orcl_alt"), Some("db.example.com:1521/ORCL"));
        assert_eq!(find("OLD.WORLD"), Some("old.example.com:1521/OLD"));
        assert_eq!(find("RAC"), Some("a.example.com:1600/RAC +1"));
        assert_eq!(find("MORE"), Some("more.example.com:1/M"));
    }

    #[test]
    fn broken_files_do_not_panic() {
        assert!(statements("A = (DESCRIPTION = (HOST = x").len() == 1);
        assert!(statements(")))= = =(\n#").len() <= 3);
        assert_eq!(address("(DESCRIPTION=)"), "");
    }

    #[test]
    fn finds_the_admin_folder_of_a_full_client_and_toad() {
        let dirs = network_dirs(Path::new("/oracle/home/bin"));
        assert!(dirs.contains(&PathBuf::from("/oracle/home/network/admin")));
        assert_eq!(
            network_dirs(Path::new("/oracle/instantclient_23_8")).len(),
            1
        );
        let root = tempfile::tempdir().unwrap();
        let toad = root
            .path()
            .join("Quest Software")
            .join("Toad for Oracle 16.1");
        std::fs::create_dir_all(&toad).unwrap();
        std::fs::create_dir_all(root.path().join("Quest Software").join("Spotlight")).unwrap();
        assert_eq!(toad_dirs(root.path()), vec![toad]);
    }

    #[test]
    fn large_files_stay_fast() {
        let text: String = (0..5_000)
            .map(|index| {
                format!("DB{index} =\n  (DESCRIPTION =\n    (ADDRESS = (PROTOCOL = TCP)(HOST = db{index}.example.com)(PORT = 1521))\n    (CONNECT_DATA = (SERVICE_NAME = S{index})))\n")
            })
            .collect();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tnsnames.ora");
        std::fs::write(&path, text).unwrap();
        let started = std::time::Instant::now();
        let file = load(&path, true).unwrap();
        let elapsed = started.elapsed();
        println!("tnsnames.ora with 5000 entries: {elapsed:?}");
        assert_eq!(file.entries.len(), 5_000);
        assert!(elapsed.as_millis() < 1_500, "{elapsed:?}");
    }
}
