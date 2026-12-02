import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { chromium, type Page, webkit } from "playwright";
import { POSTGRES_CAPABILITIES } from "../src/lib/providers";
import { seedApp } from "./fixtures/perf-app";

const ENABLED = Boolean(process.env.L8DB_PACKAGE_FOCUS_BROWSER);
const WEBKIT = process.env.L8DB_PACKAGE_FOCUS_BROWSER === "webkit";
const DIST = process.env.L8DB_PERF_DIST ?? "dist";
const ROUNDS = 5;
const FOCUS_BUDGET_MS = Number(process.env.L8DB_PACKAGE_FOCUS_MS ?? 600);

async function editorFocused(page: Page) {
  return page.evaluate(() => Boolean(document.activeElement?.closest(".monaco-editor")));
}

test.skipIf(!ENABLED)(
  "Package öffnen setzt den Fokus in den Package-Editor",
  async () => {
    if (!(await Bun.file(`${DIST}/index.html`).exists()))
      throw new Error(`${DIST} fehlt – vorher 'bun run build' ausführen.`);
    const server = Bun.serve({
      port: 0,
      fetch: async (request) => {
        const pathname = new URL(request.url).pathname;
        const file = Bun.file(resolve(DIST, pathname.replace(/^\//, "")));
        if (pathname !== "/" && (await file.exists())) return new Response(file);
        return new Response(Bun.file(`${DIST}/index.html`), {
          headers: { "Content-Type": "text/html" },
        });
      },
    });
    const browser = await (WEBKIT ? webkit : chromium).launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route(
        (url) => url.hostname !== "localhost",
        (route) => route.fulfill({ contentType: "text/html", body: "" }),
      );
      await seedApp(page, 20, { rows: 5, columns: 3 });
      await page.addInitScript(
        ({ capabilities, packages }) => {
          const internals = (window as unknown as { __TAURI_INTERNALS__: Record<string, unknown> })
            .__TAURI_INTERNALS__;
          const base = internals.invoke as (command: string, args?: unknown) => Promise<unknown>;
          const counts = new Map<string, number>();
          Object.assign(window, { __counts: counts });
          const body = (name: string) =>
            `PACKAGE BODY ${name} AS\n${Array.from(
              { length: 400 },
              (_, i) => `  PROCEDURE p_${i} IS\n  BEGIN\n    NULL;\n  END;\n`,
            ).join("")}END;`;
          internals.invoke = async (command: string, args?: unknown) => {
            counts.set(command, (counts.get(command) ?? 0) + 1);
            switch (command) {
              case "list_providers":
                return [
                  {
                    id: "oracle",
                    name: "Oracle",
                    group: "Enterprise",
                    kind: "oracle",
                    default_port: 1521,
                    file_based: false,
                    url_schemes: ["oracle"],
                    placeholder: "",
                    hint: "",
                    hosts: [],
                    driver: { type: "builtin" },
                    capabilities,
                    driver_status: {
                      available: true,
                      detail: "",
                      install: [],
                      install_command: null,
                    },
                  },
                ];
              case "list_functions":
                return Array.from({ length: packages + 50 }, (_, i) => {
                  if (i >= packages) {
                    const name = `FN_${String(i - packages).padStart(4, "0")}`;
                    return {
                      schema: "APP",
                      name,
                      identity_args: "P_ID NUMBER",
                      return_type: "NUMBER",
                      language: "PLSQL",
                      oid: `APP.${name}`,
                    };
                  }
                  const name = `PKG_${String(i).padStart(4, "0")}`;
                  return {
                    schema: "APP",
                    name,
                    identity_args: "",
                    return_type: "PACKAGE",
                    language: "PLSQL",
                    oid: `APP.${name}`,
                  };
                });
              case "list_procedures":
                return Array.from({ length: 50 }, (_, i) => {
                  const name = `PRC_${String(i).padStart(4, "0")}`;
                  return {
                    schema: "APP",
                    name,
                    identity_args: "P_ID NUMBER",
                    return_type: "",
                    language: "PLSQL",
                    oid: `APP.${name}`,
                  };
                });
              case "list_triggers":
                return [
                  {
                    trigger_name: "TRG_AUDIT",
                    table_schema: "APP",
                    table_name: "ORDERS",
                    event: "INSERT",
                    timing: "BEFORE",
                    orientation: "ROW",
                    function_schema: "",
                    function_name: "",
                    enabled: "ENABLED",
                    definition:
                      "CREATE OR REPLACE TRIGGER TRG_AUDIT\nBEFORE INSERT ON ORDERS\nFOR EACH ROW\nBEGIN\n  NULL;\nEND;",
                  },
                ];
              case "list_invalid_objects":
              case "list_compile_errors":
                return [];
              case "get_function_definition": {
                const oid = String((args as { oid?: string })?.oid ?? "");
                const name = oid.split(".")[1] ?? "PKG";
                if (/FN_|PRC_/.test(oid))
                  return `CREATE OR REPLACE ${oid.includes("FN_") ? "FUNCTION" : "PROCEDURE"} ${name} IS\nBEGIN\n  NULL;\nEND;`;
                return oid.toLowerCase().includes("spec")
                  ? `PACKAGE ${name} AS\n  PROCEDURE p_0;\nEND;`
                  : body(name);
              }
              default:
                return base(command, args);
            }
          };
        },
        {
          capabilities: {
            ...POSTGRES_CAPABILITIES,
            extensions: false,
            synonyms: true,
            invalid_objects: true,
            compile_objects: true,
            materialized_views: false,
          },
          packages: 300,
        },
      );
      await page.addInitScript(() => {
        const raw = localStorage.getItem("l8db.connections");
        if (!raw) return;
        const parsed = JSON.parse(raw);
        parsed.state.connections[0].kind = "oracle";
        parsed.state.connections[0].connectionString = "oracle://app@localhost:1521/FREEPDB1";
        localStorage.setItem("l8db.connections", JSON.stringify(parsed));
        localStorage.setItem(
          "l8db.db-selection",
          JSON.stringify({ state: { database: "FREEPDB1", schema: "APP" }, version: 0 }),
        );
      });
      await page.goto(`http://localhost:${server.port}/`);

      const packagesTab = page.locator('[data-slot="tabs-trigger"][aria-label="Packages"]');
      await packagesTab.waitFor({ timeout: 15000 });
      await packagesTab.click();
      const row = (name: string) =>
        page.locator('[data-sidebar="menu-button"]').filter({ hasText: new RegExp(`^${name}$`) });

      const latencies: number[] = [];
      for (let round = 0; round < ROUNDS; round++) {
        const name = `PKG_${String(round).padStart(4, "0")}`;
        const started = performance.now();
        await row(name).click({ timeout: 3000 });
        await page.waitForFunction(
          () => Boolean(document.activeElement?.closest(".monaco-editor")),
          undefined,
          { timeout: 5000 },
        );
        latencies.push(performance.now() - started);
        await page.getByRole("button", { name: "Kompilieren" }).waitFor();
        await page.getByRole("button", { name: "Bearbeiten" }).waitFor();
      }

      for (const [tab, name] of [
        ["Funktionen", "FN_0003"],
        ["Prozeduren", "PRC_0004"],
      ] as const) {
        await page.locator(`[data-slot="tabs-trigger"][aria-label="${tab}"]`).click();
        const started = performance.now();
        await page
          .locator('[data-sidebar="menu-button"]')
          .filter({ hasText: new RegExp(`^${name}\\(`) })
          .click();
        await page.getByRole("button", { name: "Kompilieren" }).waitFor({ timeout: 5000 });
        await page.waitForFunction(
          (expected) =>
            Boolean(
              document.activeElement?.closest(".monaco-editor")?.textContent?.includes(expected),
            ),
          name,
          { timeout: 5000 },
        );
        latencies.push(performance.now() - started);
        await page.getByRole("button", { name: "Bearbeiten" }).click();
        await page.waitForFunction(
          () => Boolean(document.activeElement?.closest(".monaco-editor")),
          undefined,
          { timeout: 2000 },
        );
        await page.keyboard.type(`${name}_edit`);
        await page.getByText(`${name}_edit`).first().waitFor({ timeout: 2000 });
        await page.getByRole("button", { name: "Entwurf verwerfen" }).click();
      }
      await page.locator('[data-slot="tabs-trigger"][aria-label="Views"]').click();
      await page
        .locator('[data-sidebar="menu-button"]')
        .filter({ hasText: /^v_table_0002$/ })
        .click();
      await page.getByRole("tab", { name: "Definition" }).click();
      const viewStarted = performance.now();
      await page.waitForFunction(
        () =>
          Boolean(
            document.activeElement?.closest(".monaco-editor")?.textContent?.includes("table_0002"),
          ),
        undefined,
        { timeout: 5000 },
      );
      latencies.push(performance.now() - viewStarted);
      await page.keyboard.type("view_edit");
      await page.getByText("view_edit").first().waitFor({ timeout: 2000 });

      await page.locator('[data-sidebar="menu-button"]').first().focus();
      const triggerStarted = performance.now();
      await page.evaluate(() => {
        history.pushState({}, "", "/triggers/APP/ORDERS/TRG_AUDIT");
        dispatchEvent(new PopStateEvent("popstate"));
      });
      await page.waitForFunction(
        () =>
          Boolean(
            document.activeElement?.closest(".monaco-editor")?.textContent?.includes("TRG_AUDIT"),
          ),
        undefined,
        { timeout: 5000 },
      );
      latencies.push(performance.now() - triggerStarted);
      await page.keyboard.type("trigger_edit");
      await page.getByText("trigger_edit").first().waitFor({ timeout: 2000 });

      await page.locator('[data-slot="tabs-trigger"][aria-label="Packages"]').click();

      await page.getByRole("button", { name: "Neue Abfrage öffnen" }).click();
      await page.waitForFunction(
        () => Boolean(document.activeElement?.closest(".monaco-editor")),
        undefined,
        { timeout: 5000 },
      );
      await page.keyboard.type("BEGIN PKG_0007.P_0; END;");
      for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowLeft");
      await page.waitForTimeout(1000);
      const fromQuery = performance.now();
      await page.keyboard.press("F12");
      await page.getByRole("button", { name: "Kompilieren" }).waitFor({ timeout: 5000 });
      await page.waitForFunction(
        () =>
          Boolean(document.activeElement?.closest(".monaco-editor")) &&
          !document.activeElement
            ?.closest(".monaco-editor")
            ?.textContent?.includes("BEGIN PKG_0007"),
        undefined,
        { timeout: 5000 },
      );
      latencies.push(performance.now() - fromQuery);

      await page.getByRole("button", { name: "Bearbeiten" }).click();
      await page.waitForFunction(
        () => Boolean(document.activeElement?.closest(".monaco-editor")),
        undefined,
        { timeout: 2000 },
      );
      const before = await page.evaluate(
        () => document.querySelector(".monaco-editor .current-line")?.getBoundingClientRect().top,
      );
      await page.keyboard.type("fokus_ok");
      await page.getByText("fokus_ok").first().waitFor({ timeout: 2000 });
      expect(
        await page.evaluate(
          () => document.querySelector(".monaco-editor .current-line")?.getBoundingClientRect().top,
        ),
      ).toBe(before);
      expect(await editorFocused(page)).toBe(true);

      const sorted = [...latencies].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
      const editors = await page.locator(".monaco-editor").count();
      const counts = await page.evaluate(() =>
        Object.fromEntries((window as unknown as { __counts: Map<string, number> }).__counts),
      );
      console.log(
        `package-focus ${WEBKIT ? "webkit" : "chromium"}: Median ${median.toFixed(0)} ms, p95 ${p95.toFixed(0)} ms, Editoren ${editors}, Definitionen ${counts.get_function_definition}`,
      );
      expect(median).toBeLessThanOrEqual(FOCUS_BUDGET_MS);
      expect(p95).toBeLessThanOrEqual(FOCUS_BUDGET_MS * 2);
      expect(counts.get_function_definition).toBeLessThanOrEqual((ROUNDS + 1) * 2 + 2);
      expect(errors.filter((message) => !message.startsWith("ResizeObserver loop"))).toEqual([]);
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  120000,
);
