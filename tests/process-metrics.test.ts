import { afterEach, expect, test } from "bun:test";
import type { ProcessStats } from "@/lib/db/process-stats";
import { processSamples, startProcessMetrics } from "@/lib/process-metrics";
import { useSettingsStore } from "@/lib/settings";
import {
  performanceMetricsAllowed,
  processMetricSamples,
  recordPerformance,
  setTelemetryClient,
  trackRoute,
} from "@/lib/telemetry";

const stats: ProcessStats = {
  memoryBytes: 512 * 1024 ** 2,
  hostMemoryBytes: 130.4 * 1024 ** 2,
  footprintBytes: 190.4 * 1024 ** 2,
  hostFootprintBytes: 60 * 1024 ** 2,
  cpuPercent: 3.25,
  hostCpuPercent: 1.04,
  processes: 4,
  windows: 2,
  totalMemoryBytes: 16 * 1024 ** 3,
  cores: 10,
};

const state = {
  uptimeMs: 90 * 60_000,
  windows: 2,
  tabs: 12,
  idle: false,
  visible: true,
  kind: "postgres",
  route: "tables",
};

function page(nodes: number, idle = false, visibilityState: DocumentVisibilityState = "visible") {
  return {
    visibilityState,
    documentElement: { hasAttribute: (name: string) => idle && name === "data-user-idle" },
    getElementsByTagName: () => ({ length: nodes }),
  } as unknown as Document;
}

afterEach(() => {
  setTelemetryClient(null);
  useSettingsStore.getState().setUsageMetrics(false);
  trackRoute("/");
});

test("samples nothing while metrics are off and stops cleanly", async () => {
  let samples = 0;
  let on = false;
  const recorded: ProcessStats[] = [];
  const stop = startProcessMetrics({
    sample: async () => {
      samples += 1;
      return stats;
    },
    enabled: () => on,
    record: (value) => recorded.push(value),
    intervalMs: 5,
  });
  await Bun.sleep(40);
  expect(samples).toBe(0);
  on = true;
  await Bun.sleep(40);
  stop();
  const after = samples;
  await Bun.sleep(40);
  expect(after).toBeGreaterThan(0);
  expect(samples).toBe(after);
  expect(recorded.length).toBe(after);
});

test("never overlaps slow samples and stays bounded over a long idle session", async () => {
  let active = 0;
  let peak = 0;
  let samples = 0;
  const stop = startProcessMetrics({
    sample: async () => {
      samples += 1;
      active += 1;
      peak = Math.max(peak, active);
      await Bun.sleep(30);
      active -= 1;
      return stats;
    },
    enabled: () => true,
    record: () => undefined,
    intervalMs: 2,
  });
  await Bun.sleep(200);
  stop();
  expect(peak).toBe(1);
  expect(samples).toBeLessThanOrEqual(8);
});

test("splits host and web processes and explains values with coarse context", () => {
  const sent: [string, number, { unit: string; attributes: Record<string, string> }][] = [];
  const client = {
    metrics: {
      distribution: (
        name: string,
        value: number,
        options: { unit: string; attributes: Record<string, string> },
      ) => sent.push([name, value, options]),
      count: () => undefined,
    },
  } as unknown as Parameters<typeof setTelemetryClient>[0];
  useSettingsStore.getState().setUsageMetrics(true);
  setTelemetryClient(client);
  recordPerformance(processMetricSamples(stats, state, 48_213));
  recordPerformance(
    processMetricSamples(
      { ...stats, cpuPercent: null, hostCpuPercent: null, footprintBytes: null },
      state,
      0,
    ),
  );
  expect(sent.map(([name, value]) => [name, value])).toEqual([
    ["process.memory", 512],
    ["process.memory.host", 130],
    ["process.memory.web", 382],
    ["process.footprint", 190],
    ["process.footprint.host", 60],
    ["process.footprint.web", 130],
    ["process.cpu", 3.3],
    ["process.cpu.host", 1],
    ["process.cpu.web", 2.2],
    ["ui.dom.nodes", 48_213],
    ["process.memory", 512],
    ["process.memory.host", 130],
    ["process.memory.web", 382],
    ["process.footprint.host", 60],
  ]);
  expect(sent[0][2]).toEqual({
    unit: "megabyte",
    attributes: {
      os: expect.any(String),
      ram: "16",
      cores: "12",
      uptime: "1h-4h",
      windows: "2",
      tabs: "11-30",
      idle: "false",
      visible: "true",
      kind: "postgres",
      route: "tables",
    },
  });
  expect(sent[9][2].unit).toBe("none");
  expect(new Set(sent.map(([, , options]) => JSON.stringify(options.attributes))).size).toBe(1);
});

test("reads idle, visibility, DOM size and route from the live page", () => {
  trackRoute("/_app/_workspace/tables/$schema/$table");
  const hidden = processSamples(stats, page(3_000, true, "hidden"));
  expect(hidden.find((sample) => sample.name === "ui.dom.nodes")?.value).toBe(3_000);
  expect(hidden[0].attributes).toMatchObject({
    idle: "true",
    visible: "false",
    route: "tables",
    windows: "2",
    kind: "none",
    uptime: "<10m",
  });
});

test("sampling scheduler costs microseconds per tick", async () => {
  const timings: number[] = [];
  for (let run = 0; run < 200; run += 1) {
    const started = performance.now();
    const stop = startProcessMetrics({
      sample: async () => stats,
      enabled: () => true,
      record: () => undefined,
    });
    stop();
    timings.push(performance.now() - started);
  }
  timings.sort((a, b) => a - b);
  expect(timings[100]).toBeLessThan(0.5);
  expect(timings[190]).toBeLessThan(2);
});

test("older usage consent does not cover performance metrics until confirmed again", () => {
  useSettingsStore.setState({ usageMetrics: true, usageMetricsConsent: 0 });
  expect(performanceMetricsAllowed()).toBe(false);
  useSettingsStore.getState().setUsageMetrics(true);
  expect(performanceMetricsAllowed()).toBe(true);
  useSettingsStore.getState().setUsageMetrics(false);
  expect(useSettingsStore.getState().usageMetricsConsent).toBe(0);
  expect(performanceMetricsAllowed()).toBe(false);
});

test("performance samples are dropped without current consent", () => {
  const sent: string[] = [];
  const client = {
    metrics: { distribution: (name: string) => sent.push(name), count: () => undefined },
  } as unknown as Parameters<typeof setTelemetryClient>[0];
  useSettingsStore.setState({ usageMetrics: true, usageMetricsConsent: 0 });
  setTelemetryClient(client);
  recordPerformance(processMetricSamples(stats, state, 10));
  expect(sent).toEqual([]);
});
