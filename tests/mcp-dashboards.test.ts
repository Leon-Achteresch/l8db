import { beforeEach, expect, mock, test } from "bun:test";

const storage = new Map<string, string>();
const prompts: string[] = [];
let confirmAnswer = false;
if (typeof window === "undefined")
  Object.defineProperty(globalThis, "window", {
    value: {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
    },
    configurable: true,
  });
Object.defineProperty(window, "confirm", {
  value: (message: string) => {
    prompts.push(message);
    return confirmAnswer;
  },
  configurable: true,
  writable: true,
});

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
let files: Record<string, unknown>[] = [];
let saveCount = 0;
let read: () => Promise<Record<string, unknown>[]> = async () => files;
let refuseSave = false;

mock.module("@tauri-apps/api/core", () => ({
  Resource: class {},
  Channel: class {},
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    if (cmd === "mcp_dashboards") return read();
    if (cmd === "mcp_dashboard_save") {
      if (refuseSave) throw new Error("Ordner gesperrt");
      return `saved-${++saveCount}`;
    }
    if (cmd === "mcp_dashboard_delete") return null;
    throw new Error(`unexpected ${cmd}`);
  },
}));

const { toast } = await import("sonner");
const { CHARTS, STYLE_OPTIONS, undoDashboards, useDashboardsStore } = await import(
  "@/lib/dashboards"
);
const { applyMcpDashboards, pollMcpDashboards, trackMcpEdits } = await import(
  "@/lib/dashboards/mcp-sync"
);
const { commitStorageEdits } = await import("@/lib/dashboards/storage-edits");
const { measureScenario, reportScenario } = await import("./fixtures/usage-performance");

useDashboardsStore.subscribe((state, prev) => trackMcpEdits(state.dashboards, prev.dashboards));

const dataset = {
  id: "ds1",
  name: "Status",
  mode: "expert" as const,
  simple: {
    schema: "",
    table: "",
    join: null,
    joins: [],
    dimension: null,
    dimension2: null,
    metrics: [],
    filters: [],
    dateColumn: null,
    sort: "dimension" as const,
    limit: 50,
  },
  sql: "SELECT status, COUNT(*) AS n FROM orders GROUP BY status",
  mapping: { dimension: "status", dimension2: null, metrics: ["n"], dateColumn: null },
};

function file(stamp: string, name = "Sales", id = "m1") {
  return {
    id,
    connectionId: "conn",
    name,
    refreshSec: 30,
    createdAt: 1,
    datasets: [dataset],
    widgets: [
      {
        id: "w1",
        chart: "donut" as const,
        datasetId: "ds1",
        title: "Status",
        period: "all" as const,
        options: { showPercent: true },
        x: 0,
        y: 0,
        w: 4,
        h: 8,
      },
    ],
    stamp,
    trusted: true as boolean | undefined,
  };
}

const boards = () => useDashboardsStore.getState().dashboards;
const mcpBoards = () => boards().filter((d) => d.mcpId);
const writes = () => calls.filter((c) => c.cmd !== "mcp_dashboards");
const saved = () =>
  calls
    .filter((c) => c.cmd === "mcp_dashboard_save")
    .map((c) => c.args.dashboard as Record<string, unknown>);

async function build(name: string, database: string | null = null): Promise<string> {
  const id = useDashboardsStore.getState().add("conn", database, name);
  await pollMcpDashboards();
  return id;
}

function ownFile(id: string, stamp: string, name: string, extra: Record<string, unknown> = {}) {
  return { ...file(stamp, name, id), own: true, ...extra };
}

beforeEach(async () => {
  await Bun.sleep(450);
  refuseSave = false;
  read = async () => files;
  useDashboardsStore.setState({ dashboards: [], active: {} });
  files = [];
  applyMcpDashboards([]);
  await Bun.sleep(0);
  calls.length = 0;
  prompts.length = 0;
  confirmAnswer = false;
});

test("untrusted dashboard files need confirmation before their SQL runs", async () => {
  const untrusted = (stamp: string, sql = dataset.sql) => ({
    ...file(stamp),
    trusted: false,
    datasets: [{ ...dataset, sql }],
  });
  applyMcpDashboards([untrusted("s1", "DELETE FROM orders RETURNING status, 1 AS n")]);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain("DELETE FROM orders");
  expect(mcpBoards()).toEqual([]);
  applyMcpDashboards([untrusted("s1", "DELETE FROM orders RETURNING status, 1 AS n")]);
  expect(prompts).toHaveLength(1);
  expect(mcpBoards()).toEqual([]);
  applyMcpDashboards([{ ...file("s2"), trusted: undefined }]);
  expect(prompts).toHaveLength(2);
  expect(mcpBoards()).toEqual([]);
  confirmAnswer = true;
  applyMcpDashboards([untrusted("s3")]);
  expect(prompts).toHaveLength(3);
  expect(mcpBoards().map((d) => d.mcpStamp)).toEqual(["s3"]);
  confirmAnswer = false;
  applyMcpDashboards([{ ...untrusted("s4"), name: "Renamed" }]);
  expect(prompts).toHaveLength(3);
  expect(mcpBoards()[0]).toMatchObject({ name: "Renamed", mcpStamp: "s4" });
  applyMcpDashboards([untrusted("s5", "UPDATE orders SET status = 'x' RETURNING status, 1 AS n")]);
  expect(prompts).toHaveLength(4);
  expect(mcpBoards()[0]).toMatchObject({ mcpStamp: "s4" });
  expect(mcpBoards()[0].datasets[0].sql).toBe(dataset.sql);
  await Bun.sleep(450);
  expect(writes()).toEqual([]);
});

test("imports new MCP dashboards locked and active", async () => {
  useDashboardsStore.getState().add("conn", null, "Mine");
  files = [file("s1")];
  await pollMcpDashboards();
  const board = mcpBoards().find((d) => d.mcpId === "m1");
  expect(board).toMatchObject({
    mcpId: "m1",
    mcpStamp: "s1",
    connectionId: "conn",
    name: "Sales",
    locked: true,
    refreshSec: 30,
  });
  expect(board?.widgets[0].chart).toBe("donut");
  expect(useDashboardsStore.getState().active.conn).toBe(board?.id ?? "");
  expect(boards()).toHaveLength(2);
  await Bun.sleep(450);
  expect(saved().map((d) => d.name)).toEqual(["Mine"]);
});

test("self-built dashboards become files that the AI can find and edit", async () => {
  const id = await build("Vertrieb", "crm");
  const other = await build("Lager");
  expect(saved()).toEqual([
    {
      id,
      connectionId: "conn",
      database: "crm",
      name: "Vertrieb",
      datasets: [],
      widgets: [],
      refreshSec: 0,
      own: true,
      createdAt: boards()[0].createdAt,
    },
    expect.objectContaining({ id: other, name: "Lager", own: true }),
  ]);
  expect(boards().map((d) => [d.mcpId, d.mcpStamp])).toEqual([
    [id, `saved-${saveCount - 1}`],
    [other, `saved-${saveCount}`],
  ]);
  files = boards().map((d) => ({ id: d.mcpId, stamp: d.mcpStamp }));
  await pollMcpDashboards();
  expect(saved()).toHaveLength(2);
  expect(calls.at(-1)?.args.known).toEqual({
    [id]: `saved-${saveCount - 1}`,
    [other]: `saved-${saveCount}`,
  });
  useDashboardsStore.getState().update(id, { name: "Vertrieb 2027" });
  await Bun.sleep(450);
  expect(saved()).toHaveLength(3);
  expect(saved()[2]).toMatchObject({ id, name: "Vertrieb 2027", own: true, database: "crm" });
});

test("a new dashboard is stored without a poll", async () => {
  const id = useDashboardsStore.getState().add("conn", null, "Neu");
  useDashboardsStore.getState().update(id, { name: "Neu 2" });
  await Bun.sleep(450);
  expect(saved()).toHaveLength(1);
  expect(saved()[0]).toMatchObject({ id, name: "Neu 2", own: true });
  expect(boards()[0]).toMatchObject({ mcpId: id, mcpStamp: `saved-${saveCount}` });
});

test("a missing file never drops a self-built dashboard, it is written again", async () => {
  const id = await build("Mein Dashboard");
  applyMcpDashboards([]);
  applyMcpDashboards([]);
  expect(boards().map((d) => d.name)).toEqual(["Mein Dashboard"]);
  expect(saved()).toHaveLength(1);
  await Bun.sleep(3050);
  expect(saved()).toHaveLength(2);
  expect(saved()[1]).toMatchObject({ id, name: "Mein Dashboard", own: true });
  expect(boards()[0].mcpStamp).toBe(`saved-${saveCount}`);
});

test("AI edits on a self-built dashboard apply in place and can be undone", async () => {
  const id = await build("Vertrieb", "crm");
  await Bun.sleep(450);
  applyMcpDashboards([ownFile(id, "ai-1", "Vertrieb neu", { database: "crm" })]);
  expect(boards()).toHaveLength(1);
  expect(boards()[0]).toMatchObject({ id, name: "Vertrieb neu", mcpStamp: "ai-1" });
  expect(boards()[0].database).toBe("crm");
  expect(boards()[0].locked).toBe(false);
  expect(saved()).toHaveLength(1);
  undoDashboards();
  expect(boards()[0]).toMatchObject({ id, name: "Vertrieb", widgets: [] });
  await Bun.sleep(450);
  expect(saved()).toHaveLength(2);
  expect(saved()[1]).toMatchObject({ id, name: "Vertrieb", own: true });
});

test("a dashboard deleted by the AI can be restored from the notice", async () => {
  const id = await build("Vertrieb");
  const marker = { ...ownFile(id, "gone", "Vertrieb"), datasets: [], widgets: [], deleted: true };
  applyMcpDashboards([marker]);
  await Bun.sleep(0);
  expect(boards()).toEqual([]);
  expect(calls.filter((c) => c.cmd === "mcp_dashboard_delete").map((c) => c.args.id)).toEqual([id]);
  const notice = toast.getHistory().at(-1) as unknown as {
    title: string;
    action: { label: string; onClick: () => void };
  };
  expect(notice.title).toContain("Vertrieb");
  expect(notice.action.label).toBe("Wiederherstellen");
  notice.action.onClick();
  expect(boards()).toMatchObject([{ id, name: "Vertrieb" }]);
  await Bun.sleep(450);
  expect(saved().at(-1)).toMatchObject({ id, name: "Vertrieb", own: true });
  applyMcpDashboards([{ ...marker, id: "unknown" }]);
  expect(boards()).toHaveLength(1);
});

test("files of another installation are not imported", async () => {
  applyMcpDashboards([ownFile("foreign", "s1", "Fremd")]);
  expect(boards()).toEqual([]);
  await Bun.sleep(0);
  expect(writes()).toEqual([]);
});

test("a poll that started before a save cannot bring back the old version", async () => {
  const id = await build("Alt");
  let release = () => {};
  let reads = 0;
  read = () => {
    reads++;
    if (reads > 1) return Promise.resolve([{ id, stamp: boards()[0].mcpStamp }]);
    return new Promise((resolve) => {
      release = () => resolve([ownFile(id, "old", "Alt")]);
    });
  };
  const polling = pollMcpDashboards();
  await Bun.sleep(0);
  useDashboardsStore.getState().update(id, { name: "Neu" });
  await Bun.sleep(450);
  expect(saved().at(-1)).toMatchObject({ name: "Neu" });
  release();
  await polling;
  expect(reads).toBe(2);
  expect(boards()[0]).toMatchObject({ name: "Neu", mcpStamp: `saved-${saveCount}` });
});

test("a failed save keeps the version of the user and is tried again", async () => {
  const id = await build("Start");
  refuseSave = true;
  useDashboardsStore.getState().update(id, { name: "Vom Benutzer" });
  await Bun.sleep(450);
  refuseSave = false;
  const failed = saved().length;
  applyMcpDashboards([ownFile(id, "ai-2", "Von der KI")]);
  expect(boards()[0].name).toBe("Vom Benutzer");
  await Bun.sleep(450);
  expect(saved()).toHaveLength(failed + 1);
  expect(saved().at(-1)).toMatchObject({ name: "Vom Benutzer" });
});

test("200 unchanged dashboards cost no store update, no write and little time", async () => {
  const many = Array.from({ length: 200 }, (_, index) => ({
    ...file(`s${index}`, `Dashboard ${index}`, `d${index}`),
    mcpId: `d${index}`,
    mcpStamp: `s${index}`,
    id: `d${index}`,
    database: null,
    locked: false,
    widgets: Array.from({ length: 30 }, (_, w) => ({ ...file("s").widgets[0], id: `w${w}`, y: w })),
  }));
  useDashboardsStore.setState({ dashboards: many as never, active: {} });
  const stubs = many.map(({ id, mcpStamp }) => ({ id, stamp: mcpStamp }));
  applyMcpDashboards(stubs);
  await Bun.sleep(450);
  calls.length = 0;
  let updates = 0;
  const stop = useDashboardsStore.subscribe(() => updates++);
  const poll = await measureScenario(() => applyMcpDashboards(stubs), 50);
  stop();
  expect(updates).toBe(0);
  let previous = boards();
  let x = 0;
  const drag = await measureScenario(() => {
    const widgets = previous[0].widgets.map((w) => ({ ...w, x: ++x % 8 }));
    const next = [{ ...previous[0], widgets }, ...previous.slice(1)];
    trackMcpEdits(next, previous);
    previous = next;
  }, 100);
  reportScenario("mcp dashboard poll, 200 unchanged", poll);
  reportScenario("mcp dashboard edit tracking, 200 dashboards", drag);
  useDashboardsStore.getState().update("d0", { widgets: previous[0].widgets });
  await Bun.sleep(450);
  expect(saved().map((d) => d.id)).toEqual(["d0"]);
  expect(poll.medianMs).toBeLessThan(3);
  expect(drag.medianMs).toBeLessThan(3);
}, 30_000);

test("CSS design synchronizes in both directions without database requests", async () => {
  const design = { css: ".dashboard-widget { border-radius: 24px; }", enabled: true };
  applyMcpDashboards([{ ...file("css-1"), design }]);
  const board = mcpBoards()[0];
  expect(board.design).toEqual(design);
  const changed = { css: ":root { --dash-color-1: #f0f; }", enabled: false };
  useDashboardsStore.getState().update(board.id, { design: changed });
  await Bun.sleep(450);
  expect(writes()).toHaveLength(1);
  expect((writes()[0].args.dashboard as { design: unknown }).design).toEqual(changed);
  expect(calls.some(({ cmd }) => cmd === "execute_query")).toBe(false);
  applyMcpDashboards([{ ...file("css-2"), design }]);
  expect(mcpBoards()[0].design).toEqual(design);
  applyMcpDashboards([{ ...file("css-3"), design: null } as ReturnType<typeof file>]);
  expect(mcpBoards()[0].design).toBeUndefined();
});

test("unchanged stamps keep the store untouched, new stamps update in place", async () => {
  applyMcpDashboards([file("s1")]);
  const first = mcpBoards()[0];
  useDashboardsStore.getState().update(first.id, { locked: false });
  await Bun.sleep(450);
  const unlocked = mcpBoards()[0];
  applyMcpDashboards([file("s1")]);
  expect(mcpBoards()[0]).toBe(unlocked);
  applyMcpDashboards([file("s2", "Sales v2")]);
  const next = mcpBoards()[0];
  expect(next.id).toBe(first.id);
  expect(next.name).toBe("Sales v2");
  expect(next.mcpStamp).toBe("s2");
  expect(next.locked).toBe(false);
  await Bun.sleep(450);
  expect(writes()).toEqual([]);
});

test("removed files drop the dashboard without deleting anything", async () => {
  applyMcpDashboards([file("s1"), file("t1", "Other", "m2")]);
  expect(mcpBoards()).toHaveLength(2);
  applyMcpDashboards([file("t1", "Other", "m2")]);
  expect(mcpBoards().map((d) => d.mcpId)).toEqual(["m2"]);
  await Bun.sleep(450);
  expect(writes()).toEqual([]);
});

test("edits in the app are written back once, debounced", async () => {
  applyMcpDashboards([file("s1")]);
  const board = mcpBoards()[0];
  const store = useDashboardsStore.getState();
  store.update(board.id, { name: "Renamed" });
  store.update(board.id, (d) => ({ widgets: d.widgets.map((w) => ({ ...w, x: 4 })) }));
  store.update(board.id, { refreshSec: 60 });
  expect(writes()).toEqual([]);
  await Bun.sleep(450);
  expect(writes()).toHaveLength(1);
  expect(writes()[0]).toEqual({
    cmd: "mcp_dashboard_save",
    args: {
      dashboard: {
        id: "m1",
        connectionId: "conn",
        name: "Renamed",
        datasets: [dataset],
        widgets: [{ ...file("s1").widgets[0], x: 4 }],
        refreshSec: 60,
      },
    },
  });
  expect(mcpBoards()[0].mcpStamp).toBe(`saved-${saveCount}`);
  store.update(board.id, { locked: false });
  await Bun.sleep(450);
  expect(writes()).toHaveLength(1);
});

test("pending local edits are not overwritten by a poll", async () => {
  applyMcpDashboards([file("s1")]);
  const board = mcpBoards()[0];
  useDashboardsStore.getState().update(board.id, { name: "Local" });
  applyMcpDashboards([file("s2", "Remote")]);
  applyMcpDashboards([]);
  expect(mcpBoards()[0].name).toBe("Local");
  await Bun.sleep(450);
  expect(writes()[0].args).toMatchObject({ dashboard: { name: "Local" } });
});

test("dashboards cleared in the storage settings lose their files too", async () => {
  const kept = await build("Bleibt");
  const gone = await build("Weg");
  const stored = () => JSON.stringify({ state: { dashboards: boards() }, version: 0 });
  const everything = stored();
  const onlyKept = JSON.stringify({
    state: { dashboards: boards().filter((d) => d.id === kept) },
    version: 0,
  });
  const removed = () =>
    calls.filter((c) => c.cmd === "mcp_dashboard_delete").map((c) => c.args.id as string);
  const steps: string[] = [];
  const original = {
    location: Object.getOwnPropertyDescriptor(window, "location"),
    localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
  };
  Object.defineProperty(window, "location", {
    value: { reload: () => steps.push(`reload after ${removed().length}`) },
    configurable: true,
  });
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    configurable: true,
  });
  try {
    await commitStorageEdits({ "l8db-other": null });
    await commitStorageEdits({ "l8db-dashboards": everything });
    await commitStorageEdits({ "l8db-dashboards": "{ kaputt" });
    expect(removed()).toEqual([]);
    await commitStorageEdits({ "l8db-dashboards": onlyKept });
    expect(removed()).toEqual([gone]);
    await commitStorageEdits({ "l8db-dashboards": null });
    expect(removed().slice(1).sort()).toEqual([kept, gone].sort());
    expect(steps).toEqual([0, 0, 0, 1, 3].map((count) => `reload after ${count}`));
  } finally {
    storage.clear();
    for (const [target, key, descriptor] of [
      [window, "location", original.location],
      [globalThis, "localStorage", original.localStorage],
    ] as const) {
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else Reflect.deleteProperty(target, key);
    }
  }
});

test("deleting before the first sync still deletes the file", async () => {
  useDashboardsStore
    .getState()
    .importDashboard({ name: "Restored", mcpId: "m9", datasets: [], widgets: [] }, "conn", null);
  const board = mcpBoards()[0];
  useDashboardsStore.getState().remove(board.id);
  await Bun.sleep(450);
  expect(writes()).toEqual([{ cmd: "mcp_dashboard_delete", args: { id: "m9" } }]);
});

test("deleting in the app deletes the file, duplicates are plain dashboards", async () => {
  applyMcpDashboards([file("s1")]);
  const board = mcpBoards()[0];
  const copyId = useDashboardsStore.getState().duplicate(board.id);
  const copy = useDashboardsStore.getState().dashboards.find((d) => d.id === copyId);
  expect(copy?.mcpId).toBeNull();
  useDashboardsStore.getState().update(copyId, { name: "Copy edited" });
  useDashboardsStore.getState().remove(board.id);
  await Bun.sleep(450);
  expect(writes()[0]).toEqual({ cmd: "mcp_dashboard_delete", args: { id: "m1" } });
  expect(saved()).toHaveLength(1);
  expect(saved()[0]).toMatchObject({ id: copyId, name: "Copy edited", own: true });
  applyMcpDashboards([]);
  expect(useDashboardsStore.getState().dashboards.map((d) => d.name)).toEqual(["Copy edited"]);
});

test("compared databases synchronize both ways, switched-off ones stay local, new sources need approval", async () => {
  const compare = [{ connectionId: "stage", name: "Staging" }];
  const pinned = { ...dataset, sources: [{ connectionId: "lite", name: "Kasse", junk: 1 }] };
  applyMcpDashboards([{ ...file("s1"), compare, datasets: [pinned] }]);
  const board = mcpBoards()[0];
  expect(board.compare).toEqual(compare);
  expect(board.datasets[0].sources).toEqual([{ connectionId: "lite", name: "Kasse" }]);

  const store = useDashboardsStore.getState();
  store.update(board.id, { compareOff: ["stage\u0000"] });
  await Bun.sleep(450);
  expect(writes()).toEqual([]);

  store.update(board.id, { compare: [...compare, { connectionId: "eu", name: "EU" }] });
  await Bun.sleep(450);
  expect(writes()).toHaveLength(1);
  const written = writes()[0].args.dashboard as Record<string, unknown>;
  expect(written.compare).toEqual([...compare, { connectionId: "eu", name: "EU" }]);
  expect(written).not.toHaveProperty("compareOff");

  applyMcpDashboards([
    { ...file("s3"), trusted: false, compare: [{ connectionId: "fremd", name: "Fremd" }] },
  ]);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain("liest aus weiteren Verbindungen");
  expect(prompts[0]).toContain("Fremd");
  expect(mcpBoards()[0].compare).toHaveLength(2);

  applyMcpDashboards([
    {
      ...file("s4"),
      compare: "stage",
      datasets: [{ ...dataset, sources: "lite" }],
    } as unknown as ReturnType<typeof file>,
  ]);
  expect(mcpBoards()[0]).toMatchObject({ mcpStamp: "s4", compare: [] });
  expect(mcpBoards()[0].datasets[0]).not.toHaveProperty("sources");
});

test("rust chart catalogue matches CHARTS", async () => {
  const source = await Bun.file(`${import.meta.dir}/../src-tauri/src/mcp/dashboard.rs`).text();
  const pattern =
    /Kind\s*\{\s*name:\s*"(\w+)",\s*dim:\s*"(\w+)",\s*metrics:\s*\((\d+),\s*(\d+)\),\s*size:\s*\((\d+),\s*(\d+)\),\s*options:\s*"([^"]*)"/g;
  const rust = Object.fromEntries(
    [...source.matchAll(pattern)].map((m) => [
      m[1],
      {
        dim: m[2],
        metrics: [Number(m[3]), Number(m[4])],
        w: Number(m[5]),
        h: Number(m[6]),
        options: m[7].split(" ").sort(),
      },
    ]),
  );
  const ts = Object.fromEntries(
    Object.entries(CHARTS).map(([kind, def]) => [
      kind,
      {
        dim: def.dim,
        metrics: def.metrics,
        w: def.w,
        h: def.h,
        options: [...def.options].sort(),
      },
    ]),
  );
  expect(rust).toEqual(ts);
  const style = source.match(/const STYLE_OPTIONS: &\[&str\] = &\[([^\]]*)\]/)?.[1] ?? "";
  expect([...style.matchAll(/"(\w+)"/g)].map((m) => m[1]).sort()).toEqual(
    [...STYLE_OPTIONS].sort(),
  );
});
