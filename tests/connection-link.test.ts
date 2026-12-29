import { beforeEach, expect, mock, test } from "bun:test";
import { deflateRawSync } from "node:zlib";

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: (globalThis as unknown as { window: { localStorage: Storage } }).window.localStorage,
});

const COMMAND = "kubectl port-forward svc/shop-postgres {localPort}:5432 -n shop-test";
let calls: { command: string; args?: Record<string, unknown> }[] = [];
let testError: string | null = null;
mock.module("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "kubernetes_tunnel_command") return COMMAND;
    if (command === "open_command_tunnel") return { id: "t", local_port: 4242 };
    if (command === "test_connection_string" && testError) throw new Error(testError);
    if (command === "load_secret") return null;
    return [];
  },
}));
const navigated: unknown[] = [];
mock.module("@/router", () => ({
  router: { navigate: async (options: unknown) => void navigated.push(options) },
}));

const { useConnectionsStore } = await import("../src/lib/connections");
const { parseConnectionLink } = await import("../src/lib/connection-link");
const { useConnectionLinkRequest } = await import("../src/lib/connection-link-request");
const { openConnectionLink, saveConnectionLink } = await import("../src/lib/connection-link-open");
const { usePasswordPrompt } = await import("../src/lib/password-prompt");
const { runOpenFileActions } = await import("../src/lib/file-open");

const payload = {
  v: 1,
  name: "Shop",
  kind: "postgres",
  database: "shop",
  user: "app",
  kubernetes: {
    cluster: "demo",
    server: "https://kube.example.com:6443",
    ca: "-----BEGIN CERTIFICATE-----\nQUJD\n-----END CERTIFICATE-----",
    issuer: "https://login.example.com/realms/demo",
    clientId: "kubernetes",
    namespace: "shop-test",
    service: "shop-postgres",
    port: 5432,
  },
};
const linkOf = (value: unknown) =>
  `l8db://connect/z${deflateRawSync(JSON.stringify(value)).toString("base64url")}`;
const count = (command: string) => calls.filter((call) => call.command === command).length;

beforeEach(() => {
  calls = [];
  testError = null;
  navigated.length = 0;
  useConnectionsStore.setState({ connections: [], activeId: null });
  useConnectionLinkRequest.setState({ pending: null });
});

test("reads plain and packed links and drops everything it does not know", async () => {
  const { v: _, ...expected } = payload;
  const extra = { ...payload, commandTunnel: "calc", kubernetes: { ...payload.kubernetes, x: 1 } };
  expect(await parseConnectionLink(linkOf(extra))).toEqual(expected as never);
  const plain = `l8db://connect/j${Buffer.from(JSON.stringify(payload)).toString("base64url")}`;
  expect(await parseConnectionLink(plain)).toEqual(expected as never);
});

test("rejects links with missing or wrong values", async () => {
  for (const broken of [
    null,
    [],
    { ...payload, v: 2 },
    { ...payload, kind: "oracle" },
    { ...payload, name: " " },
    { ...payload, user: 5 },
    { ...payload, kubernetes: undefined },
    { ...payload, kubernetes: { ...payload.kubernetes, port: "5432" } },
    { ...payload, kubernetes: { ...payload.kubernetes, namespace: "x".repeat(300) } },
  ])
    expect(await parseConnectionLink(linkOf(broken))).toBeNull();
  for (const link of ["l8db://connect/", "l8db://connect/zAAAA", "l8db://tab/jAAAA"])
    expect(await parseConnectionLink(link)).toBeNull();
});

test("asks before the first use, saves read-only and then connects without a password", async () => {
  await runOpenFileActions([{ action: "link", link: linkOf(payload) }]);
  const pending = useConnectionLinkRequest.getState().pending;
  expect(pending?.name).toBe("Shop");
  expect(useConnectionsStore.getState().connections).toEqual([]);
  expect(calls.map((call) => [call.command, call.args?.save])).toEqual([
    ["kubernetes_tunnel_command", false],
  ]);
  if (!pending) throw new Error("kein Link");

  await saveConnectionLink(pending);
  const [saved] = useConnectionsStore.getState().connections;
  expect(saved).toMatchObject({
    name: "Shop",
    connectionString: "postgresql://app@localhost:5432/shop",
    readOnly: true,
    commandTunnel: { command: COMMAND, passwordOptional: true },
  });
  expect(useConnectionsStore.getState().activeId).toBe(saved.id);
  expect(usePasswordPrompt.getState().connection).toBeNull();
  expect(navigated).toEqual([{ to: "/" }]);
});

test("a known link connects right away and never saves twice", async () => {
  const pending = await parseConnectionLink(linkOf(payload));
  if (!pending) throw new Error("kein Link");
  await saveConnectionLink(pending);
  useConnectionsStore.setState({ activeId: null });
  calls = [];
  await openConnectionLink(linkOf(payload));
  expect(useConnectionLinkRequest.getState().pending).toBeNull();
  expect(useConnectionsStore.getState().connections).toHaveLength(1);
  expect(useConnectionsStore.getState().activeId).not.toBeNull();
  expect(count("open_command_tunnel")).toBe(1);

  await openConnectionLink(linkOf({ ...payload, database: "other" }));
  expect(useConnectionLinkRequest.getState().pending?.database).toBe("other");
  await openConnectionLink(linkOf({ ...payload, user: "admin" }));
  expect(useConnectionLinkRequest.getState().pending?.database).toBe("other");
  useConnectionLinkRequest.setState({ pending: null });
  await openConnectionLink(linkOf({ ...payload, user: "admin" }));
  expect(useConnectionLinkRequest.getState().pending?.user).toBe("admin");
});

test("asks for the password once the server wants one", async () => {
  testError = "invalid configuration: password missing";
  const pending = await parseConnectionLink(linkOf(payload));
  if (!pending) throw new Error("kein Link");
  const saving = saveConnectionLink(pending);
  for (let round = 0; round < 50 && !usePasswordPrompt.getState().connection; round++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  expect(usePasswordPrompt.getState().connection?.name).toBe("Shop");
  testError = null;
  usePasswordPrompt.getState().resolve?.({ password: "geheim", save: false });
  await saving;
  expect(useConnectionsStore.getState().activeId).not.toBeNull();
  expect(useConnectionsStore.getState().connections[0].commandTunnel?.passwordOptional).toBe(false);
});
