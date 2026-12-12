# Battle-Tested Rust Crate Stack

Prefer well-maintained, idiomatic crates over hand-rolling utilities or pulling abandoned libraries.

| Domain | Recommended Crate(s) | Notes |
| :--- | :--- | :--- |
| **Error Handling (Libs)** | `thiserror` | Typed, structured enums implementing `std::error::Error` |
| **Error Handling (Apps/CLIs)** | `anyhow` (or `eyre`) | Ergonomic context-rich error propagation |
| **CLI Parsing** | `clap` (with `derive` feature) | Standard declarative argument parser |
| **Async Runtime** | `tokio` | Industry default for network/IO services |
| **Logging & Diagnostics** | `tracing` + `tracing-subscriber` | Structured spans & events (sync + async) |
| **Serialization** | `serde` + `serde_json` / `toml` | Zero-boilerplate derive serialization |
| **HTTP Server** | `axum` | Ergonomic, Tower-native, tokio-backed |
| **HTTP Client** | `reqwest` | Async/blocking HTTP with TLS & JSON support |
| **Hashing / Checksums** | `blake3` | Ultra-fast cryptographic hashing |
| **Data Parallelism** | `rayon` | Drop-in parallel iterators for CPU-bound work |
| **Testing** | `cargo-nextest`, `proptest`, `insta` | Isolated runner, property tests, snapshot tests |
| **System / Process** | `camino` (UTF-8 paths), `tempfile` | Avoid `PathBuf` UTF-8 surprises when paths are text |
| **Native GPU GUI (Headless)** | [`anomalyco/rune`](https://github.com/anomalyco/rune) (`rune-kit`) | Cross-platform GPU UI (Metal/`wgpu`, Taffy, Parley) with headless mode for AI agents |
| **Native GPU GUI (IDE / High-FPS)** | [`gpui`](https://github.com/zed-industries/zed) + `gpui-component` | Zed's hybrid immediate/retained GPU engine (Metal/Vulkan, 120 FPS, 60+ components) |
| **Native GPU GUI (Elm / Pure Rust)** | [`iced`](https://github.com/iced-rs/iced) | Strongly-typed Elm architecture (`State`/`Message`/`Update`/`View`), `wgpu` backend |
| **Native GPU GUI (Immediate / Tools)** | [`egui`](https://github.com/emilk/egui) (`eframe`) | Zero-friction immediate-mode GUI (`wgpu`/`glow`), ideal for dev tools & prototypes |

---

## GUI Stack Selection (`rune`, `gpui`, `iced`, `egui`)

Pick the GPU GUI framework that matches the app's requirements:

1. **`anomalyco/rune` (`rune-kit`)** *(do not confuse with the `rune-rs/rune` scripting crate)*:
   - **Best for:** AI-agent driven development with headless verification (step virtual clocks, inspect AccessKit-aligned tree, render PNG snapshots without a physical display).
   - **Stack:** Single-pass SDF renderer (Metal on macOS, `wgpu` on Linux/Windows/mobile/web), Taffy flex/grid layout, Parley/HarfRust text.
   - **Pinning Rule:** Pre-release/experimental—always pin a specific git `rev` from `dev` in `Cargo.toml` instead of a floating branch.
2. **`gpui` + `gpui-component`** (Zed Industries):
   - **Best for:** Heavy-duty native desktop apps (code editors, trading terminals, collaborative tools) needing 120 FPS rendering, virtualized grids, and 60+ desktop widgets (`gpui-component`).
   - **Stack:** Hybrid immediate/retained GPU engine (Metal on macOS, Vulkan/OpenGL elsewhere) with Entities, Views, and Elements.
3. **`iced`**:
   - **Best for:** General-purpose cross-platform desktop & Wasm apps where clean Elm architecture (`State`, `Message`, `Update`, `View`) and strict type safety matter (used by COSMIC DE).
   - **Stack:** Declarative pure-Rust UI backed by `wgpu`.
4. **`egui` (`eframe`)**:
   - **Best for:** Internal company tools, game debuggers, audio plugins (VSTs), scientific dashboards, and rapid prototypes with minimal boilerplate.
   - **Stack:** Immediate-mode UI rendered via `eframe` (`wgpu` or `glow`).
