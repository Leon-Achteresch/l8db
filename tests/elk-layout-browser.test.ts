import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Browser, chromium } from "playwright";

const url = process.env.L8DB_TABLE_BROWSER_URL;
const run = url ? test : test.skip;
let browser: Browser;

beforeAll(async () => {
  if (url) browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

run(
  "ELK layouts share one lazily started worker",
  async () => {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await page.goto(`${url}/tests/fixtures/elk-layout.html`);
      await page.waitForFunction(() => window.elkBench);
      await page.evaluate(() => window.elkBench.load());
      const imported = await page.evaluate(() => window.elkBench.workers());
      const cold = (await page.evaluate(() => window.elkBench.run("plan", 1)))[0];
      const timings: Record<string, { median: number; p95: number }> = {};
      for (const kind of ["plan", "step", "er"] as const) {
        await page.evaluate((name) => window.elkBench.run(name, 3), kind);
        const times = (await page.evaluate((name) => window.elkBench.run(name, 30), kind)).sort(
          (a, b) => a - b,
        );
        timings[kind] = { median: times[15], p95: times[28] };
      }
      await page.evaluate(() =>
        Promise.all([
          window.elkBench.run("plan", 5),
          window.elkBench.run("step", 5),
          window.elkBench.run("er", 5),
        ]),
      );
      const used = await page.evaluate(() => window.elkBench.workers());
      const restarts: number[] = [];
      for (let index = 0; index < 9; index++) {
        const restart = await page.evaluate(() => window.elkBench.restart());
        expect(restart.aliveAfterAbort).toBe(0);
        restarts.push(restart.ms);
      }
      restarts.sort((a, b) => a - b);
      const after = await page.evaluate(() => window.elkBench.workers());
      console.log(
        `elk-layout workers-after-import=${JSON.stringify(imported)} workers-after-layouts=${JSON.stringify(used)} cold-plan-ms=${cold.toFixed(1)} restart-step-ms=${JSON.stringify({ median: restarts[4], max: restarts[8] })} workers-after-restarts=${JSON.stringify(after)} layout-ms=${JSON.stringify(timings)} db_requests=0`,
      );
      expect(errors).toEqual([]);
      expect(imported.created).toBe(0);
      expect(used).toEqual({ created: 1, alive: 1 });
      expect(after).toEqual({ created: 10, alive: 1 });
      if (!process.env.CI) {
        expect(restarts[4]).toBeLessThan(250);
        expect(timings.plan.median).toBeLessThan(120);
        expect(timings.step.median).toBeLessThan(15);
        expect(timings.er.median).toBeLessThan(90);
      }
    } finally {
      await page.close();
    }
  },
  60_000,
);
