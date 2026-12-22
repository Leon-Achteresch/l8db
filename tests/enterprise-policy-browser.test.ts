import { expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright";
import { seedApp } from "./fixtures/perf-app";

test.skipIf(!process.env.L8DB_ENTERPRISE_BROWSER)(
  "managed settings and team onboarding remain usable and bounded",
  async () => {
    const root = resolve("dist");
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const pathname = new URL(request.url).pathname;
        const path = resolve(root, `.${pathname}`);
        if (path !== root && !path.startsWith(`${root}/`))
          return new Response(null, { status: 403 });
        const file = Bun.file(path);
        return new Response(
          pathname !== "/" && (await file.exists()) ? file : Bun.file(resolve(root, "index.html")),
        );
      },
    });
    const browser = await (process.env.L8DB_ENTERPRISE_BROWSER === "webkit"
      ? webkit
      : chromium
    ).launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      await seedApp(page, 3000);
      await page.addInitScript(() => {
        const internals = (
          window as unknown as {
            __TAURI_INTERNALS__: { invoke: (command: string, args?: unknown) => Promise<unknown> };
          }
        ).__TAURI_INTERNALS__;
        const original = internals.invoke;
        internals.invoke = (command, args) =>
          command === "team_connections"
            ? Promise.resolve({
                path: "/etc/l8db/policy.json",
                exists: true,
                connections: [
                  {
                    id: "reporting",
                    name: "Reporting",
                    kind: "postgres",
                    connectionString: "postgres://db.internal/reporting",
                    readOnly: true,
                    owner: "DBA-Testteam",
                    contact: "Serviceportal-Test",
                  },
                ],
              })
            : command === "organization_policy"
              ? Promise.resolve({
                  managed: true,
                  path: "/etc/l8db/policy.json",
                  organization: "Enterprise-Test",
                  support: "DBA Serviceportal",
                  settings: { productionReadOnly: true, sshTrustNewHosts: false },
                  allowAi: false,
                  allowExtensions: false,
                  allowPersonalSync: false,
                  allowMcp: false,
                  allowMcpWrites: true,
                  connections: [],
                })
              : original(command, args);
      });
      await page.goto(`http://localhost:${server.port}/settings?tab=general`);
      await page.getByText("Enterprise-Test", { exact: true }).waitFor();
      expect(await page.getByText("Durch die IT gesperrt:", { exact: false }).count()).toBe(1);
      await mkdir("test-artifacts/enterprise", { recursive: true });
      await page.screenshot({
        path: "test-artifacts/enterprise/managed-general.png",
        fullPage: true,
      });
      await page.goto(`http://localhost:${server.port}/settings?tab=security`);
      const locked = page.getByRole("switch", {
        name: "Produktion standardmäßig schreibgeschützt öffnen",
      });
      await locked.waitFor();
      expect(await locked.isDisabled()).toBe(true);
      expect(await locked.isChecked()).toBe(true);
      expect(await page.getByText("Von IT verwaltet", { exact: true }).count()).toBe(2);
      expect(await page.locator("*").count()).toBeLessThan(5000);
      await page.screenshot({
        path: "test-artifacts/enterprise/managed-security.png",
        fullPage: true,
      });
      await page.setViewportSize({ width: 760, height: 900 });
      await page.screenshot({
        path: "test-artifacts/enterprise/managed-security-small.png",
        fullPage: true,
      });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await page.goto(`http://localhost:${server.port}/connections`);
      const help = page.getByText("Team-Verbindung · Hilfe & Zuständigkeit", { exact: true });
      await help.click();
      await page.getByText("Verantwortlich: DBA-Testteam", { exact: true }).waitFor();
      expect(
        await page.getByText("Zugriff beantragen: Serviceportal-Test", { exact: true }).count(),
      ).toBe(1);
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  60000,
);

test.skipIf(!process.env.L8DB_ENTERPRISE_BROWSER)(
  "an IT lock keeps every MCP connection read-only in the settings",
  async () => {
    const root = resolve("dist");
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const pathname = new URL(request.url).pathname;
        const path = resolve(root, `.${pathname}`);
        if (path !== root && !path.startsWith(`${root}/`))
          return new Response(null, { status: 403 });
        const file = Bun.file(path);
        return new Response(
          pathname !== "/" && (await file.exists()) ? file : Bun.file(resolve(root, "index.html")),
        );
      },
    });
    const browser = await (process.env.L8DB_ENTERPRISE_BROWSER === "webkit"
      ? webkit
      : chromium
    ).launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      await seedApp(page, 30);
      await page.addInitScript(() => {
        const internals = (
          window as unknown as {
            __TAURI_INTERNALS__: { invoke: (command: string, args?: unknown) => Promise<unknown> };
          }
        ).__TAURI_INTERNALS__;
        const original = internals.invoke;
        const saved: unknown[] = [];
        (window as unknown as { __savedMcp: unknown[] }).__savedMcp = saved;
        const config = {
          enabled: true,
          maxRows: 50,
          maxCellChars: 200,
          maxChars: 20000,
          queryTimeout: 30,
          redaction: {
            columns: [{ name: "E-Mail", pattern: "e[_-]?mail", enabled: true }],
            values: [],
            replacement: "[redacted]",
          },
          connections: [
            {
              id: "perf",
              name: "Perf",
              kind: "postgres",
              connectionString: "postgresql://leon@localhost:5432/l8db_perf",
              schemas: [],
              ssh: false,
              exposed: true,
              readOnly: true,
              allowDdl: false,
              allowScripts: true,
              redactColumns: [],
              maskRules: [],
              environment: "production",
              allowProductionWrites: false,
            },
          ],
          workflows: true,
          testViews: false,
          autoIssueReports: false,
          autoImprovementReports: false,
        };
        internals.invoke = (command, args) => {
          if (command === "organization_policy")
            return Promise.resolve({
              managed: true,
              path: "HKLM\\SOFTWARE\\Policies\\l8db",
              organization: "Enterprise-Test",
              support: "",
              settings: {},
              allowAi: true,
              allowExtensions: true,
              allowPersonalSync: true,
              allowMcp: true,
              allowMcpWrites: false,
              allowMaskingChanges: false,
              connections: [],
            });
          if (command === "mcp_config") return Promise.resolve(config);
          if (command === "mcp_save_config") {
            saved.push(args);
            return Promise.resolve(null);
          }
          return original(command, args);
        };
      });
      await page.goto(`http://localhost:${server.port}/settings?tab=general`);
      await page
        .getByText("Durch die IT gesperrt: MCP-Schreibzugriff, Maskierung ändern", { exact: true })
        .waitFor();
      await page.goto(`http://localhost:${server.port}/mcp?tab=connections`);
      const open = page.getByRole("button", { name: /MCP-Einstellungen$/ }).first();
      await open.waitFor();
      await open.click();
      const readOnly = page.getByRole("switch", { name: /nur lesen$/ });
      await readOnly.waitFor();
      expect(await readOnly.isChecked()).toBe(true);
      expect(await readOnly.isDisabled()).toBe(true);
      for (const name of [/DDL erlauben$/, /Skripte erlauben$/]) {
        const toggle = page.getByRole("switch", { name });
        expect(await toggle.isChecked()).toBe(false);
        expect(await toggle.isDisabled()).toBe(true);
      }
      expect(await page.getByText("Von IT verwaltet", { exact: true }).count()).toBe(2);
      expect(await page.getByLabel(/^Spaltenmaskierung/).isDisabled()).toBe(true);
      await readOnly.click({ force: true });
      expect(await readOnly.isChecked()).toBe(true);
      expect(
        await page.evaluate(() =>
          JSON.stringify((window as unknown as { __savedMcp: unknown[] }).__savedMcp),
        ),
      ).not.toContain('"readOnly":false');
      await mkdir("test-artifacts/enterprise", { recursive: true });
      await page.screenshot({ path: "test-artifacts/enterprise/managed-mcp.png" });
      await page.keyboard.press("Escape");
      await page.goto(`http://localhost:${server.port}/mcp?tab=security`);
      const rule = page.getByRole("checkbox", { name: "E-Mail aktiv" });
      await rule.waitFor();
      for (const control of [
        rule,
        page.getByLabel("Ersatztext"),
        page.getByLabel("Regex-Muster"),
        page.getByRole("button", { name: "Standard", exact: true }),
        page.getByRole("button", { name: "Regel", exact: true }).first(),
        page.getByRole("button", { name: "E-Mail löschen" }),
      ])
        expect(await control.isDisabled()).toBe(true);
      await rule.click({ force: true });
      expect(await rule.isChecked()).toBe(true);
      await page.screenshot({ path: "test-artifacts/enterprise/managed-masking.png" });
      await page.goto(`http://localhost:${server.port}/mcp?tab=advanced`);
      const workflows = page.getByRole("switch", { name: "KI-Clients dürfen Workflows steuern" });
      await workflows.waitFor();
      expect(await workflows.isChecked()).toBe(false);
      expect(await workflows.isDisabled()).toBe(true);
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  60000,
);
