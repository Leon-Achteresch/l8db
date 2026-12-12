import { expect, test } from "bun:test";
import { chromium, webkit } from "playwright";

const url = process.env.L8DB_TABLE_BROWSER_URL;

for (const engine of [chromium, webkit]) {
  test.skipIf(!url || (engine === webkit && process.env.L8DB_BROWSER_ENGINES === "chromium"))(
    `${engine.name()}: rows repeated across pages leave no stale rows behind`,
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
        await page.addInitScript(() => {
          const total = 1000;
          const columns = [
            "__ctid__",
            "id",
            "name",
            ...Array.from({ length: 30 }, (_, i) => `column_${i}`),
          ];
          const row = (i: number) =>
            Object.fromEntries(
              columns.map((column) => [
                column,
                column === "__ctid__" ? `AAAR${i}` : column === "id" ? i : `Row ${i}`,
              ]),
            );
          Object.assign(window, {
            __TAURI_INTERNALS__: {
              invoke: async (command: string, args?: { offset?: number; limit?: number }) => {
                if (command === "count_table_rows") return total;
                if (command === "count_table_rows_capped")
                  return { count: total, exact: true, estimate: null };
                if (command === "fetch_table_rows") {
                  await new Promise((resolve) => setTimeout(resolve, 20));
                  const offset = args?.offset ?? 0;
                  const rows = Array.from(
                    { length: Math.max(0, Math.min(100, total - offset)) },
                    (_, index) => row(offset + index),
                  );
                  if (offset > 0) rows[0] = row(offset - 1);
                  return { columns, rows };
                }
                return [];
              },
            },
          });
        });
        await page.goto(`${url}/tests/fixtures/table-state.html`);
        await page.locator("tbody tr[data-index]").first().waitFor();
        const scroller = page.locator('div[style*="contain: strict"]');
        await scroller.hover();
        for (let step = 0; step < 3; step++) {
          for (let i = 0; i < 30; i++) {
            await page.mouse.wheel(0, 240);
            await page.waitForTimeout(16);
          }
          for (let i = 0; i < 10; i++) {
            await page.mouse.wheel(300, 0);
            await page.waitForTimeout(16);
          }
          for (let i = 0; i < 20; i++) {
            await page.mouse.wheel(0, -240);
            await page.waitForTimeout(16);
          }
          for (let i = 0; i < 10; i++) {
            await page.mouse.wheel(-300, 0);
            await page.waitForTimeout(16);
          }
        }
        await page.waitForTimeout(400);
        const rows = await page
          .locator("tbody tr[data-index]")
          .evaluateAll((elements) =>
            elements.map((element) => Number((element as HTMLElement).dataset.index)),
          );
        expect(rows.length).toBeGreaterThan(0);
        expect(new Set(rows).size).toBe(rows.length);
        expect(rows).toEqual([...rows].sort((a, b) => a - b));
        expect(errors).toEqual([]);
      } finally {
        await browser.close();
      }
    },
    60000,
  );
}
