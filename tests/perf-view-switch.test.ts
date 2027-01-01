import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { chromium, type Page, webkit } from "playwright";
import { reportScenario } from "../scripts/performance-report";
import { seedApp } from "./fixtures/perf-app";
import {
  appRequestSnapshot,
  installAppRequestProbe,
  requestsSince,
} from "./fixtures/perf-app-requests";

const enabled = Boolean(process.env.L8DB_PERF_APP);
const ENGINE = process.env.L8DB_PERF_ENGINE === "webkit" ? "webkit" : "chromium";

type State = { tab: string; rows: number; table: string; placeholder: boolean; text: number };

async function openApp(): Promise<{ page: Page; errors: string[]; close: () => Promise<void> }> {
  const dist = resolve(process.env.L8DB_PERF_DIST ?? "dist");
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const asset = Bun.file(resolve(dist, path.slice(1)));
      return new Response(
        path !== "/" && (await asset.exists()) ? asset : Bun.file(resolve(dist, "index.html")),
      );
    },
  });
  const browser = await (ENGINE === "webkit" ? webkit : chromium).launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await seedApp(page, 200, { rows: 500, columns: 24 });
  await page.addInitScript(() => {
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: {
          invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
        };
      }
    ).__TAURI_INTERNALS__;
    const invoke = internals.invoke;
    const saved = JSON.parse(localStorage.getItem("l8db.connections") ?? "{}");
    if (saved.state.connections.length === 1) {
      saved.state.connections.push({
        ...saved.state.connections[0],
        id: "second",
        name: "second",
        connectionString: "postgresql://leon@localhost:5433/second_db",
      });
      localStorage.setItem("l8db.connections", JSON.stringify(saved));
    }
    internals.invoke = async (command, args) => {
      if (command === "load_secret" && /^(perf|second)$/.test(String(args?.account))) return "pw";
      if (command === "test_connection_string")
        await new Promise((done) =>
          setTimeout(done, (window as unknown as { __testDelay?: number }).__testDelay ?? 0),
        );
      const result = await invoke(command, args);
      if (JSON.stringify(args ?? {}).includes("second_db"))
        return JSON.parse(
          JSON.stringify(result)
            .replaceAll("table_0", "other_0")
            .replaceAll("l8db_perf", "second_db"),
        );
      if (command !== "fetch_table_rows") return result;
      const data = result as { rows: Record<string, unknown>[] };
      return { ...data, rows: data.rows.map((row) => ({ ...row, col_1: String(args?.table) })) };
    };
  });
  await installAppRequestProbe(page);
  await page.goto(`http://localhost:${server.port}/`);
  await page.locator('a[data-name="table_0000"]').waitFor();
  await page.waitForTimeout(1500);
  return {
    page,
    errors,
    close: async () => {
      await browser.close();
      server.stop(true);
    },
  };
}

function recordStates(page: Page) {
  return page.evaluate(() => {
    const states: State[] = [];
    Object.assign(window, { __states: states });
    const read = (): State => {
      const content = document.querySelector('[data-slot="change-surface"]');
      const rows = content?.querySelectorAll("tbody tr[data-index]") ?? [];
      return {
        tab:
          document
            .querySelector('header[data-focus-region="tabs"] [role="tab"][aria-selected="true"]')
            ?.getAttribute("title") ?? "",
        rows: rows.length,
        table: rows[0]?.textContent?.match(/table_\d+/)?.[0] ?? "",
        placeholder: Boolean(
          document.querySelector(
            '[data-slot="change-surface"] [data-slot="skeleton"], [role="status"] .motion-safe\\:animate-spin',
          ),
        ),
        text: content?.textContent?.length ?? 0,
      };
    };
    states.push(read());
    new MutationObserver(() => {
      const next = read();
      if (JSON.stringify(states.at(-1)) !== JSON.stringify(next)) states.push(next);
    }).observe(document.body, { childList: true, subtree: true, attributes: true });
  });
}

const takeStates = (page: Page) =>
  page.evaluate(() => {
    const { __states } = window as unknown as { __states: State[] };
    return __states.splice(0, __states.length - 1);
  });

const tab = (page: Page, name: string) =>
  page.locator(`header[data-focus-region="tabs"] [role="tab"][title="${name}"]`);

test.skipIf(!enabled)(
  "geladene Tabellen erscheinen in einem Schritt: ohne Leerbild, ohne Skelett, ohne Abfrage",
  async () => {
    const app = await openApp();
    try {
      const { page } = app;
      const names = ["table_0001", "table_0002", "table_0003"];
      for (const name of names) {
        await page.locator(`a[data-name="${name}"]`).click();
        await page.getByText(name, { exact: true }).last().waitFor();
        await page.locator('tbody tr[data-index="15"]').waitFor();
        await page.waitForTimeout(300);
      }
      const before = await appRequestSnapshot(page);
      await recordStates(page);
      const steps: number[] = [];
      for (const name of [...names, ...names]) {
        await tab(page, name).click();
        await page.waitForTimeout(300);
        const states = (await takeStates(page)).concat();
        const last = await page.evaluate(
          () => (window as unknown as { __states: State[] }).__states[0],
        );
        states.push(last);
        for (const state of states) {
          expect(state.placeholder).toBe(false);
          expect(state.rows).toBeGreaterThan(15);
          expect(state.table).toBe(state.tab);
        }
        expect(last.tab).toBe(name);
        steps.push(new Set(states.map((state) => `${state.tab} ${state.rows}`)).size);
      }
      const requests = requestsSince(before, await appRequestSnapshot(page));
      await reportScenario(`view-switch-loaded-${ENGINE}`, {
        switches: steps.length,
        steps,
        databaseRequests: requests.databaseRequests,
      });
      expect(Math.max(...steps)).toBeLessThanOrEqual(2);
      expect(requests.databaseRequests).toBe(0);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60_000,
);

test.skipIf(!enabled)(
  "neue Tabelle fragt ihre Zeilen genau einmal und schon vor dem Aufbau der Ansicht ab",
  async () => {
    const app = await openApp();
    try {
      const { page } = app;
      await page.evaluate(() => {
        const state = window as unknown as {
          __early: boolean[];
          __TAURI_INTERNALS__: { invoke: (command: string, args?: unknown) => Promise<unknown> };
        };
        state.__early = [];
        const { invoke } = state.__TAURI_INTERNALS__;
        state.__TAURI_INTERNALS__.invoke = (command, args) => {
          if (command === "fetch_table_rows")
            state.__early.push(!document.querySelector('[data-tour="table-toolbar"]'));
          return invoke(command, args);
        };
      });
      const home = page.locator('nav[aria-label="Bereiche"] a[aria-label="Übersicht"]');
      for (const name of ["table_0001", "table_0002", "table_0003"]) {
        await page.locator(`a[data-name="${name}"]`).click();
        await page.locator('tbody tr[data-index="15"]').waitFor();
        await home.click();
        await page.locator('[aria-label="Datenbank-Atlas"]').waitFor();
      }
      const early = await page.evaluate(
        () => (window as unknown as { __early: boolean[] }).__early,
      );
      await reportScenario(`view-switch-new-table-${ENGINE}`, { requests: early.length, early });
      expect(early).toEqual([true, true, true]);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60_000,
);

test.skipIf(!enabled)(
  "Verbindungswechsel zeigt kein Leerbild, keine alte Startseite und mischt keine Daten",
  async () => {
    const app = await openApp();
    try {
      const { page } = app;
      const row = page.locator('tbody tr[data-index="15"]');
      const pick = async (name: string) => {
        await page.locator('[data-slot="sidebar"] button').first().click();
        await page.getByText("Verbindungen verwalten").waitFor();
        await page.evaluate(() => {
          const states: string[] = [];
          Object.assign(window, { __switch: states });
          new MutationObserver(() => {
            const home = document.querySelector('[data-tour="dashboard"]');
            const state = [
              home?.querySelector("h1")?.textContent ?? "",
              document.querySelector("a[data-name]")?.getAttribute("data-name") ?? "",
              home?.querySelector('[aria-label^="table_0"], [aria-label^="other_0"]')?.ariaLabel ??
                "",
            ]
              .map((part) => part.slice(0, 7))
              .join("|");
            if (states.at(-1) !== state) states.push(state);
          }).observe(document.body, { childList: true, subtree: true, attributes: true });
        });
        await page.getByText(name, { exact: true }).last().click();
        await page.locator(`main h1:text-is("${name}")`).waitFor();
        await page.waitForTimeout(500);
        return page.evaluate(() => (window as unknown as { __switch: string[] }).__switch);
      };
      await page.locator('a[data-name="table_0001"]').click();
      await row.waitFor();
      const first = await pick("second");
      await page.locator('a[data-name="other_0001"]').click();
      await row.waitFor();
      const back = await pick("perf");
      await reportScenario(`view-switch-connection-${ENGINE}`, { first, back });
      const onlyFrom = (states: string[], title: string, prefix: string) => {
        expect(states).not.toContain("||");
        const shown = states.filter((state) => !state.startsWith("|"));
        expect(shown.length).toBeGreaterThan(0);
        for (const state of shown) {
          const [heading, sidebar, tile] = state.split("|");
          expect(heading).toBe(title);
          expect(sidebar === "" || sidebar.startsWith(prefix)).toBe(true);
          expect(tile === "" || tile.startsWith(prefix)).toBe(true);
        }
      };
      onlyFrom(first, "second", "other_0");
      onlyFrom(back, "perf", "table_0");
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60_000,
);

test.skipIf(!enabled)(
  "beim Verbindungswechsel getippter Text bleibt im Abfrage-Tab erhalten",
  async () => {
    const app = await openApp();
    try {
      const { page } = app;
      const pick = async (name: string) => {
        await page.locator('[data-slot="sidebar"] button').first().click();
        await page.getByText("Verbindungen verwalten").waitFor();
        await page.getByText(name, { exact: true }).last().click();
      };
      const lines = page.locator(".monaco-editor .view-lines");
      await page.locator('nav[aria-label="Bereiche"] a[aria-label="SQL-Arbeitsplatz"]').click();
      await lines.click();
      await page.evaluate(() => {
        const state = window as unknown as { __testDelay: number; __typed: string };
        state.__testDelay = 900;
        new MutationObserver(() => {
          const text = document.querySelector(".monaco-editor .view-lines")?.textContent;
          if (text) state.__typed = text;
        }).observe(document.body, { childList: true, subtree: true, characterData: true });
      });
      await pick("second");
      await lines.click();
      const heading = page.locator('main h1:text-is("second")');
      for (let index = 0; index < 60 && !(await heading.isVisible()); index++)
        await page.keyboard.type(String(index % 10), { delay: 25 });
      await heading.waitFor();
      const typed = await page.evaluate(() => (window as unknown as { __typed: string }).__typed);
      expect(typed.length).toBeGreaterThan(5);
      await pick("perf");
      await page.locator('main h1:text-is("perf")').waitFor();
      await page
        .locator('header[data-focus-region="tabs"] [data-tab-key^="query:"] [role="tab"]')
        .click();
      await lines.waitFor();
      await page.waitForTimeout(300);
      expect(await lines.textContent()).toStartWith(typed);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60_000,
);

test.skipIf(!enabled)(
  "Befehlspalette steht beim ersten Öffnen da, sobald ihr Code geladen ist",
  async () => {
    const app = await openApp();
    try {
      const { page } = app;
      const waited = page.evaluate(
        () =>
          new Promise<number>((done) => {
            new MutationObserver((_, observer) => {
              if (!document.querySelector('[role="dialog"] input')) return;
              observer.disconnect();
              const loaded = performance
                .getEntriesByType("resource")
                .filter((entry) => /\/search-palette-[^/]+\.js$/.test(entry.name))
                .map((entry) => (entry as PerformanceResourceTiming).responseEnd);
              done(performance.now() - Math.max(...loaded));
            }).observe(document.body, { childList: true, subtree: true });
          }),
      );
      await page.locator('button[aria-label^="Suchen"]').click();
      const waitedMs = await waited;
      await reportScenario(`view-switch-palette-${ENGINE}`, { waitedMs });
      expect(waitedMs).toBeLessThan(200);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60_000,
);

test.skipIf(!enabled)(
  "Abfrage und Tabelle wechseln ohne Leerbild, Skelett oder nachgereichte Zeilen",
  async () => {
    const app = await openApp();
    try {
      const { page } = app;
      await page.locator('a[data-name="table_0001"]').click();
      await page.locator('tbody tr[data-index="15"]').waitFor();
      await page.locator('nav[aria-label="Bereiche"] a[aria-label="SQL-Arbeitsplatz"]').click();
      await page.locator(".monaco-editor .view-lines").click();
      await page.keyboard.type("select perf_result");
      await page.keyboard.press(ENGINE === "webkit" ? "Meta+Enter" : "Control+Enter");
      await page.getByText("bucket 3", { exact: true }).waitFor();
      const query = page.locator(
        'header[data-focus-region="tabs"] [data-tab-key^="query:"] [role="tab"]',
      );
      const table = tab(page, "table_0001");
      const surface = (target: typeof query) =>
        target.evaluate(async (element: HTMLElement) => {
          const states: string[] = [];
          const read = () => {
            const content = document.querySelector('[data-slot="change-surface"]');
            const view = content?.querySelector('[data-tour="query-toolbar"]')
              ? "query"
              : content?.querySelector('[data-tour="table-toolbar"]')
                ? "table"
                : "empty";
            const rows = content?.querySelectorAll("tbody tr[data-index]").length ?? 0;
            const skeleton = content?.querySelector('[data-slot="skeleton"]') ? " skeleton" : "";
            return `${view} ${rows > 20 ? "many" : rows}${skeleton}`;
          };
          const observer = new MutationObserver(() => {
            const state = read();
            if (states.at(-1) !== state) states.push(state);
          });
          observer.observe(document.body, { childList: true, subtree: true, attributes: true });
          element.click();
          await new Promise((done) => setTimeout(done, 700));
          observer.disconnect();
          return states;
        });
      await surface(table);
      await surface(query);
      const toTable = await surface(table);
      const toQuery = await surface(query);
      const isolated = await page
        .locator('main [data-focus-region="content"] [data-focus-region="content"]')
        .evaluate((element) => {
          const hull = element.parentElement?.getBoundingClientRect();
          const own = element.getBoundingClientRect();
          return (
            getComputedStyle(element).position === "absolute" &&
            hull?.width === own.width &&
            hull.height === own.height
          );
        });
      expect(isolated).toBe(true);
      await reportScenario(`view-switch-query-${ENGINE}`, { toTable, toQuery });
      const arrived = (states: string[], view: string) =>
        states.slice(states.findIndex((state) => state.startsWith(view)));
      expect([...toTable, ...toQuery].join()).not.toMatch(/empty|skeleton/);
      expect(new Set(arrived(toTable, "table"))).toEqual(new Set(["table many"]));
      expect(new Set(arrived(toQuery, "query")).size).toBe(1);
      expect(app.errors).toEqual([]);
    } finally {
      await app.close();
    }
  },
  60_000,
);
