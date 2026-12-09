import { beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const storage = new Map<string, string>();
const localStorageMock = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
};
const windowMock = Object.assign(new EventTarget(), { localStorage: localStorageMock });
Object.defineProperty(globalThis, "localStorage", { value: localStorageMock, configurable: true });
Object.defineProperty(globalThis, "window", { value: windowMock, configurable: true });

const { useConnectionsStore } = await import("../src/lib/connections");
const { adoptStoredTab, useTableTabs } = await import("../src/lib/table-tabs/store");
const { tabKey } = await import("../src/lib/table-tabs/tab-keys");
const { mergeOwnChanges } = await import("../src/lib/window-sync");
const { useMasterDetail } = await import("../src/lib/master-detail");
const { useSidebarSearchHistory } = await import("../src/lib/sidebar-search-history");
const { useTransactionStore } = await import("../src/lib/transactions");
const { useDbSelectionStore } = await import("../src/lib/db-selection");
const { useImportWorkspace } = await import("../src/lib/import-workspace");
const { useTableViewStateStore } = await import("../src/lib/table-view-state");
const { useObjectFavoritesStore } = await import("../src/lib/object-favorites");

type Query = { kind: "query"; id: string; title: string; sql: string };

function otherWindowWrites(key: string, state: unknown, version = 0): void {
  const value = JSON.stringify({ state, version });
  storage.set(key, value);
  window.dispatchEvent(Object.assign(new Event("storage"), { key, newValue: value }));
}

function flushBuffered(): void {
  window.dispatchEvent(new Event("pagehide"));
}

function stored<T>(key: string): T {
  return (JSON.parse(storage.get(key) ?? "null") as { state: T }).state;
}

const query = (id: string, sql: string): Query => ({ kind: "query", id, title: id, sql });

function showTabs(tabs: Query[], connection = "c1"): void {
  useTableTabs.setState((state: { tabsByConnection: Record<string, unknown[]> }) => ({
    tabs,
    tabsByConnection: { ...state.tabsByConnection, [connection]: tabs },
  }));
  flushBuffered();
}

function persistedTabs(connection = "c1"): [string, string][] {
  return stored<{ tabsByConnection: Record<string, Query[]> }>("l8db.table-tabs").tabsByConnection[
    connection
  ].map((tab) => [tab.id, tab.sql]);
}

beforeEach(() => {
  storage.clear();
});

describe("one connection open in two windows", () => {
  test("tabs and unsaved SQL of both windows are persisted", () => {
    useConnectionsStore.setState({ activeId: "c1" });
    const first = query("q1", "mine");
    showTabs([first]);
    otherWindowWrites(
      "l8db.table-tabs",
      {
        tabsByConnection: { c1: [query("q1", "mine"), query("q2", "theirs, unsaved")] },
        recentlyClosed: [],
      },
      4,
    );
    expect(useTableTabs.getState().tabs.map((tab: Query) => tab.id)).toEqual(["q1"]);

    const third = query("q3", "new here");
    showTabs([first, third]);
    expect(persistedTabs()).toEqual([
      ["q1", "mine"],
      ["q2", "theirs, unsaved"],
      ["q3", "new here"],
    ]);

    showTabs([{ ...first, sql: "edited here" }]);
    expect(persistedTabs()).toEqual([
      ["q1", "edited here"],
      ["q2", "theirs, unsaved"],
    ]);
  });

  test("a tab closed in the other window stays persisted while this window still shows it", () => {
    useConnectionsStore.setState({ activeId: "c1" });
    const kept = query("k1", "untouched");
    const edited = query("k2", "old");
    showTabs([kept, edited]);
    otherWindowWrites(
      "l8db.table-tabs",
      { tabsByConnection: { c1: [query("k3", "theirs")] }, recentlyClosed: [] },
      4,
    );
    showTabs([kept, { ...edited, sql: "typed after the close" }]);
    expect(persistedTabs()).toEqual([
      ["k3", "theirs"],
      ["k1", "untouched"],
      ["k2", "typed after the close"],
    ]);
    expect(useTableTabs.getState().tabs).toHaveLength(2);
  });

  test("a returned popout tab adopts the popout's final save even when it arrives late", () => {
    useConnectionsStore.setState({ activeId: "c1" });
    const other = query("p0", "other");
    showTabs([other, query("p1", "before popout")]);
    adoptStoredTab("query:p1");
    otherWindowWrites(
      "l8db.table-tabs",
      { tabsByConnection: { c1: [other, query("p1", "typed in popout")] }, recentlyClosed: [] },
      5,
    );
    const sql = () => (useTableTabs.getState().tabs as Query[]).find((tab) => tab.id === "p1")?.sql;
    expect(sql()).toBe("typed in popout");

    showTabs([other, query("p1", "typed in main")]);
    otherWindowWrites(
      "l8db.table-tabs",
      { tabsByConnection: { c1: [other, query("p1", "stale popout")] }, recentlyClosed: [] },
      6,
    );
    expect(sql()).toBe("typed in main");
  });

  test("tabs written by a window that already left the connection are kept", () => {
    useConnectionsStore.setState({ activeId: "c1" });
    const mine = query("x1", "here");
    showTabs([mine]);
    otherWindowWrites(
      "l8db.table-tabs",
      {
        tabsByConnection: { c1: [mine, query("t9", "opened before switching")] },
        recentlyClosed: [],
      },
      4,
    );
    showTabs([mine, query("x2", "later")]);
    expect(persistedTabs()).toEqual([
      ["x1", "here"],
      ["t9", "opened before switching"],
      ["x2", "later"],
    ]);
  });

  test("leaving a shared connection persists the merged list, not only this window's", () => {
    useConnectionsStore.setState({ activeId: "c6" });
    const mine = query("s1", "mine");
    showTabs([mine], "c6");
    otherWindowWrites(
      "l8db.table-tabs",
      { tabsByConnection: { c6: [mine, query("s2", "theirs")] }, recentlyClosed: [] },
      4,
    );
    useTableTabs.setState((state: { tabsByConnection: Record<string, unknown[]> }) => ({
      tabs: [mine, query("s3", "unflushed")],
      tabsByConnection: { ...state.tabsByConnection, c6: [mine, query("s3", "unflushed")] },
    }));
    useConnectionsStore.setState({ activeId: "c7" });
    flushBuffered();
    expect(persistedTabs("c6")).toEqual([
      ["s1", "mine"],
      ["s2", "theirs"],
      ["s3", "unflushed"],
    ]);
  });

  test("recently closed tabs of both windows survive", () => {
    useConnectionsStore.setState({ activeId: "c1" });
    const open = query("r0", "open");
    showTabs([open]);
    otherWindowWrites(
      "l8db.table-tabs",
      {
        tabsByConnection: { c1: [open] },
        recentlyClosed: [{ ...query("r1", "closed there"), recoveryId: "rec-1" }],
      },
      4,
    );
    useTableTabs.setState({
      recentlyClosed: [{ ...query("r2", "closed here"), recoveryId: "rec-2" }],
    });
    flushBuffered();
    const closed = stored<{ recentlyClosed: { recoveryId: string }[] }>(
      "l8db.table-tabs",
    ).recentlyClosed;
    expect(closed.map((tab) => tab.recoveryId)).toEqual(["rec-2", "rec-1"]);
  });

  test("a reorder in this window is persisted while the other window adds a tab", () => {
    useConnectionsStore.setState({ activeId: "c1" });
    const a = query("o1", "a");
    const b = query("o2", "b");
    showTabs([a, b]);
    otherWindowWrites(
      "l8db.table-tabs",
      { tabsByConnection: { c1: [a, b, query("o3", "c")] }, recentlyClosed: [] },
      4,
    );
    showTabs([b, a]);
    expect(persistedTabs().map(([id]) => id)).toEqual(["o2", "o1", "o3"]);
  });

  test("a window on another connection never replaces this window's tabs", () => {
    useConnectionsStore.setState({ activeId: "c5" });
    const mine = query("m1", "current");
    showTabs([mine], "c5");
    otherWindowWrites(
      "l8db.table-tabs",
      {
        tabsByConnection: { c5: [], c2: [query("o1", "other")] },
        recentlyClosed: [],
      },
      4,
    );
    showTabs([mine, query("m2", "second")], "c5");
    expect(persistedTabs("c5")).toEqual([
      ["m1", "current"],
      ["m2", "second"],
    ]);
    expect(persistedTabs("c2")).toEqual([["o1", "other"]]);
  });

  test("merging 2,000 tabs stays within a frame", () => {
    const theirs = Array.from({ length: 2_000 }, (_, index) => query(`t${index}`, "SELECT 1"));
    const before = theirs.slice(0, 1_000);
    const mine = [...before.slice(100), query("fresh", "SELECT 2")];
    const durations: number[] = [];
    let merged: Query[] = [];
    for (let run = 0; run < 20; run++) {
      const start = performance.now();
      merged = mergeOwnChanges(theirs, before, mine, tabKey, true) as Query[];
      durations.push(performance.now() - start);
    }
    durations.sort((left, right) => left - right);
    expect(merged).toHaveLength(1_901);
    expect(durations[Math.floor(durations.length / 2)]).toBeLessThan(8);
  });
});

describe("stores that used to be overwritten by the other window", () => {
  test("master-detail scripts", () => {
    otherWindowWrites("l8db.master-detail", {
      scripts: { other: "SELECT 1" },
      savedScripts: {},
      sourceColumns: {},
    });
    useMasterDetail.setState((state: { scripts: Record<string, unknown> }) => ({
      scripts: { ...state.scripts, mine: "SELECT 2" },
    }));
    expect(Object.keys(stored<{ scripts: object }>("l8db.master-detail").scripts).sort()).toEqual([
      "mine",
      "other",
    ]);
  });

  test("sidebar search history", () => {
    otherWindowWrites("l8db.sidebar-search-history", { entries: ["orders"] });
    useSidebarSearchHistory.getState().add("customers");
    expect(stored<{ entries: string[] }>("l8db.sidebar-search-history").entries).toEqual([
      "customers",
      "orders",
    ]);
  });

  test("object favorites", () => {
    const favorite = (name: string) => ({
      connectionId: "c1",
      database: null,
      schema: "public",
      name,
      type: "table" as const,
    });
    otherWindowWrites("l8db.object-favorites", {
      favorites: [{ ...favorite("orders"), addedAt: 1 }],
    });
    useObjectFavoritesStore.getState().toggle(favorite("customers"));
    expect(
      stored<{ favorites: { name: string }[] }>("l8db.object-favorites").favorites.map(
        (entry) => entry.name,
      ),
    ).toEqual(["orders", "customers"]);
  });

  test("transactions of both windows are persisted, but never joined by the other window", () => {
    const transaction = (txId: string) => ({
      txId,
      connectionId: "c1",
      connectionName: "Demo",
      changes: [],
      startedAt: 1,
    });
    useTransactionStore.setState({ transactions: [], panelOpen: false });
    otherWindowWrites("l8db.transactions", {
      transactions: [transaction("tx-other")],
      panelOpen: true,
    });
    expect(useTransactionStore.getState().panelOpen).toBe(false);
    expect(useTransactionStore.getState().transactions).toEqual([]);
    useTransactionStore.getState().addTransaction(transaction("tx-mine"));
    const ids = () =>
      stored<{ transactions: { txId: string }[] }>("l8db.transactions").transactions.map(
        (entry) => entry.txId,
      );
    expect(ids()).toEqual(["tx-other", "tx-mine"]);
    otherWindowWrites("l8db.transactions", {
      transactions: [transaction("tx-mine")],
      panelOpen: true,
    });
    useTransactionStore.getState().setPanelOpen(true);
    expect(ids()).toEqual(["tx-mine"]);
    expect(useTransactionStore.getState().transactions.map((tx) => tx.txId)).toEqual(["tx-mine"]);
  });

  test("database selection keeps this window's connection and adopts the others", () => {
    useConnectionsStore.setState({ activeId: "c1" });
    useDbSelectionStore.setState({
      databaseByConnection: { c1: "sales" },
      schemaByConnection: {},
    });
    otherWindowWrites("l8db.db-selection", {
      databaseByConnection: { c1: "archive", c2: "reports" },
      schemaByConnection: { c1: "public" },
    });
    expect(useDbSelectionStore.getState().databaseByConnection).toEqual({
      c1: "sales",
      c2: "reports",
    });
    expect(useDbSelectionStore.getState().schemaByConnection).toEqual({});
    useDbSelectionStore.getState().setSchema("c3", "app");
    expect(
      stored<{ databaseByConnection: object }>("l8db.db-selection").databaseByConnection,
    ).toEqual({ c1: "sales", c2: "reports" });
  });

  test("an import loaded here keeps its file while other drafts are adopted", () => {
    useImportWorkspace.getState().patchSql("mine", { fileName: "a.sql", sql: "SELECT 1" });
    otherWindowWrites("l8db.import-workspace", {
      sql: {
        mine: { fileName: "b.sql", sql: null },
        other: { fileName: "c.sql", sql: null },
      },
      csv: {},
    });
    expect(useImportWorkspace.getState().sql.mine).toMatchObject({
      fileName: "a.sql",
      sql: "SELECT 1",
    });
    useImportWorkspace.getState().patchCsv("sheet", { fileName: "d.csv" });
    const persisted = stored<{ sql: Record<string, { fileName: string }> }>(
      "l8db.import-workspace",
    );
    expect(persisted.sql.mine.fileName).toBe("a.sql");
    expect(persisted.sql.other.fileName).toBe("c.sql");
  });

  test("an unsaved view change survives the other window's write, a later one is adopted", () => {
    const pages = () =>
      Object.fromEntries(
        Object.entries(
          stored<{ views: Record<string, { page: number }> }>("l8db.table-view-state").views,
        ).map(([key, view]) => [key, view.page]),
      );
    useTableViewStateStore.setState({ views: {} });
    flushBuffered();
    useTableViewStateStore.getState().patch("t1", { page: 3 });
    otherWindowWrites("l8db.table-view-state", {
      views: { t1: { page: 9 }, t2: { page: 2 } },
      lastDetailTab: "data",
    });
    expect(useTableViewStateStore.getState().views.t1.page).toBe(3);
    expect(useTableViewStateStore.getState().views.t2.page).toBe(2);
    flushBuffered();
    expect(pages()).toEqual({ t1: 3, t2: 2 });
    otherWindowWrites("l8db.table-view-state", {
      views: { t1: { page: 7 }, t2: { page: 2 } },
      lastDetailTab: "data",
    });
    expect(useTableViewStateStore.getState().views.t1.page).toBe(7);
    useTableViewStateStore.getState().patch("t3", { page: 1 });
    flushBuffered();
    expect(pages()).toEqual({ t1: 7, t2: 2, t3: 1 });
  });

  test("tracking own view changes stays cheap with 100 tables", () => {
    for (let index = 0; index < 100; index++)
      useTableViewStateStore.getState().patch(`perf-${index}`, { page: index });
    const start = performance.now();
    for (let index = 0; index < 10_000; index++)
      useTableViewStateStore.getState().patch(`perf-${index % 100}`, { page: index });
    const perPatchMs = (performance.now() - start) / 10_000;
    flushBuffered();
    expect(Object.keys(useTableViewStateStore.getState().views)).toHaveLength(100);
    expect(perPatchMs).toBeLessThan(0.1);
  });
});

const PER_WINDOW: Record<string, string> = {
  "l8db.explain-view": "display preference of the plan view",
  "l8db.fk-preview": "display preference of the foreign-key preview",
  "l8db.package-view": "display preference of the package view",
  "l8db.query-workspace": "editor preferences",
  "l8db.regex-search": "search option toggles",
  "l8db.session-view": "display preference of the session list",
  "l8db.sidebarPanel": "sidebar layout of this window",
  "l8db.sidebar-search": "search text typed into this window's sidebar",
};

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

test("every persisted store with user data synchronises across windows", () => {
  const unsynced: string[] = [];
  const seen = new Set<string>();
  for (const path of sources(join(import.meta.dir, "../src"))) {
    const text = readFileSync(path, "utf8");
    if (!/from "zustand\/middleware"/.test(text) || !/\bpersist\(/.test(text)) continue;
    const literal = text.match(/\bname: "([^"]+)"/)?.[1];
    const constant = text.match(/\bname: ([A-Z_]+),/)?.[1];
    const name =
      literal ?? (constant && text.match(new RegExp(`${constant}\\s*=\\s*"([^"]+)"`))?.[1]) ?? path;
    seen.add(name);
    if (/syncAcrossWindows\(|\bown\.sync\(/.test(text) || name in PER_WINDOW) continue;
    unsynced.push(`${name} (${path.split("/src/")[1]})`);
  }
  expect(unsynced).toEqual([]);
  expect(Object.keys(PER_WINDOW).filter((name) => !seen.has(name))).toEqual([]);
  expect(seen.size).toBeGreaterThan(40);
});
