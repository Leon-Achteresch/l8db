# AGENTS.md

Tauri v2 desktop database client with multiple database families. Frontend: React 19 + TypeScript + Vite. Backend: Rust.

## Commands

| Task | Command | Directory |
|---|---|---|
| Dev server | `bun run tauri dev` | root |
| Production build | `bun run tauri build` | root |
| TS typecheck | `npx tsc -p tsconfig.app.json --noEmit` | root |
| Rust check | `cargo check` | `src-tauri/` |
| Rust lint | `cargo clippy` | `src-tauri/` |
| Rust format | `cargo fmt` | `src-tauri/` |
| Rust tests | `cargo test [<test_name>]` | `src-tauri/` |
| PostgreSQL/SSH integration (Docker) | `bun run test:integration` | root |
| Rust E2E tests (needs lab, see below) | `cargo test --lib -- --ignored --test-threads=1` | `src-tauri/` |

Frontend regression tests: `bun run test` (Bun, in `tests/`, mocked Tauri transport).
Biome is configured; run `bun run check` for frontend lint and formatting checks.
Production configuration checks: `bun run production:check`. CSP browser tests: build first, then run `L8DB_PRODUCTION_BROWSER=1 L8DB_EXTENSION_BROWSER=1 bun test tests/production-browser.test.ts tests/extension-browser.test.ts` (use `webkit` instead of `1` for WebKit).
Use Bun 1.3.10 and commit `bun.lock`; do not add an npm lockfile.

## Checks for coding agents

Keep checks fast: run only what the change can break, once at the end, not after every edit.

| Changed | Run |
|---|---|
| Docs, copy, CSS/Tailwind only | nothing |
| `src/**/*.ts(x)` | `npx tsc -p tsconfig.app.json --noEmit`, `bunx biome check <changed files>`, and only the tests that cover the change (`grep -l <module> tests/*.test.ts`) |
| `src-tauri/**/*.rs` | `cargo check`, `bun run rust:audit`, plus `cargo test <module>` if logic changed |

`bun run rust:audit` runs `ohmyrust audit` over `src-tauri/` and must stay at 0 errors and 0 warnings: no `.unwrap()`/`.expect()`/`panic!` in production paths, no std mutex across `.await`, no silently dropped fallible results, no `std::fs`/`thread::sleep` on async executor threads, `reason = "..."` on every `#[allow]`. Install the pinned build: `cargo install --git https://github.com/agnogad/ohmyrust --rev d9cfdab1cb4bfac8ee9b1e5459e4e2bf3b52954b --locked` (the crates.io release misclassifies test files). Fix findings instead of rewriting code to dodge the text matcher; a justified exception goes into `src-tauri/.ohmyrust/project.json` via `ohmyrust waive <RULE> --file <path> --reason "..."`. Every `unsafe` block gets a one-line `// SAFETY:` comment, the only exception to the no-comments rule. The `ohmyrust` skill (`.claude/skills/ohmyrust/`) covers Rust tooling and lint decisions; do not run `ohmyrust init`/`fix --apply` on this repo.

- Every runtime feature, including small additions, needs a scoped performance regression test. Extend an existing scenario when possible. Cover realistic large inputs, latency (median/p95), retained memory or bounded allocations/DOM, and database request counts/concurrency where applicable; include cancellation and idle behavior for background work. Functional correctness alone does not establish performance.
- Run the feature's performance tests once after implementation and record the measured workload and limits. `bun run test:perf:core` covers shared cache/grid budgets; browser (`test:perf:browser`), constrained CPU/heap (`test:perf:constrained`) and PostgreSQL (`scripts/test-load-perf.sh`) suites run locally only; there is no performance CI. Document a baseline and resulting measurements for optimizations. Do not loosen budgets to make a regression pass.
- Real platform results and CPU/heap simulation are separate evidence. Never claim every computer or database family was tested; record OS, architecture, CPU, RAM, runtime, and missing coverage. Prefer eliminating duplicate reads, bounding results and caches, and cancelling abandoned work over increasing database concurrency or automatic polling.

- Do not run unless the user asks or `/release` requires it: full `bun run test`, `cargo clippy`, full `cargo test`, unrelated browser/perf/integration/E2E tests, `production:check`, `tauri build`. Scoped performance tests required above are included in the change's checks.
- Do not re-run a check that already passed, and do not wait for CI.
- If a check fails for reasons unrelated to your change, report it instead of fixing it.
- Code review: at most one review per change, then exactly one fix round for its findings. Do not review the fixes again and do not start further review rounds; report findings you did not fix instead.

## Git & Releases

- Daily work happens directly on `development`; `development` publishes nothing. Do not create worktrees or switch branches in a checkout used by other agents. Existing feature branches are integrated with `merge --no-ff` from a separate, clean clone on `development`.
- Before starting any change, synchronize `development` using the parallel-work protocol below. When a change is finished, commit only your changes and push to `origin/development` using that protocol.
- Canary: every push to `canary` publishes a GitHub pre-release `vX.Y.Z-canary.N` (never "Latest"). `/canary` (`.claude/skills/canary/SKILL.md`) fast-forwards `canary` to `development` after confirmation; never force-push or commit directly to `canary`.
- Stable: every push to `main` publishes `vX.Y.Z`. `/release` (`.claude/skills/release/SKILL.md`) opens or updates the PR `canary` → `main`; it is merged with a merge commit, never squashed. No release branches, no version PR, no back-merge, except after a hotfix (`fix/*` from `main` → PR → `main`): merge `main` into `development` right away, then run `/canary`.
- Versions come from Conventional Commits since the last stable tag (`feat` → minor, `fix`/`perf` → patch, `!`/`BREAKING CHANGE:` → major, minor before 1.0; anything else alone releases nothing). Canary `N` counts per target version. The version in `package.json`/Cargo/`tauri.conf.json` and `CHANGELOG.md` are set only inside the release runners and are not maintained in the repo; see `.github/RELEASING.md`. Commit messages must use Conventional Commit prefixes.
- Users pick the update channel (Stable/Canary) in Settings → About; both channels check through `check_update` (`src-tauri/src/updates.rs`, wrapper `src/lib/db/updates.ts`).

## Parallel agents (no worktrees)

- Work directly on `development`; no worktrees or branch switching. Finish with your commit on `origin/development`.
- Shared checkout: serialize Git writes (fetch/pull/add/commit/merge/push) with `flock -w 30 .git/agent-coordination.lock bash -c '<commands>'`. Lock the entire transaction, not individual commands; locks end with the shell. Never delete the lock file. Release before waiting; retry on timeout.
- Before editing, inspect status and relevant diffs. Re-read files before focused edits and preserve concurrent changes.
- Preserve existing dirty/staged/untracked/deleted files. Format only files changed by your task. No broad staging, `commit -a`, destructive reset/clean/restore, stash, rebase, or force-push.
- Start: under the lock, verify `development`, fetch, then pull `--ff-only` with autostash disabled when safe. If updating needs a clean checkout, preserve pending changes and defer the update. Divergence requires a merge.
- Finish: run scoped required checks; under one lock verify branch and empty index, stage only owned paths (`git add -- <paths>`), review staged diff, commit, fetch, push. If remote advanced or rejects the push, merge `origin/development` with a clean checkout, then retry. Resolve conflicts preserving both features; never choose entire files with ours/theirs. Recheck only affected behavior.
- Separate clones: fetch/merge/retry handles competing pushes. Same development-only and preservation rules apply.
- macOS: seed a fresh clone or a second target folder instead of building cold: `cp -Rcp <main checkout>/src-tauri/target src-tauri/target` (APFS copy, takes seconds and no extra space). The first test build then takes 2 minutes instead of 10. Do not copy while a build runs there.
- Complete only after verifying your commit is reachable from fetched `origin/development` and its feature survives integration. Report commit and checks; leave other agents' pending changes intact. Read only relevant diffs, batch independent reads, and avoid repeating checks or instructions.

## Toolchain

- **`bun` is required** — `tauri.conf.json` hardcodes `bun run dev` and `bun run build` as the before-dev/build hooks.
- Vite runs on port **1420** with `strictPort: true`. If that port is occupied, `tauri dev` fails.
- **Windows:** run cargo as `bun run cargo <args>` (for example `bun run cargo check`). It provides the Perl that the vendored OpenSSL build needs and skips incomplete Visual Studio installs; plain `cargo` fails on cold builds without them. Paths are relative to `src-tauri/`, so leave out `--manifest-path`. `bun run tauri` still calls plain `cargo`.
- Dev and test builds carry only line tables. Set `CARGO_PROFILE_DEV_DEBUG=full` to inspect variables in a debugger.
- A local release build with the Stable profile takes 40 minutes from scratch (i9-12900). When only the running app matters, not its speed or size, set `CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16` (16 minutes).

## Routing (TanStack Router)

- Routes live in `src/routes/` and stay thin: they only wire `createFileRoute` to a view in `src/features/`.
- The route tree is **auto-generated** into `src/routeTree.gen.ts` by the Vite plugin on every dev/build start.
- **Never edit `src/routeTree.gen.ts` by hand.**
- `_app` prefix = pathless layout route (wraps children in `AppLayout` without adding a path segment).

## Frontend structure

- `src/features/` — feature modules (views + feature-specific UI). One exported React component per file; main route entry is `{feature}-view.tsx`.
- `src/features/shell/` — app chrome (`app-layout`, `table-tabs`, `app-header`, `transaction-panel`).
- `src/components/ui/` — shared shadcn primitives only.

## Startup

- `index.html` paints the boot shell (`.boot-shell`: inline CSS plus a theme script reading the `l8db.boot` cache written by `src/lib/boot-paint.ts`) before any bundle loads; `StartupView` renders the same markup. React replaces it with the first complete commit, so `router.load()` runs before `root.render`.
- `src/main.tsx` only initializes storage and then imports `src/bootstrap.tsx`. Everything `main.tsx` imports statically runs before storage is ready, so keep it minimal. `vite.config.ts` bundles the static imports of `bootstrap.tsx` into the preloaded `startup*` chunks (the shell routes are not code-split) and `src/lib/background-services.ts` into one deferred chunk; `tests/perf-bundle.test.ts` guards both.
- The main window hydrates the last active connection's metadata queries from `l8db.snapshot` (`src/lib/connection-snapshot.ts`) before the first render and revalidates them in the background. Metadata roots the start view needs belong in its `ROOTS`.
- Rust creates the main window (`src-tauri/src/startup.rs`; `"create": false` in the config) and alone remembers its place and size (`startup/state.json` in the cache folder). `tauri_plugin_window_state` only handles the other windows.
- Quitting hides the window and loads the page once more as a rehearsal of the next start (`capturingStart`: frozen storage, offline, no keychain, no background services). Its picture (`window.png`) opens with the next window before the webview exists (`src-tauri/src/startup/picture.rs`, `picture_windows.rs`, `picture_linux.rs`; on macOS `prepare_next_window` also moves the window to its screen first, because AppKit creates every window on the main screen), stays until the real view stands still and is then deleted, so every picture is shown once. On Windows and Linux the picture lies behind the webview and the page stays transparent until then (`data-startup-wait` in `index.html`).
- Only elements marked with `data-startup` enter that picture: `""` the whole subtree, `"box"` only the element itself, `"off"` never. Everything else becomes an empty box. Allowed are names from `l8db.snapshot` and the tabs, never rows, results, SQL, chats, dashboards or errors. `tests/startup-view-contents.test.ts` lists every marked place and component and fails for new ones.
- While the picture is shown, a click is held and passed on to the element with `data-press` at the same spot.
- `L8DB_STARTUP_PROBE=1` makes the app log `startup: native … ms, shell … ms, app … ms` and exit after the first complete render.

## UI design

- Few borders: structure with spacing, typography, and subtle background tints (`bg-muted/40`) instead of outlines, dividers, and cards.
- Little text: no explanatory subtitles or helper sentences when a label, icon, or state already says it. Short labels, numbers, and logos over prose.
- Interactive elements must look interactive (hover/press feedback, cursor, clear on/off state) without needing a caption.
- `toast.success` is hidden by default (setting `successToasts`). The outcome of a check, test or validation the user triggered is a result, not a confirmation: show it with `resultToast` (`src/lib/result-toast.ts`; `toast.result` in automation), and test it against the real `sonner`, not a mock. `tests/success-toasts.test.ts` guards this.

## NEW badges for features

- Register every new user-facing feature in `NEW_FEATURES` in `src/lib/new-features.ts` with a stable hierarchical ID for its navigation path and the app version that introduces it.
- Attach the feature ID to its actual UI element with `SettingsRow.featureId` or `useNewFeatureVisibility()`. Navigation badges derive from the ID; navigation alone must not mark the feature as seen.

## Frontend → Backend Bridge

All `invoke()` calls are centralized in `src/lib/db/`. TypeScript type definitions mirroring Rust structs live there — keep them in sync when changing Tauri commands.

## Backend

- Provider pattern: `src-tauri/src/db/provider.rs` is the registry (`DatabaseKind` families, `Capabilities` per family, `PROVIDERS` product list with driver info, `driver_status`). One adapter file per family (`postgres.rs`, `mysql.rs`, `sqlite.rs`, `mssql.rs`, `clickhouse.rs`, `mongodb.rs`, `redis.rs`, `oracle.rs`, `cassandra.rs`, `duckdb.rs`, `odbc.rs`), dispatched in `create_adapter_from_string` in `mod.rs`.
- `DatabaseAdapter` trait in `src-tauri/src/db/mod.rs`: only `test_connection`, `list_databases`, `list_schemas`, `list_tables`, `list_columns`, `fetch_rows`, `count_rows`, `execute_query` are required; every other method defaults to `Err(unsupported(..))`. Shared helpers live in `mod.rs`; shared clients per connection key via `PoolManager::shared::<T>()`.
- Rust enum `DatabaseKind` uses `#[serde(rename_all = "snake_case")]` — TS `DatabaseKind` in `src/lib/db/` must mirror it.
- DuckDB (bundled) and ODBC are default Cargo features. ODBC uses odbc-api's `vendored-unix-odbc`: unixODBC is compiled and linked statically on macOS/Linux, so the app never links `libodbc` dynamically (Windows links the system `odbc32`). `--no-default-features` drops both; the registry then reports the driver as unavailable.
- File open (`src-tauri/src/file_open.rs`): argv (`l8db <path>`, `l8db --file <path>`), macOS `RunEvent::Opened`, the single-instance plugin (release builds only) and drag & drop map paths to actions (SQLite/DuckDB/CSV/Parquet → temporary connection, `.sql` → editor tab, `.l8nb` → notebook). Actions are queued in `PendingOpenFiles` and drained by the frontend (`take_pending_open_files`, event `open-files`). Temporary connections (`temporary: true`) are never persisted until "Verbindung speichern".
- Multiple windows (`src-tauri/src/windows.rs`): `open_app_window` opens `win-<n>` (blank, `?window=1`) or `conn-<id>` (`?connection=<id>`, activated on startup via `activateConnectionWithToast`); every window reuses the `main` window config. `WindowConnections` tracks each window's active connection so switching never closes a tunnel another window still uses. Quick actions (new window, new query, manage connections, recent connections from `set_dock_recents`) appear in the macOS Dock menu (`applicationDockMenu:` added to tao's delegate) and the Windows taskbar jump list (`ICustomDestinationList`, untested on real Windows). Jump list entries relaunch the exe with `--menu=dock.<action>`, `l8db --new-window` backs the Linux desktop action; both reach the running app via the single-instance plugin (release builds only). On macOS the red button and ⌘W hide the main window instead of closing it, unless `window-close-guard.tsx` has something to report; ⌘Q quits. When macOS logs out or shuts down, `applicationShouldTerminate:` answers only after the last window is gone (`answer_quit`), because a plain no would cancel the whole shutdown. All windows share one `localStorage`: persisted stores holding user data must call `syncAcrossWindows(key, …)` (`src/lib/window-sync.ts`), otherwise one window silently overwrites another's changes.
- macOS menu bar: `src-tauri/src/app_menu.rs` is the bar; its table `MENUS` uses hotkey command ids. Every window reports which commands are possible and their keys (`src/lib/app-menu.ts`, derived from `onHotkeyAction(id, handler, possible)` / `useHotkeyAction`), and the window in front decides. A new command only needs a row in `MENUS` and a registered handler. Menus inside the window (context menus, dropdowns, selects) stay HTML on every system, never native.
- Frontend gating: `src/lib/providers.ts` loads the registry at startup (`loadProviders()` in `main.tsx`); use `useActiveCapabilities()` / `supports(connection, feature)` instead of hardcoding kinds. URL parsing and provider detection are registry-driven in `src/lib/connection-url.ts`.
- Postgres connections use `postgres-native-tls` (OS certificate store); per-connection `ssl_mode` (`disable`/`prefer`/`require`/`verify-ca`/`verify-full`), parsed from `?sslmode=` in connection strings.
- SSH tunnels (`src-tauri/src/db/ssh/`, `russh`): local port-forward per connection id; frontend opens the tunnel on activation/test and talks to `127.0.0.1:<port>` via `effectiveConnectionString()` (`src/lib/ssh/`). Auth: password, key or agent; optional ProxyJump chain and SOCKS5/HTTP proxy; proxy-only connections use the same local-port model (`open_proxy_tunnel`, `usesTunnel()`). Never add a direct-connect fallback — a failed tunnel must fail loudly.
- Secrets live in the OS keychain (`store_secret`/`load_secret`/`delete_secret`); `connectionString` in the store is the *direct* URL, `tunnelPort` is memory-only, `effectiveConnectionString()` resolves the usable URL. All `invoke()` call sites must use the effective URL.
- `fetch_table_rows` defaults to 100 rows. Simple (builder-generated) filters are validated server-side (`validate_table_filter`: string literals are stripped, then `; -- /* */ UNION RETURNING INTO` are rejected); explicit raw SQL sets `allow_raw=true` (`fetch_table_rows`/`count_table_rows`, threaded from the SQL filter modes via `filterRaw`/`fkRaw`).
- Team connections: admins place `connections.json` (no passwords) at `%APPDATA%\.l8db\` (Windows) or `~/.l8db/` (macOS/Linux); no login, server or Microsoft integration. `src-tauri/src/team.rs` reads the file (`team_connections`), `src/lib/team/` three-way merges it into `useConnectionsStore` (`team` link on `SavedConnection`, excluded from personal sync) on startup and window focus. Access is governed by database users.
- Transfer (`src-tauri/src/db/transfer.rs`): for same-family transfers the structure DDL (tables, indexes, triggers, views, materialized views, routines) comes from the schema-compare script builder in `src/lib/schema-compare/`. The app builds it in the frontend (`src/lib/transfer/native-script.ts`); headless callers (workflow step `transfer`, MCP tool `transfer` in `src-tauri/src/mcp/transfer.rs`) call `transfer::plan_complete`, which runs the same code from the checked-in bundle `src-tauri/src/db/transfer_native.js` in QuickJS. After changing `src/lib/schema-compare/` or `src/lib/transfer/native-*.ts`, run `bun run build:transfer-native` and commit the bundle; `tests/transfer-native-bundle.test.ts` fails when it is stale. The MCP tool enforces the per-connection MCP settings (read-only, production, DDL, schema allowlist) and refuses columns that are redacted on the source but not on the target.
- Object storage: the `s3` family (`src-tauri/src/db/s3/`) sets the `object_storage` capability. Its UI lives in `src/features/storage/` and talks to dedicated `s3_*` commands (`src/lib/db/storage.ts`); the generic adapter only maps buckets to tables for SQL/MCP. MinIO lab: `scripts/minio-lab.sh`.
- Dashboard apps: block type `app` runs free React/HTML code (`block.code`) in a sandboxed `srcdoc` iframe with read-only data from normal datasets (`block.data`: name → dataset id). Host, protocol and runtime live in `src/lib/dashboard-app/`; `scripts/dashboard-app-plugin.ts` bundles the runtime as separate assets that load only when an app is shown. After changing `frame.js`, update its sha256 in `script-src` of `tauri.conf.json` (`bun run production:check` prints it). The MCP tool saves apps in `src-tauri/src/mcp/dashboard_app.rs`, then the open window renders them once with redacted samples (`check.ts`) and reports errors; the guide for the AI is `dashboard_app.md`. Apps stay read-only.
- Dashboard files: `src/lib/dashboards/mcp-sync.ts` mirrors every dashboard to `mcp-dashboards/<id>.json` next to `mcp.json`, so MCP and chat can read and edit it. `own: true` marks dashboards built in the app (`mcpId === id`); deleting one through the MCP needs `confirm=true` and leaves a `deleted: true` marker that the app turns into an undo toast. `src-tauri/src/mcp/dashboard_args.rs` repairs loose arguments of weak models; `EDITS` in `dashboard.rs` is the only list of actions that need approval in the chat.
- Oracle user management: the `principals` capability switches the "Benutzer" sidebar tab and `/users/$name` to the Toad-style view (`src/features/users/principal-view/`, backend `src-tauri/src/db/oracle_security.rs`, types `db/principals.rs`). The frontend only sends a structured `PrincipalChange`; SQL is generated and validated in Rust (`statements`), previewed with `preview_principal_change` and run with `apply_principal_change`. PostgreSQL keeps the `roles` capability and `role-view.tsx`.
- CLI (`src-tauri/src/cli/`, clap): the app binary doubles as `l8db <befehl>` (`conn`, `query`, `table`, `db`, `schema`, `open`, `task`, `check`, `mcp`, `completions`); `cli::wants` decides CLI vs. app before Tauri starts. Connections come from the automation mirror (`automation::connection::resolve`), never a second store. Help/errors are German; add every new example to a help text so `every_documented_example_parses` covers it.
- `smoke_adapters_from_env` (ignored) exercises every adapter whose `L8DB_SMOKE_<KIND>_URL` env var is set.
- Ignored Rust tests under `#[ignore]` need a local lab: Postgres 18 on `127.0.0.1:5433` (`postgres`/`testpw`, db `testdb`, `wal_level=logical`; override via `L8DB_E2E_PG_URL`) plus OpenSSH on `127.0.0.1:2222` (root login, provider hostname `l8db-pg`; overrides `L8DB_E2E_SSH_HOST`/`_PORT`, client key via `L8DB_E2E_KEY_FILE`, isolated known_hosts via `L8DB_KNOWN_HOSTS`). Subscription tests create a `testsub` database and clean up after themselves; `connect=false` keeps CREATE SUBSCRIPTION deterministic (no worker timing).

## State / Storage

- Zustand store `useConnectionsStore` persists to localStorage under key `l8db.connections`.
- `window.localStorage` is an IndexedDB-backed shim (`src/lib/app-storage.ts`): `src/main.tsx` awaits `initAppStorage()` (loads IndexedDB `l8db.storage` into memory, migrates and removes real localStorage keys) before importing `src/bootstrap.tsx`. Code must not read storage before that. Other windows receive changes as synthetic `storage` events. Settings → Speicher shows usage per connection and area (`src/lib/storage-usage.ts`).

## TypeScript Config

- `tsconfig.app.json` has `"noEmit": true` — `tsc` is typecheck-only; Vite/esbuild handles transpilation.
- Strict mode with `noUnusedLocals` and `noUnusedParameters` enabled.
- Path alias: `@` → `./src`

## Rules
- one Component per file
- NO Comments in the Code itself (except one-line `// SAFETY:` comments on `unsafe` blocks)
- The repository is public. Never commit real company or customer data: hostnames, domains, TNS aliases, users, schemas, table or column names, or rows from real databases. Use invented placeholders (`db.example.com`, `ORCL`, `SCOTT`, `ORDERS`) in code, tests, fixtures, docs, commit messages, PR texts and issues, including values seen in error messages, logs or screenshots.
- `scripts/private-data-check.mjs` enforces this in the pre-commit and pre-push hooks and in CI: it blocks private IP addresses (use `192.0.2.10`) and every term in `~/.config/l8db/private-terms.txt`, a local list that must never enter the repo. Never commit with `--no-verify`. If a push needs `--no-verify` for an unrelated reason, first run `node scripts/private-data-check.mjs commits HEAD --not --remotes=origin`. When you meet a new real name, add it to the local list.
