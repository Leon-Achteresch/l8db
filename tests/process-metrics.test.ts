import { afterEach, expect, test } from "bun:test";
import type { ProcessStats } from "@/lib/db/process-stats";
import {
  PROCESS_METRICS_DECLINED,
  processMetricsAllowed,
  processMetricsConsentNeeded,
  startProcessMetrics,
} from "@/lib/process-metrics";
import { useSettingsStore } from "@/lib/settings";
import { recordProcessStats, setTelemetryClient } from "@/lib/telemetry";

const stats: ProcessStats = {
  memoryBytes: 512 * 1024 ** 2,
  footprintBytes: 190.4 * 1024 ** 2,
  cpuPercent: 3.25,
  processes: 4,
  totalMemoryBytes: 16 * 1024 ** 3,
  cores: 10,
};

afterEach(() => {
  setTelemetryClient(null);
  useSettingsStore.getState().setUsageMetrics(false);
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

test("sends coarse hardware classes and rounded values only", () => {
  const sent: [string, number, Record<string, unknown>][] = [];
  const client = {
    metrics: {
      distribution: (name: string, value: number, options: Record<string, unknown>) =>
        sent.push([name, value, options]),
      count: () => undefined,
    },
  } as unknown as Parameters<typeof setTelemetryClient>[0];
  useSettingsStore.getState().setUsageMetrics(true);
  setTelemetryClient(client);
  recordProcessStats(stats);
  recordProcessStats({ ...stats, cpuPercent: null, footprintBytes: null });
  expect(sent.map(([name, value]) => [name, value])).toEqual([
    ["process.memory", 512],
    ["process.footprint", 190],
    ["process.cpu", 3.3],
    ["process.memory", 512],
  ]);
  expect(sent[1][2]).toEqual(sent[0][2]);
  expect(sent[0][2]).toEqual({
    unit: "megabyte",
    attributes: { os: expect.any(String), ram: "16", cores: "12" },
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

test("older usage consent does not cover process metrics until confirmed again", () => {
  useSettingsStore.setState({ usageMetrics: true, usageMetricsConsent: 0 });
  expect(processMetricsAllowed()).toBe(false);
  useSettingsStore.getState().setUsageMetrics(true);
  expect(processMetricsAllowed()).toBe(true);
  useSettingsStore.getState().setUsageMetrics(false);
  expect(useSettingsStore.getState().usageMetricsConsent).toBe(0);
  expect(processMetricsAllowed()).toBe(false);
});

test("asks earlier opt-ins once and remembers a decline", () => {
  useSettingsStore.setState({ usageMetrics: false, usageMetricsConsent: 0 });
  expect(processMetricsConsentNeeded()).toBe(false);
  useSettingsStore.setState({ usageMetrics: true, usageMetricsConsent: 0 });
  expect(processMetricsConsentNeeded()).toBe(true);
  useSettingsStore.setState({ usageMetricsConsent: PROCESS_METRICS_DECLINED });
  expect(processMetricsConsentNeeded()).toBe(false);
  expect(processMetricsAllowed()).toBe(false);
  useSettingsStore.getState().setUsageMetrics(true);
  expect(processMetricsConsentNeeded()).toBe(false);
  expect(processMetricsAllowed()).toBe(true);
});
