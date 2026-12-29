import { expect, mock, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { measureScenario, reportScenario } from "../scripts/performance-report";

const nativeWindow = (globalThis as unknown as { window: { localStorage: Storage } }).window;
let windowFocused = true;
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: Object.assign(new EventTarget(), {
    localStorage: nativeWindow.localStorage,
    location: { search: "", href: "http://localhost/" },
  }),
});
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: nativeWindow.localStorage,
});
mock.module("@tauri-apps/api/core", () => ({ invoke: async () => [] }));

const shared = await import("../src/lib/shared-tabs");
const { parseConnectionLink } = await import("../src/lib/connection-link");
const { SAVED_TABS_BYTES, SAVED_TABS_LIMIT, useSavedTabsStore } = await import(
  "../src/lib/saved-tabs"
);

const sql = Array.from(
  { length: 6_000 },
  (_, index) => `SELECT kunde_${index}, 'Größe ✓' FROM bestellungen WHERE id = ${index};`,
).join("\n");
const queryTab = {
  v: 1 as const,
  connection: { name: "Produktion", kind: "postgres", host: "db.firma.de", port: "5432" },
  database: "shop",
  kind: "query" as const,
  title: "Monatsabschluss",
  sql,
};
const tableTab = {
  ...queryTab,
  kind: "table" as const,
  schema: "public",
  table: "orders",
  entityType: "table" as const,
  view: {
    filterMode: "simple" as const,
    filterCombinator: "AND" as const,
    filterConditions: Array.from({ length: 500 }, (_, index) => ({
      id: `c${index}`,
      column: `col_${index}`,
      operator: "=",
      value: `wert ${index}`,
    })),
    sorting: Array.from({ length: 50 }, (_, index) => ({
      id: `col_${index}`,
      desc: index % 2 === 0,
    })),
  },
};

test("shared tab links stay fast for large scripts and filters", async () => {
  const link = await shared.sharedTabLink(queryTab);
  const tableLink = await shared.sharedTabLink(tableTab);
  const encode = await measureScenario(async () => {
    await shared.sharedTabLink(queryTab);
  });
  const decode = await measureScenario(async () => {
    if (!(await shared.parseSharedTabLink(link))) throw new Error("decode failed");
  });
  const decodeTable = await measureScenario(async () => {
    if (!(await shared.parseSharedTabLink(tableLink))) throw new Error("decode failed");
  });
  const plainText = "x".repeat(500_000);
  const reject = await measureScenario(async () => {
    for (let index = 0; index < 100; index++) await shared.parseSharedTabLink(plainText);
  });
  const simpleTab = { ...tableTab, view: {} };
  const simpleLink = await shared.sharedTabLink(simpleTab);
  const simple = await measureScenario(async () => {
    for (let index = 0; index < 100; index++)
      if (!(await shared.parseSharedTabLink(await shared.sharedTabLink(simpleTab))))
        throw new Error("simple roundtrip failed");
  });
  const hugePaste = `${"x".repeat(shared.MAX_SHARED_TAB_LINK - 20)} kein Link`;
  const detect = await measureScenario(() => {
    for (let index = 0; index < 10; index++)
      if (shared.containsSharedTabLink(hugePaste)) throw new Error("false positive");
  });
  const heapBefore = process.memoryUsage().heapUsed;
  for (let index = 0; index < 1_000; index++) await shared.parseSharedTabLink(simpleLink);
  Bun.gc(true);
  const retainedBytes = process.memoryUsage().heapUsed - heapBefore;
  await reportScenario("shared-tab-link", {
    simpleLinkBytes: simpleLink.length,
    simple,
    detect,
    retainedBytes,
    sqlBytes: sql.length,
    linkBytes: link.length,
    tableLinkBytes: tableLink.length,
    encode,
    decode,
    decodeTable,
    reject,
  });
  expect(link.length).toBeLessThan(sql.length / 5);
  expect(simpleLink.length).toBeLessThan(150);
  expect(simple.p95Ms / 100).toBeLessThan(0.5);
  expect(detect.p95Ms / 10).toBeLessThan(5);
  expect(retainedBytes).toBeLessThan(2_000_000);
  expect(encode.p95Ms).toBeLessThan(40);
  expect(decode.p95Ms).toBeLessThan(40);
  expect(decodeTable.p95Ms).toBeLessThan(10);
  expect(reject.p95Ms / 100).toBeLessThan(0.5);
});

test("connection links decode fast and keep no memory", async () => {
  const payload = {
    v: 1,
    name: "Shop",
    kind: "postgres",
    database: "shop",
    user: "app",
    kubernetes: {
      cluster: "demo",
      server: "https://kube.example.com:6443",
      ca: `-----BEGIN CERTIFICATE-----\n${"QUJD".repeat(3_000)}\n-----END CERTIFICATE-----`,
      issuer: "https://login.example.com/realms/demo",
      clientId: "kubernetes",
      namespace: "shop-test",
      service: "shop-postgres",
      port: 5432,
    },
  };
  const link = `l8db://connect/z${deflateRawSync(JSON.stringify(payload)).toString("base64url")}`;
  const decode = await measureScenario(async () => {
    for (let index = 0; index < 100; index++)
      if (!(await parseConnectionLink(link))) throw new Error("decode failed");
  });
  Bun.gc(true);
  const heapBefore = process.memoryUsage().heapUsed;
  for (let index = 0; index < 1_000; index++) await parseConnectionLink(link);
  Bun.gc(true);
  const retainedBytes = process.memoryUsage().heapUsed - heapBefore;
  await reportScenario("connection-link", { linkBytes: link.length, decode, retainedBytes });
  expect(decode.p95Ms / 100).toBeLessThan(1);
  expect(retainedBytes).toBeLessThan(2_000_000);
});

test("connection matching and saved tabs stay bounded", async () => {
  const connections = Array.from({ length: 2_000 }, (_, index) => ({
    id: `c${index}`,
    name: `Verbindung ${index}`,
    kind: "postgres" as const,
    connectionString: `postgresql://user:pw@host-${index}.firma.de:5432/db`,
    sslMode: "prefer" as const,
    ...(index === 1_999 ? { team: { hub: "h", id: "prod", base: {} } } : {}),
  }));
  const resolve = await measureScenario(() => {
    shared.resolveSharedConnection(
      { name: "x", kind: "postgres", host: "host-1500.firma.de", port: "5432" },
      connections,
    );
  });
  expect(
    shared.resolveSharedConnection(
      { name: "x", kind: "postgres", host: "host-1500.firma.de", port: "5432" },
      connections,
    ),
  ).toEqual({ id: "c1500", certain: true });

  const small = { ...queryTab, sql: sql.slice(0, 20_000) };
  const save = await measureScenario(() => {
    for (let index = 0; index < 50; index++)
      useSavedTabsStore.getState().saveTab(small, `T${index}`);
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const bytes = localStorage.getItem("l8db.saved-tabs")?.length ?? 0;
  const rehydrate = await measureScenario(async () => {
    await useSavedTabsStore.persist.rehydrate();
  });
  await reportScenario("shared-tab-store", {
    connections: connections.length,
    saved: useSavedTabsStore.getState().saved.length,
    bytes,
    resolve,
    save,
    rehydrate,
  });
  expect(useSavedTabsStore.getState().saved.length).toBeLessThanOrEqual(SAVED_TABS_LIMIT);
  expect(bytes).toBeLessThan(SAVED_TABS_BYTES * 1.05);
  expect(useSavedTabsStore.getState().saveTab(queryTab, "zu groß")).not.toBeNull();
  expect(useSavedTabsStore.getState().saveTab({ ...queryTab, sql: sql.repeat(5) }, "x")).toBeNull();
  expect(resolve.p95Ms).toBeLessThan(15);
  expect(save.p95Ms / 50).toBeLessThan(5);
  expect(rehydrate.p95Ms).toBeLessThan(150);
});

test("remote tab writes compare per connection and coalesce while the window is in the background", async () => {
  const { useConnectionsStore } = await import("../src/lib/connections");
  const { flushTabs, mergeWindowTabs, REMOTE_TABS_COALESCE_MS, useTableTabs } = await import(
    "../src/lib/table-tabs/store"
  );
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: { hasFocus: () => windowFocused, visibilityState: "visible" },
  });
  const script = (seed: string) =>
    Array.from({ length: 80 }, (_, line) => `SELECT ${seed}_${line} FROM scott.orders;`).join("\n");
  const byConnection = Object.fromEntries(
    Array.from({ length: 40 }, (_, connection) => [
      `c${connection}`,
      Array.from({ length: 12 }, (_, tab) => ({
        kind: "query" as const,
        id: `q${connection}-${tab}`,
        title: `Abfrage ${tab}`,
        sql: script(`c${connection}t${tab}`),
      })),
    ]),
  );
  const fresh = () => JSON.parse(JSON.stringify(byConnection)) as typeof byConnection;
  useConnectionsStore.setState({ activeId: "c0" });
  useTableTabs.setState({ tabsByConnection: fresh(), tabs: fresh().c0 });
  flushTabs();
  const ownC0 = useTableTabs.getState().tabsByConnection.c0;
  const events = Array.from({ length: 20 }, (_, index) => {
    const state = fresh();
    const target = `c${1 + (index % 39)}`;
    state[target] = state[target].map((tab, position) =>
      position === 0 ? { ...tab, title: `Remote ${index}` } : tab,
    );
    return JSON.stringify({ state: { tabsByConnection: state, recentlyClosed: [] }, version: 4 });
  });
  const dispatch = (value: string) =>
    window.dispatchEvent(
      Object.assign(new Event("storage"), { key: "l8db.table-tabs", newValue: value }),
    );

  const baseline: number[] = [];
  for (const value of events) {
    const current = useTableTabs.getState().tabsByConnection;
    const start = performance.now();
    const stored = (JSON.parse(value) as { state: { tabsByConnection: typeof byConnection } }).state
      .tabsByConnection;
    const next = mergeWindowTabs(stored, current, "c0");
    if (JSON.stringify(next) === JSON.stringify(current)) throw new Error("expected a change");
    baseline.push(performance.now() - start);
  }

  let applies = 0;
  const unsubscribe = useTableTabs.subscribe((state, previous) => {
    if (state.tabsByConnection !== previous.tabsByConnection) applies++;
  });
  dispatch(events[0]);
  const focused: number[] = [];
  for (const value of events) {
    const start = performance.now();
    dispatch(value);
    focused.push(performance.now() - start);
  }
  const focusedApplies = applies;
  const afterFocused = useTableTabs.getState().tabsByConnection;
  expect(afterFocused.c20[0].title).toBe("Remote 19");
  expect(afterFocused.c0).toBe(ownC0);
  const previousC5 = afterFocused.c5;
  dispatch(events[19]);
  expect(useTableTabs.getState().tabsByConnection).toBe(afterFocused);

  windowFocused = false;
  applies = 0;
  const background: number[] = [];
  for (const value of [...events].reverse()) {
    const start = performance.now();
    dispatch(value);
    background.push(performance.now() - start);
  }
  expect(applies).toBe(0);
  window.dispatchEvent(new Event("focus"));
  const focusApplies = applies;
  expect(useTableTabs.getState().tabsByConnection.c1[0].title).toBe("Remote 0");
  expect(useTableTabs.getState().tabsByConnection.c5).toBe(previousC5);

  applies = 0;
  for (const value of events) dispatch(value);
  await Bun.sleep(REMOTE_TABS_COALESCE_MS + 50);
  const timerApplies = applies;
  expect(useTableTabs.getState().tabsByConnection.c20[0].title).toBe("Remote 19");

  for (const value of events.slice(0, 2)) dispatch(value);
  useTableTabs.setState((state) => ({
    tabs: [...state.tabs, { kind: "query", id: "local", title: "Lokal", sql: "SELECT 1" }],
    tabsByConnection: {
      ...state.tabsByConnection,
      c0: [
        ...state.tabsByConnection.c0,
        { kind: "query", id: "local", title: "Lokal", sql: "SELECT 1" },
      ],
    },
  }));
  flushTabs();
  const saved = JSON.parse(localStorage.getItem("l8db.table-tabs") ?? "{}") as {
    state: { tabsByConnection: typeof byConnection };
  };
  expect(saved.state.tabsByConnection.c2[0].title).toBe("Remote 1");
  expect(saved.state.tabsByConnection.c0.some((tab) => tab.id === "local")).toBe(true);
  unsubscribe();
  windowFocused = true;
  Reflect.deleteProperty(globalThis, "document");

  const percentile = (values: number[], share: number) =>
    [...values].sort((left, right) => left - right)[Math.ceil(values.length * share) - 1];
  await reportScenario("table-tabs-remote-sync", {
    connections: 40,
    tabsPerConnection: 12,
    valueChars: events[0].length,
    events: events.length,
    baselineMedianMs: percentile(baseline, 0.5),
    baselineP95Ms: percentile(baseline, 0.95),
    focusedMedianMs: percentile(focused, 0.5),
    focusedP95Ms: percentile(focused, 0.95),
    backgroundMedianMs: percentile(background, 0.5),
    backgroundP95Ms: percentile(background, 0.95),
    focusedApplies,
    focusApplies,
    timerApplies,
    limits: { backgroundApplies: 5 },
  });
  expect(focusApplies).toBeLessThanOrEqual(5);
  expect(timerApplies).toBeLessThanOrEqual(5);
  expect(percentile(background, 0.95)).toBeLessThan(percentile(baseline, 0.5) / 10);
  expect(percentile(focused, 0.95)).toBeLessThan(percentile(baseline, 0.95));
});
