import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { chromium, type Page } from "playwright";
import { reportScenario } from "../scripts/performance-report";
import { seedApp } from "./fixtures/perf-app";

const DIST = resolve(process.env.L8DB_PERF_DIST ?? "dist");
const TABLES = 6_000;
const FUNCTIONS = 500;

async function heapMb(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  for (let i = 0; i < 3; i++) await cdp.send("HeapProfiler.collectGarbage");
  const usage = await cdp.send("Runtime.getHeapUsage");
  await cdp.detach();
  return usage.usedSize / 1024 / 1024;
}

async function until(page: Page, run: () => Promise<unknown>, done: string) {
  const start = await page.evaluate(() => performance.now());
  await run();
  const handle = await page.waitForFunction(`Boolean(${done})`, undefined, {
    timeout: 120000,
    polling: "raf",
  });
  await handle.dispose();
  return (await page.evaluate(() => performance.now())) - start;
}

function serveDist() {
  return Bun.serve({
    port: 0,
    fetch: async (request) => {
      const pathname = new URL(request.url).pathname;
      const file = Bun.file(resolve(DIST, pathname.replace(/^\//, "")));
      if (pathname !== "/" && (await file.exists())) return new Response(file);
      return new Response(Bun.file(resolve(DIST, "index.html")), {
        headers: { "Content-Type": "text/html" },
      });
    },
  });
}

async function pickTarget(page: Page, schema: string) {
  await page.getByRole("button", { name: /^Ziel:/ }).click();
  const picker = page.getByRole("dialog");
  await picker.getByRole("combobox", { name: "Ziel: Verbindung" }).click();
  await page.getByRole("option", { name: "perf", exact: true }).click();
  await picker.getByRole("combobox", { name: "Ziel: Schema" }).click();
  await page.getByRole("option", { name: schema, exact: true }).click();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
}

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  "Schema-Vergleich mit 6000 Tabellen und 1 % Abweichung rendert und reagiert begrenzt",
  async () => {
    const server = serveDist();
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    page.setDefaultTimeout(120000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await seedApp(page, 2, { rows: 2, columns: 2 }, "pw", 2);
      await page.addInitScript(
        ({ tables, functions }) => {
          const host = window as unknown as {
            __TAURI_INTERNALS__: {
              invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
            };
          };
          const catalog = (schema: string, drift: boolean) => {
            const objects: unknown[] = [];
            for (let index = 0; index < tables; index++) {
              const name = `t_${index}`;
              const type = drift && index % 100 === 3 ? "character varying(99)" : "text";
              objects.push(
                {
                  object_type: "table",
                  name,
                  parent: null,
                  ddl: `CREATE TABLE ${schema}.${name} (\n  id integer NOT NULL,\n  name ${type}\n)`,
                  attributes: {},
                },
                {
                  object_type: "column",
                  name: "id",
                  parent: name,
                  ddl: "id integer NOT NULL",
                  attributes: { type: "integer", nullable: "NO" },
                },
                {
                  object_type: "column",
                  name: "name",
                  parent: name,
                  ddl: `name ${type}`,
                  attributes: { type, nullable: "YES" },
                },
                {
                  object_type: "constraint",
                  name: `${name}_pkey`,
                  parent: name,
                  ddl: `ALTER TABLE ${schema}.${name} ADD CONSTRAINT ${name}_pkey PRIMARY KEY (id)`,
                  attributes: { kind: "P", definition: "PRIMARY KEY (id)" },
                },
              );
            }
            for (let index = 0; index < functions; index++) {
              const body = Array.from(
                { length: 200 },
                (_, line) => `  UPDATE ${schema}.t_${line} SET name = 'x' WHERE id = ${line};`,
              ).join("\n");
              objects.push({
                object_type: "function",
                name: `f_${index}()`,
                parent: null,
                ddl: `CREATE OR REPLACE FUNCTION ${schema}.f_${index}()\n RETURNS void\n LANGUAGE plpgsql\nAS $function$\nBEGIN\n${body}\n${drift && index % 100 === 5 ? "  -- drift\n" : ""}END;\n$function$`,
                attributes: {},
                depends_on: [],
              });
            }
            return objects;
          };
          const invoke = host.__TAURI_INTERNALS__.invoke;
          host.__TAURI_INTERNALS__.invoke = async (command, args) => {
            if (command !== "schema_catalog") return invoke(command, args);
            const schema = String(args?.schema);
            return catalog(schema, schema !== "public");
          };
        },
        { tables: TABLES, functions: FUNCTIONS },
      );
      await page.goto(`http://localhost:${server.port}/schema-compare`);
      await page.getByRole("button", { name: /^Quelle: perf/ }).waitFor();
      await pickTarget(page, "schema_0");
      const heapBefore = await heapMb(page);
      const compareMs = await until(
        page,
        () => page.getByRole("button", { name: "Vergleichen", exact: true }).click(),
        `document.querySelector('[role=tree] [role=treeitem]')`,
      );
      const domItems = await page.locator("[role=tree] [role=treeitem]").count();
      const heapAfter = await heapMb(page);
      const group = page.getByRole("checkbox", { name: /^Spalten auswählen/ }).first();
      const toggles: number[] = [];
      for (let round = 0; round < 4; round++) {
        const checked = await group.getAttribute("aria-checked");
        toggles.push(
          await until(
            page,
            () => group.click(),
            `document.querySelector('[aria-label^="Spalten auswählen"]')?.getAttribute('aria-checked') !== ${JSON.stringify(checked)}`,
          ),
        );
      }
      const item = page.locator("[role=tree] [role=treeitem][aria-selected]").nth(3);
      const activateMs = await until(
        page,
        () => item.click(),
        `document.querySelector('[role=tree] [role=treeitem][aria-selected=true]')`,
      );
      toggles.sort((a, b) => a - b);
      const values = {
        tables: TABLES,
        functions: FUNCTIONS,
        compareMs: Math.round(compareMs),
        domTreeItems: domItems,
        heapGrowthMb: Math.round(heapAfter - heapBefore),
        groupToggleMedianMs: Math.round(toggles[2]),
        groupToggleMaxMs: Math.round(toggles[3]),
        activateMs: Math.round(activateMs),
      };
      console.log(`perf schema-compare-browser: ${JSON.stringify(values)}`);
      await reportScenario("schema-compare-browser-6k", values);
      expect(errors).toEqual([]);
      expect(domItems).toBeLessThan(200);
      expect(compareMs).toBeLessThan(15_000);
      expect(toggles[3]).toBeLessThan(1_000);
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  300_000,
);
