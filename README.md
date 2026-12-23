# l8db

A fast, native desktop client for PostgreSQL and other database families — built with [Tauri v2](https://tauri.app), React 19, and Rust.

![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-blue)
![License](https://img.shields.io/badge/license-Apache--2.0-blue)
[![CI](https://github.com/Leon-Achteresch/l8db/actions/workflows/ci.yml/badge.svg)](https://github.com/Leon-Achteresch/l8db/actions/workflows/ci.yml)

---

## Features

Features depend on the selected database family and installed driver. The list below describes the PostgreSQL feature set; capabilities and driver requirements for other products come from the provider registry in `src-tauri/src/db/provider.rs`.

- **Table browser** — browse rows with filtering, sorting, and infinite scrolling that loads pages on demand with bounded memory
- **Inline row editing** — edit, insert, duplicate, and delete rows with transaction support
- **Schema inspector** — columns, indexes, constraints, foreign keys, and triggers per table
- **Query editor** — Monaco-based SQL editor with syntax highlighting and formatting
- **Query history & saved queries** — automatic per-connection history (search, re-run) plus named saved queries
- **EXPLAIN visualization** — `EXPLAIN` and `EXPLAIN ANALYZE` rendered as a collapsible plan tree with costs and timings
- **SQL lint** — unknown tables in `FROM`/`JOIN` get warning markers (CTE-aware)
- **ER diagram** — visual entity-relationship diagram for a schema
- **Views** — list and edit view definitions
- **Materialized views** — list, create, refresh (standard and concurrent), and drop
- **Row Level Security** — enable/force RLS per table, manage policies (roles, USING / WITH CHECK)
- **Data time travel** — save local snapshots of PostgreSQL tables, compare them with each other or the current state, and open SQL that reverts the differences
- **Partitioning** — inspect partitioned tables, attach and detach partitions
- **Logical replication** — manage publications (per-table or FOR ALL TABLES) and subscriptions
- **Sessions & locks** — live `pg_stat_activity` with cancel/terminate, plus lock monitor
- **Enums** — browse, create, and drop enum types
- **Schemas** — create and drop (with optional CASCADE)
- **Database overview** — sizes per database and schema on the home dashboard
- **Functions** — browse and edit stored functions/procedures
- **Triggers** — view trigger definitions per table
- **Sequences** — list and alter sequences (start, min, max, increment, cycle, restart)
- **Extensions** — list installed extensions; install or drop them via SQL
- **Roles & privileges** — manage roles and their schema/table privileges
- **Data export** — export table data or query results as CSV or JSON
- **Transaction panel** — review and commit/rollback pending changes
- **Multiple connections** — manage and switch between connections; supports connection strings and individual fields
- **SSL / TLS** — `disable`, `prefer`, `require`, `verify-ca`, `verify-full` per connection (OS certificate store)
- **SSH tunnels** — reach private databases through a bastion (password, key or SSH agent incl. 1Password, ProxyJump chains, known_hosts verification with optional TOFU on every hop, host import from `~/.ssh/config`); database TLS follows the selected SSL mode. See [docs/ssh-network.md](docs/ssh-network.md)
- **Proxies** — SOCKS5 and HTTP CONNECT (optional credentials) to reach the SSH server or, without SSH, the database itself via a local forwarding port
- **OS keychain secrets** — passwords live in Keychain / Credential Manager / Secret Service, never in localStorage
- **MCP server** — exposes selected connections to external AI clients with schema allowlists, read-only mode and value masking. The tools follow search → describe → query; further read-only tools (overview, relations, explain, drilldown, health, benchmark) are functions inside `code`, while everything that writes or acts stays a separate tool the client can gate: a fixed-size map of huge databases, ranked search over tables, views, routines and triggers (also inside routine sources), compact describes with paged source excerpts and dependencies, a sandboxed read-only `code` tool that runs one JavaScript function over many schemas, tables or connections in a single call, a `transfer` tool that copies schemas or tables between connections with keys, indexes, triggers, views, materialized views and rows (plan first, `confirm=true` runs it) and a private on-disk metadata cache. Clients such as Claude Code, Codex or Cursor are registered with one click; DeutschlandGPT Desktop has a guided setup under MCP → Clients that detects when the connection works. See [docs/ai-workspace.md](docs/ai-workspace.md) and [docs/mcp-token-benchmark.md](docs/mcp-token-benchmark.md)
- **AI assistant** — ask questions about your data in plain language (⌘J or "KI fragen" in the command palette). Answers come with charts and tables you can export as CSV or Excel or open as SQL, plus suggested follow-up questions. Attach CSV, Excel, JSON or Parquet files and let the AI load them into a new table after your approval. Per-connection knowledge (table descriptions and a glossary) is written by you or generated by the AI and used in every chat. Works with Codex, Claude Code, Gemini CLI, OpenCode, GitHub Copilot, your own OpenAI/Anthropic/Google key, or fully local models via Ollama and LM Studio. See [docs/ai-workspace.md](docs/ai-workspace.md)
- **Raycast extension** — search saved connections and open them in l8db, test them, or start a new query or window from Raycast on macOS and Windows. See [raycast/README.md](raycast/README.md)
- **Dark / light / system theme**

---

## Stack

| Layer    | Technology                                                |
|----------|-----------------------------------------------------------|
| Shell    | [Tauri v2](https://tauri.app) (Rust backend)              |
| Frontend | React 19 · TypeScript · Vite                              |
| Routing  | [TanStack Router](https://tanstack.com/router)            |
| Data     | [TanStack Query](https://tanstack.com/query)              |
| UI       | [shadcn/ui](https://ui.shadcn.com) · Tailwind CSS v4      |
| Editor   | [Monaco Editor](https://microsoft.github.io/monaco-editor)|
| DB       | `tokio-postgres` · `bb8` connection pool                  |

---

## Getting Started

### Prerequisites

- [Rust](https://rustup.rs/) (stable toolchain)
- [Bun](https://bun.sh/) (version 1.3.10; `bun` is required — `tauri.conf.json` hardcodes it)
- Tauri CLI v2: `cargo install tauri-cli --version "^2"`

### Development

```bash
bun install
bun run tauri dev
```

The app opens automatically. The Vite dev server runs on port **1420** (strict).

### Production build

```bash
bun run tauri build
```

Outputs an installer / app bundle in `src-tauri/target/release/bundle/`.

---

## Project Structure

```
src/
  features/          # Feature modules (one view component per feature)
    shell/           # App chrome: layout, header, sidebar, tab bar, transaction panel
    table/           # Table & view browser (data, columns, indexes, triggers)
    query/           # SQL query editor
    alter-table/     # Column management (add / alter / drop)
    sequences/       # Sequence listing and editing
    extensions/      # Extension management
    functions/       # Function/procedure browser
    triggers/        # Trigger viewer
    er-diagram/      # ER diagram canvas
    users/           # Roles & privileges
    settings/        # App settings
    home/            # Home / overview
  components/ui/     # Shared shadcn primitives
  lib/
    db.ts            # Tauri invoke() bridge (all commands)
    queries.ts       # TanStack Query hooks
    connections.ts   # Zustand connection store (persisted)
    settings.ts      # Zustand settings store (persisted)
    transactions.ts  # Transaction state
  routes/            # TanStack Router file routes (thin wrappers)

src-tauri/src/
  db/
    mod.rs           # DatabaseAdapter trait + shared types
    postgres.rs      # PostgreSQL implementation
    commands.rs      # #[tauri::command] handlers
    pool.rs          # bb8 connection pool management
    transaction.rs   # Transaction state management
  lib.rs             # Tauri builder, plugin init, command registration
  main.rs            # Entry point
```

---

## Architecture Notes

- All `invoke()` calls are centralized in `src/lib/db.ts`. TypeScript types mirror Rust structs — keep them in sync.
- `DatabaseAdapter` trait in `src-tauri/src/db/mod.rs` is the extension point for additional DB engines.
- Routes in `src/routes/` are thin: they wire `createFileRoute` to feature views. Route tree is auto-generated into `src/routeTree.gen.ts` — **do not edit it manually**.
- Connections are persisted in `localStorage` under key `l8db.connections`.
- PostgreSQL connections use `postgres-native-tls` (OS certificate store) with per-connection `ssl_mode`.
- `fetch_table_rows` uses the configurable page size from settings (default 100). Builder-generated filters are validated server-side; raw SQL filter mode sends `allow_raw=true`.

---

## Contributing

1. Fork the repo and create a feature branch.
2. Run `cargo check` and `cargo clippy` in `src-tauri/` before committing Rust changes.
3. Run `npx tsc -p tsconfig.app.json --noEmit` to typecheck the frontend.
4. Open a pull request with a clear description of the change.

---

## Operations

- Community extensions: [EXTENSIONS.md](EXTENSIONS.md).
- Production configuration: [.github/PRODUCTION.md](.github/PRODUCTION.md).

- `CHANGELOG.md` tracks user-facing changes (Keep a Changelog).
- Releases: every push to `main` publishes the stable release marked "Latest"; every push to `canary` publishes a `vX.Y.Z-canary.N` pre-release without any guarantee. Both ship installers for macOS (Universal DMG), Windows (MSI/NSIS) and Linux (deb/rpm/AppImage) plus `latest.json` for the in-app auto-updater, which follows the update channel chosen in the app (Stable by default). Versions and changelogs are generated from Conventional Commits. Full runbook: [`.github/RELEASING.md`](.github/RELEASING.md).
- OS package managers (Homebrew, winget, apt, AUR, Flatpak): templates in [`packaging/`](packaging/), guide in [`packaging/README.md`](packaging/README.md).
- `SECURITY.md` describes supported versions and how to report vulnerabilities.

---

## License

l8db is open source under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution.
