import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { chromium, type Page } from "playwright";
import { reportScenario } from "../scripts/performance-report";
import { seedApp } from "./fixtures/perf-app";

const ROWS = Number(process.env.L8DB_LARGE_RESULT_ROWS ?? 100_000);
const COLUMNS = Number(process.env.L8DB_LARGE_RESULT_COLUMNS ?? 20);
const CYCLES = 5;

async function heapMb(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
  const usage = await cdp.send("Runtime.getHeapUsage");
  await cdp.detach();
  return usage.usedSize / 1024 / 1024;
}

async function until(page: Page, run: () => Promise<unknown>, done: string) {
  const start = await page.evaluate(() => performance.now());
  await run();
  const handle = await page.waitForFunction(`Boolean(${done})`, undefined, {
    timeout: 60000,
    polling: "raf",
  });
  await handle.dispose();
  return (await page.evaluate(() => performance.now())) - start;
}

function serveDist() {
  return Bun.serve({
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
}

async function seedLargeApp(page: Page) {
  await seedApp(page, 200, { rows: ROWS, columns: COLUMNS });
  await page.addInitScript((rowLimit) => {
    const saved = JSON.parse(localStorage.getItem("l8db.settings") ?? "{}");
    localStorage.setItem(
      "l8db.settings",
      JSON.stringify({ ...saved, state: { ...saved.state, rowLimit } }),
    );
  }, ROWS);
}

function percentile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  `${ROWS} × ${COLUMNS} Abfrageergebnis wird übernommen und nach dem Schließen des Tabs freigegeben`,
  async () => {
    if (!(await Bun.file("dist/index.html").exists()))
      throw new Error("dist fehlt – vor dem Perf-Test 'bun run build' ausführen.");
    const server = serveDist();
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await seedLargeApp(page);
      await page.goto(`http://localhost:${server.port}/query`);
      await (await page.waitForSelector(".monaco-editor", { timeout: 60000 }))?.dispose();
      await page.waitForTimeout(2000);
      const baseline = await heapMb(page);
      const runs: number[] = [];
      const loaded: number[] = [];
      const closed: number[] = [];
      let rowsDom = 0;
      for (let cycle = 0; cycle < CYCLES; cycle++) {
        if (cycle > 0) {
          await page.getByRole("button", { name: "Neue Abfrage öffnen" }).click();
          await page.waitForFunction(
            () => document.querySelectorAll(".monaco-editor .view-lines").length > 0,
          );
          await page.waitForTimeout(500);
        }
        await page.locator(".monaco-editor .view-lines").first().click();
        await page.keyboard.type("select 'perf wide'");
        runs.push(
          await until(
            page,
            () =>
              page
                .getByRole("button", { name: "Statement ausführen", exact: true })
                .first()
                .click(),
            `document.querySelector('tbody tr[data-index="0"]')`,
          ),
        );
        await page.waitForTimeout(500);
        loaded.push(await heapMb(page));
        rowsDom = Math.max(rowsDom, await page.locator("tbody tr[data-index]").count());
        await page.getByRole("button", { name: /^Abfrage \d+ schließen$/ }).click();
        await page.waitForFunction(() => !document.querySelector("tbody tr[data-index]"));
        await page.waitForTimeout(500);
        closed.push(await heapMb(page));
      }
      const resultMb = Math.max(...loaded) - baseline;
      const retainedMb = Math.max(...closed) - baseline;
      const values = {
        rows: ROWS,
        columns: COLUMNS,
        cycles: CYCLES,
        runMedianMs: percentile(runs, 0.5),
        runP95Ms: percentile(runs, 0.95),
        baselineHeapMb: baseline,
        resultHeapMb: resultMb,
        retainedAfterCloseMb: retainedMb,
        rowsDom,
      };
      console.log(`perf large-query-result: ${JSON.stringify(values)}`);
      await reportScenario("large-query-result-close", values);
      expect(errors).toEqual([]);
      expect(rowsDom).toBeLessThan(100);
      expect(resultMb).toBeGreaterThan(40);
      expect(retainedMb).toBeLessThan(15);
      expect(percentile(runs, 0.95)).toBeLessThan(2500);
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  240000,
);

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  `${ROWS} × ${COLUMNS} Tabellen-Grid: Alles markieren und Kopieren bleiben bereichsbasiert`,
  async () => {
    if (!(await Bun.file("dist/index.html").exists()))
      throw new Error("dist fehlt – vor dem Perf-Test 'bun run build' ausführen.");
    const server = serveDist();
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await seedLargeApp(page);
      await page.addInitScript(() => {
        const state = window as unknown as {
          __TAURI_INTERNALS__: { invoke: (command: string, args?: unknown) => Promise<unknown> };
          __copied?: { length: number; at: number };
        };
        const original = state.__TAURI_INTERNALS__.invoke;
        state.__TAURI_INTERNALS__.invoke = async (command, args) => {
          if (command !== "plugin:clipboard-manager|write_text") return original(command, args);
          const text = (args as { text?: string } | undefined)?.text ?? "";
          state.__copied = { length: text.length, at: performance.now() };
          return null;
        };
      });
      await page.goto(`http://localhost:${server.port}/tables/public/table_0000`);
      const first = 'tbody tr[data-index="0"] td[data-col="col_1"]';
      await (await page.waitForSelector(first, { timeout: 60000 }))?.dispose();
      await page.waitForTimeout(1500);
      const loaded = await heapMb(page);
      await page.locator(first).click();
      const selectAll: number[] = [];
      const copy: number[] = [];
      let selectedMb = 0;
      let copiedLength = 0;
      for (let cycle = 0; cycle < CYCLES; cycle++) {
        selectAll.push(
          await until(
            page,
            () => page.keyboard.press("ControlOrMeta+a"),
            `(document.body.textContent ?? "").includes("${(ROWS * COLUMNS).toString()} Zellen")`,
          ),
        );
        if (cycle === 0) selectedMb = (await heapMb(page)) - loaded;
        await page.evaluate(() => {
          (window as unknown as { __copied?: unknown }).__copied = undefined;
        });
        const started = await page.evaluate(() => performance.now());
        await page.keyboard.press("ControlOrMeta+c");
        const copied = await page.waitForFunction(
          () => (window as unknown as { __copied?: { length: number; at: number } }).__copied,
          undefined,
          { timeout: 60000, polling: "raf" },
        );
        const { length, at } = (await copied.jsonValue()) as { length: number; at: number };
        await copied.dispose();
        copy.push(at - started);
        copiedLength = length;
        await page.locator(first).click();
        await page.waitForFunction(() => !document.body.textContent?.includes(" Zellen ·"));
      }
      const values = {
        rows: ROWS,
        columns: COLUMNS,
        cycles: CYCLES,
        selectAllMedianMs: percentile(selectAll, 0.5),
        selectAllP95Ms: percentile(selectAll, 0.95),
        copyMedianMs: percentile(copy, 0.5),
        copyP95Ms: percentile(copy, 0.95),
        selectionHeapMb: selectedMb,
        copiedChars: copiedLength,
      };
      console.log(`perf large-grid-selection: ${JSON.stringify(values)}`);
      await reportScenario("large-grid-select-all-copy", values);
      expect(errors).toEqual([]);
      expect(copiedLength).toBeGreaterThan(ROWS * COLUMNS * 5);
      expect(selectedMb).toBeLessThan(40);
      expect(percentile(selectAll, 0.95)).toBeLessThan(600);
      expect(percentile(copy, 0.95)).toBeLessThan(800);
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  240000,
);
