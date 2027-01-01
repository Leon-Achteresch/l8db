import { expect, test } from "bun:test";
import { chromium, webkit } from "playwright";
import { saveBrowserArtifacts } from "./fixtures/browser-artifacts";

test.skipIf(!process.env.L8DB_QUERY_BROWSER_URL)(
  "JSON-Export einer SQL-Vorschau lädt erst nach Bestätigung und verwendet das volle Ergebnis erneut",
  async () => {
    const engine = process.env.L8DB_QUERY_BROWSER_ENGINE === "webkit" ? webkit : chromium;
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
      let dialogs = 0;
      const queries: string[] = [];
      const writes: number[] = [];
      await page.exposeFunction("queryExportInvoke", (command: string, sql?: string) => {
        if (command === "plugin:dialog|save") return ++dialogs === 1 ? null : "/fixtures/data.json";
        if (command === "execute_query") {
          if (sql?.startsWith("SELECT COUNT(*) AS l8db_count"))
            return {
              columns: ["l8db_count"],
              rows: [{ l8db_count: 1200 }],
              rows_affected: null,
              execution_time_ms: 1,
            };
          if (!sql) throw new Error("SQL fehlt");
          queries.push(sql);
          return {
            columns: ["id"],
            rows: Array.from({ length: sql.includes("LIMIT 1000") ? 1000 : 1200 }, (_, id) => ({
              id,
            })),
            execution_time_ms: 1,
            rows_affected: null,
          };
        }
        if (command === "plugin:fs|write_text_file") writes.push(JSON.parse(sql ?? "[]").length);
        return [];
      });
      await page.addInitScript(() => {
        Object.assign(window, {
          __TAURI_INTERNALS__: {
            invoke: (command: string, args?: { sql?: string } | Uint8Array) =>
              (
                window as unknown as {
                  queryExportInvoke: (cmd: string, value?: string) => Promise<unknown>;
                }
              ).queryExportInvoke(
                command,
                args instanceof Uint8Array ? new TextDecoder().decode(args) : args?.sql,
              ),
          },
        });
      });
      await page.goto(`${process.env.L8DB_QUERY_BROWSER_URL}/tests/fixtures/query-workspace.html`);
      await page.getByRole("button", { name: "Statement ausführen", exact: true }).click();
      await page.getByRole("button", { name: "Auf 1.000 Zeilen begrenzt" }).waitFor();
      expect(queries).toHaveLength(1);
      const trigger = page.getByRole("button", { name: "Export", exact: true });
      for (let attempt = 1; attempt <= 3; attempt++) {
        await trigger.click();
        await page.getByRole("menuitem", { name: "Als JSON exportieren", exact: true }).click();
        await trigger.click({ trial: true });
        expect(dialogs).toBe(attempt);
        expect(queries.length, queries.join("\n")).toBe(attempt === 1 ? 1 : 2);
        expect(writes).toEqual(Array(attempt - 1).fill(1200));
      }
    } finally {
      await browser.close();
    }
  },
  45_000,
);

test.skipIf(!process.env.L8DB_QUERY_BROWSER_URL)(
  "query workspace: layouts, schema, execution, result exports and custom shortcuts",
  async () => {
    const browser = await (process.env.L8DB_QUERY_BROWSER_ENGINE === "webkit"
      ? webkit
      : chromium
    ).launch({
      headless: true,
    });
    const page = await browser.newPage({ viewport: { width: 1440, height: 940 } });
    page.setDefaultTimeout(10000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (message) => {
      if (message.type() === "error" && message.text().includes("Maximum update depth"))
        errors.push(message.text());
    });
    await page.addInitScript(() => {
      window.testRuns = [];
      window.__TAURI_INTERNALS__ = {
        invoke: async (cmd, args) => {
          if (cmd === "list_schemas") return ["public"];
          if (cmd === "list_tables")
            return [
              { schema: "public", name: "customers" },
              { schema: "public", name: "orders" },
            ];
          if (cmd === "list_all_columns")
            return ["customers", "orders"].flatMap((table) =>
              ["id", "email", "created_at"].map((name) => ({
                schema: "public",
                table,
                name,
                data_type: name === "id" ? "integer" : name === "email" ? "text" : "timestamp",
              })),
            );
          if (cmd === "execute_query") {
            window.testRuns.push(args.sql);
            await new Promise((r) => setTimeout(r, 150));
            if (args.sql.trim().startsWith("SELECT count"))
              return {
                columns: ["count"],
                rows: [{ count: "7" }],
                rows_affected: null,
                execution_time_ms: 2,
              };
            return {
              columns: ["id", "email", "created_at"],
              rows: [
                { id: "1", email: "mara@example.test", created_at: "2026-08-21" },
                { id: "2", email: "elio@example.test", created_at: "2026-08-24" },
              ],
              rows_affected: null,
              execution_time_ms: 12,
            };
          }
          return [];
        },
      };
    });
    try {
      await page.goto(`${process.env.L8DB_QUERY_BROWSER_URL}/tests/fixtures/query-workspace.html`);
      await page.getByRole("button", { name: "Anpassen", exact: true }).waitFor();
      await page.locator(".monaco-editor").first().waitFor();
      await page.screenshot({ path: "/tmp/l8db-query-before.png" });
      const toolbar = page.locator('[data-tour="query-toolbar"]');
      const toolbarLayout = () =>
        toolbar.evaluate((node) => {
          const buttons = [...node.querySelectorAll("button")]
            .map((b) => b.getBoundingClientRect())
            .filter((b) => b.width > 0);
          const left = node.firstElementChild as HTMLElement;
          return {
            height: node.getBoundingClientRect().height,
            rows: new Set(buttons.map((b) => Math.round(b.top + b.height / 2))).size,
            overflow: node.scrollWidth - node.clientWidth,
            leftOverflow: left.scrollWidth - left.clientWidth,
          };
        });
      for (const width of [1440, 1100, 900, 760]) {
        await page.setViewportSize({ width, height: 940 });
        expect(await toolbarLayout()).toEqual({
          height: 48,
          rows: 1,
          overflow: 0,
          leftOverflow: 0,
        });
      }
      await page.getByRole("button", { name: "Statement ausführen", exact: true }).click();
      await page.getByRole("button", { name: "Abbrechen" }).waitFor();
      expect(await toolbarLayout()).toEqual({ height: 48, rows: 1, overflow: 0, leftOverflow: 0 });
      await page.getByText("mara@example.test", { exact: true }).waitFor();
      await page.setViewportSize({ width: 1440, height: 940 });
      for (const [format, title] of [
        ["CSV", "CSV exportieren"],
        ["XLSX", "XLSX exportieren"],
        ["Parquet", "Als Parquet exportieren"],
        ["XML", "Als XML exportieren"],
        ["HTML", "Als HTML exportieren"],
      ]) {
        for (let attempt = 0; attempt < 2; attempt++) {
          await page.getByRole("button", { name: "Export", exact: true }).click();
          await page
            .getByRole("menuitem", { name: `Als ${format} exportieren…`, exact: true })
            .click();
          const dialog = page.getByRole("dialog", { name: title, exact: true });
          await dialog.waitFor();
          if (format === "CSV") {
            expect(await dialog.locator("pre").innerText()).toContain("mara@example.test");
          }
          if (format === "XLSX") {
            await dialog.getByLabel("Blattname", { exact: true }).fill("SELECT Export");
            expect(await dialog.getByLabel("Blattname", { exact: true }).inputValue()).toBe(
              "SELECT Export",
            );
          }
          expect(
            await dialog.getByRole("button", { name: "Exportieren", exact: true }).isEnabled(),
          ).toBe(true);
          await dialog.getByRole("button", { name: "Schließen", exact: true }).click();
          await dialog.waitFor({ state: "hidden" });
          expect(errors).toEqual([]);
        }
      }
      await page.getByRole("button", { name: "Ergebnisoptionen" }).click();
      await page.getByRole("menuitemradio", { name: "JSON", exact: true }).click();
      await page.locator("[data-slot=query-json-rows]").click();
      await page.keyboard.press("ControlOrMeta+f");
      await page.getByRole("textbox", { name: "Ergebnisse durchsuchen" }).fill("elio");
      await page.waitForFunction(() => {
        const text = [...document.querySelectorAll("pre")].map((node) => node.textContent).join();
        return text.includes("elio") && !text.includes("mara");
      });
      await page.getByRole("textbox", { name: "Ergebnisse durchsuchen" }).fill("");
      await page.locator("[data-icon-menu]").waitFor({ state: "detached" });
      await page.getByRole("button", { name: "Ergebnisoptionen" }).click();
      await page.getByRole("menuitemradio", { name: "Tabelle", exact: true }).click();
      await page.getByRole("button", { name: "Anpassen", exact: true }).click();
      await page.getByRole("button", { name: "Analysieren Ergebnisse rechts" }).click();
      await page.getByLabel("Zeilenhöhe der Ergebnisse").click();
      await page.getByRole("option", { name: "40 px", exact: true }).click();
      await page.getByLabel("Spaltenbreite der Ergebnisse").click();
      await page.getByRole("option", { name: "280 px", exact: true }).click();
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      const editorBox = await page.locator("#editor").boundingBox();
      const resultsBox = await page.locator("#results").boundingBox();
      expect(editorBox).not.toBeNull();
      expect(resultsBox).not.toBeNull();
      expect(resultsBox!.x).toBeGreaterThan(editorBox!.x);
      expect(editorBox!.width / (editorBox!.width + resultsBox!.width)).toBeCloseTo(0.4, 1);
      await page.screenshot({ path: "/tmp/l8db-query-analysis.png" });
      await page.getByRole("button", { name: "Anpassen", exact: true }).click();
      await page.getByRole("button", { name: "Entwickeln Schema neben SQL" }).click();
      await page.getByRole("button", { name: "Close", exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      await page.getByRole("textbox", { name: "Schema durchsuchen" }).fill("customers");
      await page.getByRole("button", { name: "Tabellennamen einfügen" }).click();
      await page.keyboard.press("ControlOrMeta+z");
      await page.keyboard.press("ControlOrMeta+Shift+y");
      await page.waitForTimeout(250);
      if ((await page.evaluate(() => window.testRuns.length)) !== 2)
        throw Error("Custom run shortcut did not execute exactly once");
      await page.keyboard.press("ControlOrMeta+Enter");
      await page.waitForTimeout(250);
      if ((await page.evaluate(() => window.testRuns.length)) !== 2)
        throw Error("Old run shortcut still active");
      await page.getByRole("button", { name: "Anpassen", exact: true }).focus();
      await page.evaluate(() => {
        const keep = (event: KeyboardEvent) =>
          setTimeout(() => Object.assign(window, { keptSpace: event.defaultPrevented }));
        window.addEventListener("keydown", keep, { capture: true });
      });
      await page.keyboard.press("Control+Space");
      expect(
        await page.evaluate(() => [
          (window as { keptSpace?: boolean }).keptSpace,
          document.activeElement?.closest(".monaco-editor") === null,
        ]),
      ).toEqual([true, true]);
      await page.getByRole("button", { name: "Weitere Ausführungsarten", exact: true }).click();
      await page.getByRole("menuitem", { name: "Alle Statements ausführen" }).click();
      await page.getByLabel("Skript-Transaktion").click();
      await page.getByRole("option", { name: "Autocommit", exact: true }).click();
      await page.getByRole("button", { name: "Skript ausführen", exact: true }).click();
      await page.getByText("2/2 erfolgreich", { exact: true }).waitFor();
      await page.getByRole("button").filter({ hasText: "SELECT id, email, created_at" }).click();
      await page.getByText("mara@example.test", { exact: true }).waitFor();
      expect(
        (await page.locator('tbody tr[data-index="0"]').boundingBox())?.height,
      ).toBeGreaterThanOrEqual(40);
      await page.getByRole("button").filter({ hasText: "SELECT count(*)" }).click();
      await page.getByText("7", { exact: true }).last().waitFor();
      await page.screenshot({ path: "/tmp/l8db-query-develop.png" });
      await page.setViewportSize({ width: 900, height: 700 });
      await page.screenshot({ path: "/tmp/l8db-query-compact.png" });
      await page.reload();
      await page.getByRole("button", { name: "Anpassen", exact: true }).click();
      expect(await page.getByLabel("Zeilenhöhe der Ergebnisse").textContent()).toBe("40 px");
      expect(await page.getByLabel("Spaltenbreite der Ergebnisse").textContent()).toBe("280 px");
      await page.screenshot({ path: "/tmp/l8db-query-settings.png" });
      expect(errors).toEqual([]);
      console.log(
        "PASS: run, result export dialogs, filtered JSON, presets, navigator insertion, undo, remapped shortcuts, compact viewport.",
      );
    } finally {
      await saveBrowserArtifacts(browser, "query-workspace");
      await browser.close();
    }
  },
  60_000,
);
