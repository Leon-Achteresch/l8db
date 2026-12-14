import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { ensureSeeded, PSQL, postgresUrl } from "./fixtures/psql-lab";

const BASE = process.env.L8DB_DASH_URL ?? "http://localhost:1420";
const DB = process.env.L8DB_DASH_DB ?? "l8db_dash";
type Row = Record<string, unknown>;
interface LogEntry {
  sql: string;
  rows?: number;
  error?: string;
}
function errorText(e: unknown): string {
  if (e && typeof e === "object" && "stderr" in e && (e as { stderr?: unknown }).stderr)
    return String((e as { stderr: unknown }).stderr);
  return e instanceof Error ? e.message : String(e);
}
function rows(sql: string): Row[] {
  const out = execFileSync(
    PSQL,
    [
      "-d",
      DB,
      "-Atq",
      "-c",
      `select coalesce(json_agg(row_to_json(q)), '[]') from (${sql.replace(/;\s*$/, "")}) q`,
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(out.trim() || "[]") as Row[];
}
const log: LogEntry[] = [];
function db(cmd: string, args: Record<string, string>): unknown {
  switch (cmd) {
    case "list_providers":
      return [];
    case "list_databases":
      return [DB];
    case "list_views":
      return rows(
        "select table_schema as schema, table_name as name from information_schema.views where table_schema='public' order by 2",
      );
    case "get_er_schema":
      return {
        tables: [],
        foreign_keys: rows(
          "select c.conname as constraint_name, 'public' as from_schema, c.conrelid::regclass::text as from_table, a.attname as from_column, 'public' as to_schema, c.confrelid::regclass::text as to_table, b.attname as to_column from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=c.conkey[1] join pg_attribute b on b.attrelid=c.confrelid and b.attnum=c.confkey[1] where c.contype='f'",
        ),
      };
    case "list_schemas":
      return ["public"];
    case "list_tables":
      return rows(
        "select table_schema as schema, table_name as name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 2",
      );
    case "list_table_columns_detailed":
      return rows(
        `select column_name as name, data_type, is_nullable='YES' as is_nullable, column_default, false as is_primary_key, ordinal_position, character_maximum_length from information_schema.columns where table_schema='${args.schema}' and table_name='${args.table}' order by ordinal_position`,
      );
    case "list_foreign_keys":
      return rows(
        `select c.conname as constraint_name, 'public' as from_schema, c.conrelid::regclass::text as from_table, a.attname as from_column, 'public' as to_schema, c.confrelid::regclass::text as to_table, b.attname as to_column from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=c.conkey[1] join pg_attribute b on b.attrelid=c.confrelid and b.attnum=c.confkey[1] where c.contype='f' and c.conrelid::regclass::text='${args.table}'`,
      );
    case "execute_query": {
      const t = Date.now();
      try {
        const r = rows(args.sql);
        log.push({ sql: args.sql, rows: r.length });
        return {
          columns: r.length ? Object.keys(r[0]) : [],
          rows: r,
          rows_affected: null,
          execution_time_ms: Date.now() - t,
        };
      } catch (e) {
        log.push({ sql: args.sql, error: errorText(e) });
        throw errorText(e);
      }
    }
    default:
      return null;
  }
}

const initScript = `
window.__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" }, windows: [{label:"main"}], webviews: [{label:"main", windowLabel:"main"}] },
  transformCallback: (cb) => { const id = Math.floor(Math.random()*1e9); window["_" + id] = cb; return id; },
  convertFileSrc: (p) => p, plugins: {},
  invoke: async (cmd, args) => { const r = await window.__db(cmd, args ?? {}); if (r && r.__error) throw r.__error; return r; }
};
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
localStorage.setItem("l8db.settings", JSON.stringify({ state: { tourFinished: true, onboardingDone: true, usageMetricsAsked: 3 }, version: 0 }));
localStorage.setItem("l8db.connections", JSON.stringify({ state: { connections: [{ id: "c1", name: "Dash-Test", kind: "postgres", connectionString: "${postgresUrl(DB)}", sslMode: "disable" }], activeId: "c1", favoriteServerKeys: [], serverOrder: [] }, version: 0 }));
`;

test.skipIf(!process.env.L8DB_DASH_E2E)(
  "Chart worksheet executes real Postgres aggregation and filters",
  async () => {
    ensureSeeded(DB, "public.orders", `${import.meta.dir}/fixtures/dashboard-e2e-seed.sql`);
    const browser = await chromium.launch();
    const errors: string[] = [];
    log.length = 0;
    try {
      const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
      page.on("pageerror", (error) => errors.push(error.message));
      await page.exposeFunction("__db", (cmd: string, args: Record<string, string>) => {
        try {
          return db(cmd, args);
        } catch (error) {
          return { __error: String(error) };
        }
      });
      await page.addInitScript(initScript);
      await page.goto(`${BASE}/dashboard`);
      await page.getByRole("button", { name: "Dashboard erstellen", exact: true }).click();
      await page.getByRole("button", { name: "Ersten Chart erstellen", exact: true }).click();
      await page.getByRole("button", { name: "public.orders", exact: true }).click();
      const field = (name: string) =>
        page
          .locator("[data-node]")
          .first()
          .getByRole("button", { name: new RegExp(`^${name}( |$)`) });
      const zone = (name: string) => page.getByRole("region", { name, exact: true });
      const drop = async (name: string, target: string) => {
        await zone(target).scrollIntoViewIfNeeded();
        await field(name).dragTo(zone(target));
      };
      await drop("amount", "Kennzahlen");
      await drop("created_at", "Aufteilung");
      await drop("channel", "Zweite Aufteilung");
      await page.locator(".chart-surface").first().waitFor();
      await drop("amount", "Filter");
      await page.getByLabel("Filter von", { exact: true }).fill("100");
      await page.getByLabel("Filter bis", { exact: true }).fill("1000");
      await page.getByRole("button", { name: "Filter anwenden" }).click();
      await zone("Kennzahlen").getByLabel("Berechnung", { exact: true }).click();
      await page.getByRole("option", { name: "Durchschnitt", exact: true }).click();
      await page.waitForFunction(() => !document.querySelector('[data-slot="skeleton"]'));
      await page.waitForTimeout(1200);
      const filtered = log.filter(
        (entry) =>
          entry.sql.includes("AVG(") && entry.sql.includes(">=") && entry.sql.includes("<="),
      );
      expect(filtered.length).toBeGreaterThan(0);
      expect(filtered.at(-1)?.rows).toBeGreaterThan(0);
      expect(filtered.at(-1)?.sql).toContain("date_trunc('month'");
      expect(filtered.at(-1)?.sql).toContain('"channel"');
      await page.getByRole("button", { name: "Weitere Aktionen" }).click();
      await page.getByRole("menuitem", { name: "In Sammlung speichern" }).click();
      const add = page.getByRole("button", { name: "Zum Dashboard hinzufügen", exact: true });
      await add.click();
      await add.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: "Gespeicherte Charts", exact: true }).click();
      const drawer = page.getByRole("dialog", { name: "Gespeicherte Charts", exact: true });
      await drawer.getByRole("button", { name: "Ins Dashboard laden", exact: true }).click();
      await page.locator(".chart-surface").first().waitFor();
      const save = page.getByRole("button", { name: "Speichern & schließen", exact: true });
      await save.click();
      await save.waitFor({ state: "hidden" });
      await page.locator(".l8-item .chart-surface").nth(1).waitFor();
      expect(await page.locator(".l8-item").count()).toBe(2);
      await page.waitForTimeout(500);
      expect(log.filter((entry) => entry.error)).toEqual([]);
      expect(errors).toEqual([]);
      await page.screenshot({ path: "/tmp/l8db-real-postgres-dashboard.png" });
    } finally {
      await browser.close();
    }
  },
  60000,
);

test.skipIf(!process.env.L8DB_DASH_E2E)(
  "Studio drags, resizes the source list, filters by custom ranges and multi value filters",
  async () => {
    ensureSeeded(DB, "public.orders", `${import.meta.dir}/fixtures/dashboard-e2e-seed.sql`);
    const browser = await chromium.launch();
    const errors: string[] = [];
    log.length = 0;
    try {
      const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
      page.on("pageerror", (error) => errors.push(error.message));
      await page.exposeFunction("__db", (cmd: string, args: Record<string, string>) => {
        try {
          return db(cmd, args);
        } catch (error) {
          return { __error: String(error) };
        }
      });
      await page.addInitScript(initScript);
      await page.goto(`${BASE}/dashboard`);
      await page.getByRole("button", { name: "Dashboard erstellen", exact: true }).click();
      await page.getByRole("button", { name: "Ersten Chart erstellen", exact: true }).click();

      const sources = page.getByRole("complementary", { name: "Datenquellen" });
      const model = page.getByRole("region", { name: "Datenmodell", exact: true });
      const rect = async (locator: import("playwright").Locator) => {
        const box = await locator.boundingBox();
        if (!box) throw new Error("Element ist nicht sichtbar");
        return box;
      };
      const pointerDrag = async (
        from: import("playwright").Locator,
        to: import("playwright").Locator,
      ) => {
        const a = await rect(from);
        const b = await rect(to);
        await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
        await page.mouse.down();
        await page.mouse.move(a.x + a.width / 2 + 10, a.y + a.height / 2 + 6, { steps: 3 });
        await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
        await page.mouse.up();
      };

      const source = (name: string) =>
        sources.getByRole("button", { name: new RegExp(`^public\\.${name}( |$)`) });
      const orders = source("orders");
      await pointerDrag(orders, sources.getByRole("textbox", { name: "Tabellen suchen" }));
      await page.waitForTimeout(300);
      expect(await page.locator("[data-node]").count()).toBe(0);

      const box = await rect(orders);
      await page.mouse.move(box.x + 20, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + 22, box.y + box.height / 2 + 1);
      await page.mouse.up();
      await page.locator("[data-node]").first().waitFor();
      expect(await page.locator("[data-node]").count()).toBe(1);
      expect(await orders.isDisabled()).toBe(true);

      await pointerDrag(source("customers"), model);
      const pendingCard = page.locator('[data-node="__pending"]');
      await pendingCard.waitFor();
      await pendingCard.getByRole("button", { name: /^id( |$)/ }).waitFor();
      await pointerDrag(
        page.locator('[data-node=""]').getByRole("button", { name: /^customer_id( |$)/ }),
        page.locator('[data-node=""]').getByRole("button", { name: /^plan( |$)/ }),
      );
      await page.waitForTimeout(200);
      expect(await pendingCard.count()).toBe(1);
      await pointerDrag(
        page.locator('[data-node=""]').getByRole("button", { name: /^customer_id( |$)/ }),
        pendingCard.getByRole("button", { name: /^id( |$)/ }),
      );
      await pendingCard.waitFor({ state: "detached" });
      expect(await page.locator("[data-node]").count()).toBe(2);

      const handle = page.getByRole("separator", { name: "Breite der Tabellenliste" });
      const before = (await rect(sources)).width;
      expect(Math.round(before)).toBe(240);
      const h = await rect(handle);
      await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
      await page.mouse.down();
      await page.mouse.move(h.x + 160, h.y + h.height / 2, { steps: 6 });
      await page.mouse.up();
      const wider = (await rect(sources)).width;
      expect(wider).toBeGreaterThan(before + 140);
      await page.mouse.move(h.x + 160, h.y + h.height / 2);
      const h2 = await rect(handle);
      await page.mouse.move(h2.x + h2.width / 2, h2.y + h2.height / 2);
      await page.mouse.down();
      await page.mouse.move(h2.x + 2000, h2.y + h2.height / 2, { steps: 4 });
      await page.mouse.up();
      expect(Math.round((await rect(sources)).width)).toBe(640);
      await handle.focus();
      await page.keyboard.press("Home");
      expect(Math.round((await rect(sources)).width)).toBe(200);
      await page.keyboard.press("ArrowRight");
      expect(await handle.getAttribute("aria-valuenow")).toBe("220");
      await page.keyboard.press("End");
      await page.waitForFunction(
        () =>
          JSON.parse(localStorage.getItem("l8db.dashboard-workspace") ?? "{}").state
            ?.sourceListWidth === 640,
        undefined,
        { timeout: 5000 },
      );
      const truncated = await source("v_orders").evaluate((el) => {
        const label = el.querySelector("span.truncate") as HTMLElement;
        return label.scrollWidth > label.clientWidth;
      });
      expect(truncated).toBe(false);

      const field = (name: string) =>
        page
          .locator("[data-node]")
          .first()
          .getByRole("button", { name: new RegExp(`^${name}( |$)`) });
      const zone = (name: string) => page.getByRole("region", { name, exact: true });
      await zone("Kennzahlen").scrollIntoViewIfNeeded();
      await pointerDrag(field("amount"), zone("Kennzahlen"));
      await pointerDrag(field("created_at"), zone("Aufteilung"));
      await page.locator(".chart-surface").first().waitFor();
      await field("plan").click();
      await zone("Zweite Aufteilung")
        .getByRole("button", { name: /zuweisen/ })
        .click();
      await page.waitForTimeout(800);
      expect(log.some((e) => e.sql.includes('"plan"') && e.sql.includes("SUM("))).toBe(true);

      const add = page.getByRole("button", { name: "Zum Dashboard hinzufügen", exact: true });
      await add.click();
      await add.waitFor({ state: "hidden" });
      await page.locator(".l8-item .chart-surface").first().waitFor();

      await page.getByRole("button", { name: "Filter hinzufügen" }).click();
      const editor = page.getByRole("dialog");
      await editor.getByRole("button", { name: "Aus Spalte", exact: true }).click();
      await editor.getByRole("combobox", { name: "Tabelle" }).click();
      await page.getByRole("option", { name: "public.orders", exact: true }).click();
      await editor.getByRole("combobox", { name: "Spalte" }).click();
      await page.getByRole("option", { name: /^plan/ }).click();
      await editor.getByRole("checkbox", { name: "Mehrfachauswahl" }).click();
      await editor.getByText("IN ({{plan}})").waitFor();
      await editor.getByRole("button", { name: "Filter anlegen" }).click();
      const bar = page.getByRole("toolbar", { name: "Dashboard-Filter" });
      await editor.waitFor({ state: "hidden" });
      const plan = bar.getByRole("button", { name: "plan", exact: true });
      await plan.waitFor();
      log.length = 0;
      await plan.click();
      await page.getByRole("checkbox", { name: "Pro" }).click();
      await page.getByRole("checkbox", { name: "Team" }).click();
      await page.keyboard.press("Escape");
      await page.waitForTimeout(1200);
      const multi = log.filter((e) => e.sql.includes(`"plan" IN ('Pro', 'Team')`));
      expect(multi.length).toBeGreaterThan(0);
      expect(multi.at(-1)?.error).toBeUndefined();
      expect(await plan.textContent()).toContain("Pro, Team");

      await page.getByRole("button", { name: "Filter hinzufügen" }).click();
      await editor.getByRole("textbox", { name: "Name des Filters" }).fill("Kunde");
      await editor.getByRole("button", { name: "Aus Spalte", exact: true }).click();
      await editor.getByRole("combobox", { name: "Tabelle" }).click();
      await page.getByRole("option", { name: "public.customers", exact: true }).click();
      await editor.getByRole("combobox", { name: "Spalte" }).click();
      await page.getByRole("option", { name: /^name/ }).click();
      await editor.getByRole("button", { name: "Filter anlegen" }).click();
      await editor.waitFor({ state: "hidden" });
      await bar.getByRole("combobox", { name: "Kunde", exact: true }).click();
      await page.getByRole("option", { name: "Kunde 7", exact: true }).click();
      await page.waitForTimeout(1200);
      const both = log.filter(
        (e) => e.sql.includes(`"plan" IN ('Pro', 'Team')`) && e.sql.includes(`'Kunde 7'`),
      );
      expect(both.length).toBeGreaterThan(0);
      expect(both.at(-1)?.error).toBeUndefined();

      log.length = 0;
      await page.getByRole("combobox", { name: "Zeitraum" }).first().click();
      await page.getByRole("option", { name: "Eigener Zeitraum…" }).click();
      const range = page.getByRole("dialog");
      await range.getByLabel("Von").fill("2026-01-01");
      await range.getByLabel("Bis").fill("2026-01-31");
      await page.waitForTimeout(600);
      await range.getByRole("button", { name: "Übernehmen" }).click();
      await page.waitForTimeout(1200);
      const ranged = log.filter(
        (e) =>
          e.sql.includes(`>= '2026-01-01'`) &&
          e.sql.includes(`< '2026-02-01'`) &&
          e.sql.includes(`"plan" IN`),
      );
      expect(ranged.length).toBeGreaterThan(0);
      expect(ranged.at(-1)?.error).toBeUndefined();
      expect(
        await page.getByRole("combobox", { name: "Zeitraum" }).first().textContent(),
      ).toContain("01.01.2026 – 31.01.2026");

      await page.getByRole("combobox", { name: "Zeitraum" }).first().click();
      await page.getByRole("option", { name: "Eigener Zeitraum…" }).click();
      await range.getByLabel("Von").fill("2026-03-31");
      await range.getByLabel("Bis").fill("2026-03-01");
      await range.getByRole("button", { name: "Übernehmen" }).click();
      await page.waitForTimeout(800);
      expect(
        await page.getByRole("combobox", { name: "Zeitraum" }).first().textContent(),
      ).toContain("01.03.2026 – 31.03.2026");
      await page.getByRole("combobox", { name: "Zeitraum" }).first().click();
      await page.getByRole("option", { name: "Eigener Zeitraum…" }).click();
      await range.getByLabel("Von").fill("");
      expect(await range.getByRole("button", { name: "Übernehmen" }).isDisabled()).toBe(true);
      await range.getByRole("button", { name: "Abbrechen" }).click();
      await page.getByRole("combobox", { name: "Zeitraum" }).first().click();
      await page.getByRole("option", { name: "Letzte 30 Tage" }).click();
      expect(
        await page.getByRole("combobox", { name: "Zeitraum" }).first().textContent(),
      ).toContain("Letzte 30 Tage");

      const toolbarPeriod = page.getByRole("combobox", { name: "Zeitraum" }).first();
      await toolbarPeriod.click();
      await page.getByRole("option", { name: "Zeitraum je Chart" }).click();
      const widgetPeriod = page.locator(".l8-item").getByRole("combobox", { name: "Zeitraum" });
      await widgetPeriod.click();
      await page.getByRole("option", { name: "Eigener Zeitraum…" }).click();
      log.length = 0;
      await range.getByLabel("Von").fill("2025-12-24");
      await range.getByLabel("Bis").fill("2025-12-24");
      await range.getByRole("button", { name: "Übernehmen" }).click();
      await page.waitForTimeout(1200);
      expect(await widgetPeriod.textContent()).toContain("24.12.2025");
      const oneDay = log.filter(
        (e) => e.sql.includes(`>= '2025-12-24'`) && e.sql.includes(`< '2025-12-25'`),
      );
      expect(oneDay.length).toBeGreaterThan(0);
      expect(oneDay.at(-1)?.error).toBeUndefined();

      await bar.getByRole("button", { name: "Filter plan bearbeiten" }).click();
      await editor.getByRole("button", { name: "Aus Spalte", exact: true }).waitFor();
      expect(await editor.getByRole("combobox", { name: "Tabelle" }).textContent()).toContain(
        "public.orders",
      );
      expect(await editor.getByRole("combobox", { name: "Spalte" }).textContent()).toContain(
        "plan",
      );
      expect(await editor.getByRole("checkbox", { name: "Mehrfachauswahl" }).isChecked()).toBe(
        true,
      );
      await editor.getByRole("checkbox", { name: "Mehrfachauswahl" }).click();
      log.length = 0;
      await editor.getByRole("button", { name: "Übernehmen" }).click();
      await editor.waitFor({ state: "hidden" });
      await page.waitForTimeout(1200);
      expect(log.some((e) => e.sql.includes(`'["Pro","Team"]'`))).toBe(false);
      expect(log.some((e) => e.sql.includes(`"plan" IN`))).toBe(false);
      expect(
        await bar.getByRole("combobox", { name: "plan", exact: true }).textContent(),
      ).toContain("Alle");

      await page.getByRole("button", { name: "Filter hinzufügen" }).click();
      await editor.getByRole("button", { name: "Aus Spalte", exact: true }).click();
      expect(await editor.getByRole("button", { name: "Filter anlegen" }).isDisabled()).toBe(true);
      await editor.getByRole("combobox", { name: "Tabelle" }).click();
      await page.getByRole("option", { name: "public.orders", exact: true }).click();
      expect(await editor.getByRole("button", { name: "Filter anlegen" }).isDisabled()).toBe(true);
      await editor.getByRole("button", { name: "Abbrechen" }).click();

      await page.waitForTimeout(500);
      expect(log.filter((entry) => entry.error)).toEqual([]);
      expect(errors).toEqual([]);
      await page.screenshot({ path: "/tmp/l8db-dashboard-filters.png" });
    } finally {
      await browser.close();
    }
  },
  90000,
);
