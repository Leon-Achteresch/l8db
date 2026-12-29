import { expect, test } from "bun:test";
import { chromium, type Locator } from "playwright";
import { seedApp } from "./fixtures/perf-app";

const url = process.env.L8DB_SIDEBAR_TREE_BROWSER_URL;

test.skipIf(!url)(
  "tree search finds arguments and pinned favorites and keeps failed folders visible",
  async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      page.setDefaultTimeout(8000);
      await seedApp(page, 6, { rows: 2, columns: 3 });
      await page.addInitScript(() => {
        const internals = (
          window as unknown as {
            __TAURI_INTERNALS__: { invoke: (command: string, args: unknown) => Promise<unknown> };
          }
        ).__TAURI_INTERNALS__;
        const invoke = internals.invoke;
        internals.invoke = async (command, args) => {
          if (command === "list_materialized_views" || command === "list_sequences")
            throw new Error("keine Berechtigung");
          const result = await invoke(command, args);
          return command === "list_tables" && !(args as { schema?: string }).schema
            ? [...(result as unknown[]), { schema: "archive", name: "orders_archive" }]
            : result;
        };
        const settings = JSON.parse(localStorage.getItem("l8db.settings") ?? "{}");
        settings.state.sidebarLayout = "tree";
        localStorage.setItem("l8db.settings", JSON.stringify(settings));
        localStorage.setItem(
          "l8db.object-favorites",
          JSON.stringify({
            state: {
              favorites: [
                {
                  connectionId: "perf",
                  database: "l8db_perf",
                  schema: "archive",
                  name: "orders_archive",
                  type: "table",
                  addedAt: 1,
                },
              ],
            },
            version: 0,
          }),
        );
      });
      await page.goto(`${url}/`);
      const row = (name: string) => page.locator(`[data-sidebar=menu-button][data-name="${name}"]`);
      await row("table_0001").waitFor();

      const shows = (locator: Locator) =>
        locator
          .first()
          .waitFor({ timeout: 2500 })
          .then(
            () => true,
            () => false,
          );
      const seen: Record<string, boolean> = {};

      await page.getByRole("button", { name: "Spalten von table_0001", exact: true }).click();
      await page.waitForTimeout(200);
      seen.focusAfterExpand = await page.evaluate(() => document.activeElement !== document.body);

      await row("table_0002").click({ button: "right" });
      await page.getByRole("menu").waitFor();
      seen.contextRow = Boolean(
        (await row("table_0002").getAttribute("class"))?.includes("context-menu-target"),
      );
      await page.keyboard.press("Escape");

      const search = page.getByPlaceholder("Objekte", { exact: false });
      await search.fill("v_table_0003");
      seen.viewsWithoutMatviews = await shows(row("v_table_0003"));
      await search.fill("orders_archive");
      seen.pinnedFavorite = await shows(row("orders_archive"));
      await search.fill("integer");
      seen.functionArguments = await shows(page.getByText("fn_table_0001"));
      await search.fill("gibt_es_nicht");
      seen.failedFolder = await shows(page.getByText("Sequenzen", { exact: true }));
      expect(seen).toEqual({
        focusAfterExpand: true,
        contextRow: true,
        viewsWithoutMatviews: true,
        pinnedFavorite: true,
        functionArguments: true,
        failedFolder: true,
      });
    } finally {
      await browser.close();
    }
  },
  60000,
);
