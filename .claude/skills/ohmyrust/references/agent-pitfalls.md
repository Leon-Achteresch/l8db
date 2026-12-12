# Rust AI Agent Pitfalls & Guardrails

AI coding agents often write Rust that compiles on the third retry by brute-forcing the borrow checker or blocking async executors. Avoid these traps:

## 1. Fighting the Borrow Checker with `.clone()` & `Arc<Mutex<T>>`

- **Pitfall:** Injecting `.clone()`, `Rc`, or `Arc<Mutex<T>>` everywhere to silence lifetime errors.
- **Rule:** Restructure ownership first. Accept borrowed slices (`&str`, `&[T]`) in function parameters instead of owned `String`/`Vec<T>`. Return owned types only when constructing new data. Justify `Arc<Mutex<T>>` explicitly when true cross-task shared mutable state is required.

## 2. Blocking the Async Executor (`tokio`)

- **Pitfall:** Calling `std::fs::*`, `std::thread::sleep`, `reqwest::blocking`, or heavy CPU loops inside `async fn`, or holding `std::sync::MutexGuard` across `.await`.
- **Rule:**
  - Use `tokio::fs`, `tokio::time::sleep`, or `tokio::task::spawn_blocking` for blocking/CPU work.
  - Enforce `await_holding_lock = "deny"` in `[lints.clippy]`.
  - Prefer `tokio::sync::Mutex` only when a lock must be held across `.await`; otherwise drop `std::sync::MutexGuard` before `.await`.

## 3. Dependency & Feature Bloat

- **Pitfall:** Adding `tokio = { version = "1", features = ["full"] }` in libraries, leaving unused crates in `Cargo.toml`, or compiling duplicate feature sets in workspaces.
- **Rule:**
  - Enable only needed features in libraries (`default-features = false` where practical).
  - Run `cargo machete` to prune unused dependencies.
  - In multi-crate workspaces, use `cargo-hakari` to unify feature flags into a workspace-hack crate and cut rebuilds.

## 4. Weak Error Types & Silent Panics

- **Pitfall:** Returning `Box<dyn std::error::Error>` from library APIs or calling `.unwrap()` / indexing `slice[i]` on untrusted input.
- **Rule:** Libraries expose structured `thiserror` enums; binaries/CLIs use `anyhow` with `.context(...)`. Use `.get(...)` or pattern matching instead of unchecked indexing.

## 5. Coverage & Mutation Blind Spots

- **Pitfall:** Writing tests that only exercise the happy path, leaving error branches untested.
- **Rule:** Run `cargo llvm-cov --json` to inspect uncovered lines and write targeted tests. For critical state machines or parsers, run `cargo mutants` to verify tests actually catch logic inversions.

## 6. Boundary Audit & Receipt Discipline (Anneal-Inspired)

- **Pitfall:** Treating passing `gate` or `// SAFETY:` comments at face value when `unsafe`, FFI (`extern "C"`), `asm!`, `--skip`, or rule waivers are present.
- **Rule:**
  - Run `ohmyrust gate --receipt` and inspect `.ohmyrust/receipt.json` with `ohmyrust inspect` (or `ohmyrust inspect --diff <base> <head>`).
  - If `receipt.tainted` is `true` or `unsafe` / `ffi_extern` / `inline_asm` > 0, treat `// SAFETY:` comments as untrusted claims and verify preconditions/invariants in a fresh read-only subagent without conversation history.
