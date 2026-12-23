import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Browser, chromium, type Page } from "playwright";
import { saveBrowserArtifacts } from "./fixtures/browser-artifacts";
import { seedApp } from "./fixtures/perf-app";

const base = process.env.L8DB_TABLE_BROWSER_URL;
const bridge = process.env.L8DB_HISTORY_BRIDGE_PORT;
const COLUMNS = 120;
let browser: Browser;

type Host = {
  __TAURI_INTERNALS__: {
    invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
  };
  calls: string[];
  liveInvoke: (command: string, args: unknown) => Promise<{ value?: unknown; error?: string }>;
};

beforeAll(async () => {
  if (base) browser = await chromium.launch();
});
afterAll(async () => {
  if (!browser) return;
  await saveBrowserArtifacts(browser, "table-history");
  await browser.close();
});

async function open(theme: "dark" | "light" = "dark"): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width: 1360, height: 820 },
    colorScheme: theme,
  });
  page.setDefaultTimeout(30_000);
  page.setDefaultNavigationTimeout(90_000);
  await seedApp(page, 3, { rows: 20, columns: 6 });
  return page;
}

async function openHistory(page: Page) {
  await page.goto(`${base}/tables/public/table_0000`);
  await page.getByRole("tab", { name: "Daten", exact: true }).waitFor();
  expect(await page.getByRole("tab", { name: "Zeitreise" }).count()).toBe(0);
  await page.getByRole("button", { name: "Objekt", exact: true }).click();
  const entry = page.getByRole("menuitem", { name: "Zeitreise" });
  await entry.waitFor();
  await page.screenshot({ path: "test-artifacts/browser/table-history-menu.png" });
  await entry.click();
  await page.getByLabel("Name des Schnappschusses").waitFor();
}

test.skipIf(!base)(
  "großer Vergleich bleibt im DOM begrenzt, Abbruch räumt auf, SQL wird nur geöffnet",
  async () => {
    const page = await open();
    await page.addInitScript((columnCount) => {
      const host = window as unknown as Host;
      const invoke = host.__TAURI_INTERNALS__.invoke;
      const meta = (id: string, name: string, temporary = false) => ({
        format: 1,
        id,
        name,
        connectionId: "perf",
        database: "l8db_perf",
        schema: "public",
        table: "table_0000",
        partitioned: false,
        columns: [],
        keyColumns: ["id"],
        createdAt: temporary ? "2026-02-01T00:00:00.000Z" : "2026-01-01T00:00:00.000Z",
        rows: 5000,
        bytes: 400_000,
        temporary,
      });
      const cells = Array.from({ length: columnCount }, (_, i) => `wert ${i}`);
      const kinds = ["added", "changed", "removed"];
      let captures = 0;
      let release: ((error: string) => void) | undefined;
      host.calls = [];
      host.__TAURI_INTERNALS__.invoke = async (command, args) => {
        if (command.startsWith("table_snapshot") || command.startsWith("execute"))
          host.calls.push(command);
        switch (command) {
          case "table_snapshot_list":
            return {
              snapshots: [meta("a", "Vor Import")],
              maxRows: 1_000_000,
              maxBytes: 268435456,
            };
          case "table_snapshot_create":
            captures++;
            if (captures === 2)
              return new Promise((_, reject) => {
                release = reject;
              });
            return meta("t", "Aktueller Stand", true);
          case "cancel_execution":
            release?.("Schnappschuss abgebrochen.");
            return true;
          case "table_snapshot_compare":
            return {
              columns: cells.map((_, i) => ({
                name: i ? `spalte_${i}` : "id",
                dataType: "text",
                key: i === 0,
              })),
              counts: { added: 90_000, changed: 1000, removed: 1000, equal: 7 },
              rows: Array.from({ length: 3000 }, (_, i) => ({
                kind: kinds[i % 3],
                cells,
                before: i % 3 === 1 ? [[100, null]] : [],
              })),
              truncated: true,
              notes: [],
            };
          case "table_snapshot_restore_sql":
            return { sql: "DO $l8db_restore$\nBEGIN\nEND\n$l8db_restore$;", notes: [] };
          case "table_snapshot_delete":
            return null;
          default:
            return invoke(command, args);
        }
      };
    }, COLUMNS);
    await openHistory(page);
    const snapshot = page.getByRole("button", { name: /^Vor Import \d/ });
    await snapshot.click();
    const grid = page.getByRole("region", { name: "Unterschiede" });
    await grid.waitFor();
    await page.getByText("Anzeige begrenzt: 3.000 von 92.000", { exact: false }).waitFor();
    const nodes = () => grid.evaluate((element) => element.querySelectorAll("*").length);
    expect(await nodes()).toBeLessThan(1500);
    expect(await grid.locator("del").first().textContent()).toBe("NULL");
    const frames = await grid.evaluate(async (element) => {
      const times: number[] = [];
      for (let step = 0; step < 40; step++) {
        const start = performance.now();
        element.scrollTop += 900;
        element.scrollLeft += 200;
        await new Promise(requestAnimationFrame);
        times.push(performance.now() - start);
      }
      return times.sort((a, b) => a - b);
    });
    console.log(
      `Zeitreise-Gitter 3000×${COLUMNS}: median ${frames[20].toFixed(1)} ms, p95 ${frames[38].toFixed(1)} ms, ${await nodes()} Knoten`,
    );
    expect(await nodes()).toBeLessThan(1500);
    await page.getByRole("button", { name: "1.000 gelöscht" }).click();
    expect(await grid.locator('[data-diff-row="added"]').count()).toBe(0);

    await snapshot.click();
    await page.getByRole("button", { name: "Abbrechen" }).click();
    await page.getByText("Schnappschuss zum Vergleichen wählen").waitFor();
    expect(await page.getByRole("alert").count()).toBe(0);

    await snapshot.click();
    await grid.waitFor();
    await page.getByRole("button", { name: "Rückdreh-SQL öffnen" }).click();
    await page.waitForURL(/\/query\//);
    await page.getByText("$l8db_restore$").first().waitFor();
    const calls = await page.evaluate(() => (window as unknown as Host).calls);
    expect(calls.filter((command) => command.startsWith("execute"))).toEqual([]);
    expect(calls.filter((command) => command === "table_snapshot_compare")).toHaveLength(2);
    expect(calls.filter((command) => command === "table_snapshot_delete")).toHaveLength(2);
  },
  180_000,
);

test.skipIf(!base || !bridge)(
  "Zeitreise gegen echtes PostgreSQL",
  async () => {
    const { SQL } = await import("bun");
    const db = new SQL(process.env.L8DB_E2E_PG_URL ?? "");
    for (const theme of ["dark", "light"] as const) {
      await db.unsafe(`DROP TABLE IF EXISTS table_0000; CREATE TABLE table_0000 (id int PRIMARY KEY, kunde text, betrag numeric(12,2), status text, bezahlt_am date, daten jsonb);
      INSERT INTO table_0000 SELECT g, (ARRAY['Anna Beispiel','Ben Muster','Clara Probe'])[1 + g % 3], g * 19.9, 'offen', NULL, jsonb_build_object('positionen', g % 5) FROM generate_series(1, 240) g;`);
      const page = await open(theme);
      await page.exposeFunction("liveInvoke", async (command: string, args: unknown) =>
        (
          await fetch(`http://127.0.0.1:${bridge}`, {
            method: "POST",
            body: JSON.stringify({ command, args }),
          })
        ).json(),
      );
      await page.addInitScript(() => {
        const host = window as unknown as Host;
        const invoke = host.__TAURI_INTERNALS__.invoke;
        host.__TAURI_INTERNALS__.invoke = async (command, args) => {
          if (!command.startsWith("table_snapshot") && command !== "cancel_execution")
            return invoke(command, args);
          const answer = await host.liveInvoke(command, args ?? {});
          if (answer.error) throw answer.error;
          return answer.value;
        };
      });
      await openHistory(page);
      const name = `Vor Import ${theme}`;
      await page.getByLabel("Name des Schnappschusses").fill(name);
      await page.getByRole("button", { name: "Speichern" }).click();
      const snapshot = page.getByRole("button", { name: new RegExp(`^${name}.*240 Zeilen`) });
      await snapshot.waitFor();
      await db.unsafe(`UPDATE table_0000 SET status = 'bezahlt', bezahlt_am = '2026-12-23' WHERE id IN (3, 7, 12);
        UPDATE table_0000 SET betrag = betrag + 0.01, daten = '{"positionen": 9}' WHERE id = 25;
        DELETE FROM table_0000 WHERE id IN (5, 18); INSERT INTO table_0000 VALUES (1001, 'Dora Neu', 12.50, 'offen', NULL, '{}'), (1002, 'Emil Neu', 0, 'offen', NULL, NULL)`);
      await snapshot.click();
      await page.getByRole("button", { name: "2 neu" }).waitFor();
      await page.getByRole("button", { name: "4 geändert" }).waitFor();
      await page.getByRole("button", { name: "2 gelöscht" }).waitFor();
      await page.mouse.move(900, 780);
      await page.screenshot({ path: `test-artifacts/browser/table-history-live-${theme}.png` });
      await page.getByRole("button", { name: "Rückdreh-SQL öffnen" }).click();
      await page.waitForURL(/\/query\//);
      await page.getByText("$l8db_restore$").first().waitFor();
      await page.waitForTimeout(500);
      await page.screenshot({ path: `test-artifacts/browser/table-history-sql-${theme}.png` });
      const [{ count }] = await db.unsafe(
        "SELECT count(*)::int AS count FROM table_0000 WHERE id > 1000",
      );
      expect(count).toBe(2);
      const sql = await page.evaluate(() => {
        const tabs = JSON.parse(localStorage.getItem("l8db.table-tabs") ?? "{}");
        return JSON.stringify(tabs).includes("l8db_restore");
      });
      expect(sql).toBe(true);
      await page.close();
    }
    await db.unsafe("DROP TABLE table_0000");
    await db.close();
  },
  180_000,
);
