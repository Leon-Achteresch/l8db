import { expect, mock, test } from "bun:test";

const storage = new Map<string, string>();
let storageWrites = 0;
const localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    if (key === "l8db-dashboards") storageWrites++;
    storage.set(key, value);
  },
  removeItem: (key: string) => storage.delete(key),
};
const page = Object.assign(new EventTarget(), { localStorage });
Object.defineProperty(globalThis, "window", { value: page, configurable: true });
Object.defineProperty(globalThis, "localStorage", { value: localStorage, configurable: true });

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
mock.module("@tauri-apps/api/core", () => ({
  Resource: class {},
  Channel: class {},
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    return cmd === "mcp_dashboards" ? [] : "stamp";
  },
}));

const { useDashboardsStore } = await import("@/lib/dashboards/store");
const { applyMcpDashboards, trackMcpEdits } = await import("@/lib/dashboards/mcp-sync");
useDashboardsStore.subscribe((state, prev) => trackMcpEdits(state.dashboards, prev.dashboards));

const names = () => useDashboardsStore.getState().dashboards.map((d) => d.name);

function fromOtherWindow(dashboards: unknown[]): void {
  const newValue = JSON.stringify({ state: { dashboards, active: {} }, version: 2 });
  page.dispatchEvent(Object.assign(new Event("storage"), { key: "l8db-dashboards", newValue }));
}

test("a window leaves files to the window in which a dashboard was changed or deleted", async () => {
  const id = useDashboardsStore.getState().add("conn", null, "Start");
  await Bun.sleep(450);
  page.dispatchEvent(new Event("pagehide"));
  const [board] = useDashboardsStore.getState().dashboards;
  expect(board).toMatchObject({ mcpId: id, mcpStamp: "stamp" });
  expect(calls).toHaveLength(1);

  fromOtherWindow([
    { ...board, name: "Geändert", mcpStamp: "other" },
    { ...board, id: "second", mcpId: null, mcpStamp: null, name: "Neu" },
  ]);
  expect(names()).toEqual(["Geändert", "Neu"]);
  applyMcpDashboards([
    { id, stamp: "other" },
    { id: "second", stamp: "other" },
  ]);
  expect(names()).toEqual(["Geändert", "Neu"]);

  applyMcpDashboards([{ id: "second", stamp: "other" }]);
  fromOtherWindow([{ ...board, id: "second", mcpId: "second", mcpStamp: "other", name: "Neu" }]);
  expect(names()).toEqual(["Neu"]);
  await Bun.sleep(3100);
  expect(calls).toHaveLength(1);
});

test("files with an old connection or without the owner mark are rewritten once", async () => {
  const id = useDashboardsStore.getState().add("conn", null, "Umzug");
  await Bun.sleep(450);
  page.dispatchEvent(new Event("pagehide"));
  const board = useDashboardsStore.getState().dashboards.find((d) => d.id === id);
  if (!board) throw new Error("Dashboard fehlt");
  const { mcpId: _, mcpStamp: __, ...content } = board;
  const written = () =>
    calls
      .filter((call) => call.cmd === "mcp_dashboard_save")
      .map((call) => (call.args.dashboard as { connectionId: string }).connectionId);
  const reopen = async (connectionId: string, stamp: string, own = true) => {
    page.dispatchEvent(new Event("pagehide"));
    fromOtherWindow([{ ...board, connectionId, mcpStamp: stamp }]);
    calls.length = 0;
    applyMcpDashboards([{ ...content, stamp, own }]);
    await Bun.sleep(450);
    return written();
  };
  expect(await reopen("conn", "same")).toEqual([]);
  expect(await reopen("team", "moved")).toEqual(["team"]);
  expect(await reopen("conn", "before-update", false)).toEqual(["conn"]);
});

test.each([
  ["after the change itself arrived", true],
  ["before the change itself arrived", false],
])("a file saved by the other window never undoes its newer change, %s", async (_when, arrived) => {
  const id = useDashboardsStore.getState().add("conn", null, "Stand 0");
  await Bun.sleep(450);
  page.dispatchEvent(new Event("pagehide"));
  const board = useDashboardsStore.getState().dashboards.find((d) => d.id === id);
  if (!board) throw new Error("Dashboard fehlt");
  const { mcpId: _, mcpStamp: __, ...content } = board;
  if (arrived) fromOtherWindow([{ ...board, name: "Stand 1" }]);
  await Bun.sleep(300);
  storageWrites = 0;
  applyMcpDashboards([{ ...content, name: "Stand 1", stamp: "saved-1", own: true, trusted: true }]);
  expect(names()).toContain("Stand 1");
  fromOtherWindow([{ ...board, name: "Stand 2", mcpStamp: "saved-1" }]);
  expect(names()).toEqual(["Stand 2"]);
  page.dispatchEvent(new Event("pagehide"));
  await Bun.sleep(300);
  expect(names()).toEqual(["Stand 2"]);
  expect(storageWrites).toBe(0);
});
