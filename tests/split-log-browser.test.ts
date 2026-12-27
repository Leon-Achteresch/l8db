import { expect, test } from "bun:test";
import { chromium } from "playwright";
import { seedApp } from "./fixtures/perf-app";
import { appRequestSnapshot, installAppRequestProbe } from "./fixtures/perf-app-requests";

test.skipIf(!process.env.L8DB_SPLIT_TRANSACTION_BROWSER_URL)(
  "switching panes and pane connections writes no log entry",
  async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      page.setDefaultTimeout(15000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await seedApp(page, 2, { rows: 5, columns: 2 });
      await page.addInitScript(() => {
        const connections = JSON.parse(localStorage.getItem("l8db.connections") ?? "{}");
        connections.state.connections.push({
          id: "second",
          name: "Second",
          kind: "postgres",
          connectionString: "postgresql://demo:demo@localhost:5432/second",
          sslMode: "disable",
        });
        localStorage.setItem("l8db.connections", JSON.stringify(connections));
        const tables = ["table_0000", "table_0001"];
        localStorage.setItem(
          "l8db.table-tabs",
          JSON.stringify({
            state: {
              tabsByConnection: {
                perf: tables.map((table) => ({ kind: "table", schema: "public", table })),
              },
            },
            version: 4,
          }),
        );
        localStorage.setItem(
          "l8db.split-view",
          JSON.stringify({
            state: {
              byConnection: {
                perf: { panes: tables.map((table) => `table:public.${table}`), focusedPane: 0 },
              },
            },
            version: 0,
          }),
        );
      });
      await installAppRequestProbe(page);
      await page.goto(`${process.env.L8DB_SPLIT_TRANSACTION_BROWSER_URL}/tables/public/table_0000`);
      const pane = page.locator("[data-split-pane='1']");
      const rows = pane.getByText("value 13", { exact: true }).first();
      await rows.waitFor();

      await rows.click();
      await page.waitForURL(/table_0001/);

      const picker = pane.getByLabel("Verbindung für diesen Bereich");
      await picker.click();
      await page.getByRole("option", { name: "Second", exact: true }).click();
      await pane.locator("[title='Verbindung: Second']").waitFor();
      await rows.waitFor();

      await picker.click();
      await page.getByRole("option", { name: "Aktive Verbindung", exact: true }).click();
      await pane.locator("[title='Aktive Verbindung']").waitFor();
      await rows.waitFor();

      const { calls } = await appRequestSnapshot(page);
      expect(calls).toContain("fetch_table_rows");
      expect(calls.filter((command) => command === "plugin:log|log")).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60000,
);
