import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { chromium, type Page } from "playwright";
import { reportScenario } from "../scripts/performance-report";
import { seedApp } from "./fixtures/perf-app";

const ROWS = Number(process.env.L8DB_LARGE_RESULT_ROWS ?? 100_000);
const COLUMNS = Number(process.env.L8DB_LARGE_RESULT_COLUMNS ?? 20);
const CYCLES = 3;

async function heapMb(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
  const usage = await cdp.send("Runtime.getHeapUsage");
  await cdp.detach();
  return usage.usedSize / 1024 / 1024;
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

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

async function interceptFiles(page: Page) {
  await page.addInitScript(() => {
    const target = window as unknown as {
      __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown, options?: unknown) => unknown };
      __written: { cmd: string; bytes: number; head: string; at: number }[];
      __queries?: number;
    };
    target.__written = [];
    const original = target.__TAURI_INTERNALS__.invoke;
    target.__TAURI_INTERNALS__.invoke = async (cmd, args, options) => {
      if (cmd === "execute_query") target.__queries = (target.__queries ?? 0) + 1;
      if (cmd === "plugin:dialog|save") return "/tmp/l8db-perf-export";
      if (cmd === "plugin:fs|write_text_file" || cmd === "plugin:fs|write_file") {
        const body = args instanceof Uint8Array ? args : new Uint8Array();
        target.__written.push({
          cmd,
          bytes: body.byteLength,
          head: new TextDecoder().decode(body.subarray(0, 400)),
          at: performance.now(),
        });
        return null;
      }
      return original(cmd, args, options);
    };
  });
}

async function seedExportApp(page: Page) {
  await seedApp(page, 200, { rows: ROWS, columns: COLUMNS });
  await page.addInitScript((rowLimit) => {
    const saved = JSON.parse(localStorage.getItem("l8db.settings") ?? "{}");
    localStorage.setItem(
      "l8db.settings",
      JSON.stringify({ ...saved, state: { ...saved.state, rowLimit } }),
    );
  }, ROWS);
  await interceptFiles(page);
}

async function written(page: Page, count: number) {
  await page.waitForFunction(
    (n) => (window as unknown as { __written: unknown[] }).__written.length >= n,
    count,
    { timeout: 120000, polling: 50 },
  );
  return page.evaluate(
    () =>
      (window as unknown as { __written: { bytes: number; head: string; at: number }[] }).__written,
  );
}

async function openMenu(page: Page) {
  await page.getByRole("button", { name: "Export", exact: true }).click();
}

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  `${ROWS} × ${COLUMNS} Abfrageergebnis: Export-Dialog, CSV und JSON`,
  async () => {
    if (!(await Bun.file("dist/index.html").exists()))
      throw new Error("dist fehlt – vor dem Perf-Test 'bun run build' ausführen.");
    const server = serveDist();
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await seedExportApp(page);
      await page.goto(`http://localhost:${server.port}/query`);
      await (await page.waitForSelector(".monaco-editor", { timeout: 60000 }))?.dispose();
      await page.waitForTimeout(2000);
      await page.locator(".monaco-editor .view-lines").first().click();
      await page.keyboard.type(`select 'perf wide' limit ${ROWS}`);
      await page.getByRole("button", { name: "Statement ausführen", exact: true }).first().click();
      await page.waitForSelector('tbody tr[data-index="0"]', { timeout: 60000 });
      await page.waitForTimeout(500);
      const loaded = await heapMb(page);
      const openMs: number[] = [];
      const openHeap: number[] = [];
      const csvMs: number[] = [];
      const csvHeap: number[] = [];
      const jsonMs: number[] = [];
      const jsonHeap: number[] = [];
      let files = 0;
      let csvBytes = 0;
      let jsonBytes = 0;
      for (let cycle = 0; cycle < CYCLES; cycle++) {
        await openMenu(page);
        const item = page.getByRole("menuitem", { name: "Als CSV exportieren…" });
        await item.waitFor();
        const opened = await page.evaluate(() => performance.now());
        await item.click();
        await page.getByRole("dialog").getByText("CSV exportieren").first().waitFor();
        await page.waitForFunction(() => document.querySelector('[role="dialog"] pre'), undefined, {
          polling: "raf",
        });
        openMs.push((await page.evaluate(() => performance.now())) - opened);
        openHeap.push((await heapMb(page)) - loaded);
        const started = await page.evaluate(() => performance.now());
        await page.getByRole("dialog").getByRole("button", { name: "Exportieren" }).click();
        const [csv] = (await written(page, ++files)).slice(-1);
        csvMs.push(csv.at - started);
        csvBytes = csv.bytes;
        expect(csv.head.startsWith(`id,col_1,col_2`)).toBe(true);
        expect(csv.head).toContain("\n0,value 0,value 0");
        await page.getByRole("dialog").waitFor({ state: "detached" });
        csvHeap.push((await heapMb(page)) - loaded);

        await openMenu(page);
        const json = page.getByRole("menuitem", { name: "Als JSON exportieren" });
        await json.waitFor();
        const jsonStarted = await page.evaluate(() => performance.now());
        await json.click();
        const [file] = (await written(page, ++files)).slice(-1);
        jsonMs.push(file.at - jsonStarted);
        jsonBytes = file.bytes;
        expect(file.head.startsWith('[\n  {\n    "id": 0,\n    "col_1": "value 0"')).toBe(true);
        expect(file.head).not.toContain("__ctid__");
        await page.waitForTimeout(300);
        jsonHeap.push((await heapMb(page)) - loaded);
      }
      const queries = await page.evaluate(
        () => (window as unknown as { __queries?: number }).__queries ?? 0,
      );
      const values = {
        queries,
        rows: ROWS,
        columns: COLUMNS,
        cycles: CYCLES,
        dialogOpenMedianMs: median(openMs),
        dialogOpenHeapMb: Math.max(...openHeap),
        csvMedianMs: median(csvMs),
        csvBytes,
        csvRetainedMb: Math.max(...csvHeap),
        jsonMedianMs: median(jsonMs),
        jsonBytes,
        jsonRetainedMb: Math.max(...jsonHeap),
      };
      console.log(`perf result-export: ${JSON.stringify(values)}`);
      await reportScenario("result-export", values);
      expect(errors).toEqual([]);
      expect(queries).toBeLessThanOrEqual(2);
      expect(values.dialogOpenHeapMb).toBeLessThan(30);
      expect(values.csvRetainedMb).toBeLessThan(30);
      expect(values.jsonRetainedMb).toBeLessThan(30);
      expect(values.dialogOpenMedianMs).toBeLessThan(1500);
      expect(values.csvMedianMs).toBeLessThan(1000);
      expect(values.jsonMedianMs).toBeLessThan(2500);
      expect(csvBytes).toBeGreaterThan(ROWS * COLUMNS * 5);
      expect(jsonBytes).toBeGreaterThan(csvBytes);
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  600000,
);
