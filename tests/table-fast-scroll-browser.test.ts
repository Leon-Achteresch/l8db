import { expect, test } from "bun:test";
import { chromium, webkit } from "playwright";

const url = process.env.L8DB_TABLE_BROWSER_URL;

type Scenario = {
  name: string;
  total: number;
  foreignKeys: boolean;
  scale: number;
  rootScale: boolean;
  jump: boolean;
  maxFetches: number;
};

const scenarios: Scenario[] = [
  {
    name: "plain table",
    total: 40_000,
    foreignKeys: false,
    scale: 100,
    rootScale: true,
    jump: false,
    maxFetches: 130,
  },
  {
    name: "foreign keys at 110 % scale",
    total: 40_000,
    foreignKeys: true,
    scale: 110,
    rootScale: true,
    jump: false,
    maxFetches: 130,
  },
  {
    name: "foreign keys with a row estimate 3 px off",
    total: 40_000,
    foreignKeys: true,
    scale: 90,
    rootScale: false,
    jump: false,
    maxFetches: 130,
  },
  {
    name: "scrollbar jumps",
    total: 40_000,
    foreignKeys: true,
    scale: 110,
    rootScale: true,
    jump: true,
    maxFetches: 20,
  },
  {
    name: "80 rows with foreign keys",
    total: 80,
    foreignKeys: true,
    scale: 100,
    rootScale: true,
    jump: false,
    maxFetches: 2,
  },
  {
    name: "80 rows with foreign keys, scrollbar jumps",
    total: 80,
    foreignKeys: true,
    scale: 100,
    rootScale: true,
    jump: true,
    maxFetches: 2,
  },
];

for (const engine of [chromium, webkit]) {
  for (const scenario of scenarios) {
    test.skipIf(!url || (engine === webkit && process.env.L8DB_BROWSER_ENGINES === "chromium"))(
      `${engine.name()}: fast scrolling down never moves the grid back (${scenario.name})`,
      async () => {
        const browser = await engine.launch({ headless: true });
        try {
          const page = await browser.newPage({ viewport: { width: 1100, height: 820 } });
          page.setDefaultTimeout(10000);
          const errors: string[] = [];
          page.on("pageerror", (error) => {
            if (error.message !== "ResizeObserver loop completed with undelivered notifications.")
              errors.push(error.message);
          });
          await page.addInitScript(({ total, foreignKeys, scale, rootScale }) => {
            localStorage.setItem(
              "l8db.settings",
              JSON.stringify({ state: { uiScale: scale }, version: 2 }),
            );
            if (rootScale)
              document.addEventListener("readystatechange", () => {
                document.documentElement.style.fontSize = `${scale}%`;
              });
            const columns = ["__ctid__", "id", "name", "city"];
            const row = (i: number) => ({
              __ctid__: `AAAR${i}`,
              id: i,
              name: `Row ${i}`,
              city: `City ${i % 97}`,
            });
            const fetched: number[] = [];
            Object.assign(window, {
              testFetched: fetched,
              __TAURI_INTERNALS__: {
                invoke: async (command: string, args?: { offset?: number; limit?: number }) => {
                  if (command === "count_table_rows") return total;
                  if (command === "count_table_rows_capped")
                    return { count: total, exact: true, estimate: null };
                  if (command === "list_foreign_keys")
                    return foreignKeys
                      ? [
                          {
                            constraint_name: "orders_customer_fk",
                            from_schema: "public",
                            from_table: "orders",
                            from_column: "customer_id",
                            to_schema: "public",
                            to_table: "customers",
                            to_column: "id",
                          },
                        ]
                      : [];
                  if (command === "fetch_table_rows") {
                    const offset = args?.offset ?? 0;
                    fetched.push(offset);
                    await new Promise((resolve) => setTimeout(resolve, 120));
                    return {
                      columns,
                      rows: Array.from(
                        { length: Math.max(0, Math.min(args?.limit ?? 100, total - offset)) },
                        (_, index) => row(offset + index),
                      ),
                    };
                  }
                  return [];
                },
              },
            });
          }, scenario);
          await page.goto(`${url}/tests/fixtures/table-state.html`);
          await page.locator("tbody tr[data-index]").first().waitFor();
          await page.waitForTimeout(600);
          const scroller = page.locator('div[style*="contain: strict"]');
          await page.locator('tbody tr[data-index="2"] td[data-col="name"]').click();
          await scroller.hover();
          await scroller.evaluate((element) => {
            const trace: number[] = [];
            const writes: number[] = [];
            Object.assign(window, { testTrace: trace, testWrites: writes });
            const scrollTo = element.scrollTo.bind(element);
            element.scrollTo = ((options: ScrollToOptions) => {
              if (options.top !== undefined) writes.push(options.top);
              scrollTo(options);
            }) as typeof element.scrollTo;
            const sample = () => {
              trace.push(Math.round(element.scrollTop));
              requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
          });
          for (let burst = 0; burst < 6; burst++) {
            for (let i = 0; i < 40; i++) {
              if (scenario.jump) await scroller.evaluate((element) => element.scrollBy(0, 30000));
              else await page.mouse.wheel(0, 1200);
              await page.waitForTimeout(16);
            }
            await page.waitForTimeout(500);
          }
          await page.waitForTimeout(800);
          const result = await page.evaluate(() => {
            const state = window as unknown as {
              testTrace: number[];
              testWrites: number[];
              testFetched: number[];
            };
            let movedBack = 0;
            let peak = 0;
            for (const top of state.testTrace) {
              if (top < peak - 1) movedBack = Math.max(movedBack, peak - top);
              peak = Math.max(peak, top);
            }
            const scroller = document.querySelector<HTMLElement>('div[style*="contain: strict"]');
            return {
              movedBack,
              peak,
              bottom: scroller ? scroller.scrollHeight - scroller.clientHeight : 0,
              scrollWrites: state.testWrites.length,
              fetches: state.testFetched.length,
              rows: document.querySelectorAll("tbody tr[data-index]").length,
            };
          });
          expect(result.movedBack).toBe(0);
          expect(result.scrollWrites).toBe(0);
          expect(result.peak).toBeGreaterThan(Math.min(200_000, result.bottom - 2));
          expect(result.rows).toBeGreaterThan(0);
          expect(result.rows).toBeLessThan(80);
          expect(result.fetches).toBeLessThanOrEqual(scenario.maxFetches);
          expect(errors).toEqual([]);
        } finally {
          await browser.close();
        }
      },
      90000,
    );
  }
}
