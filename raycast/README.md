# l8db for Raycast

Search the connections saved in l8db and open them in the app.

| Command | What it does |
| --- | --- |
| Open Connection | Lists saved connections. `↵` opens one in l8db, `⌘T` tests it, `⌥⌘C` copies the name, `⇧⌘C` the address, `⌘R` reloads the list. Recently opened connections move to the top. |
| New Query | Opens a new query tab in the running app. |
| New Window | Opens another l8db window. |
| Manage Connections | Opens the connection manager. |

The extension talks to the l8db binary and stores nothing itself: the list comes from `l8db conn list -o json`, opening uses `l8db open <id>`. It looks for `/Applications/l8db.app`, `~/Applications/l8db.app` and `/usr/local/bin/l8db`. Any other location goes into the **l8db Binary** preference; a path set there is used as is, without a fallback.

macOS only.

## Install from this repository

```bash
cd raycast
bun install
bun run build
```

`bun run build` puts the extension into Raycast. `bun run dev` does the same with hot reloading, `bun run lint` runs the Raycast checks.

Tests live in the main project: `bun test tests/raycast-extension.test.ts tests/raycast-commands.test.ts tests/perf-raycast-extension.test.ts`.

## Publishing to the Raycast Store

`author` in `package.json` has to be an existing Raycast account name, and the Store builds with npm, so it needs a `package-lock.json` in the copy submitted to `raycast/extensions`.
