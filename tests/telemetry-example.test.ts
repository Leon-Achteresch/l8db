import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { ProcessStats } from "@/lib/db/process-stats";

let answer: ProcessStats | Error = new Error("Prozessdaten nicht verfügbar");
mock.module("@tauri-apps/api/core", () => ({
  invoke: async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  },
}));

const { telemetryExample } = await import("../src/lib/telemetry-example");
const telemetry = await import("../src/lib/telemetry");
const { processSamples } = await import("../src/lib/process-metrics");
const { startInteractionMonitor, startStallMonitor } = await import("../src/lib/ui-responsiveness");
const { useSettingsStore } = await import("../src/lib/settings");
const { useConnectionsStore } = await import("../src/lib/connections");
const { normalizeUsageKind, normalizeUsageView } = await import("../src/lib/usage-statistics");

const stats: ProcessStats = {
  memoryBytes: 377 * 1024 ** 2,
  hostMemoryBytes: 118 * 1024 ** 2,
  footprintBytes: null,
  hostFootprintBytes: null,
  cpuPercent: 1.5,
  hostCpuPercent: 0.4,
  processes: 5,
  windows: 3,
  totalMemoryBytes: 8 * 1024 ** 3,
  cores: 4,
};

const fakePage = {
  visibilityState: "visible",
  documentElement: { hasAttribute: () => false },
  getElementsByTagName: () => ({ length: 2_400 }),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};
const hadDocument = "document" in globalThis;
const hadMutationObserver = "MutationObserver" in globalThis;
const platform = Object.getOwnPropertyDescriptor(globalThis.navigator, "platform");

class FakeMutationObserver {
  observe() {}
  disconnect() {}
}

beforeAll(() => {
  if (!hadDocument)
    Object.defineProperty(globalThis, "document", { configurable: true, value: fakePage });
  if (!hadMutationObserver)
    Object.defineProperty(globalThis, "MutationObserver", {
      configurable: true,
      value: FakeMutationObserver,
    });
  Object.defineProperty(globalThis.navigator, "platform", {
    configurable: true,
    value: "MacIntel",
  });
});

afterAll(() => {
  if (!hadDocument) Reflect.deleteProperty(globalThis, "document");
  if (!hadMutationObserver) Reflect.deleteProperty(globalThis, "MutationObserver");
  if (platform) Object.defineProperty(globalThis.navigator, "platform", platform);
  else Reflect.deleteProperty(globalThis.navigator, "platform");
});

afterEach(() => {
  telemetry.setTelemetryClient(null);
  useSettingsStore.getState().setUsageMetrics(false);
  telemetry.trackRoute("/");
  answer = new Error("Prozessdaten nicht verfügbar");
});

async function sourceFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = await Promise.all(
    entries.map((entry) => {
      const path = resolve(dir, entry.name);
      if (entry.isDirectory()) return sourceFiles(path);
      return Promise.resolve(/\.tsx?$/.test(entry.name) ? [path] : []);
    }),
  );
  return files.flat();
}

test("the example lists every metric name the app can emit, once", async () => {
  const root = resolve(import.meta.dir, "../src");
  const emitted = new Set<string>();
  const sentryCallers = new Set<string>();
  for (const file of await sourceFiles(root)) {
    const source = await readFile(file, "utf8");
    for (const match of source.matchAll(
      /\b(?:countSample|durationSample|metric|recordCount|recordDuration)\(\s*"([^"]+)"/g,
    ))
      emitted.add(match[1]);
    if (/\.metrics\.(?:count|distribution|gauge)\(/.test(source))
      sentryCallers.add(file.slice(root.length + 1));
  }
  expect(sentryCallers).toEqual(new Set(["lib/telemetry.ts"]));
  expect(emitted.size).toBeGreaterThanOrEqual(20);
  const names = (await telemetryExample()).map((sample) => sample.name);
  expect(new Set(names).size).toBe(names.length);
  expect([...emitted].filter((name) => !names.includes(name))).toEqual([]);
  expect(names.slice(0, 3)).toEqual([
    "process.memory",
    "process.memory.host",
    "process.memory.web",
  ]);
  expect(names.indexOf("app.startup.shell")).toBeLessThan(names.indexOf("view.open"));
});

test("falls back to representative values without process stats and sends nothing", async () => {
  const sent: string[] = [];
  telemetry.setTelemetryClient({
    metrics: {
      count: (name: string) => sent.push(name),
      distribution: (name: string) => sent.push(name),
    },
  } as unknown as Parameters<typeof telemetry.setTelemetryClient>[0]);
  useSettingsStore.getState().setUsageMetrics(true);
  const samples = await telemetryExample();
  expect(sent).toEqual([]);
  const byName = new Map(samples.map((sample) => [sample.name, sample]));
  expect(byName.get("process.memory")).toMatchObject({ value: 480, unit: "megabyte", live: false });
  expect(byName.get("process.footprint")?.live).toBe(false);
  expect(byName.get("ui.dom.nodes")).toMatchObject({ value: 2_400, unit: "none", live: true });
  expect(byName.get("ui.stall.duration")?.live).toBe(false);
  for (const sample of samples) {
    expect(Number.isFinite(sample.value)).toBe(true);
    expect(["millisecond", "megabyte", "percent", "none"]).toContain(sample.unit);
  }
});

test("process samples come from this device when the command answers", async () => {
  answer = stats;
  telemetry.trackRoute("/_app/_workspace/query");
  const samples = await telemetryExample();
  const byName = new Map(samples.map((sample) => [sample.name, sample]));
  expect(byName.get("process.memory")).toMatchObject({ value: 377, live: true });
  expect(byName.get("process.cpu.web")).toMatchObject({ value: 1.1, live: true });
  expect(byName.has("process.footprint")).toBe(false);
  expect(byName.get("process.memory")?.attributes).toMatchObject({
    windows: "3",
    ram: "8",
    cores: "4",
    route: "query",
  });
  expect(byName.get("view.open")).toMatchObject({ attributes: { route: "query" }, live: true });
  expect(byName.get("view.transition")?.attributes).toEqual({ from: "home", to: "query" });
});

const flags = ["true", "false"];
const ALLOWED: Record<string, (value: string) => boolean> = {
  os: (value) => ["macos", "windows", "linux", "other"].includes(value),
  ram: (value) => ["4", "8", "16", "32", "64", "64+"].includes(value),
  cores: (value) => ["2", "4", "8", "12", "16", "16+"].includes(value),
  uptime: (value) => ["<10m", "10m-1h", "1h-4h", "4h-24h", "24h+"].includes(value),
  windows: (value) => ["1", "2", "3", "4+"].includes(value),
  tabs: (value) => ["0", "1-3", "4-10", "11-30", "31+"].includes(value),
  idle: (value) => flags.includes(value),
  visible: (value) => flags.includes(value),
  ready: (value) => flags.includes(value),
  kind: (value) => value === "none" || normalizeUsageKind(value) === value,
  route: (value) => normalizeUsageView(value) === value,
  from: (value) => normalizeUsageView(value) === value,
  to: (value) => normalizeUsageView(value) === value,
  type: (value) => ["pointer", "keyboard"].includes(value),
  signal: (value) => ["dead-click", "rage-click", "wandering"].includes(value),
  source: (value) => ["palette", "settings"].includes(value),
  result: (value) => ["opened", "ai", "abandoned", "empty"].includes(value),
  element: (value) => value === "button icon=download",
  command: (value) => Object.hasOwn(telemetry.USAGE_COMMANDS, value),
  operation: (value) => Object.values(telemetry.USAGE_COMMANDS).includes(value),
  status: (value) => ["ok", "error", "cancelled"].includes(value),
};

test("attributes only carry allowlisted keys, fixed buckets and normalized names", async () => {
  const attributes: Record<string, string>[] = [];
  const sent = new Map<string, Record<string, string>>();
  const capture = (
    name: string,
    _value: number,
    options: { attributes: Record<string, string> },
  ) => {
    attributes.push(options.attributes);
    sent.set(name, options.attributes);
  };
  telemetry.setTelemetryClient({
    metrics: { count: capture, distribution: capture },
  } as unknown as Parameters<typeof telemetry.setTelemetryClient>[0]);
  useSettingsStore.getState().setUsageMetrics(true);
  useConnectionsStore.setState({
    activeId: "secret",
    connections: [
      { id: "secret", kind: "postgres://scott:tiger@db.example.com/ORCL" },
    ] as unknown as ReturnType<typeof useConnectionsStore.getState>["connections"],
  });
  telemetry.trackRoute("/tables/SCOTT/ORDERS");
  telemetry.recordView("/tables/SCOTT/ORDERS", "/query?sql=select * from ORDERS");
  telemetry.recordViewActivity("/tables/SCOTT/ORDERS", 50);
  telemetry.recordDatabaseOperation("execute_query", "db.example.com", "ok", 5);
  telemetry.recordUserQueryOutcome("select * from ORDERS", new Error("ORDERS missing"), 3);
  telemetry.recordStartup(800, true);
  telemetry.recordPerformance(
    [telemetry.startupShellSample(120)].filter((sample) => sample !== null),
  );
  telemetry.recordPerformance(processSamples(stats));
  telemetry.startViewLoad();
  telemetry.finishViewLoad();
  let clock = 0;
  const stop = startStallMonitor({
    page: fakePage as unknown as Document,
    now: () => (clock += 500),
    tickMs: 1,
  });
  await Bun.sleep(10);
  stop();
  class Observer {
    static supportedEntryTypes = ["event"];
    constructor(private callback: PerformanceObserverCallback) {}
    observe() {
      this.callback(
        {
          getEntries: () => [
            { name: "click", interactionId: 7, duration: 96 },
            { name: "keydown", interactionId: 8, duration: 40 },
          ],
        } as unknown as PerformanceObserverEntryList,
        this as unknown as PerformanceObserver,
      );
    }
    disconnect() {}
  }
  startInteractionMonitor({ Observer: Observer as unknown as typeof PerformanceObserver })();
  for (const sample of await telemetryExample()) attributes.push(sample.attributes);
  useConnectionsStore.setState({ activeId: null, connections: [] });
  const keys = new Set(attributes.flatMap((entry) => Object.keys(entry)));
  expect([...keys].filter((key) => !Object.hasOwn(ALLOWED, key))).toEqual([]);
  for (const entry of attributes)
    for (const [key, value] of Object.entries(entry))
      expect({ key, value, allowed: ALLOWED[key](value) }).toEqual({ key, value, allowed: true });
  for (const name of ["ui.stall.duration", "ui.interaction.duration", "view.load.duration"])
    expect(sent.get(name)?.route).toBe("tables");
  expect(sent.get("process.memory")?.kind).toBe("unknown");
  expect(keys).toContain("type");
  expect(keys).toContain("uptime");
  expect(JSON.stringify(attributes)).not.toMatch(/SCOTT|ORDERS|scott|tiger|example|select|ORCL/);
});
