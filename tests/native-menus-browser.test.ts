import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Browser, chromium, type Page, webkit } from "playwright";
import { createServer, type ViteDevServer } from "vite";
import { reportScenario } from "../scripts/performance-report";

const ENABLED = process.env.L8DB_MENU_BROWSER === "1";
const engines = [chromium, webkit].filter((engine) =>
  (process.env.L8DB_BROWSER_ENGINES ?? "chromium,webkit").split(",").includes(engine.name()),
);
const browsers = new Map<string, Promise<Browser>>();
let server: ViteDevServer | undefined;
let base = "";

type Call = {
  command: string;
  args: { entries: unknown[]; x: number; y: number };
  at: number;
};
type Probe = {
  __calls: Call[];
  __log: string[];
  __emit: (id: string) => void;
  __close: (answer: unknown) => void;
};

beforeAll(async () => {
  if (!ENABLED) return;
  server = await createServer({
    cacheDir: "node_modules/.vite-native-menus-browser",
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0, strictPort: false, watch: null, hmr: false },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Vite-Server ohne Port");
  base = `http://127.0.0.1:${address.port}`;
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await (await browser).close();
  await server?.close();
});

async function openPage(engine: (typeof engines)[number]) {
  const browser = browsers.get(engine.name()) ?? engine.launch();
  browsers.set(engine.name(), browser);
  const page = await (await browser).newPage({ viewport: { width: 900, height: 900 } });
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { get: () => "MacIntel" });
    const probe = { calls: [] as unknown[], close: (_: unknown) => {} };
    Object.assign(window, {
      isTauri: true,
      __calls: probe.calls,
      __close: (answer: unknown) => probe.close(answer),
      __TAURI_INTERNALS__: {
        invoke: (command: string, args: unknown) => {
          if (!command.endsWith("context_menu")) return Promise.resolve(null);
          probe.calls.push({ command, args, at: performance.now() });
          if (command !== "popup_context_menu") return Promise.resolve(null);
          return new Promise((resolve) => {
            probe.close = resolve;
          });
        },
        transformCallback: () => 1,
        unregisterCallback: () => {},
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      },
    });
  });
  await page.goto(`${base}/tests/fixtures/native-menus.html`);
  await page.getByRole("button", { name: "tabelle" }).waitFor();
  return page;
}

const calls = (page: Page) => page.evaluate(() => (window as unknown as Probe).__calls);
const log = (page: Page) => page.evaluate(() => (window as unknown as Probe).__log.splice(0));
const close = (page: Page, answer: unknown) =>
  page.evaluate((value) => (window as unknown as Probe).__close(value), answer);

async function popups(page: Page, count: number) {
  await page.waitForFunction(
    (wanted) =>
      (window as unknown as Probe).__calls.filter(({ command }) => command === "popup_context_menu")
        .length === wanted,
    count,
  );
  return (await calls(page)).filter(({ command }) => command === "popup_context_menu");
}

const rightClick = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true }).click({ button: "right" });

for (const engine of engines) {
  const scenario = (name: string, run: (page: Page) => Promise<void>) =>
    test.skipIf(!ENABLED)(
      `${engine.name()}: ${name}`,
      async () => {
        const page = await openPage(engine);
        try {
          await run(page);
        } finally {
          await page.close();
        }
      },
      30_000,
    );

  scenario("the system menu has today's entries and runs the picked action once", async (page) => {
    await rightClick(page, "tabelle");
    const [popup] = await popups(page, 1);
    expect(popup.args.entries).toEqual([
      { kind: "label", label: "ORDERS" },
      { kind: "item", id: 0, label: "Öffnen", enabled: true },
      { kind: "item", id: 1, label: "In Bereich 2 öffnen", enabled: true, key: "Cmd+Enter" },
      {
        kind: "submenu",
        label: "Kopieren als",
        enabled: true,
        items: [
          { kind: "item", id: 2, label: "Name", enabled: true, key: "Cmd+C" },
          { kind: "item", id: 3, label: "Vollständiger Name", enabled: true, key: "Alt+Cmd+C" },
        ],
      },
      { kind: "separator" },
      { kind: "item", id: 4, label: "Leeren…", enabled: false },
      { kind: "item", id: 5, label: "Löschen…", enabled: true, key: "Cmd+Backspace" },
    ]);
    const target = page.getByRole("button", { name: "tabelle" });
    expect(await target.getAttribute("data-state")).toBe("open");
    expect(await page.getByRole("menu").count()).toBe(0);
    await log(page);
    await close(page, { picked: 5 });
    await page.waitForFunction(() => (window as unknown as Probe).__log.includes("focus"));
    expect(await log(page)).toEqual(["drop", "open:false", "focus"]);
    expect(await target.getAttribute("data-state")).toBe("closed");

    await rightClick(page, "tabelle");
    await popups(page, 2);
    await log(page);
    await close(page, { picked: 4 });
    await page.waitForFunction(() => (window as unknown as Probe).__log.includes("focus"));
    expect(await log(page)).toEqual(["open:false", "focus"]);
  });

  scenario("entries that keep the menu open come back at the same place", async (page) => {
    await rightClick(page, "tabs");
    const [first] = await popups(page, 1);
    expect(first.args.entries).toMatchObject([{ label: "Spalten", checked: true }]);
    await close(page, { picked: 0 });
    const second = (await popups(page, 2))[1];
    expect(second.args).toMatchObject({ x: first.args.x, y: first.args.y });
    expect(second.args.entries).toMatchObject([{ label: "Spalten", checked: false }]);
    await close(page, { picked: null });
    await page.waitForFunction(() => (window as unknown as Probe).__log.includes("open:false"));

    await rightClick(page, "layout");
    await popups(page, 3);
    await close(page, { picked: 1 });
    await rightClick(page, "layout");
    expect((await popups(page, 4))[3].args.entries).toMatchObject([
      { label: "Unten", checked: false },
      { label: "Rechts", checked: true },
    ]);
  });

  scenario("a menu with an input stays the page's own menu", async (page) => {
    await rightClick(page, "suche");
    await page.getByRole("menu").getByLabel("Filter").waitFor();
    expect(await calls(page)).toEqual([]);
  });

  scenario("entries that arrive later are added to the open menu", async (page) => {
    await rightClick(page, "zeiten");
    await popups(page, 1);
    await page.evaluate(() => window.dispatchEvent(new Event("late")));
    await page.waitForFunction(() => (window as unknown as Probe).__calls.length === 2);
    const [, added] = await calls(page);
    expect(added.command).toBe("extend_context_menu");
    expect(added.args.entries).toEqual([
      { kind: "separator" },
      { kind: "label", label: "Erstellt: 01.02.2026" },
    ]);
  });

  scenario("without a system menu the page's own menu opens for the same row", async (page) => {
    await page.getByRole("cell", { name: "Zeile 2" }).click({ button: "right" });
    await popups(page, 1);
    await close(page, null);
    await page.getByRole("menuitem", { name: "Zeile 2 löschen" }).click();
    expect(await log(page)).toContain("row:Zeile 2");
    await page.getByRole("menu").waitFor({ state: "detached" });
    await rightClick(page, "tabelle");
    await page.getByRole("menuitem", { name: /Löschen/ }).waitFor();
    await popups(page, 1);
  });

  scenario("the press WebKit swallows after a system menu is delivered once", async (page) => {
    await rightClick(page, "tabelle");
    await popups(page, 1);
    await close(page, { picked: null });
    await page.waitForFunction(() => (window as unknown as Probe).__log.includes("focus"));
    await log(page);
    const press = () =>
      page
        .getByRole("button", { name: "tabelle" })
        .dispatchEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    await press();
    await press();
    expect(await log(page)).toEqual(["down:tabelle"]);
  });

  scenario("a command runs only in the focused pane", async (page) => {
    await page.evaluate(() => (window as unknown as Probe).__emit("query.run"));
    expect(await log(page)).toEqual(["run:1"]);
  });

  scenario(
    "a menu with 200 entries reaches the system quickly and leaves nothing",
    async (page) => {
      await rightClick(page, "viele");
      await popups(page, 1);
      await close(page, { picked: null });
      const durations = await page.evaluate(async () => {
        const probe = window as unknown as Probe;
        const button = [...document.querySelectorAll("button")].find(
          (b) => b.textContent === "viele",
        );
        const samples: number[] = [];
        for (let run = 0; run < 30; run++) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          const before = probe.__calls.length;
          const started = performance.now();
          button?.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              clientX: 9,
              clientY: 9,
            }),
          );
          while (probe.__calls.length === before) await new Promise((next) => setTimeout(next));
          samples.push(probe.__calls[before].at - started);
          probe.__close({ picked: null });
        }
        return samples.sort((a, b) => a - b);
      });
      const medianMs = durations[15];
      const p95Ms = durations[28];
      await reportScenario(`native-menu-${engine.name()}`, {
        entries: 200,
        runs: 30,
        medianMs,
        p95Ms,
      });
      if (engine === webkit) {
        expect(medianMs).toBeLessThan(40);
        expect(p95Ms).toBeLessThan(80);
      }
      expect(await page.locator("[data-menu-part]").count()).toBe(0);
      const sent = (await calls(page)).length;
      await page.waitForTimeout(300);
      expect((await calls(page)).length).toBe(sent);
    },
  );
}
