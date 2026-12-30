import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { chromium, webkit } from "playwright";
import type { Dashboard } from "../../src/lib/dashboards";
import { ensureSeeded, PSQL, postgresUrl } from "./psql-lab";

const BASE = process.env.L8DB_DASH_URL ?? "http://localhost:1420";
const SHOTS = process.env.L8DB_DASH_SHOTS;
export const SALES_DB = "l8db_dash_sales";

export function salesRows(sql: string): Record<string, unknown>[] {
  const query = `select coalesce(json_agg(row_to_json(q)), '[]') from (${sql.replace(/;\s*$/, "")}) q`;
  return JSON.parse(execFileSync(PSQL, ["-d", SALES_DB, "-Atqc", query], { encoding: "utf8" }));
}

export async function openSalesDashboard(
  dashboard: Dashboard,
  {
    base = BASE,
    commands = {},
  }: {
    base?: string;
    commands?: Record<string, (args: Record<string, unknown>) => unknown>;
  } = {},
) {
  ensureSeeded(SALES_DB, "public.orders", `${import.meta.dir}/dashboard-sales-seed.sql`);
  const log: string[] = [];
  const errors: string[] = [];
  const answer = (cmd: string, args: Record<string, string>) => {
    if (commands[cmd]) return commands[cmd](args);
    if (cmd === "list_providers") return [];
    if (cmd === "organization_policy") return { managed: false, settings: {} };
    if (cmd === "list_databases") return [SALES_DB];
    if (cmd === "list_schemas") return ["public"];
    if (cmd !== "execute_query") return null;
    log.push(args.sql);
    const found = salesRows(args.sql);
    return {
      columns: Object.keys(found[0] ?? {}),
      rows: found,
      rows_affected: null,
      execution_time_ms: 1,
    };
  };
  const stored = {
    "l8db.settings": {
      state: { tourFinished: true, onboardingDone: true, usageMetricsAsked: 4 },
      version: 0,
    },
    "l8db.connections": {
      state: {
        connections: [
          {
            id: "c1",
            name: "Shop",
            kind: "postgres",
            connectionString: postgresUrl(SALES_DB),
            sslMode: "disable",
          },
        ],
        activeId: "c1",
        favoriteServerKeys: [],
        serverOrder: [],
      },
      version: 0,
    },
    "l8db-dashboards": {
      state: { dashboards: [dashboard], active: { c1: dashboard.id } },
      version: 2,
    },
  };
  const browser = process.env.L8DB_DASH_WEBKIT
    ? await webkit.launch()
    : await chromium.launch(process.env.L8DB_CHROME ? { channel: "chrome" } : {});
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction("__db", (cmd: string, args: Record<string, string>) => {
    try {
      return answer(cmd, args);
    } catch (error) {
      errors.push(String(error));
      return { __error: String(error) };
    }
  });
  await page.addInitScript(`
if (window.top === window) {
window.__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" }, windows: [{label:"main"}], webviews: [{label:"main", windowLabel:"main"}] },
  transformCallback: (cb) => { const id = Math.floor(Math.random()*1e9); window["_" + id] = cb; return id; },
  convertFileSrc: (p) => p, plugins: {},
  invoke: async (cmd, args) => { const r = await window.__db(cmd, args ?? {}); if (r && r.__error) throw r.__error; return r; }
};
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
for (const [key, value] of Object.entries(${JSON.stringify(stored)})) localStorage.setItem(key, JSON.stringify(value));
}
`);
  await page.goto(`${base}/dashboard`);
  return {
    browser,
    page,
    log,
    errors,
    shot: async (name: string) => {
      if (!SHOTS) return;
      mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: `${SHOTS}/${name}.png` });
    },
  };
}
