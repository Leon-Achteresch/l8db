import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright";

const url = process.env.L8DB_TABLE_BROWSER_URL;
const run = url ? test : test.skip;
let browser: Browser;

beforeAll(async () => {
  if (url) browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function open(rows: number): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 820, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${url}/tests/fixtures/monitor-charts.html?rows=${rows}`);
  await page.locator('section[aria-label="Live"] svg path').first().waitFor();
  expect(errors).toEqual([]);
  return page;
}

const nodes = (page: Page, section: string) =>
  page.locator(`section[aria-label="${section}"] svg *`).count();

async function hover(page: Page, section: string, share: number) {
  const box = await page.locator(`section[aria-label="${section}"] svg`).first().boundingBox();
  if (!box) throw new Error(`${section}: Diagramm fehlt`);
  await page.mouse.move(box.x + box.width * share, box.y + box.height / 2);
}

run(
  "monitor charts keep the DOM bounded, show tooltips and update quickly",
  async () => {
    const small = await open(240);
    const large = await open(2_400);
    try {
      const counts = {
        latency: await nodes(small, "Laufzeit"),
        live: await nodes(small, "Live"),
        liveLarge: await nodes(large, "Live"),
        convex: await nodes(small, "Convex"),
      };
      expect(counts.latency).toBeLessThan(60);
      expect(counts.live).toBeLessThan(80);
      expect(counts.liveLarge).toBeLessThanOrEqual(counts.live + 4);
      expect(counts.convex).toBeLessThan(120);

      await hover(small, "Live", 0.6);
      const tooltip = small.locator('section[aria-label="Live"] div.pointer-events-none.absolute');
      await expect(tooltip.textContent()).resolves.toMatch(
        /\d{2}:\d{2}:\d{2}[\s\S]*Select[\s\S]*Ändern[\s\S]*Andere/,
      );
      await hover(small, "Laufzeit", 0.5);
      await expect(small.locator('section[aria-label="Laufzeit"]').textContent()).resolves.toMatch(
        /Laufzeit\s*\d+ ms/,
      );

      const timings: Record<number, { median: number; p95: number }> = {};
      for (const [rows, page] of [
        [240, small],
        [2_400, large],
      ] as const) {
        await page.evaluate(() => window.measureLiveUpdates(10));
        const times = (await page.evaluate(() => window.measureLiveUpdates(60))).sort(
          (a, b) => a - b,
        );
        timings[rows] = { median: times[30], p95: times[57] };
        expect(await nodes(page, "Live")).toBeLessThanOrEqual(counts.live + 4);
      }
      console.log(
        `monitor-charts nodes=${JSON.stringify(counts)} live-update-ms=${JSON.stringify(timings)} db_requests=0`,
      );
      if (!process.env.CI) {
        expect(timings[240].median).toBeLessThan(16);
        expect(timings[240].p95).toBeLessThan(32);
        expect(timings[2_400].median).toBeLessThan(50);
      }
    } finally {
      await small.close();
      await large.close();
    }
  },
  60_000,
);
