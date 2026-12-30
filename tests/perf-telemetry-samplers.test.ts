import { afterAll, beforeAll, expect, test } from "bun:test";
import { chromium, webkit } from "playwright";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import type { ProcessStats } from "../src/lib/db/process-stats";
import { createSearchOutcome } from "../src/lib/hooks/use-search-outcome";
import type { onProblemSignal } from "../src/lib/problem-reports/dom";
import { processSamples } from "../src/lib/process-metrics";
import type { MetricSample } from "../src/lib/telemetry";
import {
  FRUSTRATION_LIMIT,
  INTERACTION_LIMIT,
  STALL_LIMIT,
  STALL_MIN_MS,
  STALL_TICK_MS,
  startFrustrationMonitor,
  startInteractionMonitor,
  startStallMonitor,
} from "../src/lib/ui-responsiveness";
import { createWanderDetector, WANDER_VIEWS } from "../src/lib/usage-tracking";

class FakeMutationObserver {
  static active = new Set<FakeMutationObserver>();
  constructor(private callback: () => void) {}
  observe() {
    FakeMutationObserver.active.add(this);
  }
  disconnect() {
    FakeMutationObserver.active.delete(this);
  }
  static flush() {
    for (const observer of FakeMutationObserver.active) observer.callback();
  }
}

const hadMutationObserver = "MutationObserver" in globalThis;
beforeAll(() => {
  if (!hadMutationObserver)
    Object.defineProperty(globalThis, "MutationObserver", {
      configurable: true,
      value: FakeMutationObserver,
    });
});
afterAll(() => {
  if (!hadMutationObserver) Reflect.deleteProperty(globalThis, "MutationObserver");
});

function fakePage() {
  const attributes = new Set<string>();
  const listeners = new Set<() => void>();
  const page = {
    visibilityState: "visible" as DocumentVisibilityState,
    documentElement: { hasAttribute: (name: string) => attributes.has(name) },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  };
  return {
    page: page as unknown as Document,
    listeners,
    idle(value: boolean) {
      if (value) attributes.add("data-user-idle");
      else attributes.delete("data-user-idle");
      FakeMutationObserver.flush();
    },
    hidden(value: boolean) {
      page.visibilityState = value ? "hidden" : "visible";
      for (const listener of listeners) listener();
    },
  };
}

function block(ms: number) {
  const end = performance.now() + ms;
  while (performance.now() < end) {}
}

test("stall monitor measures real main-thread blocks and sleeps while idle, hidden or disposed", async () => {
  const fake = fakePage();
  const recorded: MetricSample[] = [];
  let reads = 0;
  const stop = startStallMonitor({
    page: fake.page,
    record: (samples) => recorded.push(...samples),
    enabled: () => true,
    now: () => {
      reads += 1;
      return performance.now();
    },
  });
  await Bun.sleep(STALL_TICK_MS * 2);
  expect(recorded).toEqual([]);
  block(260);
  await Bun.sleep(STALL_TICK_MS * 2);
  expect(recorded).toHaveLength(1);
  expect(recorded[0].name).toBe("ui.stall.duration");
  expect(recorded[0].value).toBeGreaterThanOrEqual(260 - STALL_TICK_MS);
  expect(recorded[0].value).toBeLessThan(400);
  const quiet = async () => {
    const before = reads;
    await Bun.sleep(STALL_TICK_MS * 4);
    return reads - before;
  };
  fake.idle(true);
  expect(await quiet()).toBe(0);
  fake.idle(false);
  expect(await quiet()).toBeGreaterThan(0);
  fake.hidden(true);
  expect(await quiet()).toBe(0);
  fake.hidden(false);
  expect(await quiet()).toBeGreaterThan(0);
  stop();
  expect(await quiet()).toBe(0);
  expect(fake.listeners.size).toBe(0);
  expect(FakeMutationObserver.active.size).toBe(0);
  fake.hidden(false);
  fake.idle(false);
  expect(await quiet()).toBe(0);
});

test("stall monitor stays bounded under a stall on every tick", async () => {
  const fake = fakePage();
  const recorded: MetricSample[] = [];
  let skew = 0;
  let ticks = 0;
  const stop = startStallMonitor({
    page: fake.page,
    record: (samples) => recorded.push(...samples),
    enabled: () => true,
    now: () => {
      ticks += 1;
      skew += STALL_MIN_MS;
      return performance.now() + skew;
    },
    tickMs: 1,
  });
  await Bun.sleep(400);
  stop();
  expect(ticks / 2).toBeGreaterThan(STALL_LIMIT * 4);
  expect(recorded.length).toBe(STALL_LIMIT);
  await reportScenario("telemetry-stall-monitor-bound", {
    ticks: Math.round(ticks / 2),
    recorded: recorded.length,
    limit: STALL_LIMIT,
  });
});

test("active stall heartbeat costs well under one percent CPU", async () => {
  const fake = fakePage();
  const cpu = async (run: boolean) => {
    const stop = run
      ? startStallMonitor({ page: fake.page, record: () => undefined, enabled: () => true })
      : () => undefined;
    const before = process.cpuUsage();
    await Bun.sleep(1_000);
    const used = process.cpuUsage(before);
    stop();
    return (used.user + used.system) / 1000;
  };
  const baseline = await cpu(false);
  const active = await cpu(true);
  await reportScenario("telemetry-stall-heartbeat-cpu", {
    baselineCpuMsPerSecond: Number(baseline.toFixed(2)),
    activeCpuMsPerSecond: Number(active.toFixed(2)),
    wakeupsPerSecond: 1000 / STALL_TICK_MS,
  });
  expect(active - baseline).toBeLessThan(10);
});

test("interaction monitor keeps the worst entry per interaction and caps each window", async () => {
  const observers: { disconnected: boolean; options?: PerformanceObserverInit }[] = [];
  let deliver: PerformanceObserverCallback = () => undefined;
  class Observer {
    static supportedEntryTypes = ["event", "mark"];
    state = { disconnected: false } as { disconnected: boolean; options?: PerformanceObserverInit };
    constructor(callback: PerformanceObserverCallback) {
      deliver = callback;
      observers.push(this.state);
    }
    observe(options: PerformanceObserverInit) {
      this.state.options = options;
    }
    disconnect() {
      this.state.disconnected = true;
    }
  }
  const recorded: MetricSample[] = [];
  const stop = startInteractionMonitor({
    record: (samples) => recorded.push(...samples),
    enabled: () => true,
    now: () => 0,
    Observer: Observer as unknown as typeof PerformanceObserver,
  });
  const batches = Array.from({ length: 200 }, (_, batch) =>
    Array.from({ length: 25 }, (_, index) => {
      const id = batch * 25 + index + 1;
      return [
        { name: "pointerdown", interactionId: id, duration: 24 },
        { name: "click", interactionId: id, duration: 88 },
        { name: "pointerup", interactionId: id, duration: 40 },
        { name: "mousemove", interactionId: 0, duration: 300 },
      ];
    }).flat(),
  );
  const timings: number[] = [];
  for (const entries of batches) {
    const started = performance.now();
    deliver(
      { getEntries: () => entries } as unknown as PerformanceObserverEntryList,
      {} as PerformanceObserver,
    );
    timings.push(performance.now() - started);
  }
  stop();
  timings.sort((a, b) => a - b);
  const median = timings[Math.floor(timings.length / 2)];
  const p95 = timings[Math.ceil(timings.length * 0.95) - 1];
  expect(observers).toHaveLength(1);
  expect(observers[0].options).toMatchObject({ type: "event" });
  expect(observers[0].disconnected).toBe(true);
  expect(recorded).toHaveLength(INTERACTION_LIMIT);
  expect(new Set(recorded.map((sample) => sample.value))).toEqual(new Set([88]));
  expect(recorded[0].attributes.type).toBe("pointer");
  expect(median).toBeLessThan(0.5);
  expect(p95).toBeLessThan(2);
  await reportScenario("telemetry-interaction-monitor", {
    entries: 20_000,
    batches: batches.length,
    recorded: recorded.length,
    medianMs: Number(median.toFixed(4)),
    p95Ms: Number(p95.toFixed(4)),
  });
  class Unsupported {
    static supportedEntryTypes = ["mark"];
    constructor() {
      throw new Error("constructed");
    }
  }
  startInteractionMonitor({ Observer: Unsupported as unknown as typeof PerformanceObserver })();
});

test("building a process sample costs microseconds", async () => {
  const stats: ProcessStats = {
    memoryBytes: 600 * 1024 ** 2,
    hostMemoryBytes: 150 * 1024 ** 2,
    footprintBytes: 300 * 1024 ** 2,
    hostFootprintBytes: 80 * 1024 ** 2,
    cpuPercent: 4,
    hostCpuPercent: 1,
    processes: 6,
    windows: 2,
    totalMemoryBytes: 16 * 1024 ** 3,
    cores: 8,
  };
  const page = {
    visibilityState: "visible",
    documentElement: { hasAttribute: () => false },
    getElementsByTagName: () => ({ length: 60_000 }),
  } as unknown as Document;
  const result = await measureScenario(() => {
    for (let index = 0; index < 1_000; index++) processSamples(stats, page);
  });
  await reportScenario("telemetry-process-sample-build", { samplesPerRun: 1_000, ...result });
  expect(result.medianMs).toBeLessThan(20);
});

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  "counting a large DOM per sample stays in the low milliseconds in WebKit and Chromium",
  async () => {
    for (const engine of [webkit, chromium]) {
      const browser = await engine.launch({ headless: true });
      try {
        const page = await browser.newPage();
        await page.setContent("<div id=root></div>");
        const result = await page.evaluate(() => {
          const root = document.getElementById("root") as HTMLElement;
          for (let row = 0; row < 3_000; row++) {
            const line = document.createElement("div");
            for (let cell = 0; cell < 19; cell++)
              line.appendChild(document.createElement("span")).textContent = "x";
            root.appendChild(line);
          }
          const timings: number[] = [];
          let nodes = 0;
          for (let run = 0; run < 21; run++) {
            const started = performance.now();
            nodes = document.getElementsByTagName("*").length;
            timings.push(performance.now() - started);
            root.appendChild(document.createElement("i"));
          }
          timings.sort((a, b) => a - b);
          return {
            nodes,
            medianMs: timings[10],
            p95Ms: timings[19],
            eventTiming: PerformanceObserver.supportedEntryTypes.includes("event"),
          };
        });
        await reportScenario(`telemetry-dom-count-${engine.name()}`, result);
        expect(result.nodes).toBeGreaterThan(60_000);
        expect(result.medianMs).toBeLessThan(10);
      } finally {
        await browser.close();
      }
    }
  },
  60_000,
);

test("an interaction split across callbacks is recorded once and an unfocused window stops the stall timer", async () => {
  let deliver: PerformanceObserverCallback = () => undefined;
  class Observer {
    static supportedEntryTypes = ["event"];
    constructor(callback: PerformanceObserverCallback) {
      deliver = callback;
    }
    observe() {}
    disconnect() {}
  }
  const recorded: MetricSample[] = [];
  const stopInteractions = startInteractionMonitor({
    record: (samples) => recorded.push(...samples),
    enabled: () => true,
    now: () => 0,
    Observer: Observer as unknown as typeof PerformanceObserver,
  });
  for (const entry of [
    { name: "keydown", interactionId: 7, duration: 48 },
    { name: "keyup", interactionId: 7, duration: 32 },
    { name: "click", interactionId: 7, duration: 64 },
  ])
    deliver(
      { getEntries: () => [entry] } as unknown as PerformanceObserverEntryList,
      {} as PerformanceObserver,
    );
  stopInteractions();
  expect(recorded).toHaveLength(1);
  expect(recorded[0].value).toBe(48);
  expect(recorded[0].attributes.type).toBe("keyboard");

  const fake = fakePage();
  const stalls: MetricSample[] = [];
  let reads = 0;
  const stopStalls = startStallMonitor({
    page: fake.page,
    record: (samples) => stalls.push(...samples),
    enabled: () => true,
    focused: () => false,
    now: () => {
      reads += 1;
      return performance.now();
    },
  });
  block(260);
  await Bun.sleep(STALL_TICK_MS * 3);
  stopStalls();
  expect(stalls).toEqual([]);
  expect(reads).toBe(0);
});

test("frustration signals stay capped, cost microseconds and stop with the consent", async () => {
  let allowed = false;
  let listener: Parameters<typeof onProblemSignal>[0] | null = null;
  const recorded: MetricSample[] = [];
  const start = () =>
    startFrustrationMonitor({
      record: (samples) => recorded.push(...samples),
      enabled: () => allowed,
      now: () => 0,
      subscribe: (next) => {
        listener = next;
        return () => {
          listener = null;
        };
      },
    });
  start()();
  expect(listener).toBeNull();
  allowed = true;
  const stop = start();
  const target = {
    tagName: "BUTTON",
    textContent: "ORDERS",
    getAttribute: (name: string) => (name === "aria-label" ? "ORDERS" : null),
    closest: () => null,
    querySelector: () => null,
  } as unknown as Element;
  const emit = (kind: "dead-click" | "rage-click" | "error", reacted = false) =>
    listener?.({ kind, count: 3, spanMs: 900, reacted, target });
  emit("error");
  emit("rage-click", true);
  expect(recorded).toEqual([]);
  let lost = 0;
  let visits = 0;
  const visit = createWanderDetector(
    () => lost++,
    () => 0,
  );
  const results: string[] = [];
  const search = createSearchOutcome("", (result) => results.push(result));
  const result = await measureScenario(() => {
    for (let index = 0; index < 10_000; index++) {
      emit("dead-click");
      visit(`/${visits++ % 40}`);
      search.update(index % 10 === 9 ? "" : "orders", index % 3);
    }
  });
  stop();
  expect(listener).toBeNull();
  expect(recorded).toHaveLength(FRUSTRATION_LIMIT);
  expect(recorded[0]).toMatchObject({
    name: "ui.frustration",
    attributes: { signal: "dead-click", element: "button" },
  });
  expect(JSON.stringify(recorded)).not.toContain("ORDERS");
  expect(lost).toBe(Math.floor(visits / WANDER_VIEWS));
  expect(results.length).toBe(Math.floor(visits / 10));
  await reportScenario("telemetry-ux-signals", { eventsPerRun: 30_000, ...result });
  expect(result.medianMs).toBeLessThan(50);
  expect(result.p95Ms).toBeLessThan(150);
});
