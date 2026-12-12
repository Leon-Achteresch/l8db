# Build Caching & `./target` Disk Hygiene

Choose **one** `RUSTC_WRAPPER` strategy. Stacking wrappers breaks builds or silently bypasses caching.

## Compatibility & Conflict Matrix

| Tool | Mechanism | Can combine with `kache`? | Best For |
| :--- | :--- | :--- | :--- |
| **`kache`** | `RUSTC_WRAPPER` (content-addressed BLAKE3, hardlinks/reflinks, S3) | — | Cross-checkout, cross-machine, & CI artifact sharing |
| **`cargo-steward`** | `cargo` subcommand + `rustc-wrapper` + CoW worktree warm starts | **No** (both set `RUSTC_WRAPPER`) | Parallel AI agents across multiple `git` worktrees |
| **`cargo-gc`** | `cargo` subcommand wrapper (`cargo gc <cmd>`) | **Yes** (global cache + local `./target` compaction) | Single-worktree long agent loops where `./target` swells |
| **`Swatinem/rust-cache`** | GitHub Actions step (`v2`) | **No** (use `kache-action@v1` if using `kache` in CI) | Standard GitHub Actions CI without external S3 |
| **`mold` / `lld`** | Linker (`-C link-arg=-fuse-ld=mold`) | **Yes** | Cutting link time on Linux/macOS |

---

## 1. `kache` (`kunobi-ninja/kache`)

Zero-copy, content-addressed build cache for Rust, C/C++, and CUDA using BLAKE3 hashes of normalized compiler invocations.

- **Install:**
  ```bash
  mise use -g github:kunobi-ninja/kache@latest
  # or (requires Rust 1.95+):
  cargo install kache --locked
  ```
- **Setup & Verify:**
  ```bash
  kache init
  kache doctor --probe
  ```
- **Inspect & Maintain:**
  ```bash
  kache stats --full
  kache explain
  kache clean
  ```
- **CI (`kache-action`):**
  ```yaml
  - uses: kunobi-ninja/kache-action@v1
  ```

---

## 2. `cargo-steward` (`0xdoublesharp/cargo-steward`)

Bounded-disk Cargo subcommand + `rustc-wrapper` built for developers and AI agents operating across multiple `git` worktrees (CoW warm starts, scratch volumes, automatic cleanup).

- **Install & Setup (requires Rust 1.89+):**
  ```bash
  cargo install cargo-steward
  cargo steward setup
  cargo steward doctor
  cargo steward skill install   # installs agent skill
  ```
- **Worktree Lifecycle:**
  ```bash
  cargo steward status --sizes
  cargo steward gc --apply
  cargo steward pin /path/to/build-dir
  cargo steward remove --worktree ../app-fix --apply
  git worktree remove ../app-fix
  ```

---

## 3. `cargo-gc` (`leostera/cargo-gc`)

Autocompactable `./target` manager that purges obsolete build units across repeated commits (up to 92% disk savings in multi-commit agent loops). Includes `skills/cargo-gc/SKILL.md`.

- **Install (requires Rust 1.89+):**
  ```bash
  cargo install --git https://github.com/leostera/cargo-gc --locked
  ```
- **Usage (prepend `cargo gc` to Cargo commands):**
  ```bash
  cargo gc build --release
  cargo gc test
  cargo gc clippy --all-targets
  cargo gc nextest run
  ```
- **Reclaim bloated `./target`:**
  ```bash
  cargo gc --unused --dry-run
  cargo gc --unused
  ```
  Control retention with `-k, --keep <N>` or `CARGO_GC_KEEP`.

---

## 4. `Swatinem/rust-cache` (GitHub Actions CI)

Standard GitHub Actions cache for `~/.cargo` and `target/` keyed on `Cargo.lock`, `Cargo.toml`, and `rustc` version.

```yaml
steps:
  - uses: actions/checkout@v4
  - uses: dtolnay/rust-toolchain@stable
  - uses: Swatinem/rust-cache@v2
  - run: cargo test --locked
```

*Rule:* Always place `Swatinem/rust-cache@v2` **after** `dtolnay/rust-toolchain` so the cache key captures the active `rustc` version. Pin nightly dates if using nightly.

---

## 5. Fast Linker (`mold` / `lld`)

In `.cargo/config.toml` (Linux x86_64/ARM64 with `mold` installed):

```toml
[target.x86_64-unknown-linux-gnu]
linker = "clang"
rustflags = ["-C", "link-arg=-fuse-ld=mold"]
```
