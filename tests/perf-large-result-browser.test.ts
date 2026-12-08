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

function percentile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  `${ROWS} × ${COLUMNS} Abfrageergebnis wird übernommen und nach dem Schließen des Tabs freigegeben`,
  async () => {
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
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await seedApp(page, 200, { rows: ROWS, columns: COLUMNS });
      await page.addInitScript((rowLimit) => {
        const saved = JSON.parse(localStorage.getItem("l8db.settings") ?? "{}");
        localStorage.setItem(
          "l8db.settings",
          JSON.stringify({ ...saved, state: { ...saved.state, rowLimit } }),
        );
      }, ROWS);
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
