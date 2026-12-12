# Fast Inner-Loop Iteration & Testing

Tighten the edit -> compile -> test feedback loop so the agent does not burn context waiting on full `cargo build` cycles.

## Choosing an Iteration Strategy

| Tool | Maturity | Platforms | Mechanism |
| :--- | :--- | :--- | :--- |
| **`bacon` + `cargo-nextest`** | Production-ready (Default) | All | Background check/clippy watcher + isolated per-process test runner |
| **`rustc_codegen_cranelift`** | Preview (Nightly) | Linux, macOS, Windows x86_64 | Cranelift codegen backend for faster debug builds |
| **`blaze`** (`indexable-inc/blaze`, ex-`ra-jit`) | Experimental | macOS Apple Silicon, Linux x86_64/ARM64 (no Windows/Intel Mac) | Compiles changed functions from `rust-analyzer` MIR via Cranelift/LLVM tiers |
| **`relax`** (`makepad/relax`) | Experimental | Linux / macOS | Live Rust JIT + runtime hot-patching into running process |

---

## 1. Default Production Loop: `bacon` + `cargo-nextest`

- **Background Watcher (`bacon`):**
  ```bash
  bacon clippy   # or `bacon test`
  ```
- **Isolated Test Runner (`cargo-nextest`):**
  Runs each test in its own OS process, isolates leaks/flaky tests, and emits clean failure summaries.
  ```bash
  cargo nextest run
  ```
  *Important:* `cargo-nextest` does not run doctests. Always run `cargo test --doc` separately when doctests exist.

---

## 2. `blaze` (`indexable-inc/blaze`, formerly `ra-jit`)

`ra-jit` was renamed to **`blaze`** in late October 2026. It bypasses traditional `cargo`/`rustc` overhead for incremental edits by compiling from `rust-analyzer` MIR via Cranelift/LLVM tiers.

- **Install (manages its own toolchain):**
  ```bash
  curl -fsSL https://ix.dev/blaze | sh
  # or canary:
  curl -fsSL https://ix.dev/blaze | sh -s -- --channel canary
  ```
- **Usage (drop-in for Cargo commands):**
  ```bash
  blaze check
  blaze build
  blaze test
  blaze run
  blaze clean
  ```
- **Fallback rule:** If `blaze` hits an unsupported macro/feature or you are on Windows/Intel Mac, fall back to `cargo check` / `cargo nextest run`.

---

## 3. `relax` (`makepad/relax`)

Experimental Rust JIT compiler and live-patching runtime from the Makepad ecosystem. Compiles Cargo packages straight from source without `rustc`/LLVM/external linker in the loop, optimizing hot paths and patching edits into the running process.

- **Setup (from source):**
  ```bash
  git clone https://github.com/makepad/relax.git
  cd relax
  # On Linux, install Makepad system deps if needed: ./tools/linux_deps.sh
  ```
- **Live Test Loop:**
  ```bash
  relax test <package-name> --test <test-name> --live
  ```
- **When to use:** Interactive/UI/Makepad inner loops where hot-patching a running process saves repeated restarts.

---

## 4. `rustc_codegen_cranelift` (Fast Debug Codegen)

Replaces LLVM with Cranelift for `dev` profile builds on nightly:

```bash
rustup component add rustc-codegen-cranelift-preview --toolchain nightly
CARGO_PROFILE_DEV_CODEGEN_BACKEND=cranelift cargo +nightly build -Zcodegen-backend
```

---

## 5. Deep Verification & Workspace Scaling

- **Coverage feedback (`cargo-llvm-cov`):**
  ```bash
  cargo llvm-cov --all-features --workspace --json
  ```
  Feed uncovered lines back to the agent instead of guessing what to test.
- **Mutation testing (`cargo-mutants`):**
  ```bash
  cargo mutants --in-diff <git-diff-or-crate>
  ```
  Verifies agent-written tests actually fail when logic is mutated.
- **Monorepo feature unification (`cargo-hakari`):**
  Generates a `workspace-hack` crate so Cargo does not recompile shared dependencies with divergent feature sets.
- **Dead dependency pruning (`cargo-machete`):**
  ```bash
  cargo machete
  ```
