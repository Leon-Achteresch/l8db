import { expect, mock, test } from "bun:test";
import { reportScenario } from "../scripts/performance-report";

const sent: string[] = [];
mock.module("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (command: string, args: unknown) => {
    if (command === "set_menu_state") sent.push(JSON.stringify(args));
    return null;
  },
}));
mock.module("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ listen: async () => () => undefined }),
}));
Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
const events = new EventTarget();
Object.assign(window, {
  addEventListener: events.addEventListener.bind(events),
  removeEventListener: events.removeEventListener.bind(events),
  dispatchEvent: events.dispatchEvent.bind(events),
});

const { initAppMenu } = await import("../src/lib/app-menu");
const { menuState } = await import("../src/lib/app-menu-state");
const { HOTKEY_COMMANDS, onHotkeyAction } = await import("../src/lib/hotkeys");
const { useTableTabs } = await import("../src/lib/table-tabs");

class Observer {
  observe() {}
  disconnect() {}
}
Object.assign(globalThis, {
  MutationObserver: Observer,
  document: {
    getElementById: () => ({ parentElement: null }),
    querySelectorAll: () => [],
    hasFocus: () => true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  },
});

const settle = (ms = 250) => new Promise((resolve) => setTimeout(resolve, ms));

test("menu bar: cheap state, one message per real change, silent when idle", async () => {
  const tab = (id: number) => ({
    kind: "query" as const,
    id: `q${id}`,
    title: `Abfrage ${id}`,
    sql: `select ${id}`,
  });
  useTableTabs.setState({ tabs: Array.from({ length: 300 }, (_, id) => tab(id)) as never });
  const stops = HOTKEY_COMMANDS.map(({ id }) =>
    onHotkeyAction(
      id,
      () => undefined,
      () => useTableTabs.getState().tabs.length > 0,
    ),
  );
  const durations = Array.from({ length: 2000 }, () => {
    const started = performance.now();
    menuState(false);
    return performance.now() - started;
  }).sort((a, b) => a - b);

  const stop = initAppMenu();
  await settle();
  const first = sent.length;
  for (let edit = 0; edit < 5000; edit++) useTableTabs.setState({});
  await settle();
  const afterTyping = sent.length;
  const remount = HOTKEY_COMMANDS.slice(0, 20).map(({ id }) =>
    onHotkeyAction(`${id}.copy`, () => undefined),
  );
  await settle();
  const afterMount = sent.length;
  await settle(400);

  const medianMs = durations[1000];
  const p95Ms = durations[1900];
  await reportScenario("app-menu-state", {
    commands: HOTKEY_COMMANDS.length,
    tabs: 300,
    runs: durations.length,
    medianMs,
    p95Ms,
    bytes: sent[0].length,
  });
  expect(medianMs).toBeLessThan(1);
  expect(p95Ms).toBeLessThan(3);
  expect(sent[0].length).toBeLessThan(8000);
  expect([first, afterTyping, afterMount, sent.length]).toEqual([1, 1, 2, 2]);
  stop();
  for (const end of [...stops, ...remount]) end();
});
