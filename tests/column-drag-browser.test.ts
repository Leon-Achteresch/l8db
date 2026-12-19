import { expect, test } from "bun:test";
import { type BrowserType, chromium, type Locator, type Page, webkit } from "playwright";
import { saveBrowserArtifacts } from "./fixtures/browser-artifacts";

const url = process.env.L8DB_TABLE_BROWSER_URL;

type Frame = { time: number; scroll: number; columns: Record<string, number> };
type Point = { x: number; y: number };
type GridWindow = {
  __fetches: number;
  __times: number[];
  __timing: boolean;
  __sorts: string[];
  __frames: Frame[];
  __recording: boolean;
  __animationFrames: number;
};
type StoredLayout = { order: string[]; hidden: string[]; pinned: string[] };

async function run(
  engine: BrowserType,
  columns: number,
  body: (page: Page) => Promise<void>,
  suite: string,
) {
  const browser = await engine.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 820 } });
    page.setDefaultTimeout(10000);
    const errors: string[] = [];
    page.on("pageerror", (error) => {
      if (error.message !== "ResizeObserver loop completed with undelivered notifications.")
        errors.push(error.message);
    });
    await page.addInitScript((count) => {
      const state = window as unknown as GridWindow;
      state.__sorts = [];
      state.__fetches = 0;
      state.__animationFrames = 0;
      const requestFrame = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback) => {
        state.__animationFrames++;
        return requestFrame(callback);
      };
      Object.assign(window, {
        __TAURI_INTERNALS__: {
          invoke: async (command: string, args?: { orderBy?: string }) => {
            if (command === "count_table_rows") return 500;
            if (command === "count_table_rows_capped")
              return { count: 500, exact: true, estimate: null };
            if (command === "fetch_table_rows") {
              state.__fetches++;
              if (args?.orderBy) state.__sorts.push(args.orderBy);
              const names = [
                "id",
                "name",
                ...Array.from({ length: count }, (_, index) => `column_${index}`),
              ];
              return {
                columns: names,
                rows: Array.from({ length: 100 }, (_, index) =>
                  Object.fromEntries(
                    names.map((name) => [name, name === "id" ? index : `Row ${index}`]),
                  ),
                ),
              };
            }
            return [];
          },
        },
      });
    }, columns);
    await page.goto(`${url}/tests/fixtures/table-state.html`);
    await page.locator("tbody tr[data-index]").first().waitFor();
    await body(page);
    expect(errors).toEqual([]);
  } catch (error) {
    await saveBrowserArtifacts(browser, suite);
    throw error;
  } finally {
    await browser.close();
  }
}

const header = (page: Page, column: string) => page.locator(`th[data-column-id="${column}"]`);

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error("Element ist nicht sichtbar");
  return bounds;
}

async function press(page: Page, target: Locator, at = 0.5): Promise<Point> {
  const bounds = await box(target);
  const point = { x: bounds.x + bounds.width * at, y: bounds.y + bounds.height / 2 };
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  return point;
}

async function glide(page: Page, from: Point, distance: number, steps = 12) {
  for (let step = 1; step <= steps; step++) {
    await page.mouse.move(from.x + (distance * step) / steps, from.y);
    await page.waitForTimeout(16);
  }
}

const shown = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("th[data-column-id]")]
      .map((cell) => [cell.dataset.columnId ?? "", cell.getBoundingClientRect().left] as const)
      .sort((a, b) => a[1] - b[1])
      .map(([id]) => id),
  );

const stored = (page: Page) =>
  page.evaluate(() => {
    const raw = localStorage.getItem("l8db.table-column-prefs");
    const prefs = raw ? Object.values(JSON.parse(raw).state.prefs) : [];
    return (prefs[0] ?? null) as StoredLayout | null;
  });

const scrollLeft = (page: Page) =>
  page.evaluate(() => document.querySelector<HTMLElement>("[data-grid-scroll]")?.scrollLeft ?? 0);

const leftovers = (page: Page) =>
  page.evaluate(
    () =>
      [
        ...document.querySelectorAll<HTMLElement>(
          "th, td, [data-column-backdrop], [data-column-slot]",
        ),
      ].filter(
        (element) =>
          element.hasAttribute("data-column-drop") ||
          element.hasAttribute("data-column-lift") ||
          element.style.length > (element.matches("th, td") ? 99 : 0) ||
          element.style.translate !== "" ||
          element.style.transition !== "" ||
          element.style.getPropertyValue("--column-drop-x") !== "" ||
          (!element.matches("th, td") && !element.hidden),
      ).length,
  );

async function record(page: Page) {
  await page.evaluate(() => {
    const state = window as unknown as GridWindow;
    state.__frames = [];
    state.__recording = true;
    const sample = (time: number) => {
      if (!state.__recording) return;
      state.__frames.push({
        time,
        scroll: document.querySelector<HTMLElement>("[data-grid-scroll]")?.scrollLeft ?? 0,
        columns: Object.fromEntries(
          [...document.querySelectorAll<HTMLElement>("th[data-column-id]")].map((cell) => [
            cell.dataset.columnId ?? "",
            cell.getBoundingClientRect().left,
          ]),
        ),
      });
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

const recorded = (page: Page) =>
  page.evaluate(() => {
    const state = window as unknown as GridWindow;
    state.__recording = false;
    return state.__frames;
  });

async function time(page: Page) {
  await page.evaluate(() => {
    const state = window as unknown as GridWindow;
    state.__times = [];
    state.__timing = true;
    const sample = (now: number) => {
      if (!state.__timing) return;
      state.__times.push(now);
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
}

async function timed(page: Page) {
  const times = await page.evaluate(() => {
    const state = window as unknown as GridWindow;
    state.__timing = false;
    return state.__times;
  });
  const gaps = times
    .slice(1)
    .map((now, index) => now - times[index])
    .sort((a, b) => a - b);
  return {
    frames: gaps.length,
    median: gaps[Math.floor(gaps.length / 2)],
    p95: gaps[Math.floor(gaps.length * 0.95)],
  };
}

const counts = (page: Page) =>
  page.evaluate(() => {
    const state = window as unknown as GridWindow;
    return {
      cells: document.querySelectorAll("[data-grid-scroll] th, [data-grid-scroll] td").length,
      fetches: state.__fetches,
      animationFrames: state.__animationFrames,
    };
  });

function expectSettling(frames: Frame[], column: string, target: number) {
  const path = frames.map((frame) => frame.columns[column]).filter((left) => left !== undefined);
  expect(path.length).toBeGreaterThan(3);
  const side = Math.sign(target - path[0]) || 1;
  for (let index = 1; index < path.length; index++) {
    const step = (path[index] - path[index - 1]) * side;
    const remaining = (target - path[index - 1]) * side;
    expect(step).toBeGreaterThanOrEqual(-1);
    expect(step).toBeLessThanOrEqual(Math.max(0, remaining) * 0.85 + 2);
  }
  expect(Math.abs(path[path.length - 1] - target)).toBeLessThanOrEqual(1);
}

for (const engine of [chromium, webkit]) {
  const skip = !url || (engine === webkit && process.env.L8DB_BROWSER_ENGINES === "chromium");
  const name = engine.name();

  test.skipIf(skip)(
    `${name}: der ganze Spaltenkopf verschiebt die Spalte und die Reihenfolge bleibt gespeichert`,
    () =>
      run(
        engine,
        6,
        async (page) => {
          const start = await press(page, header(page, "name").locator("button").nth(1));
          await glide(page, start, 300);
          await page.waitForTimeout(260);
          expect((await shown(page)).slice(0, 4)).toEqual(["id", "column_0", "column_1", "name"]);
          await page.mouse.up();
          await page.waitForTimeout(320);
          expect((await shown(page)).slice(0, 4)).toEqual(["id", "column_0", "column_1", "name"]);
          expect(await page.evaluate(() => (window as unknown as GridWindow).__sorts)).toEqual([]);
          expect((await stored(page))?.order.slice(0, 4)).toEqual([
            "id",
            "column_0",
            "column_1",
            "name",
          ]);
          expect(await leftovers(page)).toBe(0);
          await page.reload();
          await page.locator("tbody tr[data-index]").first().waitFor();
          expect((await shown(page)).slice(0, 4)).toEqual(["id", "column_0", "column_1", "name"]);
          const back = await press(page, header(page, "name"), 0.9);
          await glide(page, back, -500);
          await page.mouse.up();
          await page.waitForTimeout(320);
          expect((await shown(page)).slice(0, 3)).toEqual(["name", "id", "column_0"]);
        },
        "column-drag",
      ),
    30000,
  );

  test.skipIf(skip)(
    `${name}: Klick sortiert weiter, die Breitenmarke verschiebt nicht, Escape bricht ab`,
    () =>
      run(
        engine,
        6,
        async (page) => {
          await header(page, "name").locator("button").nth(1).click();
          await page.waitForFunction(
            () => (window as unknown as GridWindow).__sorts.join() === "name",
          );
          await page.locator("tbody tr[data-index]").first().waitFor();
          const before = await box(header(page, "name"));
          const handle = await press(page, header(page, "name").locator("[data-column-resize]"));
          await glide(page, handle, 60, 6);
          await page.mouse.up();
          await page.waitForTimeout(120);
          expect((await shown(page)).slice(0, 3)).toEqual(["id", "name", "column_0"]);
          expect((await box(header(page, "name"))).width).toBeGreaterThan(before.width + 40);
          const start = await press(page, header(page, "column_0"), 0.6);
          await glide(page, start, 260);
          await page.waitForTimeout(260);
          expect((await shown(page)).slice(0, 4)).toEqual(["id", "name", "column_1", "column_0"]);
          await page.keyboard.press("Escape");
          await page.waitForTimeout(320);
          await page.mouse.up();
          expect((await shown(page)).slice(0, 4)).toEqual(["id", "name", "column_0", "column_1"]);
          expect(await stored(page)).toBeNull();
          expect(await leftovers(page)).toBe(0);
        },
        "column-drag-click",
      ),
    30000,
  );

  test.skipIf(skip)(
    `${name}: beim Ablegen springt keine Spalte, auch nicht mitten in der Verschiebung`,
    () =>
      run(
        engine,
        6,
        async (page) => {
          const start = await press(page, header(page, "name"), 0.6);
          await glide(page, start, 300);
          await page.waitForTimeout(260);
          await record(page);
          await page.waitForTimeout(60);
          await page.mouse.up();
          await page.waitForTimeout(320);
          const settled = await recorded(page);
          for (const frame of settled) {
            expect(Math.abs(frame.columns.column_0 - 184)).toBeLessThanOrEqual(1);
            expect(Math.abs(frame.columns.column_1 - 376)).toBeLessThanOrEqual(1);
            expect(Math.abs(frame.columns.column_2 - 731)).toBeLessThanOrEqual(1);
          }
          expectSettling(settled, "name", 568);
          const again = await press(page, header(page, "name"), 0.6);
          await record(page);
          await glide(page, again, -330, 4);
          const released = await page.evaluate(() => performance.now());
          await page.mouse.up();
          await page.waitForTimeout(320);
          const landing = (await recorded(page)).filter((frame) => frame.time >= released);
          expectSettling(landing, "column_0", 347);
          expectSettling(landing, "column_1", 539);
          expectSettling(landing, "name", 184);
          expect((await shown(page)).slice(0, 4)).toEqual(["id", "name", "column_0", "column_1"]);
        },
        "column-drag-frames",
      ),
    30000,
  );

  test.skipIf(skip)(
    `${name}: eine gestreckte schmale Tabelle rechnet mit den echten Spaltenbreiten`,
    () =>
      run(
        engine,
        1,
        async (page) => {
          const dragged = await box(header(page, "name"));
          const neighbour = await box(header(page, "column_0"));
          expect(dragged.width).toBeGreaterThan(200);
          const target = neighbour.x + neighbour.width - dragged.width;
          const start = await press(page, header(page, "name"), 0.5);
          await glide(page, start, neighbour.width / 2 + 40);
          await page.waitForTimeout(260);
          expect(Math.abs((await box(header(page, "column_0"))).x - dragged.x)).toBeLessThanOrEqual(
            1,
          );
          const slot = await box(page.locator("[data-column-slot]"));
          expect(Math.abs(slot.x - target)).toBeLessThanOrEqual(1);
          expect(Math.abs(slot.width - dragged.width)).toBeLessThanOrEqual(1);
          await record(page);
          await page.waitForTimeout(60);
          await page.mouse.up();
          await page.waitForTimeout(60);
          const again = await press(page, header(page, "id"), 0.5);
          await glide(page, again, 8, 2);
          await page.waitForTimeout(260);
          await page.mouse.up();
          await page.waitForTimeout(320);
          const frames = await recorded(page);
          for (const frame of frames)
            expect(Math.abs(frame.columns.column_0 - dragged.x)).toBeLessThanOrEqual(1);
          expectSettling(frames, "name", target);
          expect(await shown(page)).toEqual(["id", "column_0", "name"]);
          expect((await stored(page))?.order).toEqual(["id", "column_0", "name"]);
          expect(await leftovers(page)).toBe(0);
        },
        "column-drag-stretched",
      ),
    30000,
  );

  test.skipIf(skip)(
    `${name}: Ziehen in den fixierten Bereich fixiert, Herausziehen löst die Fixierung`,
    () =>
      run(
        engine,
        6,
        async (page) => {
          await header(page, "id").click({ button: "right" });
          await page.getByRole("menuitem", { name: "Spalte links fixieren" }).click();
          await page.waitForTimeout(200);
          expect((await stored(page))?.pinned).toEqual(["id"]);
          const beside = await press(page, header(page, "column_0"), 0.5);
          await glide(page, beside, -160);
          await page.mouse.up();
          await page.waitForTimeout(320);
          expect((await shown(page)).slice(0, 3)).toEqual(["id", "column_0", "name"]);
          expect((await stored(page))?.pinned).toEqual(["id"]);
          const inward = await press(page, header(page, "column_0"), 0.5);
          await glide(page, inward, -120);
          await page.waitForTimeout(260);
          expect((await shown(page)).slice(0, 3)).toEqual(["column_0", "id", "name"]);
          await page.mouse.up();
          await page.waitForTimeout(320);
          expect((await stored(page))?.pinned).toEqual(["column_0", "id"]);
          expect(await header(page, "column_0").evaluate((cell) => cell.style.left)).toBe("48px");
          await page.evaluate(() => {
            const scroller = document.querySelector<HTMLElement>("[data-grid-scroll]");
            if (scroller) scroller.scrollLeft = 120;
          });
          await page.waitForTimeout(120);
          expect((await box(header(page, "column_0"))).x).toBe(48);
          const outward = await press(page, header(page, "column_0"), 0.5);
          await glide(page, outward, 200);
          await page.waitForTimeout(260);
          await page.mouse.up();
          await page.waitForTimeout(320);
          const layout = await stored(page);
          expect(layout?.pinned).toEqual(["id"]);
          expect(layout?.order.slice(0, 4)).toEqual(["id", "name", "column_0", "column_1"]);
          expect(await header(page, "column_0").evaluate((cell) => cell.style.left)).toBe("");
        },
        "column-drag-pin",
      ),
    30000,
  );

  test.skipIf(skip)(
    `${name}: am Rand scrollt die Tabelle mit, die gezogene Spalte bleibt am Zeiger`,
    () =>
      run(
        engine,
        25,
        async (page) => {
          const still = await press(page, header(page, "column_3"), 0.82);
          await glide(page, still, -20, 4);
          await page.waitForTimeout(400);
          expect(await scrollLeft(page)).toBe(0);
          await page.mouse.up();
          await page.waitForTimeout(320);
          const start = await press(page, header(page, "name"), 0.5);
          await glide(page, start, 1090 - start.x, 20);
          await record(page);
          await page.waitForTimeout(1200);
          const held = await recorded(page);
          expect(held[held.length - 1].scroll).toBeGreaterThan(400);
          for (let index = 1; index < held.length; index++) {
            expect(held[index].scroll).toBeGreaterThanOrEqual(held[index - 1].scroll);
            expect(Math.abs(held[index].columns.name - held[0].columns.name)).toBeLessThanOrEqual(
              1,
            );
          }
          await page.mouse.up();
          await page.waitForTimeout(320);
          const moved = (await stored(page))?.order.indexOf("name") ?? 0;
          expect(moved).toBeGreaterThan(5);
          expect(await leftovers(page)).toBe(0);
          const back = await press(page, header(page, "name"), 0.1);
          await glide(page, back, 52 - back.x, 20);
          await page.waitForFunction(
            () => document.querySelector<HTMLElement>("[data-grid-scroll]")?.scrollLeft === 0,
          );
          await page.mouse.up();
          await page.waitForTimeout(320);
          expect((await stored(page))?.order.slice(0, 2)).toEqual(["name", "id"]);
        },
        "column-drag-scroll",
      ),
    40000,
  );

  test.skipIf(skip)(
    `${name}: Ziehen über 62 Spalten bleibt flüssig, lädt nichts nach und ruht danach`,
    () =>
      run(
        engine,
        60,
        async (page) => {
          await page.waitForTimeout(400);
          const idle = await counts(page);
          await page.waitForTimeout(500);
          const idleFrames = (await counts(page)).animationFrames - idle.animationFrames;
          const start = await press(page, header(page, "name"), 0.5);
          await time(page);
          for (let pass = 0; pass < 3; pass++) {
            await glide(
              page,
              { x: start.x + (pass % 2 ? 640 : 0), y: start.y },
              pass % 2 ? -640 : 640,
              40,
            );
          }
          const dragging = await timed(page);
          await glide(page, { x: start.x + 640, y: start.y }, 1090 - start.x - 640, 6);
          await time(page);
          await page.waitForTimeout(1500);
          const scrolling = await timed(page);
          const peak = await counts(page);
          const travelled = await scrollLeft(page);
          await page.keyboard.press("Escape");
          await page.waitForTimeout(320);
          const stopped = await scrollLeft(page);
          await page.waitForTimeout(300);
          expect(await scrollLeft(page)).toBe(stopped);
          await page.mouse.up();
          const rest = await counts(page);
          await page.waitForTimeout(500);
          const after = await counts(page);
          console.info(
            `column-drag ${name}: drag ${JSON.stringify(dragging)}, scroll ${JSON.stringify(scrolling)}, ` +
              `scrolled ${travelled}px, cells ${idle.cells} -> ${peak.cells} -> ${after.cells}, ` +
              `idle frames ${idleFrames} -> ${after.animationFrames - rest.animationFrames}`,
          );
          expect(travelled).toBeGreaterThan(600);
          expect(dragging.median).toBeLessThanOrEqual(20);
          expect(dragging.p95).toBeLessThanOrEqual(34);
          expect(scrolling.median).toBeLessThanOrEqual(20);
          expect(scrolling.p95).toBeLessThanOrEqual(34);
          expect(peak.cells).toBeLessThanOrEqual(idle.cells * 1.5);
          expect(after.fetches).toBe(idle.fetches);
          expect(after.animationFrames - rest.animationFrames).toBeLessThanOrEqual(idleFrames + 3);
          expect(await stored(page)).toBeNull();
          expect(await leftovers(page)).toBe(0);
        },
        "column-drag-perf",
      ),
    40000,
  );
}
