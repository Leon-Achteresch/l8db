import { describe, expect, test } from "bun:test";
import { ExtensionManager, isWriteQuery } from "../src/lib/extensions/manager";
import { CommandRegistry, EventBus } from "../src/lib/extensions/registries";
import { ExtensionError, assertCompatible, matchesHost, validateArchive, validateManifest } from "../packages/extension-api/src/manifest";
import type { CoreServices, ExtensionArchive, ExtensionDescriptor, ExtensionRuntime, ExtensionStorage, InstalledExtension, Json, Permission, RpcHandler } from "../src/lib/extensions/contracts";

function archive(id = "test.example", events: string[] = ["onCommand:test.hello"]): ExtensionArchive {
  return validateArchive({ format: 1, manifest: { id, publisher: id.split(".")[0], name: "Test", version: "1.0.0", engines: { l8db: ">=0.1.0 <2.0.0" }, main: "dist/extension.js", activationEvents: events, permissions: ["database:read", "filesystem:extension-storage"], contributes: { commands: [{ id: "test.hello", title: "Hello" }], configuration: { "test.enabled": { type: "boolean", default: true } } } }, files: { "dist/extension.js": "exports.activate = () => {}" } });
}
class MemoryStorage implements ExtensionStorage {
  entries = new Map<string, InstalledExtension>();
  values = new Map<string, Json>();
  secrets = new Map<string, string>();
  async list() { return structuredClone([...this.entries.values()]) }
  async install(value: ExtensionArchive) { this.entries.set(value.manifest.id, { archive: value, enabled: false, grants: [], configuration: {} }) }
  async replace(id: string, value: ExtensionArchive) { const entry = this.entries.get(id)!; entry.archive = value; entry.grants = entry.grants.filter(grant => value.manifest.permissions?.includes(grant) ?? false) }
  async remove(id: string) { this.entries.delete(id) }
  async update(id: string, enabled: boolean, grants: Permission[], configuration: Record<string, Json>) { Object.assign(this.entries.get(id)!, { enabled, grants, configuration }) }
  async get(id: string, key: string) { return this.values.get(`${id}:${key}`) ?? null }
  async set(id: string, key: string, value: Json) { this.values.set(`${id}:${key}`, value) }
  async secretGet(id: string, key: string) { return this.secrets.get(`${id}:${key}`) ?? null }
  async secretSet(id: string, key: string, value: string) { this.secrets.set(`${id}:${key}`, value) }
  async secretDelete(id: string, key: string) { this.secrets.delete(`${id}:${key}`) }
}
class TestRuntime implements ExtensionRuntime {
  rpc = new Map<string, RpcHandler>();
  descriptors = new Map<string, ExtensionDescriptor>();
  loads: string[] = [];
  activations: string[] = [];
  unloaded: string[] = [];
  deactivated: string[] = [];
  events: string[] = [];
  fail = "";
  async load(extension: ExtensionDescriptor, rpc: RpcHandler) { const id = extension.archive.manifest.id; this.loads.push(id); this.rpc.set(id, rpc); this.descriptors.set(id, extension) }
  async activate(id: string) {
    this.activations.push(id);
    if (id === this.fail) throw new Error("broken extension");
    for (const command of this.descriptors.get(id)!.archive.manifest.contributes?.commands ?? []) await this.rpc.get(id)!("commands.register", [command.id]);
  }
  async deactivate(id: string) { this.deactivated.push(id); await this.rpc.get(id)!("logger", ["info", "deactivated"]) }
  async unload(id: string) { this.unloaded.push(id); this.rpc.delete(id) }
  async execute(id: string, _command: string, payload?: Json) { await this.rpc.get(id)!("notifications.show", ["info", "Hello", []]); return payload ?? "ok" }
  event(id: string, name: string) { this.events.push(`${id}:${name}`) }
}
function fakeCore() {
  const notifications: string[] = [];
  const clipboard = { value: "" };
  const files = new Map<string, string>();
  const processes: { command: string; options: unknown }[] = [];
  const prompts: unknown[] = [];
  const sessions: string[] = [];
  const workspace: string[] = [];
  const core: CoreServices = {
    database: () => null,
    notify: message => notifications.push(message),
    query: async () => ({ columns: ["n"], rows: [{ n: "1" }], rowsAffected: null, executionTimeMs: 1 }),
    fetch: async () => ({ status: 200, headers: {}, body: "ok" }),
    clipboardRead: async () => clipboard.value,
    clipboardWrite: async value => { clipboard.value = value },
    showOpenDialog: async () => "/tmp/opened.txt",
    showSaveDialog: async () => "/tmp/saved.txt",
    readTextFile: async path => files.get(path) ?? "",
    writeTextFile: async (path, contents) => { files.set(path, contents) },
    runProcess: async request => { processes.push(request); return { status: 0, stdout: "out", stderr: "" } },
    startProcess: async request => { processes.push(request); return 7 },
    writeProcess: async (id, data) => { sessions.push(`write ${id} ${data}`) },
    readProcess: async id => ({ output: "done", exited: id === 7 && sessions.includes("write 7 exit"), status: 0 }),
    stopProcess: async id => { sessions.push(`stop ${id}`) },
    prompt: (async (request: unknown) => { prompts.push(request); return undefined }) as CoreServices["prompt"],
    listConnections: async () => [{ id: "c1", name: "Prod", kind: "postgres", connectionString: "postgres://app@db/prod", password: "pw", profile: {} }],
    saveConnections: async items => ({ added: items.length, updated: 0, skipped: [] }),
    removeConnections: async ids => ids.length,
    showFolderDialog: async () => "C:\\Logs\\Dienst",
    listDirectory: async (path, options) => { workspace.push(`list ${path} ${options.pattern ?? ""}`); return [{ path: `${path}\\dienst.05f`, name: "dienst.05f", size: 10, modified: 1, directory: false }] },
    statFile: async path => ({ path, name: "dienst.05f", size: 10, modified: 1, directory: false }),
    readFileRange: async (path, offset, length) => { workspace.push(`read ${path} ${offset} ${length}`); return { data: "MDEy", offset, length: 3, size: 10, modified: 1 } },
    redactText: async (connectionId, text) => `${connectionId ?? "-"}:${text.replace(/[^@\s]+@[^@\s?]+/g, "***")}`,
    openTarget: async target => { workspace.push(`open ${JSON.stringify(target)}`) },
    revealPanel: async panel => { workspace.push(`reveal ${panel.panelId}`) },
    askAi: async (prompt, send) => { workspace.push(`ai ${send} ${prompt}`) },
  };
  return { core, notifications, clipboard, files, processes, prompts, sessions, workspace };
}
function setup() {
  const storage = new MemoryStorage();
  const runtime = new TestRuntime();
  const fakes = fakeCore();
  const manager = new ExtensionManager(storage, runtime, fakes.core, "0.1.0");
  return { storage, runtime, manager, ...fakes };
}
function other(id: string) {
  const value = archive(id, ["onStartup"]);
  value.manifest.contributes = {};
  return value;
}
describe("extension manifest", () => {
  test("normalizes main and API version", () => { const value = archive(); value.manifest.main = "./dist/extension.js"; expect(validateManifest(value.manifest).main).toBe("dist/extension.js"); expect(validateManifest(value.manifest).engines.api).toBe("^1.0.0") });
  test("rejects malformed manifests", () => {
    for (const patch of [{ id: "../escape" }, { version: "yesterday" }, { main: "../outside.js" }, { main: "C:/file.js" }, { main: "dist/NUL.js" }, { permissions: ["root"] }, { activationEvents: ["onCommand:missing"] }, { engines: { l8db: "oops" } }, { dependencies: { "test.example": "*" } }, { contributes: { configuration: { x: { type: "boolean", default: "true" } } } }]) expect(() => validateManifest({ ...archive().manifest, ...patch })).toThrow();
  });
  test("rejects path traversal and absent compiled code", () => {
    const value = archive(); value.files["../bad"] = "bad"; expect(() => validateArchive(value)).toThrow();
    expect(() => validateArchive({ ...archive(), files: {} })).toThrow();
  });
  test("checks semver boundaries and prereleases", () => {
    const manifest = archive().manifest;
    assertCompatible(manifest, "0.1.0");
    assertCompatible(manifest, "0.9.9");
    assertCompatible(manifest, "1.0.0");
    for (const version of ["0.2.0-beta.1", "0.18.0-canary.7"]) assertCompatible(manifest, version);
    for (const version of ["2.0.0", "0.0.9", "2.0.0-canary.1"]) expect(() => assertCompatible(manifest, version)).toThrow(ExtensionError);
  });
  test("official extensions accept l8db 1.x", async () => {
    for (const path of ["../extention/l8db-extension.json", "../extention/password-manager/l8db-extension.json", "../examples/hello-extension/l8db-extension.json"]) {
      const manifest = validateManifest(await Bun.file(new URL(path, import.meta.url)).json());
      for (const version of ["0.7.0", "1.0.0", "1.9.3"]) assertCompatible(manifest, version);
    }
  });
});
describe("extension lifecycle integration", () => {
  test("install → discover → enable → lazy command → disable → uninstall", async () => {
    const { manager, runtime, storage, notifications } = setup();
    await manager.installExtension(archive());
    expect(manager.listExtensions()[0].state).toBe("validated");
    expect(storage.entries.get("test.example")?.enabled).toBe(false);
    await expect(manager.executeCommand("test.hello")).rejects.toThrow(ExtensionError);
    await manager.enableExtension("test.example", []);
    expect(runtime.activations).toEqual([]);
    expect(await manager.executeCommand("test.hello", { value: 7 })).toEqual({ value: 7 });
    expect(notifications).toEqual(["Hello"]);
    expect(manager.listExtensions()[0].state).toBe("activated");
    await manager.disableExtension("test.example");
    expect(manager.listExtensions()[0].state).toBe("deactivated");
    await expect(manager.commands.execute("test.hello")).rejects.toThrow(ExtensionError);
    await manager.uninstallExtension("test.example");
    expect(manager.commands.list()).toEqual([]);
    expect(await storage.list()).toEqual([]);
  });
  test("discovery validates stored packages and isolates incompatibility", async () => {
    const { manager, storage } = setup();
    await storage.install(archive());
    const bad = other("test.bad"); bad.manifest.engines.l8db = ">=99.0.0"; await storage.install(bad);
    await manager.discover();
    expect(manager.registry.get("test.example").state).toBe("validated");
    expect(manager.registry.get("test.bad").state).toBe("failed");
  });
  test("startup and database activation events activate only enabled matching extensions", async () => {
    const { manager, runtime } = setup();
    await manager.installExtension(other("test.startup"));
    const database = other("test.database"); database.manifest.activationEvents = ["onDatabaseOpen"];
    await manager.installExtension(database);
    await manager.enableExtension("test.startup", []);
    await manager.enableExtension("test.database", []);
    expect(runtime.activations).toEqual(["test.startup"]);
    await manager.trigger("onDatabaseOpen");
    expect(runtime.activations).toEqual(["test.startup", "test.database"]);
  });
  test("concurrent commands activate once", async () => {
    const { manager, runtime } = setup(); await manager.installExtension(archive()); await manager.enableExtension("test.example", []);
    await Promise.all([manager.executeCommand("test.hello"), manager.executeCommand("test.hello")]);
    expect(runtime.activations).toEqual(["test.example"]);
  });
  test("permission checks happen at host boundary and disposal removes event subscriptions", async () => {
    const { manager, runtime } = setup(); await manager.installExtension(archive()); await manager.enableExtension("test.example", []); await manager.activate("test.example");
    const denied = runtime.rpc.get("test.example")!;
    await expect(denied("database.active", [])).rejects.toThrow(ExtensionError);
    await expect(denied("network.fetch", ["https://example.com"])).rejects.toThrow(ExtensionError);
    await expect(denied("storage.get", ["key"])).rejects.toThrow(ExtensionError);
    await expect(manager.enableExtension("test.example", ["network"])).rejects.toThrow(ExtensionError);
    await manager.enableExtension("test.example", ["database:read", "filesystem:extension-storage"]); await manager.activate("test.example");
    const allowed = runtime.rpc.get("test.example")!;
    await allowed("events.on", ["databaseOpened"]);
    manager.events.emit("databaseOpened", { connectionId: "1", name: "db", kind: "postgres" });
    expect(runtime.events).toHaveLength(1);
    await allowed("storage.set", ["key", { value: 1 }]); expect(await allowed("storage.get", ["key"])).toEqual({ value: 1 });
    await expect(allowed("storage.get", ["../other"])).rejects.toThrow();
    await manager.disableExtension("test.example");
    manager.events.emit("databaseOpened", { connectionId: "1", name: "db", kind: "postgres" });
    expect(runtime.events).toHaveLength(1);
    await expect(allowed("storage.get", ["key"])).rejects.toThrow(ExtensionError);
  });
  test("failure isolation and restart", async () => {
    const { manager, runtime } = setup(); await manager.installExtension(archive()); await manager.installExtension(other("test.good"));
    runtime.fail = "test.example";
    await manager.enableExtension("test.example", []);
    await expect(manager.activate("test.example")).rejects.toThrow("broken");
    await manager.enableExtension("test.good", []);
    expect(manager.registry.get("test.good").state).toBe("activated");
    expect(manager.registry.get("test.example").state).toBe("failed");
    runtime.fail = ""; await manager.reloadExtension("test.example");
    expect(await manager.executeCommand("test.hello")).toBe("ok");
  });
  test("duplicate contributions roll back installation", async () => {
    const { manager, storage } = setup(); await manager.installExtension(archive());
    await expect(manager.installExtension(archive("test.duplicate"))).rejects.toThrow(ExtensionError);
    expect(await storage.list()).toHaveLength(1); expect(manager.commands.owner("test.hello")).toBe("test.example");
  });
  test("configuration validates writes and isolates namespaces", async () => {
    const { manager } = setup(); await manager.installExtension(archive());
    expect(manager.configuration.get(manager.registry.get("test.example"), "test.enabled")).toBe(true);
    await manager.setConfiguration("test.example", { "test.enabled": false });
    expect(manager.configuration.get(manager.registry.get("test.example"), "test.enabled")).toBe(false);
    await expect(manager.setConfiguration("test.example", { other: true })).rejects.toThrow();
    await expect(manager.setConfiguration("test.example", { "test.enabled": "wrong" })).rejects.toThrow();
  });
  test("dependencies enforce versions and cycles without hanging", async () => {
    const { manager } = setup(); const a = other("test.a"), b = other("test.b");
    a.manifest.activationEvents = []; b.manifest.activationEvents = [];
    a.manifest.dependencies = { "test.b": "^1.0.0" }; b.manifest.dependencies = { "test.a": "^1.0.0" };
    await manager.installExtension(a); await manager.installExtension(b); await manager.enableExtension("test.a", []);
    await expect(manager.activate("test.a")).rejects.toThrow(ExtensionError);
    await manager.enableExtension("test.b", []);
    await expect(manager.activate("test.a")).rejects.toThrow("cycle");
  });
});
test("command registry rejects duplicate handlers and disposes idempotently", async () => {
  const commands = new CommandRegistry(); const reservation = commands.reserve(archive().manifest);
  const disposable = commands.register("test.example", "test.hello", async () => 42);
  expect(() => commands.register("test.example", "test.hello", async () => 43)).toThrow(ExtensionError);
  expect(await commands.execute("test.hello")).toBe(42); disposable.dispose(); disposable.dispose();
  await expect(commands.execute("test.hello")).rejects.toThrow(); reservation.dispose(); expect(commands.list()).toEqual([]);
});
test("event bus isolates listener failures and snapshots payloads", async () => {
  const errors: unknown[] = []; const bus = new EventBus<{ event: { value: number } }>(error => errors.push(error)); const seen: number[] = [];
  bus.on("event", event => { event.value = 99; throw new Error("bad listener") });
  const listener = bus.on("event", event => { seen.push(event.value) });
  bus.emit("event", { value: 1 }); listener.dispose(); bus.emit("event", { value: 2 });
  expect(seen).toEqual([1]); expect(errors).toHaveLength(2);
});

test("grant changes deactivate resources and invalidate old runtime sessions", async () => {
  const { manager, runtime } = setup();
  await manager.installExtension(archive()); await manager.enableExtension("test.example", ["database:read"]); await manager.activate("test.example");
  const old = runtime.rpc.get("test.example")!;
  await manager.enableExtension("test.example", []); await manager.activate("test.example");
  expect(runtime.deactivated).toEqual(["test.example"]);
  await expect(old("notifications.info", ["stale"])).rejects.toThrow("Expired runtime session");
});
test("disabling a dependency stops its active dependents", async () => {
  const { manager, runtime } = setup(); const dependency = other("test.dependency"), dependent = other("test.dependent");
  dependent.manifest.dependencies = { "test.dependency": "^1.0.0" };
  await manager.installExtension(dependency); await manager.installExtension(dependent);
  await manager.enableExtension("test.dependency", []); await manager.enableExtension("test.dependent", []);
  await manager.disableExtension("test.dependency");
  expect(runtime.deactivated).toEqual(["test.dependent", "test.dependency"]);
  await expect(manager.activate("test.dependent")).rejects.toThrow("requires enabled");
});
test("a new manager discovers persisted enablement and activates on startup", async () => {
  const { manager, storage } = setup(); await manager.installExtension(other("test.persisted")); await manager.enableExtension("test.persisted", []);
  const runtime = new TestRuntime(); const restored = new ExtensionManager(storage, runtime, fakeCore().core, "0.1.0");
  await restored.discover(); await restored.trigger("onStartup");
  expect(restored.registry.get("test.persisted").state).toBe("activated");
});
test("updateExtension keeps grants and configuration and rejects non-newer versions", async () => {
  const { manager, storage } = setup();
  await storage.install(archive("test.example", ["onStartup"]));
  await manager.discover();
  await manager.enableExtension("test.example", ["database:read"]);
  await manager.setConfiguration("test.example", { "test.enabled": false });
  const next = archive("test.example", ["onStartup"]);
  next.manifest.version = "2.0.0";
  await manager.updateExtension(next);
  const updated = manager.listExtensions()[0];
  expect(updated.archive.manifest.version).toBe("2.0.0");
  expect(updated.grants).toEqual(["database:read"]);
  expect(updated.configuration).toEqual({ "test.enabled": false });
  expect(updated.enabled).toBe(true);
  expect(updated.state).toBe("activated");
  expect(storage.entries.get("test.example")!.archive.manifest.version).toBe("2.0.0");
  await expect(manager.updateExtension(archive("test.example", ["onStartup"]))).rejects.toThrow();
  expect(manager.listExtensions()[0].archive.manifest.version).toBe("2.0.0");
});
function richArchive(): ExtensionArchive {
  return validateArchive({ format: 1, manifest: { id: "test.rich", publisher: "test", name: "Rich", version: "1.0.0", engines: { l8db: ">=0.1.0 <2.0.0" }, main: "dist/extension.js", activationEvents: ["onStartup", "onView:test.view"], permissions: ["database:read", "database:write", "network", "filesystem:extension-storage", "filesystem", "clipboard:read", "clipboard:write", "process:execute", "connections:read", "connections:write"], capabilities: { network: { hosts: ["example.com", "*.example.org"] }, process: { commands: ["tool"] } }, contributes: { commands: [{ id: "test.run", title: "Run" }], configuration: { "test.mode": { type: "string", default: "a", enum: ["a", "b"] } }, views: [{ id: "test.view", title: "View", location: "sidebar" }], panels: [{ id: "test.panel", title: "Panel" }], statusBar: [{ id: "test.status", alignment: "right", priority: 5 }], menus: [{ command: "test.run", location: "palette" }] } }, files: { "dist/extension.js": "exports.activate = () => {}" } });
}
test("manifest validates views, panels, status bar, menus and capabilities", () => {
  expect(() => richArchive()).not.toThrow();
  const base = richArchive().manifest;
  expect(() => validateManifest({ ...base, activationEvents: ["onView:missing"] })).toThrow();
  expect(() => validateManifest({ ...base, contributes: { ...base.contributes, menus: [{ command: "missing", location: "palette" }] } })).toThrow();
  expect(() => validateManifest({ ...base, capabilities: { network: { hosts: ["not a host!!"] } } })).toThrow();
  expect(() => validateManifest({ ...base, capabilities: { process: { commands: ["../evil"] } } })).toThrow();
  expect(() => validateManifest({ ...base, contributes: { ...base.contributes, views: [{ id: "x", title: "X", location: "nowhere" }] } })).toThrow();
  expect(() => validateManifest({ ...base, engines: { l8db: ">=0.1.0 <2.0.0", api: "^1.1.0" } })).not.toThrow();
  expect(() => validateManifest({ ...base, engines: { l8db: ">=0.1.0 <2.0.0", api: "^2.0.0" } })).toThrow();
});
test("matchesHost supports wildcards and ports", () => {
  expect(matchesHost("example.com", "example.com")).toBe(true);
  expect(matchesHost("sub.example.org", "*.example.org")).toBe(true);
  expect(matchesHost("example.org", "*.example.org")).toBe(false);
  expect(matchesHost("example.com", "other.com")).toBe(false);
});
test("isWriteQuery separates reads from writes", () => {
  expect(isWriteQuery("SELECT 1")).toBe(false);
  expect(isWriteQuery("-- comment\nWITH x AS (SELECT 1) SELECT * FROM x")).toBe(false);
  expect(isWriteQuery("UPDATE t SET a = 1")).toBe(true);
  expect(isWriteQuery("SELECT 1; DELETE FROM t")).toBe(true);
});
test("database.query enforces read and write permissions", async () => {
  const { manager, runtime } = setup();
  await manager.installExtension(richArchive());
  await manager.enableExtension("test.rich", ["database:read"]);
  await manager.activate("test.rich");
  const denied = runtime.rpc.get("test.rich")!;
  expect(await denied("database.query", ["SELECT 1"])).toEqual({ columns: ["n"], rows: [{ n: "1" }], rowsAffected: null, executionTimeMs: 1 });
  await expect(denied("database.query", ["DELETE FROM t"])).rejects.toThrow(ExtensionError);
  await manager.enableExtension("test.rich", ["database:read", "database:write"]);
  await manager.activate("test.rich");
  const allowed = runtime.rpc.get("test.rich")!;
  expect(await allowed("database.query", ["DELETE FROM t"])).toBeDefined();
  await expect(allowed("database.query", [""])).rejects.toThrow(ExtensionError);
});
test("network.fetch enforces the host allowlist", async () => {
  const { manager, runtime } = setup();
  await manager.installExtension(richArchive());
  await manager.enableExtension("test.rich", ["network"]);
  await manager.activate("test.rich");
  const rpc = runtime.rpc.get("test.rich")!;
  expect(await rpc("network.fetch", ["https://example.com/api"])).toEqual({ status: 200, headers: {}, body: "ok" });
  expect(await rpc("network.fetch", ["https://sub.example.org/x"])).toBeDefined();
  await expect(rpc("network.fetch", ["https://evil.com/"])).rejects.toThrow(ExtensionError);
  await expect(rpc("network.fetch", ["ftp://example.com/"])).rejects.toThrow(ExtensionError);
  await expect(rpc("network.fetch", ["http://example.com/"])).rejects.toThrow(ExtensionError);
});
test("secrets, clipboard, files and processes are permission gated", async () => {
  const { manager, runtime, clipboard, files, processes } = setup();
  await manager.installExtension(richArchive());
  await manager.enableExtension("test.rich", []);
  await manager.activate("test.rich");
  const denied = runtime.rpc.get("test.rich")!;
  await expect(denied("secrets.get", ["token"])).rejects.toThrow(ExtensionError);
  await expect(denied("clipboard.read", [])).rejects.toThrow(ExtensionError);
  await expect(denied("process.run", ["tool", {}])).rejects.toThrow(ExtensionError);
  await manager.enableExtension("test.rich", ["filesystem:extension-storage", "clipboard:read", "clipboard:write", "filesystem", "process:execute"]);
  await manager.activate("test.rich");
  const allowed = runtime.rpc.get("test.rich")!;
  await allowed("secrets.set", ["token", "s3cret"]);
  expect(await allowed("secrets.get", ["token"])).toBe("s3cret");
  await expect(allowed("secrets.get", ["../other"])).rejects.toThrow(ExtensionError);
  await allowed("clipboard.write", ["hello"]);
  expect(await allowed("clipboard.read", [])).toBe("hello");
  expect(clipboard.value).toBe("hello");
  await expect(allowed("workspace.readFile", ["/tmp/opened.txt"])).rejects.toThrow("file dialog");
  expect(await allowed("workspace.showOpenDialog", [])).toBe("/tmp/opened.txt");
  files.set("/tmp/opened.txt", "data");
  expect(await allowed("workspace.readFile", ["/tmp/opened.txt"])).toBe("data");
  await allowed("workspace.writeFile", ["/tmp/opened.txt", "changed"]);
  expect(files.get("/tmp/opened.txt")).toBe("changed");
  expect(await allowed("process.run", ["tool", { args: ["--help"] }])).toEqual({ status: 0, stdout: "out", stderr: "" });
  await expect(allowed("process.run", ["other", {}])).rejects.toThrow(ExtensionError);
  expect(processes).toHaveLength(1);
});
test("process sessions belong to the extension that started them", async () => {
  const { manager, runtime, sessions } = setup();
  await manager.installExtension(richArchive());
  await manager.enableExtension("test.rich", ["process:execute"]);
  await manager.activate("test.rich");
  const rpc = runtime.rpc.get("test.rich")!;
  await expect(rpc("process.write", [7, "x"])).rejects.toThrow("Unknown process");
  expect(await rpc("process.start", ["tool", {}])).toBe(7);
  await rpc("process.write", [7, "exit"]);
  expect(await rpc("process.read", [7, 50])).toEqual({ output: "done", exited: true, status: 0 });
  await expect(rpc("process.write", [7, "again"])).rejects.toThrow("Unknown process");
  await rpc("process.start", ["tool", {}]);
  await manager.disableExtension("test.rich");
  expect(sessions).toEqual(["write 7 exit", "stop 7"]);
});
test("connections list and save are permission gated", async () => {
  const { manager, runtime } = setup();
  await manager.installExtension(richArchive());
  await manager.enableExtension("test.rich", []);
  await manager.activate("test.rich");
  const denied = runtime.rpc.get("test.rich")!;
  await expect(denied("connections.list", [])).rejects.toThrow(ExtensionError);
  await expect(denied("connections.save", [[]])).rejects.toThrow(ExtensionError);
  await manager.enableExtension("test.rich", ["connections:read"]);
  await manager.activate("test.rich");
  const reader = runtime.rpc.get("test.rich")!;
  expect(await reader("connections.list", [])).toEqual([{ id: "c1", name: "Prod", kind: "postgres", connectionString: "postgres://app@db/prod", password: "pw", profile: {} }]);
  await expect(reader("connections.save", [[]])).rejects.toThrow(ExtensionError);
  await manager.enableExtension("test.rich", ["connections:read", "connections:write"]);
  await manager.activate("test.rich");
  const writer = runtime.rpc.get("test.rich")!;
  expect(await writer("connections.save", [[{ id: "x" }]])).toEqual({ added: 1, updated: 0, skipped: [] });
  await expect(writer("connections.save", ["nope"])).rejects.toThrow(ExtensionError);
});
test("views, status bar and panels push UI state", async () => {
  const { manager, runtime } = setup();
  await manager.installExtension(richArchive());
  await manager.enableExtension("test.rich", []);
  await manager.activate("test.rich");
  const rpc = runtime.rpc.get("test.rich")!;
  await rpc("views.setTree", ["test.view", [{ id: "a", label: "A", children: [{ id: "b", label: "B", command: "test.run" }] }]]);
  expect(manager.listViews()[0].items).toHaveLength(1);
  await expect(rpc("views.setTree", ["unknown", []])).rejects.toThrow(ExtensionError);
  await expect(rpc("views.setTree", ["test.view", [{ id: "!!", label: "x" }]])).rejects.toThrow(ExtensionError);
  await rpc("statusBar.set", ["test.status", { text: "ok", command: "test.run" }]);
  expect(manager.listStatusBar()).toHaveLength(1);
  await rpc("statusBar.hide", ["test.status"]);
  expect(manager.listStatusBar()).toHaveLength(0);
  await rpc("panels.open", ["test.panel", "<h1>hi</h1>"]);
  expect(manager.listPanels()).toHaveLength(1);
  await rpc("panels.onMessage", ["test.panel"]);
  manager.panelMessageFromWebview("test.rich", "test.panel", { hello: 1 });
  expect(runtime.events).toContain("test.rich:webview:message:test.panel");
  await rpc("panels.postMessage", ["test.panel", { reply: 2 }]);
  await rpc("panels.close", ["test.panel"]);
  expect(manager.listPanels()).toHaveLength(0);
  await manager.disableExtension("test.rich");
  expect(manager.listViews()[0].items).toEqual([]);
});
test("configuration enforces enums and notifies active extensions", async () => {
  const { manager, runtime } = setup();
  await manager.installExtension(richArchive());
  await manager.enableExtension("test.rich", []);
  await manager.activate("test.rich");
  await expect(manager.setConfiguration("test.rich", { "test.mode": "c" })).rejects.toThrow(ExtensionError);
  await manager.setConfiguration("test.rich", { "test.mode": "b" });
  expect(runtime.events).toContain("test.rich:configurationChanged");
});
test("extensions can subscribe to active database changes", async () => {
  const { manager, runtime } = setup();
  await manager.installExtension(archive());
  await manager.enableExtension("test.example", ["database:read"]);
  await manager.activate("test.example");
  const rpc = runtime.rpc.get("test.example")!;
  await rpc("events.on", ["activeDatabaseChanged"]);
  manager.events.emit("activeDatabaseChanged", null);
  expect(runtime.events).toContain("test.example:activeDatabaseChanged");
});
test("window.showQuickPick forwards to the host prompt", async () => {
  const { manager, runtime, prompts } = setup();
  await manager.installExtension(richArchive());
  await manager.enableExtension("test.rich", []);
  await manager.activate("test.rich");
  const rpc = runtime.rpc.get("test.rich")!;
  expect(await rpc("window.showQuickPick", [["a", { label: "b" }]])).toBeUndefined();
  expect(prompts).toHaveLength(1);
  expect(await rpc("commands.list", [])).toHaveLength(1);
});
test("duplicate views roll back installation", async () => {
  const { manager } = setup();
  await manager.installExtension(richArchive());
  const duplicate = richArchive();
  duplicate.manifest.id = "test.other";
  await expect(manager.installExtension(duplicate)).rejects.toThrow(ExtensionError);
  expect(manager.commands.owner("test.run")).toBe("test.rich");
});

test("native JSON panels validate content and enforce panel ownership", async () => {
  const { manager, runtime } = setup();
  await manager.installExtension(richArchive());
  await manager.enableExtension("test.rich", []);
  await manager.activate("test.rich");
  const rpc = runtime.rpc.get("test.rich")!;
  const options = { text: '{"Location":"Meppen"}', filename: "responses", description: "1 Dokument" };
  await rpc("panels.openJson", ["test.panel", options]);
  const first = manager.listPanels()[0];
  expect(first.json).toEqual(options);
  expect(first.html).toBe("");
  await rpc("panels.openJson", ["test.panel", options]);
  expect(manager.listPanels()[0].updatedAt).toBeGreaterThan(first.updatedAt);
  await expect(rpc("panels.openJson", ["other.panel", options])).rejects.toThrow(ExtensionError);
  await expect(rpc("panels.openJson", ["test.panel", { text: "invalid" }])).rejects.toThrow("Invalid JSON");
  await expect(rpc("panels.openJson", ["test.panel", { text: "{}", filename: 1 }])).rejects.toThrow("options");
  await expect(rpc("panels.openJson", ["test.panel", { text: " ".repeat(4 * 1024 * 1024 + 1) }])).rejects.toThrow("options");
  expect(manager.listPanels()[0].json).toEqual(options);
  await rpc("panels.open", ["test.panel", "<p>HTML</p>"]);
  expect(manager.listPanels()[0].json).toBeUndefined();
});

test("table commands require read permission before fetching or sharing data", async () => {
  const { manager } = setup();
  const extension = archive();
  extension.manifest.contributes!.menus = [{ command: "test.hello", location: "table/toolbar" }];
  await manager.installExtension(extension);
  let reads = 0;
  const snapshot = { connectionId: "c1", database: "db", schema: "public", table: "nodes", filter: "id = 1", columns: ["name"], rows: [{ name: "Location" }] };
  const read = async () => { reads++; return snapshot; };
  await expect(manager.executeTableCommand("test.hello", read)).rejects.toThrow(ExtensionError);
  await manager.enableExtension("test.example", []);
  await expect(manager.executeTableCommand("test.hello", read)).rejects.toThrow("database:read");
  expect(reads).toBe(0);
  await manager.enableExtension("test.example", ["database:read"]);
  expect(await manager.executeTableCommand("test.hello", read)).toEqual(snapshot);
  expect(reads).toBe(1);
  await expect(manager.executeTableCommand("unknown", read)).rejects.toThrow(ExtensionError);
  await expect(manager.executeTableCommand("test.hello", async () => {
    manager.registry.get("test.example").grants = [];
    return snapshot;
  })).rejects.toThrow("database:read");
});

test("management refresh synchronizes installs, toggles and removals without idle reloads", async () => {
  const { manager, storage, runtime } = setup();
  const value = other("test.shared");
  await storage.install(value);
  await manager.refreshInstalled();
  expect(manager.listExtensions()[0].enabled).toBe(false);
  expect(runtime.loads).toHaveLength(0);
  await storage.update(value.manifest.id, true, value.manifest.permissions ?? [], {});
  await manager.refreshInstalled();
  expect(manager.listExtensions()[0].enabled).toBe(true);
  expect(runtime.loads).toHaveLength(1);
  await manager.refreshInstalled();
  expect(runtime.loads).toHaveLength(1);
  await storage.remove(value.manifest.id);
  await manager.refreshInstalled();
  expect(manager.listExtensions()).toHaveLength(0);
  expect(runtime.unloaded).toContain(value.manifest.id);
});
test("folder grants gate directory listing and byte ranges", async () => {
  const { manager, runtime, workspace } = setup();
  await manager.installExtension(richArchive());
  await manager.enableExtension("test.rich", ["filesystem"]);
  await manager.activate("test.rich");
  const rpc = runtime.rpc.get("test.rich")!;
  await expect(rpc("workspace.listDirectory", ["C:\\Logs\\Dienst", {}])).rejects.toThrow(
    "folder grant",
  );
  expect(await rpc("workspace.showFolderDialog", ["Logs"])).toBe("C:\\Logs\\Dienst");
  expect(await rpc("workspace.grantedFolders", [])).toEqual(["C:\\Logs\\Dienst"]);
  const listed = (await rpc("workspace.listDirectory", [
    "c:/logs/dienst",
    { pattern: "dienst.*" },
  ])) as { name: string }[];
  expect(listed[0].name).toBe("dienst.05f");
  expect(
    await rpc("workspace.readFileRange", ["C:\\Logs\\Dienst\\sub\\dienst.05f", 0, 3]),
  ).toMatchObject({ data: "MDEy", length: 3 });
  await expect(rpc("workspace.readFileRange", ["C:\\Logs\\Other\\x.log", 0, 3])).rejects.toThrow(
    "folder grant",
  );
  await expect(
    rpc("workspace.readFileRange", ["C:\\Logs\\Dienst\\..\\Other\\x.log", 0, 3]),
  ).rejects.toThrow("folder grant");
  await expect(
    rpc("workspace.readFileRange", ["C:\\Logs\\Dienst\\a.log", 0, 5 * 1024 * 1024]),
  ).rejects.toThrow("length");
  await expect(rpc("workspace.stat", ["C:\\Logs\\DienstX\\a.log"])).rejects.toThrow("folder grant");
  await rpc("workspace.revokeFolder", ["c:\\logs\\dienst\\"]);
  await expect(rpc("workspace.stat", ["C:\\Logs\\Dienst\\a.log"])).rejects.toThrow("folder grant");
  expect(workspace).toEqual([
    "list c:/logs/dienst dienst.*",
    "read C:\\Logs\\Dienst\\sub\\dienst.05f 0 3",
  ]);
  await manager.uninstallExtension("test.rich");
  expect(await manager.folders.list("test.rich")).toEqual([]);
});
test("navigation, redaction and AI handoff are validated", async () => {
  const { manager, runtime, workspace } = setup();
  const value = richArchive();
  value.manifest.permissions = [...(value.manifest.permissions ?? []), "ai"];
  await manager.installExtension(value);
  await manager.enableExtension("test.rich", []);
  await manager.activate("test.rich");
  const denied = runtime.rpc.get("test.rich")!;
  await expect(denied("workspace.open", [{ kind: "query", sql: "select 1" }])).rejects.toThrow(
    ExtensionError,
  );
  await expect(denied("ai.ask", ["hi", null])).rejects.toThrow(ExtensionError);
  await manager.enableExtension("test.rich", ["database:read", "ai"]);
  await manager.activate("test.rich");
  const rpc = runtime.rpc.get("test.rich")!;
  await expect(rpc("workspace.open", [{ kind: "query", sql: "select 1" }])).rejects.toThrow(
    "No active connection",
  );
  (manager as unknown as { core: CoreServices }).core.database = () => ({
    connectionId: "c1",
    name: "db",
    kind: "oracle",
  });
  await rpc("workspace.open", [
    { kind: "routine", schema: "S", name: "PKG", type: "package body", line: 123 },
  ]);
  await rpc("workspace.open", [{ kind: "table", schema: "S", table: "T", filter: "ID = 1" }]);
  await rpc("workspace.open", [{ kind: "query", sql: "select 1", run: true }]);
  await expect(
    rpc("workspace.open", [{ kind: "routine", schema: "S", name: "PKG", line: 0 }]),
  ).rejects.toThrow("line");
  await expect(
    rpc("workspace.open", [{ kind: "routine", schema: "S", name: "PKG", type: "DROP" }]),
  ).rejects.toThrow("routine type");
  await expect(rpc("workspace.open", [{ kind: "shell" }])).rejects.toThrow("Unknown open target");
  expect(await rpc("database.redact", ["mail an a@b.de"])).toBe("c1:mail an ***");
  const log = "trace\n".repeat(170_000);
  expect(await rpc("database.redact", [log])).toBe(`c1:${log}`);
  expect(await rpc("database.redact", ["\0\n".repeat(524_288)])).toHaveLength(1_048_579);
  await expect(rpc("database.redact", ["x".repeat(1_048_577)])).rejects.toThrow("Expected string");
  await expect(rpc("database.redact", [log, null])).rejects.toThrow("Invalid RPC arguments");
  await rpc("ai.ask", ["Ursache von a@b.de?", { send: true }]);
  await expect(rpc("panels.reveal", ["test.panel"])).rejects.toThrow(ExtensionError);
  await rpc("panels.open", ["test.panel", "<p>x</p>"]);
  await rpc("panels.reveal", ["test.panel"]);
  expect(workspace).toEqual([
    'open {"kind":"routine","schema":"S","name":"PKG","type":"PACKAGE BODY","line":123}',
    'open {"kind":"table","schema":"S","table":"T","filter":"ID = 1","view":false}',
    'open {"kind":"query","sql":"select 1"}',
    "ai true c1:Ursache von ***?",
    "reveal test.panel",
  ]);
});
