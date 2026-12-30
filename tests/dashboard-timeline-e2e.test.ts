import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";
import { salesDashboard } from "./fixtures/dashboard-sales";
import { ensureSeeded, PSQL, postgresUrl } from "./fixtures/psql-lab";

const BASE = process.env.L8DB_DASH_URL ?? "http://localhost:1420";
const DB = "l8db_dash_sales";
const SHOTS = process.env.L8DB_DASH_SHOTS;

function rows(sql: string): Record<string, unknown>[] {
  const query = `select coalesce(json_agg(row_to_json(q)), '[]') from (${sql.replace(/;\s*$/, "")}) q`;
  return JSON.parse(execFileSync(PSQL, ["-d", DB, "-Atqc", query], { encoding: "utf8" }));
}

test.skipIf(!process.env.L8DB_DASH_E2E)(
  "sales dashboard gets the quiet template, timeline and outline on real Postgres",
  async () => {
    ensureSeeded(DB, "public.orders", `${import.meta.dir}/fixtures/dashboard-sales-seed.sql`);
    const log: string[] = [];
    const errors: string[] = [];
    const answer = (cmd: string, args: Record<string, string>) => {
      if (cmd === "list_providers") return [];
      if (cmd === "organization_policy") return { managed: false, settings: {} };
      if (cmd === "list_databases") return [DB];
      if (cmd === "list_schemas") return ["public"];
      if (cmd !== "execute_query") return null;
      log.push(args.sql);
      const found = rows(args.sql);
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
              connectionString: postgresUrl(DB),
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
        state: { dashboards: [salesDashboard(DB)], active: { c1: "sales" } },
        version: 2,
      },
    };
    const browser = await chromium.launch(process.env.L8DB_CHROME ? { channel: "chrome" } : {});
    try {
      const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
      const shot = async (name: string) => {
        if (!SHOTS) return;
        mkdirSync(SHOTS, { recursive: true });
        await page.screenshot({ path: `${SHOTS}/${name}.png` });
      };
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
window.__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" }, windows: [{label:"main"}], webviews: [{label:"main", windowLabel:"main"}] },
  transformCallback: (cb) => { const id = Math.floor(Math.random()*1e9); window["_" + id] = cb; return id; },
  convertFileSrc: (p) => p, plugins: {},
  invoke: async (cmd, args) => { const r = await window.__db(cmd, args ?? {}); if (r && r.__error) throw r.__error; return r; }
};
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
for (const [key, value] of Object.entries(${JSON.stringify(stored)})) localStorage.setItem(key, JSON.stringify(value));
`);
      const settled = async () => {
        await page.waitForFunction(
          () => !document.querySelector('.dashboard-canvas [data-slot="skeleton"]'),
        );
        await page.waitForTimeout(900);
      };
      await page.goto(`${BASE}/dashboard`);
      await page.locator('[data-widget-id="w0"] .dashboard-widget-value').waitFor();
      await settled();
      await shot("1-standard");
      expect(await page.getByRole("slider", { name: "Zeitraum für alle Charts" }).count()).toBe(0);

      const before = log.length;
      await page.getByRole("button", { name: "Design", exact: true }).click();
      await page.getByRole("button", { name: "Ruhig", exact: true }).click();
      await shot("2-design");
      await page
        .getByRole("button", { name: "Übernehmen", exact: true })

        .click();
      const strip = page.getByRole("slider", { name: "Zeitraum für alle Charts" });
      const outline = page.getByRole("complementary", { name: "Dashboard-Übersicht" });
      await strip.waitFor();
      await outline.waitFor();
      await settled();
      await shot("3-ruhig");
      const area = page.locator('[data-widget-id="w4"]');
      expect(await area.textContent()).not.toContain("T00:00:00");
      expect(
        await page.locator('[data-widget-id="w0"] path[stroke="var(--dash-compare)"]').count(),
      ).toBe(1);
      expect(log.length - before).toBe(1);
      expect(await strip.locator("[data-month]").count()).toBe(24);
      expect(await outline.getByRole("listitem").count()).toBe(10);

      const box = await strip.boundingBox();
      if (!box) throw new Error("Zeitleiste fehlt");
      const x = (index: number) => box.x + (box.width * (index + 0.5)) / 24;
      await page.mouse.move(x(14), box.y + 15);
      await page.mouse.down();
      await page.mouse.move(x(17), box.y + 15, { steps: 5 });
      await page.mouse.up();
      await page.mouse.move(400, 700);
      await settled();
      await shot("4-zeitraum");
      const months = await strip
        .locator("[data-active]")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-month")));
      expect(months).toHaveLength(4);
      const [{ total }] = rows(
        `select sum(o.total) as total from public.orders o join public.customers c on c.id = o.customer_id where c.country = 'DE' and to_char(o.created_at, 'YYYY-MM') between '${months[0]}' and '${months[3]}'`,
      );
      expect(await page.locator('[data-widget-id="w5"]').textContent()).toContain(
        Number(total).toLocaleString("de-DE", { maximumFractionDigits: 2 }),
      );

      await strip.focus();
      await page.keyboard.press("ArrowRight");
      expect(await strip.locator("[data-active]").first().getAttribute("data-month")).not.toBe(
        months[0],
      );
      await page.keyboard.press("Escape");
      expect(await strip.locator("[data-active]").count()).toBe(0);
      await settled();

      await outline.getByRole("button", { name: /Wann bestellt wird/ }).click();
      await page.waitForTimeout(1500);
      const target = await page.locator('[data-widget-id="w9"]').boundingBox();
      expect((target?.y ?? 9999) + (target?.height ?? 0)).toBeLessThanOrEqual(1000);
      await settled();
      await shot("5-unten");
      await page.emulateMedia({ colorScheme: "dark" });
      await page.evaluate(() => document.documentElement.classList.add("dark"));
      await page.locator('[data-widget-id="w0"]').scrollIntoViewIfNeeded();
      await settled();
      await shot("6-dunkel");
      await page.evaluate(() => document.documentElement.classList.remove("dark"));
      await outline.getByRole("button", { name: "Präsentieren" }).click();
      await outline.waitFor({ state: "hidden" });
      expect(await strip.isVisible()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  90000,
);
