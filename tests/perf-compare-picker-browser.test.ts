import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { chromium, type Page } from "playwright";
import { reportScenario } from "../scripts/performance-report";
import { seedApp } from "./fixtures/perf-app";

const DIST = resolve(process.env.L8DB_PERF_DIST ?? "dist");
const VIEWS = 5_000;
const ROUNDS = 7;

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

async function until(page: Page, run: () => Promise<unknown>, done: string) {
  const start = await page.evaluate(() => performance.now());
  await run();
  const handle = await page.waitForFunction(`Boolean(${done})`, undefined, { polling: "raf" });
  await handle.dispose();
  return (
    (await page.evaluate(
      () =>
        new Promise<number>((settled) =>
          requestAnimationFrame(() => requestAnimationFrame(() => settled(performance.now()))),
        ),
    )) - start
  );
}

function summary(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    median: Math.round(sorted[Math.floor(sorted.length / 2)]),
    max: Math.round(sorted[sorted.length - 1]),
  };
}

const OPTIONS = "document.querySelectorAll('[data-slot=select-item]')";

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  "Objektauswahl im Vergleich öffnet und filtert 5000 Views ohne alle Einträge zu rendern",
  async () => {
    const server = serveDist();
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    page.setDefaultTimeout(60_000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    try {
      await seedApp(page, 2, { rows: 2, columns: 2 }, "pw", 0);
      await page.addInitScript((count) => {
        const host = window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
          };
          viewLists: number;
          maxOptions: number;
        };
        const invoke = host.__TAURI_INTERNALS__.invoke;
        const views = Array.from({ length: count }, (_, index) => ({
          schema: "public",
          name: `view_${String(index).padStart(5, "0")}`,
        }));
        host.viewLists = 0;
        host.maxOptions = 0;
        new MutationObserver(() => {
          host.maxOptions = Math.max(
            host.maxOptions,
            document.querySelectorAll("[data-slot=select-item]").length,
          );
        }).observe(document, { childList: true, subtree: true });
        host.__TAURI_INTERNALS__.invoke = async (command, args) => {
          if (command !== "list_views") return invoke(command, args);
          host.viewLists++;
          return views;
        };
      }, VIEWS);
      await page.goto(`http://localhost:${server.port}/compare`);
      await page.getByRole("button", { name: "Vergleich einrichten", exact: true }).click();
      const setup = page.getByRole("region", { name: "Vergleich einrichten", exact: true });
      await setup.waitFor();
      const schema = setup.getByRole("combobox").nth(1);
      if ((await schema.textContent())?.includes("Schema wählen")) {
        await schema.click();
        await page.getByRole("option", { name: "public", exact: true }).click();
      }
      const listed = await page.evaluate(
        () => (window as unknown as { viewLists: number }).viewLists,
      );
      await setup.getByRole("button", { name: "View", exact: true }).click();
      const trigger = setup.getByRole("combobox").nth(2);
      await page.waitForFunction(() => !document.body.textContent?.includes("Lädt…"));
      await page.waitForTimeout(300);
      const lists =
        (await page.evaluate(() => (window as unknown as { viewLists: number }).viewLists)) -
        listed;

      const open: number[] = [];
      const search: number[] = [];
      const close: number[] = [];
      for (let round = 0; round < ROUNDS; round++) {
        open.push(
          await until(
            page,
            () =>
              trigger.evaluate((element) => {
                element.dispatchEvent(
                  new PointerEvent("pointerdown", {
                    bubbles: true,
                    button: 0,
                    pointerType: "mouse",
                  }),
                );
              }),
            `${OPTIONS}.length > 1`,
          ),
        );
        const input = page.getByPlaceholder("Suchen…");
        search.push(
          await until(
            page,
            () => input.fill("04999"),
            `${OPTIONS}.length > 0 && [...${OPTIONS}].filter((item) => !item.hasAttribute("data-filtered")).length === 1`,
          ),
        );
        close.push(
          await until(
            page,
            () =>
              page
                .getByRole("option", { name: "view_04999" })
                .evaluate((element: HTMLElement) => element.click()),
            `!document.querySelector('[data-slot=select-content]')`,
          ),
        );
        expect(await trigger.textContent()).toContain("view_04999");
      }
      const options = await page.evaluate(
        () => (window as unknown as { maxOptions: number }).maxOptions,
      );
      const values = {
        views: VIEWS,
        viewLists: lists,
        domOptions: options,
        openMs: summary(open),
        searchMs: summary(search),
        pickMs: summary(close),
      };
      console.log(`perf compare-picker-browser: ${JSON.stringify(values)}`);
      await reportScenario("compare-picker-browser-5k", {
        ...values,
        openMs: values.openMs.median,
        searchMs: values.searchMs.median,
        pickMs: values.pickMs.median,
      });
      expect(errors).toEqual([]);
      expect(options).toBeLessThan(300);
      expect(values.openMs.median).toBeLessThan(250);
      expect(values.searchMs.median).toBeLessThan(250);
      expect(values.pickMs.median).toBeLessThan(600);
      expect(lists).toBe(1);
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  300_000,
);
