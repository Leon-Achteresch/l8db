use std::alloc::{GlobalAlloc, Layout};
use std::ffi::OsStr;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

const LARGE_FREE: usize = 1024 * 1024;
const TRIM_QUIET: Duration = Duration::from_secs(2);
const TRIM_MAX_WAITS: u32 = 15;

static LARGE_FREES: AtomicUsize = AtomicUsize::new(0);
static TRIM_ARMED: AtomicBool = AtomicBool::new(false);
static TRIMS: AtomicUsize = AtomicUsize::new(0);
static TRIMMER: OnceLock<std::thread::Thread> = OnceLock::new();

extern "C" {
    fn mi_collect(force: bool);
}

pub struct TrimmingAllocator;

#[cold]
fn request_trim() {
    LARGE_FREES.fetch_add(1, Ordering::Relaxed);
    if let Some(trimmer) = TRIMMER.get() {
        if !TRIM_ARMED.swap(true, Ordering::AcqRel) {
            trimmer.unpark();
        }
    }
}

// SAFETY: every method forwards its arguments unchanged to MiMalloc, which upholds GlobalAlloc
unsafe impl GlobalAlloc for TrimmingAllocator {
    // SAFETY: the caller's layout goes unchanged to MiMalloc::alloc
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        mimalloc::MiMalloc.alloc(layout)
    }
    // SAFETY: the caller's layout goes unchanged to MiMalloc::alloc_zeroed
    unsafe fn alloc_zeroed(&self, layout: Layout) -> *mut u8 {
        mimalloc::MiMalloc.alloc_zeroed(layout)
    }
    // SAFETY: ptr came from MiMalloc via the methods above with this same layout
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        if layout.size() >= LARGE_FREE {
            request_trim();
        }
        mimalloc::MiMalloc.dealloc(ptr, layout)
    }
    // SAFETY: ptr came from MiMalloc via the methods above, layout and size pass through unchanged
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        mimalloc::MiMalloc.realloc(ptr, layout, size)
    }
}

fn trim_when_quiet() {
    loop {
        while !TRIM_ARMED.load(Ordering::Acquire) {
            std::thread::park();
        }
        for _ in 0..TRIM_MAX_WAITS {
            let seen = LARGE_FREES.load(Ordering::Relaxed);
            std::thread::sleep(TRIM_QUIET);
            if LARGE_FREES.load(Ordering::Relaxed) == seen {
                break;
            }
        }
        TRIM_ARMED.store(false, Ordering::Release);
        // SAFETY: mi_collect takes no pointers and may be called from any thread
        unsafe { mi_collect(true) };
        TRIMS.fetch_add(1, Ordering::Release);
    }
}

pub fn start_trimmer() {
    let spawned = std::thread::Builder::new()
        .name("memory-trim".into())
        .stack_size(128 * 1024)
        .spawn(trim_when_quiet);
    match spawned {
        Ok(handle) => {
            TRIMMER.get_or_init(|| handle.thread().clone());
        }
        Err(error) => log::warn!("memory trimmer not started: {error}"),
    }
}

pub fn std_command(program: impl AsRef<OsStr>) -> std::process::Command {
    #[allow(unused_mut, reason = "only the Windows branch sets creation flags")]
    let mut command = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;

        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

pub fn command(program: impl AsRef<OsStr>) -> tokio::process::Command {
    tokio::process::Command::from(std_command(program))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    fn churn(size: usize, blocks: usize) {
        let layout = Layout::from_size_align(size, 16).unwrap();
        for _ in 0..blocks {
            // SAFETY: every block is written within its layout and freed once with that same layout
            unsafe {
                let block = TrimmingAllocator.alloc(layout);
                assert!(!block.is_null());
                block.write_bytes(1, size);
                TrimmingAllocator.dealloc(block, layout);
            }
        }
    }

    #[test]
    fn large_frees_trigger_one_trim_after_a_quiet_period_and_small_ones_none() {
        start_trimmer();
        let before = TRIMS.load(Ordering::Acquire);
        churn(4 * 1024, 100_000);
        assert_eq!(LARGE_FREES.load(Ordering::Relaxed), 0);
        assert!(!TRIM_ARMED.load(Ordering::Acquire));
        let started = Instant::now();
        churn(LARGE_FREE, 256);
        assert_eq!(LARGE_FREES.load(Ordering::Relaxed), 256);
        assert_eq!(TRIMS.load(Ordering::Acquire), before);
        while TRIMS.load(Ordering::Acquire) == before {
            assert!(started.elapsed() < TRIM_QUIET * 4, "trim did not run");
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(started.elapsed() >= TRIM_QUIET);
        std::thread::sleep(TRIM_QUIET + Duration::from_millis(500));
        assert_eq!(TRIMS.load(Ordering::Acquire), before + 1);
        assert!(!TRIM_ARMED.load(Ordering::Acquire));
    }

    fn probe() -> (&'static str, &'static [&'static str]) {
        #[cfg(windows)]
        {
            (
                "powershell.exe",
                &[
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    r#"Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class ConsoleProbe { [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow(); }'; if ([ConsoleProbe]::GetConsoleWindow() -ne [IntPtr]::Zero) { exit 99 }; [Console]::Out.Write('background'); [Console]::Error.Write('stderr'); exit 7"#,
                ],
            )
        }
        #[cfg(not(windows))]
        {
            (
                "sh",
                &["-c", "printf background; printf stderr >&2; exit 7"],
            )
        }
    }

    fn assert_output(output: std::process::Output) {
        assert_eq!(output.status.code(), Some(7));
        assert_eq!(output.stdout, b"background");
        assert_eq!(output.stderr, b"stderr");
    }

    #[test]
    fn every_production_spawn_goes_through_this_module() {
        fn visit(dir: &std::path::Path, offenders: &mut Vec<String>) {
            for entry in std::fs::read_dir(dir).unwrap().flatten() {
                let path = entry.path();
                let name = path.file_name().unwrap().to_string_lossy().to_string();
                if path.is_dir() {
                    visit(&path, offenders);
                } else if name.ends_with(".rs")
                    && name != "process.rs"
                    && !name.ends_with("tests.rs")
                    && std::fs::read_to_string(&path)
                        .unwrap()
                        .contains("Command::new(")
                {
                    offenders.push(path.display().to_string());
                }
            }
        }
        let mut offenders = Vec::new();
        visit(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("src")
                .as_path(),
            &mut offenders,
        );
        assert!(
            offenders.is_empty(),
            "use crate::process::command: {offenders:?}"
        );
    }

    #[test]
    fn sync_command_preserves_output_and_status_without_a_windows_console() {
        let (program, args) = probe();
        assert_output(std_command(program).args(args).output().unwrap());
    }

    #[tokio::test]
    async fn async_command_preserves_output_and_status_without_a_windows_console() {
        let (program, args) = probe();
        assert_output(command(program).args(args).output().await.unwrap());
    }
}
