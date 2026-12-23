import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { chromium, type Page, webkit } from "playwright";
import { reportScenario } from "../scripts/performance-report";
import { seedApp } from "./fixtures/perf-app";
import { expectFrame, FRAME_BUDGETS } from "./fixtures/perf-webkit-profile";

const TABLES = Number(process.env.L8DB_PERF_TABLES ?? 3000);
const MIN_FPS = Number(process.env.L8DB_PERF_MIN_FPS ?? 55);
const MAX_P95_MS = Number(process.env.L8DB_PERF_MAX_P95 ?? 28);
const MAX_P95_DASHBOARD_MS = Number(process.env.L8DB_PERF_MAX_P95_DASHBOARD ?? 40);

type Sample = { fps: number; worst: number; p95: number; frames: number };

function startSampling(page: Page) {
  return page.evaluate(() => {
    const state = window as unknown as { __frames: number[]; __raf: number };
    state.__frames = [];
    let last = performance.now();
    const tick = () => {
      const now = performance.now();
      state.__frames.push(now - last);
      last = now;
      state.__raf = requestAnimationFrame(tick);
    };
    state.__raf = requestAnimationFrame(tick);
  });
}

function stopSampling(page: Page): Promise<Sample> {
  return page.evaluate(() => {
    const state = window as unknown as { __frames: number[]; __raf: number };
    cancelAnimationFrame(state.__raf);
    const frames = state.__frames.slice(1);
    const total = frames.reduce((sum, frame) => sum + frame, 0);
    const sorted = [...frames].sort((a, b) => a - b);
    return {
      fps: (frames.length / total) * 1000,
      worst: Math.max(...frames),
      p95: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
      frames: frames.length,
    };
  });
}

async function measure(name: string, page: Page, run: () => Promise<void>): Promise<Sample> {
  await startSampling(page);
  await run();
  const sample = await stopSampling(page);
  console.log(
    `perf ${name}: ${sample.fps.toFixed(1)} fps, p95 ${sample.p95.toFixed(1)} ms, worst ${sample.worst.toFixed(1)} ms, ${sample.frames} Frames`,
  );
  await reportScenario(`${name}-${process.env.L8DB_PERF_ENGINE ?? "chromium"}`, {
    ...sample,
    frameBudgets: FRAME_BUDGETS,
  });
  return sample;
}

function largeScrollersWithOwnBackground(page: Page) {
  return page.evaluate(() => {
    if (!CSS.supports("font", "-apple-system-body")) return [];
    const quarter = (innerWidth * innerHeight) / 4;
    return [...document.querySelectorAll<HTMLElement>("*")]
      .filter((element) => {
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        return (
          /(auto|scroll)/.test(style.overflowX + style.overflowY) &&
          box.width * box.height > quarter &&
          (style.backgroundColor !== "rgba(0, 0, 0, 0)" || style.backgroundImage !== "none")
        );
      })
      .map((element) => String(element.className).slice(0, 80));
  });
}

async function wheel(page: Page, x: number, y: number, steps: number, distance: number) {
  await page.mouse.move(x, y);
  for (let step = 0; step < steps; step++) {
    await page.mouse.wheel(0, step % 10 < 5 ? distance : -distance);
    await page.waitForTimeout(16);
  }
}

async function open(
  path: string,
  ready: string,
  grid?: { rows: number; columns: number },
  overviewSchemas = 8,
  {
    rowLimit = grid?.rows,
    setup,
  }: { rowLimit?: number; setup?: (page: Page) => Promise<void> } = {},
) {
  if (!(await Bun.file("dist/index.html").exists()))
    throw new Error("dist fehlt – vor dem Perf-Test 'bun run build' ausführen.");
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const pathname = new URL(request.url).pathname;
      const file = Bun.file(resolve("dist", pathname.replace(/^\//, "")));
      if (pathname !== "/" && (await file.exists())) return new Response(file);
      return new Response(Bun.file("dist/index.html"), {
        headers: { "Content-Type": "text/html" },
      });
    },
  });
  const browser = await (process.env.L8DB_PERF_ENGINE === "webkit" ? webkit : chromium).launch({
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => performance.setResourceTimingBufferSize(2000));
  await seedApp(page, TABLES, grid, null, overviewSchemas);
  if (rowLimit)
    await page.addInitScript((rowLimit) => {
      const saved = JSON.parse(localStorage.getItem("l8db.settings") ?? "{}");
      localStorage.setItem(
        "l8db.settings",
        JSON.stringify({ ...saved, state: { ...saved.state, rowLimit } }),
      );
    }, rowLimit);
  await setup?.(page);
  await page.goto(`http://localhost:${server.port}${path}`);
  await page.waitForSelector(ready, { timeout: 60000 });
  await page.waitForTimeout(2500);
  return {
    page,
    errors,
    close: async () => {
      await browser.close();
      server.stop(true);
    },
  };
}

test.skipIf(!process.env.L8DB_PERF_APP)(
  "Übersicht mit 1000 Schemas bleibt begrenzt und erlaubt die Auswahl des letzten Schemas",
  async () => {
    const app = await open("/", 'a[data-name="table_0000"]', undefined, 1000);
    try {
      const schemas = app.page.locator('nav[aria-label="Schemas"]');
      await schemas.locator("button[aria-pressed]").first().waitFor();
      expect(await schemas.locator("button").count()).toBeLessThan(30);
      await schemas.getByRole("combobox", { name: "Weitere Schemas" }).click();
      await app.page.getByRole("option", { name: "schema_999" }).click();
      await app.page.waitForFunction(() =>
        document
          .querySelector('nav[aria-label="Schemas"] button[aria-pressed="true"]')
          ?.textContent?.includes("schema_999"),
      );
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60000,
);

test.skipIf(!process.env.L8DB_PERF_APP)(
  `Übersicht und Sidebar bleiben bei ${TABLES} Tabellen flüssig`,
  async () => {
    const app = await open("/", 'a[data-name="table_0000"]');
    try {
      const dom = await app.page.evaluate(() => ({
        sidebarItems: document.querySelectorAll("[data-slot=sidebar-menu-item]").length,
        overviewRows: document.querySelectorAll("[data-atlas-index]").length,
        nodes: document.querySelectorAll("*").length,
      }));
      console.log(
        `perf dom: ${dom.sidebarItems} Sidebar-Einträge, ${dom.overviewRows} Kartenkacheln, ${dom.nodes} Knoten`,
      );
      expect(dom.sidebarItems).toBeGreaterThan(0);
      expect(dom.sidebarItems).toBeLessThan(120);
      expect(dom.overviewRows).toBeGreaterThan(0);
      expect(dom.overviewRows).toBeLessThanOrEqual(180);
      expect(dom.nodes).toBeLessThan(6000);
      expect(await largeScrollersWithOwnBackground(app.page)).toEqual([]);
      await app.page
        .locator('button[data-tour="sidebar-connection"] span[aria-hidden] svg')
        .waitFor();

      const sidebarScroll = await measure("sidebar-scroll", app.page, () =>
        wheel(app.page, 150, 500, 40, 200),
      );
      expectFrame(sidebarScroll.fps).toBeGreaterThan(MIN_FPS);
      expectFrame(sidebarScroll.p95).toBeLessThan(MAX_P95_MS);

      const overviewScroll = await measure("overview-atlas-hover", app.page, async () => {
        const box = await app.page.locator('fieldset[aria-label^="Tabellenkarte"]').boundingBox();
        if (!box) throw new Error("Tabellenkarte fehlt");
        for (let step = 0; step < 40; step++)
          await app.page.mouse.move(
            box.x + (((step * 97) % 100) / 100) * box.width,
            box.y + (((step * 61) % 100) / 100) * box.height,
            { steps: 2 },
          );
      });
      expectFrame(overviewScroll.fps).toBeGreaterThan(MIN_FPS);
      expectFrame(overviewScroll.p95).toBeLessThan(MAX_P95_MS);

      const tabSwitch = await measure("sidebar-tab-switch", app.page, async () => {
        for (let round = 0; round < 3; round++) {
          await app.page.getByRole("tab", { name: /Views/i }).first().click();
          await app.page.waitForTimeout(400);
          await app.page
            .getByRole("tab", { name: /Tabellen/i })
            .first()
            .click();
          await app.page.waitForTimeout(400);
        }
      });
      expectFrame(tabSwitch.fps).toBeGreaterThan(MIN_FPS);
      expectFrame(tabSwitch.p95).toBeLessThan(MAX_P95_MS);
      expectFrame(tabSwitch.worst).toBeLessThan(200);
      await app.page.getByRole("tab", { name: /Views/i }).first().click();
      await app.page
        .getByRole("tab", { name: /Tabellen/i })
        .first()
        .click();
      await app.page.waitForFunction(
        () =>
          document
            .querySelector('[role="tab"][aria-label="Tabellen"]')
            ?.getAttribute("aria-selected") === "true",
      );
      await app.page.locator('a[data-name="table_0000"]').waitFor();

      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  180000,
);

test.skipIf(!process.env.L8DB_PERF_APP)(
  "Sidebar-Spaltensuche bleibt virtualisiert",
  async () => {
    const app = await open("/", 'a[data-name="table_0000"]');
    try {
      const longTasks = await app.page.evaluateHandle(() => {
        const durations: number[] = [];
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) durations.push(entry.duration);
        }).observe({ type: "longtask" });
        return durations;
      });
      await app.page.locator('[data-tour="sidebar-search"] input').first().click();
      await app.page.keyboard.type("col_1", { delay: 30 });
      await app.page.locator('[data-slot="sidebar-menu-sub-button"]').first().waitFor();
      await app.page.waitForTimeout(500);
      const dom = await app.page.evaluate(() => ({
        items: document.querySelectorAll("[data-slot=sidebar-menu-item]").length,
        nodes: document.querySelectorAll("*").length,
      }));
      const worst = await longTasks.evaluate((durations) => Math.max(0, ...durations));
      console.log(
        `perf sidebar-column-search: ${dom.items} Einträge, ${dom.nodes} Knoten, längster Task ${worst.toFixed(0)} ms`,
      );
      expect(dom.items).toBeLessThan(60);
      expect(worst).toBeLessThan(200);

      await app.page.locator("[data-slot=sidebar-content]").evaluate(async (scroller) => {
        for (let step = 0; step < 6; step++) {
          scroller.scrollTop = scroller.scrollHeight;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      });
      await app.page.locator('a[data-name="table_0499"]').waitFor();
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  180000,
);

test.skipIf(!process.env.L8DB_PERF_APP)(
  "Dashboard bleibt beim Scrollen flüssig",
  async () => {
    const app = await open("/dashboard", ".l8-item");
    try {
      await app.page.waitForTimeout(2000);
      const scroll = await measure("dashboard-scroll", app.page, () =>
        wheel(app.page, 900, 500, 50, 200),
      );
      expectFrame(scroll.fps).toBeGreaterThan(MIN_FPS);
      expectFrame(scroll.p95).toBeLessThan(MAX_P95_DASHBOARD_MS);

      const box = await app.page.locator(".l8-item [data-l8-handle]").first().boundingBox();
      if (!box) throw new Error("Kein Widget im Dashboard gefunden.");
      const drag = await measure("dashboard-drag", app.page, async () => {
        await app.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await app.page.mouse.down();
        for (let step = 0; step < 40; step++) {
          await app.page.mouse.move(
            box.x + box.width / 2 + Math.sin(step / 4) * 200,
            box.y + box.height / 2 + step * 4,
          );
          await app.page.waitForTimeout(16);
        }
        await app.page.mouse.up();
      });
      expectFrame(drag.fps).toBeGreaterThan(MIN_FPS);
      expectFrame(drag.p95).toBeLessThan(MAX_P95_DASHBOARD_MS);

      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  180000,
);

test.skipIf(!process.env.L8DB_PERF_APP)(
  "Dashboard lädt Monaco erst für eine eigene SQL-Abfrage",
  async () => {
    const app = await open("/dashboard", ".l8-item");
    try {
      expect(await app.page.locator(".monaco-editor").count()).toBe(0);
      expect(
        await app.page.evaluate(() =>
          performance
            .getEntriesByType("resource")
            .some((entry) => entry.name.includes("editor.api")),
        ),
      ).toBe(false);
      const edit = app.page.getByRole("button", { name: "Dashboard bearbeiten", exact: true });
      if (await edit.count()) await edit.click();
      await app.page.getByRole("button", { name: "Chart erstellen", exact: true }).click();
      await app.page.getByRole("textbox", { name: "Chart-Titel", exact: true }).waitFor();
      expect(await app.page.locator(".monaco-editor").count()).toBe(0);
      await app.page.getByRole("tab", { name: "Eigenes SQL", exact: true }).click();
      expect(await app.page.locator(".monaco-editor").count()).toBe(0);
      await app.page.getByRole("button", { name: "Ich möchte selbst SQL schreiben" }).click();
      await app.page.locator('.monaco-editor[role="code"]').waitFor();
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60000,
);

test.skipIf(!process.env.L8DB_PERF_APP)(
  "Monitor lädt das Latenzdiagramm nur mit Laufzeitdaten",
  async () => {
    const app = await open("/monitor", '[data-tour="monitor"]');
    try {
      await app.page.getByRole("button", { name: "Weitere Monitor-Aktionen" }).click();
      await app.page.getByRole("menuitem", { name: "Query-Verlauf" }).click();
      await app.page.getByText("Noch keine Laufzeitdaten vorhanden.").waitFor();
      expect(await app.page.getByText("Noch keine Laufzeitdaten vorhanden.").count()).toBe(1);
      expect(
        await app.page.evaluate(() =>
          performance
            .getEntriesByType("resource")
            .some((entry) => entry.name.includes("monitor-latency-chart")),
        ),
      ).toBe(false);
      await app.page.evaluate(() => {
        localStorage.setItem(
          "l8db.query-history",
          JSON.stringify({
            state: {
              retentionLimit: 500,
              entries: [
                {
                  id: "perf-monitor-latency",
                  connectionId: "perf",
                  database: "l8db_perf",
                  sql: "SELECT 1",
                  ranAt: Date.now(),
                  durationMs: 15,
                  rowCount: 1,
                  error: null,
                },
              ],
            },
            version: 0,
          }),
        );
      });
      await app.page.reload();
      await app.page.getByRole("button", { name: "Weitere Monitor-Aktionen" }).click();
      await app.page.getByRole("menuitem", { name: "Query-Verlauf" }).click();
      await app.page.locator("svg.chart-surface").first().waitFor();
      expect(
        await app.page.evaluate(() =>
          performance
            .getEntriesByType("resource")
            .some((entry) => entry.name.includes("monitor-latency-chart")),
        ),
      ).toBe(true);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60000,
);

test.skipIf(!process.env.L8DB_PERF_APP)(
  "Live-Monitor bleibt bei 1000 Sessions begrenzt und fragt nur im Intervall ab",
  async () => {
    const app = await open("/", 'a[data-name="table_0000"]');
    try {
      await app.page.evaluate(() => localStorage.setItem("l8db.perf.sessions", "1000"));
      const started = Date.now();
      await app.page.goto(app.page.url().replace(/\/$/, "/monitor"));
      await app.page.getByText("Aktive Sessions (1000)").waitFor({ timeout: 30000 });
      const ready = Date.now() - started;
      await app.page.locator("svg.chart-surface").first().waitFor({ timeout: 20000 });
      const before = await app.page.evaluate(
        () => (window as unknown as { __liveMetricsCalls?: number }).__liveMetricsCalls ?? 0,
      );
      await app.page.waitForTimeout(10500);
      const after = await app.page.evaluate(
        () => (window as unknown as { __liveMetricsCalls?: number }).__liveMetricsCalls ?? 0,
      );
      const dom = await app.page.evaluate(() => ({
        rows: document.querySelectorAll('[role="tabpanel"][data-state="active"] tbody tr').length,
        nodes: document.querySelectorAll("*").length,
      }));
      await app.page.evaluate(() => {
        const state = window as unknown as { __styleWrites: number };
        state.__styleWrites = 0;
        new MutationObserver((records) => {
          for (const record of records)
            if (
              [
                record.target,
                record.target.parentNode,
                ...record.addedNodes,
                ...record.removedNodes,
              ].some((node) => node?.nodeName === "STYLE")
            )
              state.__styleWrites++;
        }).observe(document, { childList: true, characterData: true, subtree: true });
      });
      const durations: number[] = [];
      for (let index = 0; index < 9; index++) {
        const clickStarted = performance.now();
        await app.page
          .locator("tbody tr")
          .nth(index + 1)
          .click();
        await app.page
          .getByText(`PID ${8001 + index}`, { exact: true })
          .first()
          .waitFor();
        durations.push(performance.now() - clickStarted);
      }
      durations.sort((a, b) => a - b);
      const styleWrites = await app.page.evaluate(
        () => (window as unknown as { __styleWrites: number }).__styleWrites,
      );
      await app.page.getByRole("button", { name: "Aktualisierung pausieren" }).click();
      const paused = await app.page.evaluate(
        () => (window as unknown as { __liveMetricsCalls?: number }).__liveMetricsCalls ?? 0,
      );
      await app.page.waitForTimeout(6000);
      const idle = await app.page.evaluate(
        () => (window as unknown as { __liveMetricsCalls?: number }).__liveMetricsCalls ?? 0,
      );
      const limits = {
        readyMs: 15000,
        rows: 200,
        nodes: 9000,
        requestsPer10s: 3,
        selectMedianMs: 250,
        selectP95Ms: 600,
        styleWrites: 0,
        requestsWhilePaused: 0,
      };
      console.log(
        `performance live-monitor-browser: ${JSON.stringify({
          sessions: 1000,
          readyMs: ready,
          rows: dom.rows,
          nodes: dom.nodes,
          requestsPer10s: after - before,
          selectMedianMs: durations[4],
          selectP95Ms: durations[8],
          styleWrites,
          requestsWhilePaused: idle - paused,
          limits,
        })}`,
      );
      expect(ready).toBeLessThan(limits.readyMs);
      expect(dom.rows).toBeLessThanOrEqual(limits.rows);
      expect(dom.nodes).toBeLessThan(limits.nodes);
      expect(after - before).toBeLessThanOrEqual(limits.requestsPer10s);
      expect(after - before).toBeGreaterThanOrEqual(1);
      expect(durations[4]).toBeLessThan(limits.selectMedianMs);
      expect(durations[8]).toBeLessThan(limits.selectP95Ms);
      expect(styleWrites).toBe(limits.styleWrites);
      expect(idle - paused).toBe(limits.requestsWhilePaused);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  90000,
);

test.skipIf(!process.env.L8DB_PERF_APP)(
  "Startansicht im Leerlauf: keine Abfrageschleifen, Lichter pausieren im inaktiven Fenster",
  async () => {
    const app = await open("/", 'a[data-name="table_0000"]', undefined, 8, {
      setup: async (page) => {
        await page.clock.setFixedTime(new Date(2026, 11, 9, 12));
        await page.addInitScript(() => {
          Object.defineProperty(navigator, "webdriver", { get: () => false });
          const state = window as unknown as {
            __idle: {
              timers: number;
              calls: string[];
              listeners: Record<string, number>;
              detector: { pending: Set<number>; fired: number };
            };
            __TAURI_INTERNALS__: {
              invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
            };
          };
          const idle = {
            timers: 0,
            calls: [] as string[],
            listeners: {} as Record<string, number>,
            detector: { pending: new Set<number>(), fired: 0 },
          };
          state.__idle = idle;
          const count =
            (schedule: typeof window.setTimeout) =>
            (handler: TimerHandler, ms?: number, ...rest: unknown[]) => {
              const detector =
                typeof handler === "function" && String(handler).includes("data-user-idle");
              const id: number = schedule(
                typeof handler === "function"
                  ? (...args: unknown[]) => {
                      idle.timers++;
                      if (detector) {
                        idle.detector.fired++;
                        idle.detector.pending.delete(id);
                      }
                      (handler as (...values: unknown[]) => void)(...args);
                    }
                  : handler,
                ms,
                ...rest,
              );
              if (detector) idle.detector.pending.add(id);
              return id;
            };
          const clearTimeout = window.clearTimeout;
          window.setTimeout = count(window.setTimeout) as typeof window.setTimeout;
          window.setInterval = count(window.setInterval) as typeof window.setInterval;
          window.clearTimeout = (id?: number) => {
            if (id !== undefined) idle.detector.pending.delete(id);
            clearTimeout(id);
          };
          const invoke = state.__TAURI_INTERNALS__.invoke;
          state.__TAURI_INTERNALS__.invoke = (command, args) => {
            if (command === "plugin:event|listen")
              idle.listeners[String(args?.event)] = Number(args?.handler);
            else idle.calls.push(command);
            return invoke(command, args);
          };
        });
      },
    });
    try {
      const page = app.page;
      await page.locator('[data-seasonal="lights"]').waitFor();
      const POLLED = ["mcp_take_open_requests", "mcp_dashboards", "automation_ai_activity"];
      const window10s = async () => {
        await page.evaluate(() => {
          const idle = (window as unknown as { __idle: { timers: number; calls: string[] } })
            .__idle;
          idle.timers = 0;
          idle.calls.length = 0;
        });
        await page.waitForTimeout(10000);
        return page.evaluate(
          () => (window as unknown as { __idle: { timers: number; calls: string[] } }).__idle,
        );
      };
      const lights = () =>
        page.evaluate(() =>
          document
            .getAnimations()
            .filter((animation) =>
              ((animation.effect as KeyframeEffect | null)?.target as Element | null)?.closest(
                '[data-seasonal="lights"]',
              ),
            )
            .map((animation) => animation.playState),
        );
      const setActivity = (hidden: boolean, focused: boolean) =>
        page.evaluate(
          ([hidden, focused]) => {
            Object.defineProperty(document, "hidden", { get: () => hidden, configurable: true });
            Object.defineProperty(document, "visibilityState", {
              get: () => (hidden ? "hidden" : "visible"),
              configurable: true,
            });
            Object.defineProperty(document, "hasFocus", {
              value: () => focused,
              configurable: true,
            });
            document.dispatchEvent(new Event("visibilitychange"));
            window.dispatchEvent(new Event(focused ? "focus" : "blur"));
          },
          [hidden, focused] as const,
        );
      const emit = (event: string) =>
        page.evaluate((event) => {
          const state = window as unknown as {
            __idle: { listeners: Record<string, number> };
          } & Record<string, (message: unknown) => void>;
          state[`_${state.__idle.listeners[event]}`]({ event, id: 1, payload: null });
        }, event);
      const takeLatency = async () => {
        const started = Date.now();
        await emit("mcp-open-requests");
        await page.waitForFunction(() =>
          (window as unknown as { __idle: { calls: string[] } }).__idle.calls.includes(
            "mcp_take_open_requests",
          ),
        );
        return Date.now() - started;
      };

      await page.waitForFunction(() =>
        ["check_update", "cli_status"].every((command) =>
          (window as unknown as { __idle: { calls: string[] } }).__idle.calls.includes(command),
        ),
      );
      await setActivity(false, true);
      const focusedLights = await lights();
      const visible = await window10s();
      await page.waitForFunction(
        () => document.getAnimations().every((animation) => animation.playState !== "running"),
        null,
        { timeout: 15000 },
      );
      const latencies: number[] = [];
      for (let round = 0; round < 5; round++) {
        await page.evaluate(() => {
          (window as unknown as { __idle: { calls: string[] } }).__idle.calls.length = 0;
        });
        latencies.push(await takeLatency());
      }
      latencies.sort((a, b) => a - b);
      await setActivity(false, false);
      const blurredLights = await lights();
      await setActivity(true, false);
      const hiddenLights = await lights();
      const hidden = await window10s();
      await emit("mcp-dashboards-changed");
      await emit("automation-ai-activity");
      await page.waitForTimeout(200);
      const hiddenEventCalls = await page.evaluate(
        (polled) =>
          (window as unknown as { __idle: { calls: string[] } }).__idle.calls.filter((command) =>
            polled.includes(command),
          ).length,
        POLLED,
      );
      await setActivity(false, true);
      await page.waitForFunction(
        (polled) =>
          polled
            .slice(1)
            .every((command) =>
              (window as unknown as { __idle: { calls: string[] } }).__idle.calls.includes(command),
            ),
        POLLED,
      );
      const running = () =>
        page.evaluate(
          () =>
            document.getAnimations().filter((animation) => animation.playState === "running")
              .length,
        );
      const detector = () =>
        page.evaluate(() => {
          const { pending, fired } = (
            window as unknown as { __idle: { detector: { pending: Set<number>; fired: number } } }
          ).__idle.detector;
          return { pending: pending.size, fired };
        });
      const runningBeforeIdle = await running();
      const detectorBeforeIdle = await detector();
      await page.waitForFunction(
        () => document.documentElement.hasAttribute("data-user-idle"),
        null,
        {
          timeout: 40000,
        },
      );
      const idleRunning = await running();
      const idleLights = await lights();
      const detectorAtIdle = await detector();
      const userIdle = await window10s();
      const detectorAfterIdle = await detector();
      await page.mouse.move(40, 40);
      await page.waitForFunction(() => !document.documentElement.hasAttribute("data-user-idle"));
      const resumedLights = await lights();

      const limits = { timersPer10s: 6, invokesPer10s: 1, takeMedianMs: 100, takeP95Ms: 250 };
      const result = {
        visible: { timers: visible.timers, invokes: visible.calls.length },
        hidden: { timers: hidden.timers, invokes: hidden.calls.length },
        polledVisible: visible.calls.filter((command) => POLLED.includes(command)).length,
        polledHidden: hidden.calls.filter((command) => POLLED.includes(command)).length,
        hiddenEventCalls,
        takeMedianMs: latencies[2],
        takeP95Ms: latencies[4],
        lights: { focused: focusedLights, blurred: blurredLights, hidden: hiddenLights },
        userIdle: {
          runningBefore: runningBeforeIdle,
          running: idleRunning,
          timers: userIdle.timers,
          detector: {
            before: detectorBeforeIdle,
            atIdle: detectorAtIdle,
            after: detectorAfterIdle,
          },
          lights: idleLights,
          resumed: resumedLights,
        },
        limits,
      };
      console.log(`performance idle-home: ${JSON.stringify(result)}`);
      await reportScenario(`idle-home-${process.env.L8DB_PERF_ENGINE ?? "chromium"}`, result);
      expect(result.polledVisible).toBe(0);
      expect(result.polledHidden).toBe(0);
      expect(result.hiddenEventCalls).toBe(0);
      expect(result.visible.timers).toBeLessThanOrEqual(limits.timersPer10s);
      expect(result.hidden.timers).toBeLessThanOrEqual(limits.timersPer10s);
      expect(result.visible.invokes).toBeLessThanOrEqual(limits.invokesPer10s);
      expect(result.hidden.invokes).toBeLessThanOrEqual(limits.invokesPer10s);
      expect(result.takeMedianMs).toBeLessThan(limits.takeMedianMs);
      expect(result.takeP95Ms).toBeLessThan(limits.takeP95Ms);
      expect(focusedLights.length).toBeGreaterThan(0);
      expect(focusedLights.every((state) => state === "running")).toBe(true);
      expect(blurredLights.every((state) => state === "paused")).toBe(true);
      expect(hiddenLights.every((state) => state === "paused")).toBe(true);
      expect(runningBeforeIdle).toBeGreaterThan(0);
      expect(idleRunning).toBe(0);
      expect(idleLights.every((state) => state === "paused")).toBe(true);
      expect(userIdle.timers).toBeLessThanOrEqual(limits.timersPer10s);
      expect(detectorBeforeIdle.pending).toBe(1);
      expect(detectorAtIdle.pending).toBe(0);
      expect(detectorAfterIdle).toEqual(detectorAtIdle);
      expect(resumedLights.length).toBeGreaterThan(0);
      expect(resumedLights.every((state) => state === "running")).toBe(true);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  150000,
);

test.skipIf(!process.env.L8DB_PERF_APP)(
  `Erweiterte Suche bleibt bei ${TABLES} Tabellen begrenzt und bedienbar`,
  async () => {
    const app = await open("/", 'a[data-name="table_0000"]');
    try {
      await app.page.getByRole("button", { name: "Erweiterte Suche" }).click();
      const results = app.page.getByRole("region", { name: "Suchergebnisse" });
      await results.waitFor();
      await app.page.waitForTimeout(250);
      expect(await results.locator("[data-index]").count()).toBeGreaterThan(0);
      expect(await results.locator("[data-index]").count()).toBeLessThan(80);
      expect(await app.page.getByText(`${TABLES + Math.min(TABLES, 400)} Ergebnisse`).count()).toBe(
        1,
      );
      const lastView = `v_table_${String(Math.min(TABLES, 400) - 1).padStart(4, "0")}`;
      await results.locator("button").first().focus();
      await app.page.keyboard.press("End");
      await app.page.waitForFunction((name) => {
        const active = document.activeElement;
        return Boolean(
          active?.tagName === "BUTTON" &&
            active.closest('[aria-label="Suchergebnisse"]') &&
            active.textContent?.includes(name),
        );
      }, lastView);
      await app.page.keyboard.press("Home");
      await app.page.waitForFunction(() => {
        const active = document.activeElement;
        return Boolean(
          active?.tagName === "BUTTON" &&
            active.closest('[aria-label="Suchergebnisse"]') &&
            active.textContent?.includes("table_0000"),
        );
      });
      const scroll = await measure("advanced-search-scroll", app.page, async () => {
        await results.evaluate(async (element) => {
          let start = 0;
          await new Promise<void>((resolve) => {
            const step = (now: number) => {
              if (!start) start = now;
              element.scrollTop += now - start < 2500 ? 120 : -120;
              if (now - start < 5000) requestAnimationFrame(step);
              else resolve();
            };
            requestAnimationFrame(step);
          });
        });
      });
      expectFrame(scroll.fps).toBeGreaterThan(59);
      expectFrame(scroll.p95).toBeLessThan(21);
      expect(await results.locator("[data-index]").count()).toBeLessThan(80);

      await results.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await app.page.waitForFunction(
        (lastView) =>
          document.querySelector('[aria-label="Suchergebnisse"]')?.textContent?.includes(lastView),
        lastView,
      );
      const lastTable = `table_${String(TABLES - 1).padStart(4, "0")}`;
      await app.page.locator('input[placeholder*="mehrere mit"]').fill(`public.${lastTable}`);
      await app.page.waitForFunction(
        (name) =>
          document.querySelector('[aria-label="Suchergebnisse"]')?.textContent?.includes(name),
        lastTable,
      );
      expect(await results.locator("[data-index]").count()).toBe(1);
      await app.page.locator('input[placeholder*="mehrere mit"]').fill("col_1");
      await app.page.getByText(`${Math.min(TABLES, 500)} Ergebnisse`).waitFor();
      expect(await results.locator("[data-index]").count()).toBeLessThan(80);
      await results.evaluate((element) => {
        element.scrollTop = element.scrollHeight;
      });
      await app.page.waitForFunction(
        (lastColumnTable) =>
          document
            .querySelector('[aria-label="Suchergebnisse"]')
            ?.textContent?.includes(lastColumnTable),
        `table_${String(Math.min(TABLES, 500) - 1).padStart(4, "0")}`,
      );
      expect(await app.page.locator(".monaco-editor").count()).toBe(0);
      await app.page.locator('input[placeholder*="mehrere mit"]').fill("table_0000");
      await results.locator('[data-index="0"] button').click();
      await app.page.route(/\/assets\/sql-editor-[^/]+\.js$/, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 800));
        await route.continue();
      });
      await app.page.getByRole("tab", { name: "SQL", exact: true }).click();
      await app.page.getByRole("textbox", { name: "SQL-Filter" }).fill("status = 'active'");
      const sqlEditor = app.page.locator(".cm-editor");
      await sqlEditor.waitFor();
      expect(
        await app.page.evaluate(() =>
          performance
            .getEntriesByType("resource")
            .some((entry) => entry.name.includes("editor.api")),
        ),
      ).toBe(false);
      await app.page.waitForFunction(() =>
        document
          .querySelector(".cm-editor .cm-content")
          ?.textContent?.replace(/\u00a0/g, " ")
          .includes("status = 'active'"),
      );
      expect(await sqlEditor.evaluate((element) => element.contains(document.activeElement))).toBe(
        true,
      );
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60000,
);

test.skipIf(!process.env.L8DB_PERF_APP)(
  "View Editor lädt Monaco erst für die Definition",
  async () => {
    const app = await open(
      "/view-editor/public/v_table_0000",
      '[data-slot="tabs-content"][data-state="active"]',
    );
    try {
      await app.page.getByRole("tab", { name: "Daten" }).waitFor();
      expect(await app.page.locator(".monaco-editor").count()).toBe(0);
      expect(
        await app.page.evaluate(() =>
          performance
            .getEntriesByType("resource")
            .some((entry) => entry.name.includes("editor.api")),
        ),
      ).toBe(false);
      await app.page.getByRole("tab", { name: "Definition" }).click();
      await app.page.locator('.monaco-editor[role="code"]').waitFor();
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60000,
);

test.skipIf(!process.env.L8DB_PERF_APP)(
  "Tabellenscrollen im vollständigen Workspace mit 5000 Zeilen und 120 Spalten",
  async () => {
    const app = await open("/tables/public/table_0000", 'tbody tr[data-index="0"]', {
      rows: 5000,
      columns: 120,
    });
    try {
      expect(await largeScrollersWithOwnBackground(app.page)).toEqual([]);
      const stickyHeaderCells = await app.page
        .locator("table[data-grid-layout] > thead th")
        .evaluateAll(
          (cells) => cells.filter((cell) => getComputedStyle(cell).position === "sticky").length,
        );
      expect(stickyHeaderCells).toBe(1);
      const sample = await measure("workspace-table-scroll", app.page, async () => {
        await app.page.evaluate(async () => {
          let scroller = document.querySelector("tbody")?.parentElement ?? null;
          while (scroller && getComputedStyle(scroller).overflowY !== "auto")
            scroller = scroller.parentElement;
          if (!scroller) throw new Error("Kein Scroll-Container gefunden.");
          const target = scroller;
          let start = 0;
          await new Promise<void>((resolve) => {
            const step = (now: number) => {
              if (!start) start = now;
              target.scrollTop += 120;
              target.scrollLeft += now - start < 5000 ? 120 : -120;
              if (now - start < 10000) requestAnimationFrame(step);
              else resolve();
            };
            requestAnimationFrame(step);
          });
        });
      });
      expectFrame(sample.fps).toBeGreaterThan(59);
      expectFrame(sample.p95).toBeLessThan(21);
      expectFrame(sample.worst).toBeLessThan(50);
      expect(await app.page.locator("tbody tr[data-index]").count()).toBeLessThan(100);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60000,
);

test.skipIf(!process.env.L8DB_PERF_APP)(
  "Breites SQL-Ergebnis bleibt beim Scrollen vollständig und flüssig",
  async () => {
    const app = await open("/query", ".monaco-editor", { rows: 5000, columns: 120 });
    try {
      await app.page.locator(".monaco-editor .view-lines").first().click();
      await app.page.keyboard.type("select 'perf wide'");
      await app.page
        .getByRole("button", { name: "Statement ausführen", exact: true })
        .first()
        .click();
      await app.page.waitForSelector('tbody tr[data-index="0"]');
      const scroll = await measure("wide-query-result-scroll", app.page, () =>
        app.page.evaluate(async () => {
          let scroller = document.querySelector("tbody")?.parentElement ?? null;
          while (scroller && getComputedStyle(scroller).overflowY !== "auto")
            scroller = scroller.parentElement;
          if (!scroller) throw new Error("Kein Scroll-Container gefunden.");
          const target = scroller;
          let start = 0;
          await new Promise<void>((resolve) => {
            const step = (now: number) => {
              if (!start) start = now;
              target.scrollTop += now - start < 2500 ? 90 : -90;
              target.scrollLeft += now - start < 2500 ? 90 : -90;
              if (now - start < 5000) requestAnimationFrame(step);
              else resolve();
            };
            requestAnimationFrame(step);
          });
        }),
      );
      expectFrame(scroll.fps).toBeGreaterThan(55);
      expectFrame(scroll.p95).toBeLessThan(28);
      expect(await app.page.locator("tbody tr[data-index]").count()).toBeLessThan(100);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60000,
);

type RowStats = { offsets: number[]; inflight: number; maxInflight: number; cancels: number };

async function trackRowRequests(page: Page) {
  await page.addInitScript(() => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const original = internals.invoke;
    const stats = { offsets: [] as number[], inflight: 0, maxInflight: 0, cancels: 0 };
    Object.assign(window, { __rowStats: stats });
    internals.invoke = async (command, args) => {
      if (command === "cancel_execution") stats.cancels++;
      if (command !== "fetch_table_rows") return original(command, args);
      stats.offsets.push(Number(args?.offset ?? 0));
      stats.inflight++;
      stats.maxInflight = Math.max(stats.maxInflight, stats.inflight);
      try {
        await new Promise((resolve) => setTimeout(resolve, 40));
        return await original(command, args);
      } finally {
        stats.inflight--;
      }
    };
  });
}

const rowStats = (page: Page) =>
  page.evaluate(() => structuredClone((window as unknown as { __rowStats: RowStats }).__rowStats));

function centerRow(page: Page) {
  return page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>("[data-grid-scroll]");
    if (!scroller) return null;
    const box = scroller.getBoundingClientRect();
    const row = document
      .elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      ?.closest("tr[data-index]");
    const id = row?.querySelector('td[data-col="id"]')?.textContent;
    const number = row?.querySelector("td")?.textContent;
    return id ? { id: Number(id), number: Number(number) } : null;
  });
}

async function heapBytes(page: Page) {
  if (process.env.L8DB_PERF_ENGINE === "webkit") return null;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("HeapProfiler.collectGarbage");
  const { usedSize } = await cdp.send("Runtime.getHeapUsage");
  await cdp.detach();
  return usedSize;
}

function percentile(values: number[], fraction: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)] ?? 0;
}

test.skipIf(!process.env.L8DB_PERF_APP)(
  "Infinite Scrolling durch 2.000.000 Zeilen bleibt flüssig, speicherbegrenzt und sparsam bei Anfragen",
  async () => {
    const app = await open(
      "/tables/public/table_0000",
      'tbody tr[data-index="0"]',
      { rows: 2_000_000, columns: 30 },
      8,
      { rowLimit: 100, setup: trackRowRequests },
    );
    try {
      const heapBefore = await heapBytes(app.page);
      const scroll = await measure("infinite-table-scroll", app.page, () =>
        app.page.evaluate(async () => {
          const target = document.querySelector<HTMLElement>("[data-grid-scroll]")!;
          let start = 0;
          await new Promise<void>((resolve) => {
            const step = (now: number) => {
              if (!start) start = now;
              target.scrollTop += 90;
              if (now - start < 8000) requestAnimationFrame(step);
              else resolve();
            };
            requestAnimationFrame(step);
          });
        }),
      );
      await app.page.waitForTimeout(400);
      const reached = await centerRow(app.page);
      const afterScroll = await rowStats(app.page);
      const domRows = await app.page.locator("tbody tr[data-index]").count();
      const heapAfter = await heapBytes(app.page);
      const pages = Math.floor((reached?.id ?? 0) / 100) + 1;

      const exposure = await app.page.evaluate(async () => {
        const target = document.querySelector<HTMLElement>("[data-grid-scroll]")!;
        const box = target.getBoundingClientRect();
        let samples = 0;
        let placeholders = 0;
        let frame = 0;
        let start = 0;
        await new Promise<void>((resolve) => {
          const step = (now: number) => {
            if (!start) start = now;
            target.scrollTop += 60;
            if (++frame % 6 === 0) {
              samples++;
              const hit = document.elementFromPoint(
                box.left + box.width / 2,
                box.top + box.height / 2,
              );
              if (!hit?.closest("tr[data-index]")) placeholders++;
            }
            if (now - start < 3000) requestAnimationFrame(step);
            else resolve();
          };
          requestAnimationFrame(step);
        });
        return { samples, placeholders };
      });

      const maxTop = await app.page.evaluate(
        () => document.querySelector<HTMLElement>("[data-grid-scroll]")!.scrollTop,
      );
      const jumpLatencies: number[] = [];
      const jumpErrors: string[] = [];
      for (let jump = 1; jump <= 7; jump++) {
        const top = Math.round((maxTop * ((jump * 37) % 100)) / 100);
        const started = Date.now();
        await app.page.evaluate((top) => {
          document.querySelector<HTMLElement>("[data-grid-scroll]")!.scrollTop = top;
        }, top);
        let row = await centerRow(app.page);
        while (!row && Date.now() - started < 5000) {
          await app.page.waitForTimeout(10);
          row = await centerRow(app.page);
        }
        jumpLatencies.push(Date.now() - started);
        if (!row || row.number !== row.id + 1) jumpErrors.push(`${top}: ${JSON.stringify(row)}`);
      }

      const beforeDrag = await rowStats(app.page);
      await app.page.evaluate(async (maxTop) => {
        const target = document.querySelector<HTMLElement>("[data-grid-scroll]")!;
        for (let frame = 0; frame < 25; frame++) {
          target.scrollTop = (maxTop * ((frame * 53) % 100)) / 100;
          await new Promise(requestAnimationFrame);
        }
        target.scrollTop = maxTop / 3;
      }, maxTop);
      await app.page.waitForTimeout(800);
      const afterDrag = await rowStats(app.page);
      await app.page.waitForTimeout(2000);
      const idle = await rowStats(app.page);

      const summary = {
        scroll,
        reachedRow: reached?.id,
        pages,
        fetches: afterScroll.offsets.length,
        uniqueFetches: new Set(afterScroll.offsets).size,
        maxInflight: idle.maxInflight,
        cancels: idle.cancels,
        domRows,
        heapGrowthMb: heapBefore && heapAfter ? (heapAfter - heapBefore) / 1024 / 1024 : null,
        exposure,
        jumpMedianMs: percentile(jumpLatencies, 0.5),
        jumpP95Ms: percentile(jumpLatencies, 0.95),
        dragFetches: afterDrag.offsets.length - beforeDrag.offsets.length,
        idleFetches: idle.offsets.length - afterDrag.offsets.length,
      };
      console.log(`perf infinite-table ${JSON.stringify(summary)}`);
      expect(reached?.id ?? 0).toBeGreaterThan(500);
      expectFrame(scroll.fps).toBeGreaterThan(MIN_FPS);
      expectFrame(scroll.p95).toBeLessThan(MAX_P95_MS);
      expect(summary.uniqueFetches).toBe(summary.fetches);
      expect(summary.fetches).toBeLessThanOrEqual(pages + 3);
      expect(summary.maxInflight).toBeLessThanOrEqual(2);
      expect(domRows).toBeLessThan(100);
      if (summary.heapGrowthMb !== null) expect(summary.heapGrowthMb).toBeLessThan(40);
      expect(exposure.placeholders / exposure.samples).toBeLessThan(0.1);
      expect(jumpErrors).toEqual([]);
      expect(summary.jumpP95Ms).toBeLessThan(800);
      expect(summary.dragFetches).toBeLessThanOrEqual(3);
      expect(summary.idleFetches).toBe(0);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  120000,
);

test.skipIf(!process.env.L8DB_PERF_APP)(
  "Letzte Seite springt in 100.000 Zeilen ohne Zwischenseiten ans Ende",
  async () => {
    const app = await open(
      "/tables/public/table_0000",
      'tbody tr[data-index="0"]',
      { rows: 100_000, columns: 30 },
      8,
      { rowLimit: 100, setup: trackRowRequests },
    );
    try {
      await app.page.getByText("Seite 1 / 1000", { exact: true }).waitFor();
      const before = await rowStats(app.page);
      const started = Date.now();
      await app.page.getByRole("button", { name: "Letzte Seite", exact: true }).click();
      await app.page.getByText("Seite 1000 / 1000", { exact: true }).waitFor();
      await app.page.waitForFunction(() =>
        [...document.querySelectorAll('td[data-col="id"]')].some(
          (cell) => cell.textContent === "99900",
        ),
      );
      const latency = Date.now() - started;
      const after = await rowStats(app.page);
      const fetched = after.offsets.slice(before.offsets.length);
      await app.page.getByRole("button", { name: "Erste Seite", exact: true }).click();
      await app.page.waitForFunction(
        () =>
          document.querySelector('tbody tr[data-index="0"] td[data-col="id"]')?.textContent === "0",
      );
      console.log(`perf infinite-last-page ${JSON.stringify({ latency, fetched })}`);
      expect(fetched.every((offset) => offset >= 99_000)).toBe(true);
      expect(fetched.length).toBeLessThanOrEqual(2);
      expect(latency).toBeLessThan(1000);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60000,
);

test.skipIf(!process.env.L8DB_PERF_APP)(
  "Seiten- und Tab-Wechsel mit 3000 Tabellen und 10 offenen Tabs bleiben kurz",
  async () => {
    const app = await open("/", '[data-tour="sidebar-search"]', { rows: 500, columns: 24 }, 8, {
      setup: async (page) => {
        await page.addInitScript(() => {
          const state = { armed: false, t0: 0, mutations: [] as number[], frames: [] as number[] };
          const fetches: string[] = [];
          Object.assign(window, { __switch: state, __fetches: fetches });
          const internals = (
            window as unknown as {
              __TAURI_INTERNALS__: {
                invoke: (command: string, args?: unknown) => Promise<unknown>;
              };
            }
          ).__TAURI_INTERNALS__;
          const invoke = internals.invoke;
          internals.invoke = (command, args) => {
            if (command === "fetch_table_rows" || command.startsWith("count_table_rows"))
              fetches.push(command);
            return invoke(command, args);
          };
          window.addEventListener(
            "pointerdown",
            () => {
              if (!state.armed) return;
              state.armed = false;
              state.t0 = performance.now();
              state.mutations = [];
              state.frames = [];
              const observer = new MutationObserver(() =>
                state.mutations.push(performance.now() - state.t0),
              );
              observer.observe(document.querySelector('[data-slot="app-workspace-shell"]')!, {
                childList: true,
                subtree: true,
              });
              let last = state.t0;
              const tick = () => {
                const now = performance.now();
                state.frames.push(now - last);
                last = now;
                if (now - state.t0 < 600) requestAnimationFrame(tick);
                else observer.disconnect();
              };
              requestAnimationFrame(tick);
            },
            true,
          );
        });
      },
    });
    try {
      const page = app.page;
      for (let index = 1; index <= 10; index++) {
        await page
          .getByText(`table_${String(index).padStart(4, "0")}`, { exact: true })
          .first()
          .click();
        await page.locator('tbody tr[data-index="0"]').first().waitFor();
      }
      const nav = (label: string) =>
        page.locator(`nav[aria-label="Bereiche"] a[aria-label="${label}"]`);
      const tab = (index: number) =>
        page
          .locator('header[data-focus-region="tabs"] [data-tab-key^="table:"] [role="tab"]')
          .nth(index);
      const targets = [
        () => nav("Health"),
        () => tab(2),
        () => nav("Gespeicherte Pläne"),
        () => tab(7),
        () => nav("Übersicht"),
        () => tab(4),
      ];
      const nodes = () => page.evaluate(() => document.querySelectorAll("*").length);
      const switchTo = async (target: () => ReturnType<typeof nav>) => {
        await target().hover();
        await page.evaluate(() => {
          (window as unknown as { __switch: { armed: boolean } }).__switch.armed = true;
        });
        await target().click();
        await page.waitForTimeout(150);
        const surface = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('[data-slot="change-surface"]')].flatMap(
            (element) =>
              element.getAnimations().map((animation) => ({
                duration: Number(animation.effect?.getTiming().duration ?? 0),
                spatial: (animation.effect as KeyframeEffect)
                  .getKeyframes()
                  .some((frame) => frame.transform && frame.transform !== "none"),
              })),
          ),
        );
        await page.waitForTimeout(550);
        const sample = await page.evaluate(() => {
          const state = (
            window as unknown as { __switch: { mutations: number[]; frames: number[] } }
          ).__switch;
          let settled = 0;
          for (let index = 0; index < state.mutations.length; index++) {
            settled = state.mutations[index];
            const next = state.mutations[index + 1];
            if (next === undefined || next - settled > 250) break;
          }
          return {
            settled,
            changed: state.mutations.length > 0,
            frame: Math.max(0, ...state.frames),
          };
        });
        return { ...sample, surface };
      };
      for (const target of targets) await switchTo(target);
      const startNodes = await nodes();
      await page.evaluate(() => {
        (window as unknown as { __fetches: string[] }).__fetches.length = 0;
      });
      const samples: Awaited<ReturnType<typeof switchTo>>[] = [];
      for (let round = 0; round < 5; round++)
        for (const target of targets) samples.push(await switchTo(target));
      const settled = samples.map((sample) => sample.settled).sort((a, b) => a - b);
      const frames = samples.map((sample) => sample.frame).sort((a, b) => a - b);
      const result = {
        switches: samples.length,
        settledMedianMs: settled[Math.floor(settled.length / 2)],
        settledP95Ms: settled[Math.floor(settled.length * 0.95)],
        frameP95Ms: frames[Math.floor(frames.length * 0.95)],
        nodeGrowth: (await nodes()) - startNodes,
        rowRequests: await page.evaluate(
          () => (window as unknown as { __fetches: string[] }).__fetches.length,
        ),
        idleAnimations: await page.evaluate(
          () =>
            document
              .getAnimations()
              .filter((animation) =>
                (animation.effect as KeyframeEffect | null)?.target?.closest(
                  '[data-slot="change-surface"], [data-motion-highlight]',
                ),
              ).length,
        ),
      };
      console.log(`perf page-switch ${JSON.stringify(result)}`);
      await reportScenario(`page-switch-${process.env.L8DB_PERF_ENGINE ?? "chromium"}`, result);
      expect(samples.every((sample) => sample.changed)).toBe(true);
      expect(
        samples.every((sample) =>
          sample.surface.every((animation) => !animation.spatial && animation.duration <= 160),
        ),
      ).toBe(true);
      expectFrame(result.settledMedianMs).toBeLessThan(120);
      expectFrame(result.settledP95Ms).toBeLessThan(250);
      expectFrame(result.frameP95Ms).toBeLessThan(70);
      expect(Math.abs(result.nodeGrowth)).toBeLessThan(100);
      expect(result.rowRequests).toBe(0);
      expect(result.idleAnimations).toBe(0);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  120000,
);

test.skipIf(!process.env.L8DB_PERF_APP)(
  "Dashboard zeigt die sichtbaren Charts nach dem Wechsel ohne Staffelpause",
  async () => {
    const app = await open("/", '[data-tour="sidebar-search"]', undefined, 8, {
      setup: async (page) => {
        await page.addInitScript(() => {
          const state = { armed: false, t0: 0, ready: 0, frame: 0, queries: 0 };
          Object.assign(window, { __dashboard: state });
          const internals = (
            window as unknown as {
              __TAURI_INTERNALS__: {
                invoke: (command: string, args?: unknown) => Promise<unknown>;
              };
            }
          ).__TAURI_INTERNALS__;
          const invoke = internals.invoke;
          internals.invoke = (command, args) => {
            if (command === "execute_query") state.queries++;
            return invoke(command, args);
          };
          window.addEventListener(
            "pointerdown",
            () => {
              if (!state.armed) return;
              state.armed = false;
              state.t0 = performance.now();
              state.ready = 0;
              state.frame = 0;
              let last = state.t0;
              const tick = () => {
                const now = performance.now();
                state.frame = Math.max(state.frame, now - last);
                last = now;
                const visible = [...document.querySelectorAll<HTMLElement>(".l8-item")].filter(
                  (item) => {
                    const box = item.getBoundingClientRect();
                    return box.bottom > 0 && box.top < window.innerHeight;
                  },
                );
                if (
                  !state.ready &&
                  visible.length > 0 &&
                  visible.every(
                    (item) =>
                      item.querySelector(".dashboard-widget-content") &&
                      !item.querySelector('[data-slot="skeleton"]'),
                  )
                )
                  state.ready = now - state.t0;
                if (now - state.t0 < 1200) requestAnimationFrame(tick);
              };
              requestAnimationFrame(tick);
            },
            true,
          );
        });
      },
    });
    try {
      const page = app.page;
      const nav = (label: string) =>
        page.locator(`nav[aria-label="Bereiche"] a[aria-label="${label}"]`);
      const visit = async () => {
        await nav("Dashboard").hover();
        await page.evaluate(() => {
          (window as unknown as { __dashboard: { armed: boolean } }).__dashboard.armed = true;
        });
        await nav("Dashboard").click();
        await page.waitForTimeout(1400);
        const sample = await page.evaluate(() => {
          const { ready, frame, queries } = (
            window as unknown as { __dashboard: { ready: number; frame: number; queries: number } }
          ).__dashboard;
          return { ready, frame, queries };
        });
        await nav("Übersicht").click();
        await page.waitForTimeout(600);
        return sample;
      };
      const first = await visit();
      const samples: Awaited<ReturnType<typeof visit>>[] = [];
      for (let round = 0; round < 5; round++) samples.push(await visit());
      const ready = samples.map((sample) => sample.ready).sort((a, b) => a - b);
      const result = {
        visits: samples.length,
        visibleReadyMedianMs: ready[2],
        visibleReadyMaxMs: ready[4],
        longestFrameMs: Math.max(...samples.map((sample) => sample.frame)),
        repeatQueries: samples[4].queries - first.queries,
      };
      console.log(`perf dashboard-switch ${JSON.stringify(result)}`);
      await reportScenario(
        `dashboard-switch-${process.env.L8DB_PERF_ENGINE ?? "chromium"}`,
        result,
      );
      expect(ready[0]).toBeGreaterThan(0);
      expectFrame(result.visibleReadyMedianMs).toBeLessThan(250);
      expectFrame(result.visibleReadyMaxMs).toBeLessThan(400);
      expectFrame(result.longestFrameMs).toBeLessThan(80);
      expect(result.repeatQueries).toBe(0);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60000,
);

test.skipIf(!process.env.L8DB_PERF_APP)(
  "SQL-Editor lädt Monaco erst beim Zeigen auf den Eintrag und öffnet dann ohne Nachladen",
  async () => {
    const app = await open("/", '[data-tour="sidebar-search"]');
    try {
      const page = app.page;
      const scripts = () =>
        page.evaluate(
          () =>
            performance
              .getEntriesByType("resource")
              .filter((entry) => entry.name.endsWith(".js") && !entry.name.includes("worker"))
              .length,
        );
      const link = page.locator('nav[aria-label="Bereiche"] a[aria-label="SQL-Arbeitsplatz"]');
      const idleScripts = await scripts();
      expect(await page.locator(".monaco-editor").count()).toBe(0);
      await link.hover();
      await page.waitForTimeout(400);
      const before = await scripts();
      const started = Date.now();
      await link.click();
      await page.locator(".monaco-editor .view-line").first().waitFor();
      const result = {
        firstEditorMs: Date.now() - started,
        loadedScripts: (await scripts()) - before,
        preloadedOnHover: before - idleScripts,
      };
      console.log(`perf sql-editor-first-visit ${JSON.stringify(result)}`);
      await reportScenario(
        `sql-editor-first-visit-${process.env.L8DB_PERF_ENGINE ?? "chromium"}`,
        result,
      );
      expect(result.loadedScripts).toBeLessThanOrEqual(5);
      expect(result.preloadedOnHover).toBeGreaterThan(10);
      expectFrame(result.firstEditorMs).toBeLessThan(450);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60000,
);

test.skipIf(!process.env.L8DB_PERF_APP || process.env.L8DB_PERF_ENGINE === "webkit")(
  "SQL-Editor und Notebook geben geschlossene Editoren wieder frei",
  async () => {
    const app = await open("/", '[data-tour="sidebar-search"]');
    try {
      const page = app.page;
      const session = await page.context().newCDPSession(page);
      await session.send("Performance.enable");
      const read = async () => {
        await page.waitForTimeout(600);
        await session.send("HeapProfiler.collectGarbage");
        await session.send("HeapProfiler.collectGarbage");
        const { metrics } = await session.send("Performance.getMetrics");
        const get = (name: string) => metrics.find((metric) => metric.name === name)?.value ?? 0;
        return { nodes: get("Nodes"), listeners: get("JSEventListeners") };
      };
      const nav = (label: string) =>
        page.locator(`nav[aria-label="Bereiche"] a[aria-label="${label}"]`);
      const visit = async (label: string, times: number) => {
        for (let index = 0; index < times; index++) {
          await nav(label).click();
          await page.locator('.monaco-editor[role="code"]').first().waitFor();
          await nav("Übersicht").click();
          await page.locator('.monaco-editor[role="code"]').first().waitFor({ state: "detached" });
        }
      };
      const VISITS = 8;
      const result: Record<string, { nodesPerVisit: number; listenersPerVisit: number }> = {};
      for (const label of ["SQL-Arbeitsplatz", "SQL-Notebooks"]) {
        await visit(label, 3);
        const before = await read();
        await visit(label, VISITS);
        const after = await read();
        result[label] = {
          nodesPerVisit: (after.nodes - before.nodes) / VISITS,
          listenersPerVisit: (after.listeners - before.listeners) / VISITS,
        };
      }
      console.log(`perf editor-retention ${JSON.stringify({ visits: VISITS, ...result })}`);
      await reportScenario("editor-retention-chromium", { visits: VISITS, ...result });
      for (const sample of Object.values(result)) {
        expect(sample.nodesPerVisit).toBeLessThan(20);
        expect(sample.listenersPerVisit).toBeLessThan(10);
      }
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  120000,
);

test.skipIf(!process.env.L8DB_PERF_APP || process.env.L8DB_PERF_ENGINE === "webkit")(
  "Geschlossener SQL-Tab gibt ein großes Ergebnis ohne weiteren Tastendruck frei",
  async () => {
    const app = await open("/", '[data-tour="sidebar-search"]', undefined, 8, {
      setup: (page) =>
        page.addInitScript(() => {
          const internals = (
            window as unknown as {
              __TAURI_INTERNALS__: {
                invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
              };
            }
          ).__TAURI_INTERNALS__;
          const invoke = internals.invoke;
          internals.invoke = async (command, args) => {
            if (command !== "execute_query" || !String(args?.sql ?? "").includes("perf big"))
              return invoke(command, args);
            const columns = Array.from({ length: 12 }, (_, i) => (i === 0 ? "id" : `c${i}`));
            return {
              columns,
              rows: Array.from({ length: 100_000 }, (_, row) =>
                Object.fromEntries(
                  columns.map((column) => [column, column === "id" ? row : `v${row}-${column}`]),
                ),
              ),
              rows_affected: 100_000,
              execution_time_ms: 9,
            };
          };
        }),
    });
    try {
      const page = app.page;
      const session = await page.context().newCDPSession(page);
      await session.send("Performance.enable");
      const read = async () => {
        await page.waitForTimeout(1000);
        await session.send("HeapProfiler.collectGarbage");
        await session.send("HeapProfiler.collectGarbage");
        const { usedSize } = await session.send("Runtime.getHeapUsage");
        const { metrics } = await session.send("Performance.getMetrics");
        return {
          heapMb: usedSize / 1024 / 1024,
          nodes: metrics.find((metric) => metric.name === "Nodes")?.value ?? 0,
        };
      };
      const runAndClose = async (sql: string) => {
        await page.locator('nav[aria-label="Bereiche"] a[aria-label="SQL-Arbeitsplatz"]').click();
        await page.locator(".monaco-editor .view-lines").first().click();
        await page.keyboard.press("ControlOrMeta+A");
        await page.keyboard.type(sql);
        await page
          .getByRole("button", { name: "Statement ausführen", exact: true })
          .first()
          .click();
        await page.locator('tbody tr[data-index="0"]').first().waitFor();
        const opened = await read();
        await page.locator('[aria-label="Geöffnete Objekte"] [role="tab"]').first().click({
          button: "right",
        });
        await page.getByRole("menuitem", { name: "Alle schließen" }).click();
        await page.locator('nav[aria-label="Bereiche"] a[aria-label="Übersicht"]').click();
        await page.locator('.monaco-editor[role="code"]').first().waitFor({ state: "detached" });
        return { opened, closed: await read() };
      };
      const small = await runAndClose("select 'perf'");
      const large = await runAndClose("select 'perf big'");
      const result = {
        cells: 100_000 * 12,
        resultMb: large.opened.heapMb - small.opened.heapMb,
        smallClosedMb: small.closed.heapMb,
        largeClosedMb: large.closed.heapMb,
        retainedMb: large.closed.heapMb - small.closed.heapMb,
        retainedNodes: large.closed.nodes - small.closed.nodes,
      };
      console.log(`perf closed-result-retention ${JSON.stringify(result)}`);
      await reportScenario("closed-result-retention-chromium", result);
      expect(result.resultMb).toBeGreaterThan(20);
      expect(result.retainedMb).toBeLessThan(5);
      expect(result.retainedNodes).toBeLessThan(200);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  120000,
);

test.skipIf(!process.env.L8DB_PERF_APP || process.env.L8DB_PERF_ENGINE === "webkit")(
  "Illustrationen schweben ohne Stilberechnung pro Bild",
  async () => {
    const app = await open("/sessions", "img.illustration");
    try {
      const session = await app.page.context().newCDPSession(app.page);
      await session.send("Performance.enable");
      const read = async () => {
        const { metrics } = await session.send("Performance.getMetrics");
        const value = (name: string) => metrics.find((metric) => metric.name === name)?.value ?? 0;
        return { styles: value("RecalcStyleCount"), taskMs: value("TaskDuration") * 1000 };
      };
      const before = await read();
      await app.page.waitForTimeout(3000);
      const after = await read();
      const drifting = await app.page.evaluate(() =>
        document
          .getAnimations()
          .some(
            (animation) =>
              animation.playState === "running" &&
              (animation as CSSAnimation).animationName === "illustration-drift",
          ),
      );
      const result = {
        windowMs: 3000,
        styles: after.styles - before.styles,
        taskMs: after.taskMs - before.taskMs,
      };
      console.log(`perf illustration-drift ${JSON.stringify(result)}`);
      await reportScenario("illustration-drift-chromium", result);
      expect(drifting).toBe(true);
      expect(result.styles).toBeLessThan(90);
      expect(result.taskMs).toBeLessThan(200);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60000,
);

test.skipIf(!process.env.L8DB_PERF_APP)(
  "Verbindungsseite mit 400 Verbindungen baut nur sichtbare Karten auf und lädt beim Scrollen nach",
  async () => {
    const CONNECTIONS = 400;
    const app = await open("/connections", 'article:has-text("Verbindung 0")', undefined, 8, {
      setup: (page) =>
        page.addInitScript((count) => {
          const saved = JSON.parse(localStorage.getItem("l8db.connections") ?? "{}");
          const base = saved.state.connections[0];
          saved.state.connections = [
            base,
            ...Array.from({ length: count }, (_, index) => ({
              ...base,
              id: `conn-${index}`,
              name: `Verbindung ${index}`,
              connectionString: `postgresql://demo@db${index % 20}.example.com:5432/app_${index}`,
            })),
          ];
          localStorage.setItem("l8db.connections", JSON.stringify(saved));
        }, CONNECTIONS),
    });
    try {
      const page = app.page;
      const nodes = () => page.evaluate(() => document.querySelectorAll("*").length);
      const initialNodes = await nodes();
      const last = page.getByText(`Verbindung ${CONNECTIONS - 1}`, { exact: true });
      const lastMountedInitially = await last.count();
      const sample = await measure("connections-scroll", page, async () => {
        await page.mouse.move(1000, 600);
        for (let step = 0; step < 60; step++) {
          await page.mouse.wheel(0, 1200);
          await page.waitForTimeout(16);
        }
      });
      await last.waitFor();
      const result = { connections: CONNECTIONS, initialNodes, scrolledNodes: await nodes() };
      console.log(`perf connections-dom ${JSON.stringify(result)}`);
      await reportScenario(`connections-dom-${process.env.L8DB_PERF_ENGINE ?? "chromium"}`, result);
      expect(lastMountedInitially).toBe(0);
      expect(result.initialNodes).toBeLessThan(5000);
      expectFrame(sample.p95).toBeLessThan(MAX_P95_DASHBOARD_MS);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60000,
);

test.skipIf(!process.env.L8DB_PERF_APP || process.env.L8DB_PERF_ENGINE === "webkit")(
  "SQL-Editor braucht nach einer Eingabe wenig und im Leerlauf keine CPU für den Textcursor",
  async () => {
    const app = await open("/query", ".monaco-editor .view-line");
    try {
      const page = app.page;
      await page.locator(".monaco-editor .view-lines").first().click();
      await page.keyboard.type("select 1");
      const session = await page.context().browser()?.newBrowserCDPSession();
      if (!session) throw new Error("Kein Browser");
      const cpuSeconds = async () => {
        const { processInfo } = await session.send("SystemInfo.getProcessInfo");
        return processInfo.reduce((sum, process) => sum + process.cpuTime, 0);
      };
      const cpuPercent = async (windowMs: number) => {
        const before = await cpuSeconds();
        await page.waitForTimeout(windowMs);
        return ((await cpuSeconds()) - before) / (windowMs / 100_000);
      };
      await page.waitForTimeout(500);
      const active = await cpuPercent(6000);
      await page.evaluate(() => document.documentElement.setAttribute("data-user-idle", ""));
      await page.waitForTimeout(1000);
      const caret = await page.evaluate(() =>
        document.activeElement
          ? getComputedStyle(document.activeElement).getPropertyValue("caret-animation")
          : "",
      );
      const idle = await cpuPercent(10_000);
      const result = { caret, active, idle, limits: { active: 4, idle: 1 } };
      console.log(`perf idle-sql-editor ${JSON.stringify(result)}`);
      await reportScenario("idle-sql-editor-chromium", result);
      expect(caret).toBe("manual");
      expect(active).toBeLessThan(result.limits.active);
      expect(idle).toBeLessThan(result.limits.idle);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60000,
);
