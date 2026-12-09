import { expect, mock, test } from "bun:test";
import * as tauriEvent from "@tauri-apps/api/event";
import { measureScenario, reportScenario } from "../scripts/performance-report";

const calls: { command: string; args: Record<string, unknown> }[] = [];
let announce: ((event: { payload: unknown }) => void) | undefined;

mock.module("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (command: string, args: Record<string, unknown> = {}) => {
    calls.push({ command, args });
    return command === "tab_windows" ? [] : null;
  },
}));

mock.module("@tauri-apps/api/event", () => ({
  ...tauriEvent,
  listen: async (_event: string, handler: (event: { payload: unknown }) => void) => {
    announce = handler;
    return () => undefined;
  },
}));

const { setAppRouter } = await import("../src/lib/app-router");
const { useConnectionsStore } = await import("../src/lib/connections");
const { canPopOut, isTabPoppedOut, popOutTab, returnTab, useTabWindows } = await import(
  "../src/lib/tab-windows"
);
const { popoutWindowTabs, tabKey } = await import("../src/lib/table-tabs");

type Tab = Parameters<typeof popOutTab>[0];

setAppRouter({
  buildLocation: (options: { to: string; params?: Record<string, string> }) => ({
    href: options.to.replace(/\$(\w+)/g, (_, name: string) =>
      encodeURIComponent(options.params?.[name] ?? ""),
    ),
  }),
} as never);

const query = { kind: "query", id: "q1", title: "Bestellungen", sql: "select 1" } as Tab;
const opened = (command: string) => calls.filter((call) => call.command === command);

test("popping out a tab opens one window on its route and tracks it per connection", async () => {
  useConnectionsStore.setState({ activeId: "conn-a" });
  await popOutTab(query);
  expect(opened("open_tab_window")).toEqual([
    {
      command: "open_tab_window",
      args: {
        connection: "conn-a",
        key: "query:q1",
        path: "/query/q1?popout=query%3Aq1&connection=conn-a",
        title: "Bestellungen",
      },
    },
  ]);

  announce?.({ payload: [{ label: "tab-1", connection: "conn-a", key: "query:q1" }] });
  const { windows } = useTabWindows.getState();
  expect(isTabPoppedOut(windows, "conn-a", "query:q1")).toBe(true);
  expect(isTabPoppedOut(windows, "conn-b", "query:q1")).toBe(false);
  expect(isTabPoppedOut(windows, "conn-a", "query:q2")).toBe(false);

  await returnTab("query:q1");
  expect(opened("close_tab_window").at(-1)?.args).toEqual({
    connection: "conn-a",
    key: "query:q1",
  });
  expect(canPopOut({ kind: "tool", tool: "workbench" } as Tab)).toBe(false);
  expect(canPopOut({ kind: "alter-table", schema: "SCOTT", table: "ORDERS" } as Tab)).toBe(false);
  expect(canPopOut(query)).toBe(true);
  useConnectionsStore.setState({
    connections: [{ id: "conn-a", name: "orders.db", kind: "sqlite", temporary: true }] as never,
  });
  expect(canPopOut(query)).toBe(false);
  useConnectionsStore.setState({ connections: [] });
});

test("a popout follows the main window's tab list but keeps its own tab", () => {
  const edited = { ...query, sql: "select 2" } as Tab;
  const other = { kind: "table", schema: "SCOTT", table: "ORDERS" } as Tab;
  const added = { kind: "table", schema: "SCOTT", table: "EMP" } as Tab;
  expect(popoutWindowTabs([query, added], [edited, other], "query:q1")).toEqual([edited, added]);
  expect(popoutWindowTabs([added], [edited, other], "query:q1")).toEqual([added]);
});

test("tab window markers stay cheap for large tab bars and never poll", async () => {
  const tabs = Array.from(
    { length: 2_000 },
    (_, index) => ({ kind: "table", schema: "SCOTT", table: `ORDERS_${index}` }) as Tab,
  );
  const keys = tabs.map(tabKey);
  const windows = Array.from({ length: 50 }, (_, index) => ({
    label: `tab-${index + 1}`,
    connection: index % 2 ? "conn-a" : "conn-b",
    key: keys[index * 40],
  }));
  let marked = 0;
  const lookup = await measureScenario(() => {
    marked = keys.filter((key) => isTabPoppedOut(windows, "conn-a", key)).length;
  });
  const listCalls = opened("tab_windows").length;
  await new Promise((resolve) => setTimeout(resolve, 50));

  await reportScenario("tab-window-markers", {
    tabs: keys.length,
    windows: windows.length,
    marked,
    ...lookup,
    listCalls,
  });
  expect(marked).toBe(25);
  expect(lookup.p95Ms).toBeLessThan(25);
  expect(listCalls).toBe(1);
  expect(opened("tab_windows").length).toBe(listCalls);
});
