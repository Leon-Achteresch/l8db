import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";

const sent: { enabled: string[]; keys: Record<string, string> }[] = [];
const listeners = new Map<string, (event: { payload: string }) => void>();
let order: string[] = [];
let refused = false;
let layer: object | null = null;
const show = async (next: object | null) => {
  layer = next && { closest: () => null, ...next };
  await Promise.resolve();
};
const observed = new Map<unknown, () => void>();

mock.module("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (command: string, args: { state: (typeof sent)[number] }) => {
    if (command !== "set_menu_state") return null;
    order.push("state");
    sent.push(args.state);
    if (refused) throw new Error("IT-Richtlinie nicht lesbar");
    return null;
  },
}));
mock.module("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    listen: async (event: string, handler: (event: { payload: string }) => void) => {
      order.push(`listen:${event}`);
      listeners.set(event, handler);
      return () => listeners.delete(event);
    },
  }),
}));
Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
const events = new EventTarget();
Object.assign(window, {
  addEventListener: events.addEventListener.bind(events),
  removeEventListener: events.removeEventListener.bind(events),
  dispatchEvent: events.dispatchEvent.bind(events),
});
const { initAppMenu } = await import("../src/lib/app-menu");
const { menuState, nativeKey } = await import("../src/lib/app-menu-state");
const { commandById, onHotkeyAction, swallowHeldKey, useHotkeysStore } = await import(
  "../src/lib/hotkeys"
);
const { useAiAccess } = await import("../src/lib/ai/access");
const { useConnectionsStore } = await import("../src/lib/connections");
const { useSettingsStore } = await import("../src/lib/settings");
const { useTableTabs } = await import("../src/lib/table-tabs");
const { appSidebarData } = await import("../src/features/sidebar/app-sidebar-data");

const visibility = new EventTarget();
const body = {};
const root = { parentElement: body };
Object.defineProperty(globalThis, "MutationObserver", {
  configurable: true,
  value: class {
    constructor(private changed: () => void) {}
    observe(node: unknown) {
      observed.set(node, this.changed);
    }
    disconnect() {
      observed.clear();
    }
  },
});
Object.defineProperty(globalThis, "document", {
  configurable: true,
  value: {
    getElementById: () => root,
    querySelectorAll: () => (layer ? [layer] : []),
    hasFocus: () => true,
    addEventListener: visibility.addEventListener.bind(visibility),
    removeEventListener: visibility.removeEventListener.bind(visibility),
  },
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
let stops: (() => void)[] = [];
const register = (id: string, possible?: () => boolean) => {
  const runs: string[] = [];
  stops.push(onHotkeyAction(id, () => runs.push(id), possible));
  return runs;
};

const rows = [
  ...readFileSync("src-tauri/src/app_menu.rs", "utf8").matchAll(/Item\(\s*"([^"]+)",\s*"([^"]+)"/g),
].map(([, id, label]) => ({ id, label }));
const shell = readFileSync("src/features/shell/app-hotkeys.tsx", "utf8");
const listening = new Set(
  [...shell.matchAll(/\bid: "([^"]+)"/g)].map(([, id]) => id).filter((id) => id !== "view.split"),
);
for (const file of new Bun.Glob("src/**/*.{ts,tsx}").scanSync())
  for (const [, id] of readFileSync(file, "utf8").matchAll(
    /(?:\b(?:on|use)HotkeyAction\(\s*|_COMMAND = )"([^"]+)"/g,
  ))
    listening.add(id);

beforeEach(async () => {
  sent.length = 0;
  order = [];
  await show(null);
});
afterEach(() => {
  for (const stop of stops) stop();
  stops = [];
  useHotkeysStore.setState({ overrides: {} });
  useSettingsStore.setState({ easyMode: false });
  useConnectionsStore.setState({ activeId: null });
  useTableTabs.setState({ tabs: [] });
  useAiAccess.setState({ enabled: true });
});

test("shortcuts turn into macOS menu keys, plain typing keys do not", () => {
  expect(nativeKey("Mod+Alt+C")).toBe("Alt+Cmd+C");
  expect(nativeKey("Mod+Backspace")).toBe("Cmd+Backspace");
  expect(nativeKey("Shift+F2")).toBe("Shift+F2");
  for (const plain of ["Enter", "?", "Delete", "Shift+A"]) expect(nativeKey(plain)).toBeUndefined();
});

test("the bar names existing commands the way the app does", () => {
  const shortened: Record<string, string> = {
    "help.cheatsheet": "Spickzettel",
    "issue.report": "Fehler melden …",
    "query.openFile": "SQL-Datei öffnen …",
    "settings.open": "Einstellungen …",
    "shortcuts.open": "Tastenkürzel",
    "sidebar.toggle": "Seitenleiste ein-/ausblenden",
    "tab.newQuery": "Neue Abfrage",
    "view.split": "Ansicht teilen",
    "view.zoomIn": "Vergrößern",
    "view.zoomOut": "Verkleinern",
    "view.zoomReset": "Originalgröße",
    "window.new": "Neues Fenster",
  };
  expect(rows.length).toBeGreaterThan(50);
  for (const { id, label } of rows) {
    if (!id.startsWith("open:")) expect(listening).toContain(id);
    if (id.startsWith("open:")) {
      const target = appSidebarData.navMain.find((item) => `open:${item.url}` === id);
      expect({ id, label: target?.title }).toEqual({ id, label });
    } else if (id.startsWith("menu.")) expect(shell).toContain(`id: "${id}"`);
    else expect({ id, label: shortened[id] ?? commandById(id)?.label }).toEqual({ id, label });
  }
});

test("only what has a listener and is possible right now is enabled", async () => {
  register("tab.newQuery");
  register("query.run", () => false);
  register("objects.search");
  register("view.split");
  register("view.zoomIn");
  expect(menuState(false).enabled.sort()).toEqual(["tab.newQuery", "view.split", "view.zoomIn"]);
  useConnectionsStore.setState({ activeId: "a" });
  useSettingsStore.setState({ easyMode: true });
  expect(menuState(false).enabled.sort()).toEqual([
    "objects.search",
    "tab.newQuery",
    "view.zoomIn",
  ]);
  await show({});
  expect(menuState(false).enabled).toEqual(["view.zoomIn"]);
});

test("the bar shows the keys that are in effect", async () => {
  const { keys } = menuState(false);
  expect(keys).toMatchObject({
    "tab.newQuery": "Cmd+T",
    "view.zoomIn": "Cmd++",
    "query.runScript": "Alt+Shift+Cmd+Enter",
    "app.refresh": "F5",
    "app.hide": "Cmd+H",
    "window.close": "Cmd+W",
  });
  expect(keys["help.cheatsheet"]).toBeUndefined();
  expect(keys["query.history"]).toBeUndefined();

  register("tab.close");
  register("query.history");
  expect(menuState(true).keys).toMatchObject({ "window.close": "Cmd+W" });
  expect(menuState(true).keys["tab.close"]).toBeUndefined();
  await show({ parentElement: body });
  expect(menuState(true).keys["window.close"]).toBeUndefined();
  await show(null);
  useTableTabs.getState().openQueryTab();
  const inQuery = menuState(true).keys;
  expect(inQuery["tab.close"]).toBe("Cmd+W");
  expect(inQuery["query.history"]).toBe("Cmd+H");
  expect(inQuery["window.close"]).toBeUndefined();
  expect(inQuery["app.hide"]).toBeUndefined();
  expect(inQuery["app.refresh"]).toBe("F5");
  useConnectionsStore.setState({ activeId: "a" });
  expect(menuState(true).keys["app.refresh"]).toBeUndefined();

  useHotkeysStore.setState({
    overrides: { "tab.newQuery": "Mod+Alt+T", "tab.close": "Mod+Alt+W", "app.refresh": "Mod+R" },
  });
  expect(menuState(true).keys).toMatchObject({
    "tab.newQuery": "Alt+Cmd+T",
    "tab.close": "Alt+Cmd+W",
    "window.close": "Cmd+W",
    "app.refresh": "Cmd+R",
  });
});

test("a window reports after it listens, then only changes, and re-checks every pick", async () => {
  let possible = true;
  const runs = register("tab.newQuery", () => possible);
  const stop = initAppMenu();
  await settle();
  expect(order[0]).toBe("listen:menu-command");
  expect(sent).toHaveLength(1);
  for (let i = 0; i < 20; i++) useSettingsStore.setState({ uiScale: 100 });
  await settle();
  expect(sent).toHaveLength(1);
  register("go.home");
  register("go.connections");
  await settle();
  expect(sent).toHaveLength(2);
  expect(sent[1].enabled).toContain("go.home");

  const pick = (payload: string) => listeners.get("menu-command")?.({ payload });
  pick("tab.newQuery");
  pick("query.run");
  expect(runs).toEqual(["tab.newQuery"]);
  possible = false;
  pick("tab.newQuery");
  possible = true;
  await show({});
  pick("tab.newQuery");
  expect(runs).toHaveLength(1);
  await show(null);

  visibility.dispatchEvent(new Event("visibilitychange"));
  await settle();
  expect(sent).toHaveLength(3);
  stop();
  await settle();
  expect(listeners.size).toBe(0);
  register("go.mcp");
  await settle();
  expect(sent).toHaveLength(3);
});

test("a refused report is sent again with the next change", async () => {
  refused = true;
  const stop = initAppMenu();
  await settle();
  refused = false;
  expect(sent).toHaveLength(1);
  useSettingsStore.setState({ uiScale: 100 });
  await settle();
  expect(sent).toHaveLength(2);
  stop();
});

test("the bar follows dialogs that open and close inside the page or at the body", async () => {
  register("tab.newQuery");
  const stop = initAppMenu();
  await settle();
  const holder = { parentElement: root };
  for (const [opens, parent] of [
    [root, root],
    [body, body],
    [root, holder],
  ]) {
    expect([...observed.keys()]).toEqual([root, body]);
    expect(sent.at(-1)?.enabled).toEqual(["tab.newQuery"]);
    await show({ parentElement: parent });
    observed.get(opens)?.();
    await settle();
    expect(sent.at(-1)?.enabled).toEqual([]);
    await show(null);
    observed.get(parent)?.();
    await settle();
  }
  expect(sent.at(-1)?.enabled).toEqual(["tab.newQuery"]);
  stop();
});

test("the bar is back as soon as a dialog starts to close", async () => {
  register("tab.newQuery");
  const stop = initAppMenu();
  await show({ parentElement: body });
  const dialog = layer;
  await settle();
  expect(sent.at(-1)?.enabled).toEqual([]);
  await show(null);
  observed.get(dialog)?.();
  await settle();
  expect(sent.at(-1)?.enabled).toEqual(["tab.newQuery"]);
  stop();
});

test("the bar follows a dialog in a container that stays, and the AI switch", async () => {
  register("tab.newQuery");
  register("ai.toggle");
  const stop = initAppMenu();
  await settle();
  expect(sent.at(-1)?.enabled).toEqual(["tab.newQuery", "ai.toggle"]);
  await show({ parentElement: body });
  visibility.dispatchEvent(new Event("focusin"));
  await settle();
  expect(sent.at(-1)?.enabled).toEqual([]);
  await show(null);
  useAiAccess.setState({ enabled: false });
  await settle();
  expect(sent.at(-1)?.enabled).toEqual(["tab.newQuery"]);
  stop();
});

test("a key that was just recorded does nothing until it is released", () => {
  const press = (type: string, repeat = false) => {
    const event = Object.assign(new Event(type, { cancelable: true }), { repeat });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  swallowHeldKey();
  expect([press("keydown", true), press("keydown", true), press("keydown")]).toEqual([
    true,
    true,
    false,
  ]);
  press("keyup");
  expect(press("keydown", true)).toBe(false);
});

test("the app links one muda, or menu events get lost", () => {
  const lock = readFileSync("src-tauri/Cargo.lock", "utf8");
  expect(lock.match(/^name = "muda"$/gm)).toHaveLength(1);
});
