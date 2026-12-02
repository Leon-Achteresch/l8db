import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface ToastRecord {
  style?: string;
  title?: string;
  message?: string;
}

interface Element {
  type: unknown;
  props: Record<string, unknown> & { children?: unknown };
}

const directory = mkdtempSync(join(tmpdir(), "l8db-raycast-"));
const log = join(directory, "calls.log");
const stub = join(directory, "l8db stub");
const connections = [
  {
    id: "id-prod",
    name: "APP@DEMO",
    kind: "oracle",
    environment: "production",
    address: "APP@db-host.example.test/DEMO",
    tunnel: "",
    readOnly: true,
    tags: ["erp"],
    default: true,
  },
  {
    id: "id-broken",
    name: "local db",
    kind: "postgres",
    environment: null,
    address: "postgres@127.0.0.1:5432/app",
    tunnel: "",
    readOnly: false,
    tags: [],
    default: false,
  },
];
writeFileSync(join(directory, "connections.json"), JSON.stringify(connections));
writeFileSync(
  stub,
  `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
case "$*" in
  "conn list -o json") cat '${join(directory, "connections.json")}' ;;
  "open id-broken") echo "Verbindung nicht gefunden." >&2; exit 1 ;;
  "conn test id-broken") echo "Fehler: Zugriff verweigert" >&2; exit 1 ;;
  "conn test "*) echo "✓ Verbunden (12 ms)" >&2 ;;
esac
`,
);
chmodSync(stub, 0o755);

const state = {
  preference: stub as string | undefined,
  closed: 0,
  visited: [] as string[],
  toasts: [] as ToastRecord[],
  executed: [] as boolean[],
};

const component = (name: string) => Object.assign(() => null, { displayName: name });
const List = Object.assign(component("List"), {
  Item: component("List.Item"),
  EmptyView: component("List.EmptyView"),
});
const Action = Object.assign(component("Action"), {
  CopyToClipboard: component("Action.CopyToClipboard"),
});

mock.module("@raycast/api", () => ({
  Action,
  ActionPanel: component("ActionPanel"),
  List,
  Color: { Green: "green", Blue: "blue", Orange: "orange", Red: "red" },
  Icon: new Proxy({}, { get: (_, name) => String(name) }),
  Keyboard: { Shortcut: { Common: { CopyName: "copy-name", Copy: "copy", Refresh: "refresh" } } },
  Toast: { Style: { Animated: "animated", Success: "success", Failure: "failure" } },
  closeMainWindow: async () => {
    state.closed += 1;
  },
  getPreferenceValues: () => ({ binaryPath: state.preference }),
  openExtensionPreferences: async () => {},
  showToast: async (options: ToastRecord) => {
    const toast = { ...options };
    state.toasts.push(toast);
    return toast;
  },
}));

mock.module("@raycast/utils", () => ({
  showFailureToast: async (error: unknown, options?: ToastRecord) => {
    state.toasts.push({ style: "failure", title: options?.title, message: String(error) });
  },
  useExec: (
    file: string,
    args: string[],
    options: { execute: boolean; parseOutput: (output: { stdout: string }) => unknown },
  ) => {
    state.executed.push(options.execute);
    try {
      const data = options.execute
        ? options.parseOutput({ stdout: execFileSync(file, args, { encoding: "utf8" }) })
        : undefined;
      return { data, isLoading: false, revalidate() {} };
    } catch (error) {
      return { data: undefined, error, isLoading: false, revalidate() {} };
    }
  },
  useFrecencySorting: (data: { id: string }[]) => ({
    data,
    visitItem: async (item: { id: string }) => {
      state.visited.push(item.id);
    },
  }),
}));

const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);

async function waitForCalls(count: number) {
  const deadline = Date.now() + 5_000;
  while (calls().length < count && Date.now() < deadline) await Bun.sleep(10);
  return calls();
}

function elements(node: unknown, type: unknown): Element[] {
  if (Array.isArray(node)) return node.flatMap((child) => elements(child, type));
  if (!node || typeof node !== "object") return [];
  const element = node as Element;
  const nested = [element.props?.children, element.props?.actions].flatMap((child) =>
    elements(child, type),
  );
  return element.type === type ? [element, ...nested] : nested;
}

async function list() {
  const { default: Command } = await import("../raycast/src/open-connection");
  return (Command as () => unknown)();
}

async function act(tree: unknown, index: number, title: string) {
  const item = elements(tree, List.Item)[index];
  const action = elements(item.props.actions, Action).find(
    (candidate) => candidate.props.title === title,
  );
  if (!action) throw new Error(`action ${title} missing`);
  await (action.props.onAction as () => Promise<void>)();
}

beforeEach(() => {
  rmSync(log, { force: true });
  state.preference = stub;
  state.closed = 0;
  state.visited = [];
  state.toasts = [];
  state.executed = [];
});

afterAll(() => rmSync(directory, { recursive: true, force: true }));

const unix = test.skipIf(process.platform === "win32");

unix("the list shows every connection the CLI reports", async () => {
  const tree = await list();
  expect(calls()).toEqual(["conn list -o json"]);
  const items = elements(tree, List.Item);
  expect(items.map((item) => item.props.title)).toEqual(["APP@DEMO", "local db"]);
  expect(items.map((item) => item.props.subtitle)).toEqual(connections.map((item) => item.address));
  expect(items[0].props.icon).toEqual({ source: "HardDrive", tintColor: "red" });
  expect(items[0].props.accessories).toEqual([
    { tag: "erp" },
    { tag: { value: "production", color: "red" } },
    { icon: "Star", tooltip: "Default Connection" },
    { icon: "Lock", tooltip: "Read-Only" },
    { text: "oracle" },
  ]);
  expect(items[1].props.accessories).toEqual([{ text: "postgres" }]);
  expect(items[1].props.keywords).toEqual(["postgres", "127", "0", "1", "5432", "app"]);
  expect(elements(items[0].props.actions, Action).map((action) => action.props.title)).toEqual([
    "Open Connection",
    "Test Connection",
    "Reload Connections",
  ]);
  expect(
    elements(items[0].props.actions, Action.CopyToClipboard).map((action) => [
      action.props.title,
      action.props.content,
    ]),
  ).toEqual([
    ["Copy Name", "APP@DEMO"],
    ["Copy Address", "APP@db-host.example.test/DEMO"],
  ]);
});

unix("opening passes the connection id to the CLI and closes Raycast", async () => {
  await act(await list(), 0, "Open Connection");
  expect(calls()).toEqual(["conn list -o json", "open id-prod"]);
  expect(state.visited).toEqual(["id-prod"]);
  expect(state.closed).toBe(1);
  expect(state.toasts).toEqual([]);
});

unix("a failed open keeps Raycast open and shows what the CLI reported", async () => {
  await act(await list(), 1, "Open Connection");
  expect(calls()).toEqual(["conn list -o json", "open id-broken"]);
  expect(state.closed).toBe(0);
  expect(state.visited).toEqual([]);
  expect(state.toasts).toEqual([
    { style: "failure", title: "Could Not Open Connection", message: "Verbindung nicht gefunden." },
  ]);
});

unix("testing a connection reports success and failure in the toast", async () => {
  const tree = await list();
  await act(tree, 0, "Test Connection");
  await act(tree, 1, "Test Connection");
  expect(calls()).toEqual(["conn list -o json", "conn test id-prod", "conn test id-broken"]);
  expect(state.toasts).toEqual([
    { style: "success", title: "Connection Works", message: "APP@DEMO" },
    { style: "failure", title: "Connection Failed", message: "Fehler: Zugriff verweigert" },
  ]);
  expect(state.closed).toBe(0);
});

unix("quick actions start the app binary with one argument each", async () => {
  const commands = ["new-query", "new-window", "manage-connections"];
  for (const [index, name] of commands.entries()) {
    const { default: command } = await import(`../raycast/src/${name}`);
    await command();
    await waitForCalls(index + 1);
  }
  expect(calls()).toEqual([
    "--menu=dock.tab.newQuery",
    "--new-window",
    "--menu=dock.go.connections",
  ]);
  expect(state.closed).toBe(3);
  expect(state.toasts).toEqual([]);
});

test("without a binary nothing is started and the user is told why", async () => {
  state.preference = join(directory, "missing");
  const tree = await list();
  expect(state.executed).toEqual([false]);
  expect(elements(tree, List.Item)).toEqual([]);
  expect(elements(tree, List.EmptyView).map((view) => view.props.title)).toEqual([
    "l8db Not Found",
  ]);
  const { default: command } = await import("../raycast/src/new-window");
  await command();
  expect(calls()).toEqual([]);
  expect(state.closed).toBe(0);
  expect(state.toasts.map((toast) => [toast.style, toast.title])).toEqual([
    ["failure", "l8db Not Found"],
  ]);
});

unix("an empty connection list shows the empty state with a way into the app", async () => {
  writeFileSync(join(directory, "connections.json"), "[]");
  const tree = await list();
  writeFileSync(join(directory, "connections.json"), JSON.stringify(connections));
  expect(elements(tree, List.Item)).toEqual([]);
  const [empty] = elements(tree, List.EmptyView);
  expect(empty.props.title).toBe("No Connections Found");
  await (elements(empty.props.actions, Action)[0].props.onAction as () => Promise<void>)();
  expect(await waitForCalls(2)).toEqual(["conn list -o json", "--menu=dock.go.connections"]);
});

unix("a failed load shows the error instead of an empty list", async () => {
  writeFileSync(join(directory, "connections.json"), "{}");
  const tree = await list();
  writeFileSync(join(directory, "connections.json"), JSON.stringify(connections));
  expect(elements(tree, List.Item)).toEqual([]);
  const views = elements(tree, List.EmptyView);
  expect(views.map((view) => [view.props.title, view.props.description])).toEqual([
    ["Could Not Load Connections", "l8db returned no valid connection list."],
  ]);
  expect(elements(views[0].props.actions, Action).map((action) => action.props.title)).toEqual([
    "Reload Connections",
  ]);
});
