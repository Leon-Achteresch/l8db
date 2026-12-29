import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { saveBrowserArtifacts } from "./fixtures/browser-artifacts";
import { seedApp } from "./fixtures/perf-app";

test.skipIf(!process.env.L8DB_USAGE_CONSENT_BROWSER)(
  "Die Passwortabfrage beim Start bleibt bedienbar, die Messwerte-Frage folgt danach",
  async () => {
    const root = resolve("dist");
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const path = resolve(root, `.${new URL(request.url).pathname}`);
        if (!path.startsWith(`${root}/`) && path !== root)
          return new Response(null, { status: 403 });
        const file = Bun.file(path);
        return new Response(
          path !== root && (await file.exists()) ? file : Bun.file(resolve(root, "index.html")),
        );
      },
    });
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
      page.setDefaultTimeout(10000);
      await seedApp(page, 2, { rows: 2, columns: 2 }, "pw", 0);
      await page.addInitScript(() => {
        const settings = JSON.parse(localStorage.getItem("l8db.settings") ?? "null");
        settings.state.usageMetricsAsked = 0;
        localStorage.setItem("l8db.settings", JSON.stringify(settings));
        const host = window as unknown as {
          __TAURI_INTERNALS__: {
            invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
          };
        };
        const invoke = host.__TAURI_INTERNALS__.invoke;
        host.__TAURI_INTERNALS__.invoke = async (command, args) => {
          const raw = String(args?.connectionString ?? "");
          if (raw.includes("://") && new URL(raw).password !== "right")
            throw new Error("password authentication failed");
          return invoke(command, args);
        };
      });
      await page.goto(`http://localhost:${server.port}/`);
      const prompt = page.getByRole("dialog", { name: "Passwort erforderlich", exact: true });
      const consent = page.locator('[data-usage-consent="required"]');
      const field = page.locator("#prompt-password");
      await field.waitFor();
      await page.waitForTimeout(2500);
      expect(await consent.count()).toBe(0);
      await field.click();
      await page.keyboard.type("right");
      expect(await field.inputValue()).toBe("right");
      await prompt.getByRole("button", { name: "Verbinden", exact: true }).click();
      await prompt.waitFor({ state: "hidden" });
      await consent.getByRole("button", { name: "Nicht senden", exact: true }).click();
      await consent.waitFor({ state: "hidden" });
    } finally {
      await saveBrowserArtifacts(browser, "usage-consent-password");
      await browser.close();
      server.stop(true);
    }
  },
  60000,
);
