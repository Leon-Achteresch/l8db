import { afterAll, beforeAll, expect, test } from "bun:test";
import { type Browser, chromium, type Page, webkit } from "playwright";
import { createServer, type ViteDevServer } from "vite";

const ENABLED = process.env.L8DB_KEYBOARD_BROWSER === "1";
const engines = [chromium, webkit].filter((engine) =>
  (process.env.L8DB_BROWSER_ENGINES ?? "chromium,webkit").split(",").includes(engine.name()),
);
const LAYERS = ["dialog", "alertdialog", "sheet"] as const;
type Layer = (typeof LAYERS)[number];
type Probe = {
  __seen: { confirmed: number; opened: number; toast: number };
  __behind: () => boolean;
  __toast: () => void;
};
const browsers = new Map<string, Promise<Browser>>();
let server: ViteDevServer | undefined;
let base = "";

beforeAll(async () => {
  if (!ENABLED) return;
  base = process.env.L8DB_KEYBOARD_BROWSER_URL ?? "";
  if (base) return;
  server = await createServer({
    cacheDir: "node_modules/.vite-modal-layers-browser",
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

const seen = (page: Page) => page.evaluate(() => (window as unknown as Probe).__seen);
const behind = (page: Page) => page.evaluate(() => (window as unknown as Probe).__behind());
const focusedText = (page: Page) =>
  page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");

function layerOf(page: Page, layer: Layer) {
  return page.getByRole(layer === "alertdialog" ? "alertdialog" : "dialog");
}

async function show(page: Page, layer: Layer) {
  await page.evaluate(
    (detail) => window.dispatchEvent(new CustomEvent("open-layer", { detail })),
    layer,
  );
  const element = layerOf(page, layer);
  await element.waitFor({ timeout: 5000 });
  await page.waitForFunction(
    () => Boolean(document.activeElement?.closest('[role="dialog"], [role="alertdialog"]')),
    undefined,
    { timeout: 3000 },
  );
  return element;
}

function scenario(name: string, run: (page: Page, layer: Layer) => Promise<void>) {
  for (const engine of engines)
    for (const layer of LAYERS)
      test.skipIf(!ENABLED)(
        `${engine.name()}: ${layer}: ${name}`,
        async () => {
          const started = browsers.get(engine.name()) ?? engine.launch({ headless: true });
          browsers.set(engine.name(), started);
          const page = await (await started).newPage({ viewport: { width: 1100, height: 800 } });
          try {
            await page.goto(`${base}/tests/fixtures/modal-layers.html`);
            await page.getByRole("button", { name: "Zeile 2" }).click({ timeout: 60_000 });
            await run(page, layer);
          } finally {
            await page.close();
          }
        },
        90_000,
      );
}

scenario("Fokus geht hinein, bleibt drin und kommt sofort zurück", async (page, layer) => {
  const element = await show(page, layer);
  expect(await behind(page)).toBe(true);
  for (let step = 0; step < 6; step++) {
    await page.keyboard.press("Tab");
    expect(await element.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await page.evaluate(() => new Promise(requestAnimationFrame));
  expect(await focusedText(page)).toBe("Zeile 2");
  expect(await behind(page)).toBe(false);
  await element.waitFor({ state: "detached", timeout: 3000 });
  await page.evaluate(() => new Promise(requestAnimationFrame));
  expect(await focusedText(page)).toBe("Zeile 2");
});

scenario("mit der Maus geschlossen erscheint kein Fokusrahmen", async (page, layer) => {
  const element = await show(page, layer);
  await element.getByRole("textbox").focus();
  if (layer === "alertdialog") await element.getByRole("button", { name: "Abbrechen" }).click();
  else await page.mouse.click(20, 500);
  await element.waitFor({ state: "detached", timeout: 3000 });
  expect(await focusedText(page)).toBe("Zeile 2");
  expect(await page.evaluate(() => document.activeElement?.matches(":focus-visible"))).toBe(false);
});

scenario("doppeltes Enter bestätigt einmal und trifft nichts dahinter", async (page, layer) => {
  const element = await show(page, layer);
  await element.getByRole("button", { name: "Übernehmen" }).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  expect((await seen(page)).confirmed).toBe(1);
  expect((await seen(page)).opened).toBe(1);
  await element.waitFor({ state: "detached", timeout: 3000 });
  await page.keyboard.press("Enter");
  expect((await seen(page)).opened).toBe(2);
});

scenario("Doppelklick bestätigt einmal", async (page, layer) => {
  const element = await show(page, layer);
  await page.waitForTimeout(450);
  await element.getByRole("button", { name: "Übernehmen" }).dblclick();
  await element.waitFor({ state: "detached", timeout: 3000 });
  expect((await seen(page)).confirmed).toBe(1);
});

scenario("Meldung ist klickbar und schließt nichts", async (page, layer) => {
  const element = await show(page, layer);
  await element.getByRole("textbox").fill("halb");
  await page.evaluate(() => (window as unknown as Probe).__toast());
  await page.getByRole("button", { name: "Details" }).click({ timeout: 4000 });
  await page.waitForTimeout(250);
  expect((await seen(page)).toast).toBe(1);
  expect(await element.getByRole("textbox").inputValue()).toBe("halb");
});

scenario(
  "erneutes Öffnen während des Ausblendens nimmt den Fokus wieder auf",
  async (page, layer) => {
    const element = await show(page, layer);
    await page.keyboard.press("Escape");
    await show(page, layer);
    await page.waitForTimeout(500);
    expect(await element.count()).toBe(1);
    expect(await element.evaluate((node) => node.contains(document.activeElement))).toBe(true);
    await element.getByRole("textbox").fill("wieder");
    expect(await element.getByRole("textbox").inputValue()).toBe("wieder");
  },
);
