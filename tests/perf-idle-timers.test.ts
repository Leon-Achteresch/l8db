import { afterEach, expect, jest, test } from "bun:test";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { resolve } from "node:path";
import { type Browser, chromium, webkit } from "playwright";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import type { LiveMetrics } from "../src/lib/db";
import type { SqlLogEntry } from "../src/lib/db/sql-log";
import { liveMetrics } from "./fixtures/live-metrics";

const HOUR = 60 * 60_000;
const NOW = Date.UTC(2026, 11, 23, 9);
const ENGINE = process.env.L8DB_PERF_BROWSER === "webkit" ? webkit : chromium;
const environment = {
  os: `${platform()} ${release()}`,
  arch: arch(),
  cpu: cpus()[0]?.model,
  cores: cpus().length,
  ramGb: Math.round(totalmem() / 1024 ** 3),
  runtime: `bun ${Bun.version}`,
};

const storage = new Map<string, string>();
let writes = 0;
let wakeups = 0;
const original = {
  document: globalThis.document,
  setTimeout: globalThis.setTimeout,
  setInterval: globalThis.setInterval,
};

function useCountedClock() {
  jest.useFakeTimers({ now: NOW });
  wakeups = 0;
  for (const name of ["setTimeout", "setInterval"] as const) {
    const schedule = globalThis[name] as (callback: () => void, ms?: number) => unknown;
    Object.assign(globalThis, {
      [name]: (callback: () => void, ms?: number) =>
        schedule(() => {
          wakeups++;
          callback();
        }, ms),
    });
  }
}

async function advance(ms: number, step: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    jest.advanceTimersByTime(step);
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  }
}

afterEach(() => {
  jest.useRealTimers();
  Object.assign(globalThis, original);
});

Object.assign(window, {
  addEventListener() {},
  removeEventListener() {},
  setTimeout: (callback: () => void, ms?: number) => globalThis.setTimeout(callback, ms),
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (key.startsWith("l8db.window-tasks:")) writes++;
      storage.set(key, value);
    },
    removeItem: (key: string) => void storage.delete(key),
  },
});
globalThis.localStorage ??= window.localStorage;

const { EXPIRY_RECHECK_MS, scheduleWriteModeExpiry } = await import(
  "../src/lib/hooks/use-write-mode-expiry"
);
const { initAutoUpdater } = await import("../src/lib/auto-updater");
const { UPDATE_CHECK_INTERVAL_MS } = await import("../src/lib/updater");
const { useSettingsStore } = await import("../src/lib/settings");
const { useTasksStore } = await import("../src/lib/tasks");
const { newestMatches } = await import("../src/features/shell/sql-log-panel");
await import("../src/lib/update-blockers");

test("write mode ends on time with one wakeup per minute", async () => {
  useCountedClock();
  const expired: Record<string, number> = {};
  const until = Object.fromEntries(
    Array.from({ length: 50 }, (_, index) => [`c${index}`, NOW + 15 * 60_000 + 500]),
  );
  const expire = (id: string) => {
    expired[id] ??= Date.now();
  };
  scheduleWriteModeExpiry(until, expire);
  await advance(HOUR, 500);
  expect(new Set(Object.values(expired))).toEqual(new Set([NOW + 15 * 60_000 + 500]));
  expect(Object.keys(expired)).toHaveLength(50);
  const wakeupsUntilExpiry = wakeups;
  expect(wakeupsUntilExpiry).toBe(16);
  expect(jest.getTimerCount()).toBe(0);

  wakeups = 0;
  scheduleWriteModeExpiry({ c1: Date.now() + HOUR }, expire)();
  scheduleWriteModeExpiry({}, expire);
  await advance(HOUR, 60_000);
  expect(wakeups).toBe(0);
  await reportScenario("idle-write-mode-expiry", {
    ...environment,
    connections: 50,
    minutes: 15,
    wakeups: wakeupsUntilExpiry,
    recheckMs: EXPIRY_RECHECK_MS,
    limits: { wakeups: 16 },
  });
});

test("update checks sleep between intervals and survive a clock that jumps back", async () => {
  useSettingsStore.setState({ autoUpdateCheck: false });
  Object.assign(globalThis, { document: { hidden: false, addEventListener() {} } });
  useCountedClock();
  initAutoUpdater();
  await advance(24 * HOUR, 60_000);
  const perDay = wakeups;
  wakeups = 0;
  jest.setSystemTime(NOW - 90 * 24 * HOUR);
  await advance(24 * HOUR, 60_000);
  await reportScenario("idle-auto-updater", {
    ...environment,
    wakeupsPerDay: perDay,
    wakeupsPerDayAfterClockJump: wakeups,
    limits: { wakeupsPerDay: 5 },
  });
  expect(perDay).toBeLessThanOrEqual(1 + (24 * HOUR) / UPDATE_CHECK_INTERVAL_MS);
  expect(wakeups).toBeLessThanOrEqual(1 + (24 * HOUR) / UPDATE_CHECK_INTERVAL_MS);
});

test("a running task keeps its window entry fresh without frequent storage writes", async () => {
  useCountedClock();
  writes = 0;
  useTasksStore.setState({
    tasks: [{ id: "t1", title: "Export", startedAt: NOW, status: "running" } as never],
  });
  let oldestMs = 0;
  for (let second = 0; second < 3600; second++) {
    jest.advanceTimersByTime(1000);
    const [entry] = [...storage].filter(([key]) => key.startsWith("l8db.window-tasks:"));
    oldestMs = Math.max(oldestMs, Date.now() - JSON.parse(entry[1]).at);
  }
  const perHour = writes;
  useTasksStore.setState({ tasks: [] });
  await advance(5000, 1000);
  wakeups = 0;
  await advance(HOUR, 60_000);
  await reportScenario("idle-window-tasks", {
    ...environment,
    writesPerHour: perHour,
    oldestMs,
    wakeupsWithoutTask: wakeups,
    limits: { writesPerHour: 91, oldestMs: 60_000 },
  });
  expect(perHour).toBeLessThanOrEqual(91);
  expect(oldestMs).toBeLessThan(60_000);
  expect(wakeups).toBe(0);
});

test("the SQL log filters 5,000 entries newest first and stops at 300", async () => {
  const entries = Array.from(
    { length: 5000 },
    (_, index) =>
      ({
        sql: `SELECT id, amount FROM orders_${index} WHERE id = ${index} -- ${"x".repeat(400)}`,
        source: index % 2 ? "grid" : "editor",
        error: index % 100 ? null : `Fehler ${index}`,
      }) as SqlLogEntry,
  );
  const naive = (filter: string) =>
    entries
      .filter((entry) =>
        [entry.sql, entry.source, entry.error ?? ""].some((text) =>
          text.toLowerCase().includes(filter.trim().toLowerCase()),
        ),
      )
      .slice(-300)
      .reverse();
  for (const filter of ["", " GRID ", "fehler", "orders_49", "fehlt"])
    expect(newestMatches(entries, filter)).toEqual(naive(filter));
  const common = await measureScenario(() => {
    newestMatches(entries, "orders");
  }, 200);
  const missing = await measureScenario(() => {
    newestMatches(entries, "fehlt");
  }, 50);
  await reportScenario("sql-log-filter", {
    ...environment,
    entries: entries.length,
    common,
    missing,
    limits: { commonMedianMs: 1, commonP95Ms: 3, missingP95Ms: 25 },
  });
  expect(common.medianMs).toBeLessThan(1);
  expect(common.p95Ms).toBeLessThan(3);
  expect(missing.p95Ms).toBeLessThan(25);
});

const FOCUS_STATES = ["focused", "unfocused", "hidden"] as const;
type FocusState = (typeof FOCUS_STATES)[number];
const WAKEUP_BUDGETS: Record<string, { visible: number; hidden: number }> = {
  tasks: { visible: 0, hidden: 0 },
  "tasks-running": { visible: 3600, hidden: 0 },
  "sql-log": { visible: 0, hidden: 0 },
  "write-mode": { visible: 3660, hidden: 60 },
  "write-mode-expiry": { visible: 60, hidden: 60 },
  videos: { visible: 2, hidden: 0 },
  hosts: { visible: 2, hidden: 0 },
  now: { visible: 61, hidden: 0 },
  "tour-target": { visible: 0, hidden: 0 },
  "tour-wait": { visible: 0, hidden: 0 },
  "live-monitor": { visible: 3601, hidden: 0 },
  "server-output": { visible: 1441, hidden: 0 },
};
const POLLING_REQUESTS: Record<string, number> = { "live-monitor": 2161, "server-output": 1441 };

function installProbe(metrics: LiveMetrics) {
  const probe = { timers: 0, frames: 0, invokes: 0, hidden: false, focused: true };
  let sqlLog = false;
  Object.defineProperties(document, {
    hidden: { configurable: true, get: () => probe.hidden },
    visibilityState: { configurable: true, get: () => (probe.hidden ? "hidden" : "visible") },
  });
  document.hasFocus = () => probe.focused && !probe.hidden;
  const counted = (schedule: (callback: () => void, ms?: number) => unknown) =>
    ((callback: () => void, ms?: number) =>
      schedule(() => {
        probe.timers++;
        callback();
      }, ms)) as never;
  window.setTimeout = counted(window.setTimeout.bind(window));
  window.setInterval = counted(window.setInterval.bind(window));
  const requestFrame = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) =>
    requestFrame((time) => {
      probe.frames++;
      callback(time);
    });
  const rows = (name: string, length: number) =>
    Array.from({ length }, (_, index) => ({ schema: "public", name: `${name}_${index}` }));
  Object.assign(window, {
    probe,
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
    __TAURI_INTERNALS__: {
      metadata: {
        currentWindow: { label: "main" },
        currentWebview: { label: "main", windowLabel: "main" },
      },
      plugins: {},
      transformCallback: () => 1,
      convertFileSrc: (path: string) => path,
      invoke: async (command: string) => {
        probe.invokes++;
        if (command === "plugin:app|version") return "0.18.0";
        if (command === "live_metrics") return metrics;
        if (command === "sql_log_entries") return { enabled: sqlLog, entries: [] };
        if (command === "sql_log_configure") {
          await new Promise((done) => setTimeout(done, 50));
          sqlLog = !sqlLog;
          return null;
        }
        if (command === "list_tables") return rows("table", 12_000);
        if (command === "list_views") return rows("view", 4000);
        return command.startsWith("list_") ? [] : null;
      },
    },
  });
}

type ProbeWindow = Window & {
  probe: { timers: number; frames: number; invokes: number; hidden: boolean; focused: boolean };
  l8dbIdle: { tour: { getState: () => { active: boolean; waiting: boolean } } };
};

async function serveFixture() {
  const root = resolve(import.meta.dir, "../src");
  const bundle = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "fixtures/idle-timers.tsx")],
    target: "browser",
    format: "esm",
    minify: true,
    define: {
      "process.env.NODE_ENV": '"production"',
      "import.meta.env.DEV": "false",
      "import.meta.env": "{}",
    },
    plugins: [
      {
        name: "source-alias",
        setup(build) {
          build.onResolve({ filter: /^@\// }, ({ path }) => ({
            path: Bun.resolveSync(resolve(root, path.slice(2)), root),
          }));
          build.onResolve({ filter: /\?(worker|url|raw)$/ }, ({ path }) => ({
            path,
            namespace: "stub",
          }));
          build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: "export default class Stub {}",
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!bundle.success) throw new Error(bundle.logs.map(String).join("\n"));
  const source = await bundle.outputs[0].text();
  const css = `body{margin:0}ul{margin:0;padding:0;list-style:none}[role=listbox]{max-height:640px;overflow-y:auto}.relative{position:relative}.absolute{position:absolute}.flex{display:flex}.inset-x-0{left:0;right:0}.top-0{top:0}.h-11{height:44px;box-sizing:border-box}.size-4{width:16px;height:16px}`;
  const html = `<!doctype html><style>${css}</style><div id="root"></div><script type="module" src="/app.js"></script>`;
  return Bun.serve({
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname === "/app.js"
        ? new Response(source, { headers: { "Content-Type": "text/javascript" } })
        : new Response(html, { headers: { "Content-Type": "text/html" } }),
  });
}

async function openScenario(browser: Browser, url: URL, scenario: string, fakeClock: boolean) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route(
    ({ hostname }) => hostname !== "localhost",
    (route) => route.fulfill({ status: 404, body: "" }),
  );
  if (fakeClock) await page.clock.install({ time: new Date(NOW) });
  await page.addInitScript(installProbe, liveMetrics());
  await page.goto(`${url}?scenario=${scenario}`);
  await page.waitForFunction(() => "l8dbIdle" in window);
  return { page, errors };
}

async function hourlyWakeups(browser: Browser, url: URL, scenario: string, state: FocusState) {
  const { page, errors } = await openScenario(browser, url, scenario, true);
  try {
    await page.clock.runFor(2000);
    await page.evaluate((next) => {
      const { probe } = window as unknown as ProbeWindow;
      probe.focused = next === "focused";
      probe.hidden = next === "hidden";
      if (next !== "focused") window.dispatchEvent(new Event("blur"));
      if (next === "hidden") document.dispatchEvent(new Event("visibilitychange"));
    }, state);
    const writeMode = scenario.startsWith("write");
    await page.clock.runFor(writeMode ? 3000 : 6 * 60_000);
    await page.evaluate(() => {
      const { probe } = window as unknown as ProbeWindow;
      probe.timers = probe.frames = probe.invokes = 0;
    });
    const minutes = writeMode || scenario === "tasks-running" ? 5 : 60;
    await page.clock.runFor(minutes * 60_000);
    const probe = await page.evaluate(() => (window as unknown as ProbeWindow).probe);
    if (scenario === "tour-wait")
      expect(
        await page.evaluate(() => {
          const { active, waiting } = (window as unknown as ProbeWindow).l8dbIdle.tour.getState();
          return active && waiting;
        }),
      ).toBe(true);
    expect(errors).toEqual([]);
    const perHour = (count: number) => Math.round((count * 60) / minutes);
    return {
      timers: perHour(probe.timers),
      frames: perHour(probe.frames),
      invokes: perHour(probe.invokes),
    };
  } finally {
    await page.close();
  }
}

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  "idle hosts stay asleep while the window is focused, unfocused or hidden",
  async () => {
    const server = await serveFixture();
    const browser = await ENGINE.launch({ headless: true });
    try {
      const results: Record<string, Record<string, unknown>> = {};
      const jobs = Object.keys(WAKEUP_BUDGETS).flatMap((scenario) =>
        FOCUS_STATES.map((state) => ({ scenario, state })),
      );
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          for (let job = jobs.shift(); job; job = jobs.shift()) {
            const { scenario, state } = job;
            const perHour = await hourlyWakeups(browser, server.url, scenario, state);
            results[scenario] = { ...results[scenario], [state]: perHour };
            const budget = WAKEUP_BUDGETS[scenario][state === "hidden" ? "hidden" : "visible"];
            expect(perHour.timers, `${scenario} ${state}`).toBeLessThanOrEqual(budget);
            expect(perHour.frames, `${scenario} ${state}`).toBe(0);
            expect(perHour.invokes, `${scenario} ${state}`).toBeLessThanOrEqual(
              state === "hidden" ? 0 : (POLLING_REQUESTS[scenario] ?? 0),
            );
          }
        }),
      );
      await reportScenario("idle-wakeups-per-hour", {
        ...environment,
        engine: `${ENGINE.name()} ${browser.version()}`,
        results,
        limits: WAKEUP_BUDGETS,
      });
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  90_000,
);

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  "tour targets and waits react to layout changes instead of polling",
  async () => {
    const server = await serveFixture();
    const browser = await ENGINE.launch({ headless: true });
    try {
      const target = await openScenario(browser, server.url, "tour-target", false);
      const rect = target.page.locator("[data-rect]");
      const box = async (text: string) => {
        await target.page.waitForFunction(
          (expected) => document.querySelector("[data-rect]")?.textContent === expected,
          text,
          { timeout: 2000 },
        );
      };
      await box("0:0:120");
      await target.page.evaluate(() => {
        const spacer = document.createElement("div");
        spacer.id = "spacer";
        spacer.style.height = "50px";
        document.body.prepend(spacer);
      });
      await box("0:50:120");
      await target.page.evaluate(() => {
        const spacer = document.getElementById("spacer");
        if (spacer) spacer.style.height = "80px";
      });
      await box("0:80:120");
      await target.page.evaluate(() => {
        document.querySelector<HTMLElement>("[data-target]")?.style.setProperty("display", "none");
      });
      await box("none");
      expect(await rect.count()).toBe(1);
      expect(target.errors).toEqual([]);

      const wait = await openScenario(browser, server.url, "tour-wait", false);
      await wait.page.locator('[data-waiting="true"]').waitFor();
      await wait.page.evaluate(() => {
        const editor = document.createElement("div");
        editor.dataset.tour = "connection-editor";
        editor.textContent = "Editor";
        document.body.append(editor);
      });
      await wait.page.locator('[data-waiting="false"]').waitFor({ timeout: 2000 });
      expect(wait.errors).toEqual([]);
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  60_000,
);

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  "the SQL log polls only while logging is switched on",
  async () => {
    const server = await serveFixture();
    const browser = await ENGINE.launch({ headless: true });
    try {
      const { page, errors } = await openScenario(browser, server.url, "sql-log", false);
      const requests = async () => {
        const read = () => page.evaluate(() => (window as unknown as ProbeWindow).probe.invokes);
        const before = await read();
        await page.waitForTimeout(2300);
        return (await read()) - before;
      };
      const toggle = page.getByRole("switch");
      await toggle.click();
      await page.locator('[role=switch][aria-checked="true"]').waitFor({ timeout: 2000 });
      expect(await requests()).toBeGreaterThanOrEqual(2);
      expect(await toggle.getAttribute("aria-checked")).toBe("true");
      await toggle.click();
      await page.locator('[role=switch][aria-checked="false"]').waitFor({ timeout: 2000 });
      await page.waitForTimeout(100);
      expect(await requests()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  30_000,
);

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  "sidebar lists stay small with 12,000 synonyms and 500 connections",
  async () => {
    const server = await serveFixture();
    const browser = await ENGINE.launch({ headless: true });
    try {
      const { page, errors } = await openScenario(browser, server.url, "synonyms", false);
      await page.waitForFunction(() => document.body.textContent?.includes("SYNONYM_"));
      const scrolls = await page.evaluate(async () => {
        const list = document.querySelector("[data-slot=sidebar-content]") as HTMLElement;
        const frame = () => new Promise((done) => requestAnimationFrame(done));
        const samples: number[] = [];
        for (let step = 1; step <= 40; step++) {
          list.scrollTop = step * 3000;
          const started = performance.now();
          await frame();
          await frame();
          samples.push(performance.now() - started);
        }
        return samples.sort((a, b) => a - b);
      });
      const synonymNodes = await page.evaluate(() => document.querySelectorAll("*").length);
      expect(errors).toEqual([]);

      const picker = await openScenario(browser, server.url, "picker", false);
      await picker.page.locator("[data-open]").click();
      const options = picker.page.getByRole("option");
      await options.first().waitFor();
      const pickerNodes = await picker.page.evaluate(() => document.querySelectorAll("*").length);
      expect(await options.first().getAttribute("aria-setsize")).toBe("500");
      const search = picker.page.getByRole("combobox");
      const highlighted = (index: number) =>
        picker.page.waitForFunction(
          (expected) => {
            const id = document
              .querySelector("[role=combobox]")
              ?.getAttribute("aria-activedescendant");
            const option = document.getElementById(id ?? "");
            const list = document.querySelector("[role=listbox]")?.getBoundingClientRect();
            const box = option?.getBoundingClientRect();
            return (
              option?.dataset.connectionIndex === expected &&
              list &&
              box &&
              box.top >= list.top - 1 &&
              box.bottom <= list.bottom + 1
            );
          },
          String(index),
          { timeout: 2000 },
        );
      await search.press("ArrowUp");
      await highlighted(499);
      await search.press("ArrowDown");
      await highlighted(0);
      await search.fill("Verbindung 499");
      await picker.page.waitForFunction(
        () => document.querySelectorAll("[role=option]").length === 1,
        undefined,
        { timeout: 2000 },
      );
      expect(await options.first().textContent()).toContain("Verbindung 499");
      expect(picker.errors).toEqual([]);

      const scrollMs = {
        median: scrolls[Math.floor(scrolls.length / 2)],
        p95: scrolls[Math.ceil(scrolls.length * 0.95) - 1],
      };
      await reportScenario("sidebar-lists-browser", {
        ...environment,
        engine: `${ENGINE.name()} ${browser.version()}`,
        synonyms: 12_000,
        synonymNodes,
        scrollMs,
        connections: 500,
        pickerNodes,
        limits: { synonymNodes: 1200, scrollP95Ms: 60, pickerNodes: 900 },
      });
      expect(scrollMs.p95).toBeLessThan(60);
      expect(synonymNodes).toBeLessThan(1200);
      expect(pickerNodes).toBeLessThan(900);
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  60_000,
);
