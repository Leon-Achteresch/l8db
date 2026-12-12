# Idiomatic Rust, Clippy Lints & Safety Gates

AI agents often produce Rust that compiles but hides panics (`.unwrap()`), unreadable boolean flags, silent lossy `as` casts, or undocumented `unsafe` blocks. Enforce these rules mechanically via `clippy.toml` and `Cargo.toml` `[lints]`.

## 1. `BeautifulRust` (`morganlinton/BeautifulRust`)

`BeautifulRust` provides agent skills (`rust-best-practices`, `rust-review`, `rust-port`) plus a tested Clippy + lints configuration. Ready-to-copy templates live in `assets/clippy.toml` and `assets/lints.toml`.

### Key Enforced Rules
1. **No boolean parameters (`max-fn-params-bools = 0`):**
   - Bad: `sync(true, false)`
   - Good: `enum Mode { Full, Incremental }`, `sync(Mode::Full)`
2. **No `.unwrap()` / `.expect()` in production:**
   - Allowed in tests via `allow-unwrap-in-tests = true`, `allow-expect-in-tests = true`, `allow-print-in-tests = true` in `clippy.toml`.
   - Production code propagates errors with `?` and `thiserror`/`anyhow`.
3. **Mandatory `// SAFETY:` comments:**
   - Every `unsafe` block must explain the exact invariants upheld (`undocumented_unsafe_blocks = "deny"`).
4. **Mandatory `reason = "..."` on lint suppressions:**
   - Never silence Clippy without justification (`allow_attributes_without_reason = "deny"`).
5. **No silent lossy numeric casts:**
   - Prefer `TryFrom` / `try_into()` over `as` (`cast_possible_truncation`, `cast_sign_loss`, `cast_lossless`).

---

## 2. Supply-Chain & Undefined Behavior Gates

- **Supply-chain & license policy (`cargo-deny`):**
  ```bash
  cargo deny check
  ```
  Prevents agents from adding unvetted crates, duplicate versions, or incompatible licenses.
- **Vulnerability check (`cargo-audit`):**
  ```bash
  cargo audit
  ```
- **Undefined behavior check (`miri`) for `unsafe` code:**
  ```bash
  cargo +nightly miri test
  ```
  Run whenever `unsafe` blocks, raw pointers, or custom concurrency primitives are added or modified.
