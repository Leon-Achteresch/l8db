import { expect, test } from "bun:test";
import { chromium, type Page, webkit } from "playwright";
import { serveBuiltApp } from "./fixtures/demo-app";
import { seedMcp } from "./fixtures/mcp-tour";

const engine = process.env.L8DB_TOUR_BROWSER;
const PANEL = '[data-tour-ui="overview"]';
const TITLE = '[data-tour-ui="step-title"]';

async function withApp(
  connections: number,
  ready: boolean,
  run: (page: Page, url: string) => Promise<void>,
) {
  const server = serveBuiltApp();
  const browser = await (engine === "webkit" ? webkit : chromium).launch({
    channel: process.env.L8DB_BROWSER_CHANNEL,
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (!error.message.startsWith("ResizeObserver loop")) errors.push(error.message);
  });
  try {
    await seedMcp(page, connections, ready);
    await page.goto(`http://localhost:${server.port}/mcp`);
    await page.getByRole("heading", { name: "MCP", exact: true }).waitFor({ timeout: 30_000 });
    await run(page, `http://localhost:${server.port}/mcp`);
    expect(errors.join("\n")).toBe("");
  } finally {
    await browser.close();
    server.stop(true);
  }
}

const step = (page: Page, title: string) =>
  page.locator(TITLE, { hasText: title }).waitFor({ timeout: 15_000 });
const press = (page: Page, name: string) =>
  page.locator(PANEL).getByRole("button", { name, exact: true }).click();
const mcpCalls = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __mcpCalls: string[] }).__mcpCalls.filter((cmd) =>
        cmd.startsWith("mcp_"),
      ).length,
  );

test.skipIf(!engine)(
  "Der erste MCP-Besuch startet die Einführung und wartet auf jede Einrichtung",
  () =>
    withApp(3, false, async (page) => {
      await step(page, "Deine KI liest in deiner Datenbank");
      expect(await page.locator(PANEL).getByRole("switch").count()).toBe(0);
      await press(page, "Weiter");
      await step(page, "So läuft eine Frage");
      await press(page, "Weiter");

      await step(page, "Server einschalten");
      await page.locator('[data-tour-ui="wait-hint"]').waitFor();
      await page.getByRole("switch", { name: "MCP-Server aktivieren oder pausieren" }).click();
      await press(page, "Weiter");

      await step(page, "Datenbank freigeben");
      await press(page, "Zurück");
      await step(page, "Server einschalten");
      await press(page, "Weiter");
      await step(page, "Datenbank freigeben");
      await page.getByRole("switch", { name: "Projekt 001 freigeben" }).click();
      await page.getByRole("dialog").waitFor();
      await page.locator(PANEL).waitFor({ state: "hidden" });
      await page.keyboard.press("Escape");
      await page.locator(PANEL).waitFor({ state: "visible" });
      await step(page, "Datenbank freigeben");
      await page.getByRole("switch", { name: "Demo Shop freigeben" }).click();
      await press(page, "Weiter");

      await step(page, "Was die KI darf");
      await page.getByRole("button", { name: "Demo Shop MCP-Einstellungen" }).click();
      await page.getByRole("switch", { name: "Demo Shop nur lesen" }).waitFor();
      await page.locator(PANEL).waitFor({ state: "hidden" });
      await page.keyboard.press("Escape");
      await page.locator(PANEL).waitFor({ state: "visible" });
      await press(page, "Weiter");

      await step(page, "KI-Programm verbinden");
      await page.locator('[data-tour-ui="wait-hint"]').waitFor();
      await page.getByRole("button", { name: "Eintragen", exact: true }).first().click();
      await press(page, "Weiter");

      for (const title of [
        "KI-Programm neu starten",
        "Sensible Daten schwärzen",
        "Grenzen setzen",
        "Alles mitlesen",
        "Extras für später",
      ]) {
        await step(page, title);
        await page.locator('[data-tour-ui="spotlight"]').waitFor();
        await press(page, "Weiter");
      }
      await step(page, "Stell deine erste Frage");
      expect(await page.locator('[data-tour-ui="step-prompts"] button').count()).toBe(3);
      await press(page, "Fertig");
      await page.locator(PANEL).waitFor({ state: "detached" });

      await page.waitForTimeout(400);
      await page.reload();
      await page.getByRole("heading", { name: "MCP", exact: true }).waitFor({ timeout: 30_000 });
      await page.waitForTimeout(800);
      expect(await page.locator(PANEL).count()).toBe(0);
      await page.getByRole("button", { name: "Einführung" }).click();
      await step(page, "Deine KI liest in deiner Datenbank");
    }),
  120_000,
);

test.skipIf(!engine)(
  "Ein fertig eingerichteter MCP startet keine Einführung",
  () =>
    withApp(3, true, async (page) => {
      await page.getByRole("switch", { name: "Demo Shop freigeben" }).waitFor();
      await page.waitForTimeout(800);
      expect(await page.locator(PANEL).count()).toBe(0);
    }),
  60_000,
);

test.skipIf(!engine)(
  "Performance: Einführung mit 200 Verbindungen bleibt flüssig und fragt nichts nach",
  () =>
    withApp(200, false, async (page) => {
      await step(page, "Deine KI liest in deiner Datenbank");
      const samples: number[] = [];
      for (let index = 0; index < 11; index++) {
        samples.push(
          await page.evaluate(
            () =>
              new Promise<number>((done, fail) => {
                const progress = () =>
                  document.querySelector('[data-tour-ui="progress"]')?.textContent;
                const before = progress();
                const next = Array.from(
                  document.querySelectorAll<HTMLButtonElement>('[data-tour-ui="overview"] button'),
                ).find((button) =>
                  ["Weiter", "Überspringen"].includes(button.textContent?.trim() ?? ""),
                );
                if (!next) return fail(new Error("Kein Weiter-Knopf"));
                const started = performance.now();
                const observer = new MutationObserver(() => {
                  if (progress() === before) return;
                  observer.disconnect();
                  requestAnimationFrame(() => done(performance.now() - started));
                });
                observer.observe(document.body, {
                  subtree: true,
                  childList: true,
                  characterData: true,
                });
                next.click();
              }),
          ),
        );
        await page.waitForTimeout(400);
        if (index === 2) {
          await page.locator('[data-tour-ui="wait-hint"]').waitFor();
          const before = await mcpCalls(page);
          await page.waitForTimeout(2_000);
          expect((await mcpCalls(page)) - before).toBe(0);
        }
      }
      samples.sort((a, b) => a - b);
      const median = samples[Math.floor(samples.length / 2)];
      const p95 = samples[Math.floor(samples.length * 0.95)];
      const total = await page.evaluate(
        () =>
          (window as unknown as { __mcpCalls: string[] }).__mcpCalls.filter((cmd) =>
            ["mcp_config", "mcp_clients", "mcp_server_command"].includes(cmd),
          ).length,
      );
      console.info(
        `mcp guide steps: median ${median.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, mcp reads ${total}`,
      );
      expect(median).toBeLessThan(120);
      expect(p95).toBeLessThan(400);
      expect(total).toBeLessThanOrEqual(6);
    }),
  120_000,
);
