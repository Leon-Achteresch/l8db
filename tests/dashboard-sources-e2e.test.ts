import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chromium, type Locator } from "playwright";
import { ensureSeeded, PSQL, postgresUrl } from "./fixtures/psql-lab";

const BASE = process.env.L8DB_DASH_URL ?? "http://localhost:1420";
const HOME = process.env.L8DB_DASH_DB ?? "l8db_dash";
const OTHER = `${HOME}_b`;
type Row = Record<string, unknown>;

function rows(database: string, sql: string): Row[] {
  const out = execFileSync(
    PSQL,
    [
      "-d",
      database,
      "-v",
      "ON_ERROR_STOP=1",
      "-Atq",
      "-c",
      `select coalesce(json_agg(row_to_json(q)), '[]') from (${sql.replace(/;\s*$/, "")}) q`,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  return JSON.parse(out.trim() || "[]") as Row[];
}

const log: { database: string; sql: string }[] = [];

const text = async (locator: Locator) => (await locator.textContent()) ?? "";

async function until(read: () => Promise<boolean>, timeout = 30_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await read()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Zustand nicht erreicht");
}

function db(cmd: string, args: Record<string, string>): unknown {
  const database = (args.connectionString ?? "").includes(`/${OTHER}?`) ? OTHER : HOME;
  switch (cmd) {
    case "list_providers":
      return [];
    case "list_databases":
      return [HOME, OTHER];
    case "list_schemas":
      return ["public"];
    case "get_er_schema":
      return { tables: [], foreign_keys: [] };
    case "execute_query": {
      log.push({ database, sql: args.sql });
      const result = rows(database, args.sql);
      return {
        columns: result.length ? Object.keys(result[0]) : [],
        rows: result,
        rows_affected: null,
        execution_time_ms: 1,
      };
    }
    default:
      return cmd.startsWith("list_") ? [] : null;
  }
}

const simple = (patch: Record<string, unknown>) => ({
  schema: "public",
  table: "orders",
  join: null,
  joins: [],
  dimension: null,
  dimension2: null,
  metrics: [{ id: "m", agg: "count", column: null, label: "Bestellungen" }],
  filters: [],
  dateColumn: null,
  sort: "dimension",
  limit: 500,
  ...patch,
});
const mapping = { dimension: null, dimension2: null, metrics: [], dateColumn: null };
const DASHBOARD = {
  id: "d1",
  connectionId: "c1",
  database: null,
  name: "Vergleich",
  refreshSec: 0,
  locked: false,
  createdAt: 1,
  datasets: [
    { id: "total", name: "Bestellungen", mode: "simple", sql: "", mapping, simple: simple({}) },
    {
      id: "plan",
      name: "Je Plan",
      mode: "simple",
      sql: "",
      mapping,
      simple: simple({ dimension: { column: "plan", bucket: "none" } }),
    },
  ],
  widgets: [
    { id: "w1", chart: "stat", datasetId: "total", title: "Bestellungen", period: "all" },
    { id: "w2", chart: "table", datasetId: "plan", title: "Je Plan", period: "all" },
  ].map((widget, index) => ({ ...widget, x: index * 4, y: 0, w: index ? 8 : 4, h: 6 })),
};
const CONNECTIONS = [
  { id: "c1", name: "Dash-Test", database: HOME },
  { id: "c2", name: "Dash-Vergleich", database: OTHER },
].map(({ database, ...connection }) => ({
  ...connection,
  kind: "postgres",
  connectionString: postgresUrl(database).replace(/^(postgres:\/\/[^:@/]+)@/, "$1:x@"),
  sslMode: "disable",
}));
const STORAGE = {
  "l8db.settings": {
    state: { tourFinished: true, onboardingDone: true, usageMetricsAsked: 3 },
    version: 0,
  },
  "l8db.connections": {
    state: { connections: CONNECTIONS, activeId: "c1", favoriteServerKeys: [], serverOrder: [] },
    version: 0,
  },
  "l8db-dashboards": { state: { dashboards: [DASHBOARD], active: {} }, version: 2 },
};
const initScript = `
window.__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" }, windows: [{label:"main"}], webviews: [{label:"main", windowLabel:"main"}] },
  transformCallback: (cb) => { const id = Math.floor(Math.random()*1e9); window["_" + id] = cb; return id; },
  convertFileSrc: (p) => p, plugins: {},
  invoke: async (cmd, args) => { const r = await window.__db(cmd, args ?? {}); if (r && r.__error) throw r.__error; return r; }
};
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
for (const [key, value] of Object.entries(${JSON.stringify(STORAGE)})) localStorage.setItem(key, JSON.stringify(value));
`;

test.skipIf(!process.env.L8DB_DASH_E2E)(
  "a dashboard compares the same tables across two real Postgres databases",
  async () => {
    const seed = `${import.meta.dir}/fixtures/dashboard-e2e-seed.sql`;
    ensureSeeded(HOME, "public.orders", seed);
    ensureSeeded(OTHER, "public.orders", seed);
    execFileSync(PSQL, ["-d", OTHER, "-Atq", "-c", "delete from orders where id % 3 = 0"]);
    const count = (database: string, where = "true") =>
      Number(rows(database, `select count(*) as n from orders where ${where}`)[0].n);
    const [home, other] = [count(HOME), count(OTHER)];
    expect(other).toBeLessThan(home);
    const browser = await chromium.launch();
    const errors: string[] = [];
    log.length = 0;
    try {
      const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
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
      const stat = page.locator(".dashboard-widget", { hasText: "Bestellungen" }).first();
      const table = page.locator(".dashboard-widget", { hasText: "Je Plan" });
      await until(async () => (await text(stat)).includes(String(home)));
      expect(log.every((entry) => entry.database === HOME)).toBe(true);
      const single = log.length;

      await page.getByRole("button", { name: "Datenbank vergleichen" }).click();
      await page.getByRole("option", { name: /Dash-Vergleich/ }).click();
      const bar = page.getByRole("toolbar", { name: "Datenbanken" });
      await until(async () => (await bar.getByRole("button", { pressed: true }).count()) === 2);
      await until(async () => (await text(stat)).includes(String(other)));
      const both = await text(stat);
      expect(both).toContain("Dash-Test");
      expect(both).toContain("Dash-Vergleich");
      expect(both).toContain(String(home));
      const added = log.slice(single);
      expect(added.map((entry) => entry.database)).toEqual([OTHER, OTHER]);

      const pro = [count(HOME, "plan = 'Pro'"), count(OTHER, "plan = 'Pro'")];
      await until(async () => (await text(table)).includes("Δ"));
      const cells = await table.locator("tr", { hasText: "Pro" }).locator("td").allTextContents();
      expect(cells.slice(1, 3).map((cell) => cell.trim())).toEqual(pro.map(String));
      expect(cells[3].replace("−", "-")).toContain(String(pro[1] - pro[0]));

      const before = log.length;
      await bar.getByRole("button", { name: "Dash-Vergleich", exact: true }).click();
      await until(async () => !(await text(stat)).includes("Dash-Vergleich"));
      await bar.getByRole("button", { name: "Dash-Vergleich", exact: true }).click();
      await until(async () => (await text(stat)).includes(String(other)));
      expect(log.length).toBe(before);

      await bar.getByRole("button", { name: "Dash-Vergleich entfernen" }).click();
      await until(async () => (await bar.getByRole("button", { pressed: true }).count()) === 0);
      await until(async () => !(await text(table)).includes("Δ"));
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  120_000,
);
