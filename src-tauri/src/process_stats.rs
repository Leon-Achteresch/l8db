use serde::Serialize;
use std::collections::HashSet;
use std::sync::Mutex;
use sysinfo::{MemoryRefreshKind, Pid, ProcessRefreshKind, ProcessesToUpdate, System};
use tauri::{Manager, Runtime};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessStats {
    pub memory_bytes: u64,
    pub host_memory_bytes: u64,
    pub footprint_bytes: Option<u64>,
    pub host_footprint_bytes: Option<u64>,
    pub cpu_percent: Option<f32>,
    pub host_cpu_percent: Option<f32>,
    pub processes: u32,
    pub windows: u32,
    pub total_memory_bytes: u64,
    pub cores: u32,
}

static SYSTEM: Mutex<Option<System>> = Mutex::new(None);

#[tauri::command]
pub async fn process_stats<R: Runtime>(app: tauri::AppHandle<R>) -> Result<ProcessStats, String> {
    let windows = u32::try_from(app.webview_windows().len()).unwrap_or(u32::MAX);
    let stats = tauri::async_runtime::spawn_blocking(sample)
        .await
        .map_err(|error| error.to_string())??;
    Ok(ProcessStats { windows, ..stats })
}

pub fn sample() -> Result<ProcessStats, String> {
    let mut guard = SYSTEM
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let first = guard.is_none();
    if first {
        *guard = Some(System::new().map_err(|error| error.to_string())?);
    }
    let Some(system) = guard.as_mut() else {
        return Err("Prozessdaten nicht verfügbar".into());
    };
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing()
            .with_memory()
            .with_cpu()
            .without_tasks(),
    );
    system.refresh_memory_specifics(MemoryRefreshKind::nothing().with_ram());
    let own = Pid::from_u32(std::process::id());
    let own_u32 = own.as_u32();
    let mut members = HashSet::from([own]);
    let mut first_pass = true;
    loop {
        let before = members.len();
        for (pid, process) in system.processes() {
            if members.contains(pid) || process.thread_kind().is_some() {
                continue;
            }
            let child = process.parent().is_some_and(|parent| {
                members.contains(&parent)
                    && system
                        .process(parent)
                        .is_some_and(|parent| process.start_time() >= parent.start_time())
            });
            if child || (first_pass && responsible_for(pid.as_u32()) == Some(own_u32)) {
                members.insert(*pid);
            }
        }
        first_pass = false;
        if members.len() == before {
            break;
        }
    }
    let mut memory_bytes = 0;
    let mut host_memory_bytes = 0;
    let mut footprint_bytes = Some(0);
    let mut host_footprint_bytes = None;
    let mut cpu = 0.0;
    let mut host_cpu = 0.0;
    let mut processes = 0;
    for pid in &members {
        if let Some(process) = system.process(*pid) {
            let bytes = footprint(pid.as_u32());
            if *pid == own {
                host_memory_bytes = process.memory();
                host_footprint_bytes = bytes;
                host_cpu = process.cpu_usage();
            }
            memory_bytes += process.memory();
            footprint_bytes = footprint_bytes.zip(bytes).map(|(sum, bytes)| sum + bytes);
            cpu += process.cpu_usage();
            processes += 1;
        }
    }
    Ok(ProcessStats {
        memory_bytes,
        host_memory_bytes,
        footprint_bytes,
        host_footprint_bytes,
        cpu_percent: (!first).then_some(cpu),
        host_cpu_percent: (!first).then_some(host_cpu),
        processes,
        windows: 0,
        total_memory_bytes: system.total_memory(),
        cores: std::thread::available_parallelism()
            .map(|count| count.get() as u32)
            .unwrap_or(0),
    })
}

#[cfg(target_os = "macos")]
fn responsible_for(pid: u32) -> Option<u32> {
    use std::sync::OnceLock;
    // SAFETY: matches the libSystem prototype pid_t responsibility_get_pid_responsible_for_pid(pid_t)
    type Responsible = unsafe extern "C" fn(libc::pid_t) -> libc::pid_t;
    static FUNCTION: OnceLock<Option<Responsible>> = OnceLock::new();
    let function = FUNCTION.get_or_init(|| {
        // SAFETY: RTLD_DEFAULT plus a NUL-terminated C string literal is a valid dlsym lookup
        let symbol = unsafe {
            libc::dlsym(
                libc::RTLD_DEFAULT,
                c"responsibility_get_pid_responsible_for_pid".as_ptr(),
            )
        };
        if symbol.is_null() {
            return None;
        }
        // SAFETY: symbol is the non-null address of the libSystem function typed as Responsible
        Some(unsafe { std::mem::transmute::<*mut libc::c_void, Responsible>(symbol) })
    });
    // SAFETY: the function only takes a pid by value and returns a pid, no caller memory is touched
    let responsible = unsafe { function.as_ref()?(pid as libc::pid_t) };
    (responsible > 0).then_some(responsible as u32)
}

#[cfg(target_os = "macos")]
fn footprint(pid: u32) -> Option<u64> {
    let mut info = std::mem::MaybeUninit::<libc::rusage_info_v2>::zeroed();
    // SAFETY: info is a writable rusage_info_v2 buffer, the size RUSAGE_INFO_V2 tells the kernel to fill
    let result = unsafe {
        libc::proc_pid_rusage(
            pid as libc::c_int,
            libc::RUSAGE_INFO_V2,
            info.as_mut_ptr().cast::<libc::rusage_info_t>(),
        )
    };
    if result != 0 {
        return None;
    }
    // SAFETY: info started zeroed (a valid all-integer value) and proc_pid_rusage returned 0
    Some(unsafe { info.assume_init() }.ri_phys_footprint)
}

#[cfg(not(target_os = "macos"))]
fn footprint(_pid: u32) -> Option<u64> {
    None
}

#[cfg(not(target_os = "macos"))]
fn responsible_for(_pid: u32) -> Option<u32> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[test]
    fn samples_own_process_tree_quickly() {
        let first = sample().unwrap();
        assert!(first.memory_bytes > 0);
        #[cfg(target_os = "macos")]
        assert!(first
            .footprint_bytes
            .is_some_and(|bytes| bytes > 0 && bytes <= first.total_memory_bytes));
        #[cfg(not(target_os = "macos"))]
        assert!(first.footprint_bytes.is_none());
        assert!(first.processes >= 1);
        assert!(first.host_memory_bytes > 0 && first.host_memory_bytes <= first.memory_bytes);
        #[cfg(target_os = "macos")]
        assert!(first
            .host_footprint_bytes
            .zip(first.footprint_bytes)
            .is_some_and(|(host, total)| host > 0 && host <= total));
        assert!(first.cpu_percent.is_none());
        assert!(first.host_cpu_percent.is_none());
        assert_eq!(first.windows, 0);
        assert!(first.total_memory_bytes >= first.memory_bytes);
        assert!(first.cores >= 1);
        let mut timings = Vec::new();
        for _ in 0..11 {
            let started = Instant::now();
            let next = sample().unwrap();
            timings.push(started.elapsed().as_secs_f64() * 1000.0);
            assert!(next.cpu_percent.is_some_and(|cpu| cpu >= 0.0));
            assert!(next
                .host_cpu_percent
                .zip(next.cpu_percent)
                .is_some_and(|(host, total)| host >= 0.0 && host <= total));
        }
        timings.sort_by(f64::total_cmp);
        let median = timings[timings.len() / 2];
        let p95 = timings[timings.len() - 1];
        eprintln!("process_stats median {median:.1} ms, max {p95:.1} ms");
        assert!(median < 150.0, "median {median} ms");
        assert!(p95 < 400.0, "p95 {p95} ms");
        #[cfg(unix)]
        counts_child_tree_and_drops_exited_children();
    }

    #[cfg(unix)]
    fn counts_child_tree_and_drops_exited_children() {
        const CHILDREN: u32 = 40;
        let before = sample().unwrap();
        let mut children: Vec<_> = (0..CHILDREN)
            .map(|_| {
                crate::process::std_command("sleep")
                    .arg("30")
                    .spawn()
                    .unwrap()
            })
            .collect();
        let mut timings = Vec::new();
        let mut during = None;
        for _ in 0..11 {
            let started = Instant::now();
            let next = sample().unwrap();
            timings.push(started.elapsed().as_secs_f64() * 1000.0);
            during = Some(next);
        }
        let during = during.unwrap();
        for child in &mut children {
            child.kill().unwrap();
            child.wait().unwrap();
        }
        let after = sample().unwrap();
        timings.sort_by(f64::total_cmp);
        let median = timings[timings.len() / 2];
        let p95 = timings[timings.len() - 1];
        eprintln!(
            "process_stats with {CHILDREN} children: median {median:.1} ms, max {p95:.1} ms, processes {} -> {} -> {}",
            before.processes, during.processes, after.processes
        );
        assert!(during.processes > CHILDREN);
        assert!(median < 150.0, "median {median} ms");
        assert!(p95 < 400.0, "p95 {p95} ms");
        let guard = SYSTEM
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let system = guard.as_ref().unwrap();
        let retained = children
            .iter()
            .filter(|child| system.process(Pid::from_u32(child.id())).is_some())
            .count();
        assert_eq!(retained, 0, "exited children still retained");
    }
}
