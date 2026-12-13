import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { type Browser, type CDPSession, chromium, type Page, webkit } from "playwright";
import type { ViteDevServer } from "vite";

const ENABLED = Boolean(process.env.L8DB_MOTION_PERF || process.env.L8DB_PERF_BROWSER);
const WEBKIT = process.env.L8DB_PERF_ENGINE === "webkit";
const FRAME_P95_MS = Number(process.env.L8DB_PERF_FRAME_P95 ?? (WEBKIT ? 20 : 17.5));
const FRAME_WORST_MS = Number(process.env.L8DB_PERF_FRAME_WORST ?? 50);
const COMMIT_WORST_MS = Number(process.env.L8DB_PERF_COMMIT_WORST ?? 160);
const BULK_P95_MS = Number(process.env.L8DB_PERF_BULK_P95 ?? 34);

setDefaultTimeout(90000);

type Probe = { __frames: number[]; __last: number; __raf: number; __maxNodes: number };
type Sample = {
  median: number;
  p95: number;
  worst: number;
  frames: number;
  maxNodes: number;
  layouts: number;
  styles: number;
  script: number;
};

let browser: Browser;
let page: Page;
let cdp: CDPSession | null = null;
let server: ViteDevServer;
const errors: string[] = [];
let nodeEnv: string | undefined;

async function metrics(): Promise<Record<string, number>> {
  if (!cdp) return {};
  const { metrics } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(metrics.map((entry) => [entry.name, entry.value]));
}

async function sample(name: string, action: () => Promise<void>): Promise<Sample> {
  await page.evaluate(() => {
    const probe = window as unknown as Probe;
    cancelAnimationFrame(probe.__raf);
    probe.__frames = [];
    probe.__last = performance.now();
    probe.__maxNodes = 0;
    const tick = (now: number) => {
      probe.__frames.push(now - probe.__last);
      probe.__last = now;
      probe.__maxNodes = Math.max(probe.__maxNodes, document.getElementsByTagName("*").length);
      probe.__raf = requestAnimationFrame(tick);
    };
    probe.__raf = requestAnimationFrame(tick);
  });
  const before = await metrics();
  await action();
  const after = await metrics();
  const result = await page.evaluate(() => {
    const probe = window as unknown as Probe;
    cancelAnimationFrame(probe.__raf);
    const frames = probe.__frames.slice(1);
    const sorted = [...frames].sort((a, b) => a - b);
    return {
      median: sorted[Math.floor(sorted.length / 2)] ?? 0,
      p95: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
      worst: Math.max(0, ...frames),
      frames: frames.length,
      maxNodes: probe.__maxNodes,
    };
  });
  const delta = (key: string) => (after[key] ?? 0) - (before[key] ?? 0);
  const full = {
    ...result,
    layouts: delta("LayoutCount"),
    styles: delta("RecalcStyleCount"),
    script: delta("ScriptDuration") * 1000,
  };
  console.log(
    `motion-perf ${name}: median ${full.median.toFixed(1)} ms, p95 ${full.p95.toFixed(1)} ms, worst ${full.worst.toFixed(0)} ms, frames ${full.frames}, layouts ${full.layouts}, styles ${full.styles}, script ${full.script.toFixed(0)} ms, nodes ${full.maxNodes}`,
  );
  return full;
}

function expectSmooth(result: Sample) {
  expect(result.p95).toBeLessThanOrEqual(FRAME_P95_MS);
  expect(result.worst).toBeLessThanOrEqual(FRAME_WORST_MS);
}

async function animated(selector: string, action: () => Promise<void>) {
  await page.evaluate((target) => {
    const probe = window as unknown as { __seen: Set<string>; __watch: number };
    cancelAnimationFrame(probe.__watch);
    probe.__seen = new Set();
    const tick = () => {
      for (const animation of document.getAnimations()) {
        if (animation instanceof CSSTransition) continue;
        const effect = animation.effect as KeyframeEffect | null;
        if (!(effect?.target instanceof Element) || !effect.target.matches(target)) continue;
        for (const frame of effect.getKeyframes())
          for (const key of Object.keys(frame))
            if (!["offset", "easing", "composite", "computedOffset"].includes(key))
              probe.__seen.add(key);
      }
      probe.__watch = requestAnimationFrame(tick);
    };
    probe.__watch = requestAnimationFrame(tick);
  }, selector);
  await action();
  return page.evaluate(() => {
    const probe = window as unknown as { __seen: Set<string>; __watch: number };
    cancelAnimationFrame(probe.__watch);
    return [...probe.__seen].sort();
  });
}

async function minScale(selector: string, action: () => Promise<void>) {
  await page.evaluate((target) => {
    const probe = window as unknown as { __scale: number; __scaleRaf: number };
    cancelAnimationFrame(probe.__scaleRaf);
    probe.__scale = 1;
    const tick = () => {
      const node = document.querySelector(target);
      if (node) {
        const matrix = new DOMMatrixReadOnly(getComputedStyle(node).transform);
        probe.__scale = Math.min(probe.__scale, matrix.a);
      }
      probe.__scaleRaf = requestAnimationFrame(tick);
    };
    probe.__scaleRaf = requestAnimationFrame(tick);
  }, selector);
  await action();
  return page.evaluate(() => {
    const probe = window as unknown as { __scale: number; __scaleRaf: number };
    cancelAnimationFrame(probe.__scaleRaf);
    return probe.__scale;
  });
}

function running() {
  return page.evaluate(
    () => document.getAnimations().filter((animation) => animation.playState === "running").length,
  );
}

function nodes() {
  return page.evaluate(() => document.getElementsByTagName("*").length);
}

async function tab(name: string) {
  await page.getByRole("tab", { name, exact: true }).click();
}

beforeAll(async () => {
  if (!ENABLED) return;
  nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  const { createServer } = await import("vite");
  server = await createServer({
    mode: "production",
    cacheDir: "node_modules/.vite-motion-perf",
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0, strictPort: false, watch: null, hmr: false },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Vite-Server ohne Port");
  browser = await (WEBKIT ? webkit : chromium).launch({ headless: true });
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(30000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${address.port}/tests/fixtures/motion-states.html`);
  await page.getByTestId("select-all").waitFor({ timeout: 180000 });
  if (!WEBKIT) {
    cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
  }
  await page.waitForTimeout(1500);
}, 300000);

afterAll(async () => {
  await browser?.close();
  await server?.close();
  if (!ENABLED) return;
  if (nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = nodeEnv;
});

beforeEach(async () => {
  if (!ENABLED) return;
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.getByTestId("reset").dispatchEvent("click");
  await page.mouse.move(5, 5);
  await page.waitForTimeout(500);
});

describe.skipIf(!ENABLED)("Motion-Zustände", () => {
  test("Leerlauf: keine laufende Animation, keine Layouts", async () => {
    const result = await sample("Leerlauf", () => page.waitForTimeout(1500));
    expect(await running()).toBe(0);
    if (cdp) expect(result.layouts).toBeLessThanOrEqual(1);
    expectSmooth(result);
  });

  test("500 Checkboxen auf einmal bleiben ohne Einzelanimation", async () => {
    const baseline = await nodes();
    const enter = await sample("Alle an", async () => {
      await page.getByTestId("select-all").click();
      await page.waitForTimeout(660);
    });
    expect(enter.median).toBeLessThanOrEqual(FRAME_P95_MS);
    expect(enter.p95).toBeLessThanOrEqual(BULK_P95_MS);
    expect(enter.worst).toBeLessThanOrEqual(COMMIT_WORST_MS);
    expect(await page.getByTestId("selection").textContent()).toBe("500 ausgewählt");

    const exit = await sample("Alle aus", async () => {
      await page.getByTestId("select-all").click();
      await page.waitForTimeout(50);
      expect(await page.locator('[data-slot="checkbox-indicator"]').count()).toBe(0);
      await page.waitForTimeout(600);
    });
    expect(exit.median).toBeLessThanOrEqual(FRAME_P95_MS);
    expect(exit.p95).toBeLessThanOrEqual(BULK_P95_MS);
    expect(exit.worst).toBeLessThanOrEqual(COMMIT_WORST_MS);
    expect(await page.getByTestId("selection").count()).toBe(0);
    expect(await nodes()).toBe(baseline);
    expect(await running()).toBe(0);

    const seen = await animated('[data-slot="checkbox-indicator"]', async () => {
      await page.getByTestId("select-all").click();
      await page.waitForTimeout(400);
      await page.getByTestId("select-all").click();
      await page.waitForTimeout(400);
    });
    expect(seen).toEqual([]);
  });

  test("einzelne Checkbox und Auswahl-Leiste mit Enter und Exit", async () => {
    const baseline = await nodes();
    const box = page.locator('[data-slot="checkbox"]').first();
    const indicator = box.locator('[data-slot="checkbox-indicator"]');
    const press = () => box.evaluate((node) => (node as HTMLElement).click());
    const toggle = async () => {
      await press();
      await page.waitForTimeout(440);
    };
    const check = await sample("Checkbox an", toggle);
    expectSmooth(check);
    expect(await indicator.count()).toBe(1);
    expect(
      await page.getByTestId("selection").evaluate((node) => getComputedStyle(node).transform),
    ).toBe("none");
    expect(await running()).toBe(0);
    const uncheck = await sample("Checkbox aus", async () => {
      await press();
      await page.waitForTimeout(30);
      expect(await indicator.count()).toBe(1);
      expect(await page.getByTestId("selection").count()).toBe(1);
      await page.waitForTimeout(410);
    });
    expectSmooth(uncheck);
    expect(await indicator.count()).toBe(0);
    expect(await page.getByTestId("selection").count()).toBe(0);
    expect(await nodes()).toBe(baseline);
    expect(await running()).toBe(0);

    const mark = '[data-slot="checkbox-indicator"] :is(path, polyline)';
    expect(await animated('[data-testid="selection"]', toggle)).toEqual(["opacity", "transform"]);
    expect(await animated('[data-testid="selection"]', toggle)).toEqual(["opacity", "transform"]);
    expect(await animated(mark, toggle)).toEqual(["opacity", "strokeDashoffset", "transform"]);
    expect(await animated(mark, toggle)).toEqual(["transform"]);
    expect(await animated('[data-slot="checkbox-indicator"]', toggle)).toEqual([]);
    expect(
      await animated(mark, async () => {
        await box.hover();
        await page.waitForTimeout(300);
        await page.mouse.move(5, 5);
        await page.waitForTimeout(100);
      }),
    ).toEqual([]);
    expect(await animated('[data-slot="checkbox-indicator"]', toggle)).toEqual(["color"]);
    expect(await indicator.count()).toBe(0);

    await toggle();
    expect(await minScale('[data-testid="dot"]', toggle)).toBeGreaterThanOrEqual(0.9);
    expect(await page.getByTestId("dot").count()).toBe(0);
  });

  test("24 Fehlermeldungen rein und raus ohne Layout pro Frame", async () => {
    await tab("Formular");
    await page.waitForTimeout(500);
    const baseline = await nodes();
    const toggle = async () => {
      await page.getByTestId("toggle-errors").click();
      await page.waitForTimeout(540);
    };
    const enter = await sample("Fehler rein", toggle);
    expectSmooth(enter);
    expect(await page.getByRole("alert").count()).toBe(24);
    if (cdp) expect(enter.layouts).toBeLessThanOrEqual(6);

    const exit = await sample("Fehler raus", async () => {
      await page.getByTestId("toggle-errors").click();
      await page.waitForTimeout(40);
      expect(await page.getByRole("alert").count()).toBe(24);
      await page.waitForTimeout(500);
    });
    expectSmooth(exit);
    if (cdp) expect(exit.layouts).toBeLessThanOrEqual(6);
    expect(await page.getByRole("alert").count()).toBe(0);
    expect(await nodes()).toBe(baseline);
    expect(await running()).toBe(0);

    expect(await animated('[role="alert"]', toggle)).toEqual(["opacity", "transform"]);
    expect(await animated('[role="alert"]', toggle)).toEqual(["opacity", "transform"]);
  });

  test("20 schnelle Wechsel enden im richtigen Zustand ohne Reste", async () => {
    await tab("Formular");
    await page.waitForTimeout(500);
    const baseline = await nodes();
    const result = await sample("Fehler-Stakkato", async () => {
      for (let index = 0; index < 21; index += 1) {
        await page.getByTestId("toggle-errors").click();
        await page.waitForTimeout(30);
      }
      await page.waitForTimeout(600);
    });
    expectSmooth(result);
    expect(await page.getByRole("alert").count()).toBe(24);
    expect(result.maxNodes).toBeLessThanOrEqual(baseline + 24);
    await page.getByTestId("toggle-errors").click();
    await page.waitForTimeout(500);
    expect(await nodes()).toBe(baseline);
    expect(await running()).toBe(0);
  });

  test("Collapsible öffnet und schließt animiert und räumt auf", async () => {
    const baseline = await nodes();
    const open = await sample("Collapsible auf", async () => {
      await page.getByTestId("collapsible-trigger").click();
      await page.waitForTimeout(500);
    });
    expectSmooth(open);
    const content = page.locator('[data-slot="collapsible-content"]');
    expect(await content.evaluate((node) => getComputedStyle(node).overflow)).toBe("visible");
    expect(await content.locator("input").count()).toBe(60);
    const close = await sample("Collapsible zu", async () => {
      await page.getByTestId("collapsible-trigger").click();
      await page.waitForTimeout(40);
      expect(await content.count()).toBe(1);
      await page.waitForTimeout(500);
    });
    expectSmooth(close);
    expect(await content.count()).toBe(0);
    expect(await nodes()).toBe(baseline);
    expect(await running()).toBe(0);
  });

  test("40 bedingte Elemente einer Ansicht rein und raus, Neuzeichnen ohne Animation", async () => {
    await tab("Ansicht");
    await page.waitForTimeout(500);
    const baseline = await nodes();
    const toggle = async () => {
      await page.getByTestId("toggle-view").click();
      await page.waitForTimeout(540);
    };
    const enter = await sample("Ansicht rein", toggle);
    expectSmooth(enter);
    expect(await page.locator("[data-kind]").count()).toBe(40);
    expect(await running()).toBe(0);

    const redraw = await sample("Ansicht neu zeichnen", async () => {
      for (let index = 0; index < 30; index++) {
        await page.getByTestId("tick").click();
        expect(await running()).toBe(0);
      }
    });
    expectSmooth(redraw);
    if (cdp) expect(redraw.layouts).toBeLessThanOrEqual(64);

    const exit = await sample("Ansicht raus", async () => {
      await page.getByTestId("toggle-view").click();
      await page.waitForTimeout(40);
      const leaving = await page.evaluate(() => ({
        appear: document.querySelectorAll('[data-kind="appear"]').length,
        rise: document.querySelectorAll('[data-kind="rise"]').length,
        blocked: [...document.querySelectorAll('[data-kind="rise"], [data-kind="pop"]')].every(
          (node) => getComputedStyle(node).pointerEvents === "none",
        ),
      }));
      expect(leaving).toEqual({ appear: 0, rise: 16, blocked: true });
      await page.waitForTimeout(500);
    });
    expectSmooth(exit);
    expect(await page.locator("[data-kind]").count()).toBe(0);
    expect(await nodes()).toBe(baseline);
    expect(await running()).toBe(0);

    expect(await animated('[data-kind="pop"]', toggle)).toEqual(["opacity", "transform"]);
    expect(await animated('[data-kind="fade"]', toggle)).toEqual(["opacity"]);

    await page.getByTestId("toggle-view").click();
    await page.waitForTimeout(540);
    await page.getByTestId("toggle-view").click();
    await page.waitForTimeout(40);
    await page.getByTestId("toggle-view").click();
    await page.waitForTimeout(540);
    const settled = await page.evaluate(() => ({
      count: document.querySelectorAll("[data-kind]").length,
      clickable: [...document.querySelectorAll("[data-kind]")].every(
        (node) => getComputedStyle(node).pointerEvents === "auto",
      ),
      arriving: document.querySelectorAll('[data-presence="enter"]').length,
    }));
    expect(settled).toEqual({ count: 40, clickable: true, arriving: 0 });
    expect(await running()).toBe(0);
  });

  test("Reduzierte Bewegung: nur Deckkraft, keine Verschiebung", async () => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await tab("Zeilen");
    await page.waitForTimeout(300);
    const seen = await animated('[data-testid="selection"]', async () => {
      await page.getByTestId("select-all").click();
      await page.waitForTimeout(400);
      await page.getByTestId("select-all").click();
      await page.waitForTimeout(400);
    });
    expect(seen).toEqual(["opacity"]);
    expect(await page.getByTestId("selection").count()).toBe(0);
  });

  test("keine Seitenfehler", () => {
    expect(errors).toEqual([]);
  });
});
