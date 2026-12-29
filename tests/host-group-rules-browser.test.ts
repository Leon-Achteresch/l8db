import { expect, test } from "bun:test";
import { chromium, type Page } from "playwright";
import { seedApp } from "./fixtures/perf-app";

const url = process.env.L8DB_HOST_GROUPS_BROWSER_URL;
const shop = { id: "shop", name: "Shop", pattern: "db-shop*" };

async function openRules(page: Page, role: string, shared: unknown[]) {
  page.setDefaultTimeout(15000);
  await seedApp(page, 2, { rows: 5, columns: 2 });
  await page.addInitScript(
    ({ own, role, shared }) => {
      const internals = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (command: string, args: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__;
      const state = { rev: shared.length, rules: shared, puts: [] as unknown[], conflict: false };
      Object.assign(window, { teamRules: state });
      const invoke = internals.invoke;
      internals.invoke = async (command, args) => {
        if (command === "team_connections")
          return {
            path: "/home/ada/.l8db/connections.json",
            exists: false,
            connections: [],
            server: {
              url: "https://l8db.example.com/",
              state: "signedIn",
              organization: "Muster GmbH",
              user: { id: 7, email: "ada@example.com", name: "Ada", role },
              expires: 4_000_000_000,
            },
            hostGroups: { rev: state.rev, rules: state.rules },
          };
        if (command === "team_server_put_host_groups") {
          state.puts.push(args);
          if (state.conflict) return { conflict: 9 };
          state.rules = (args as { rules: unknown[] }).rules;
          state.rev += 1;
          return { rev: state.rev };
        }
        return invoke(command, args);
      };
      const stored = JSON.parse(localStorage.getItem("l8db.connections") ?? "{}");
      stored.state.activeId = null;
      stored.state.hostGroupRules = own;
      stored.state.connections = ["db-shop1", "db-shop2", "db-lab"].map((host) => ({
        id: host,
        name: host,
        kind: "postgres",
        connectionString: `postgresql://ada@${host}:5432/app`,
        sslMode: "disable",
      }));
      localStorage.setItem("l8db.connections", JSON.stringify(stored));
      localStorage.setItem(
        "l8db.team",
        JSON.stringify({ state: { server: "https://l8db.example.com" }, version: 1 }),
      );
    },
    { own: shared.length ? [] : [shop], role, shared },
  );
  await page.goto(`${url}/connections`);
  await openDialog(page);
}

async function openDialog(page: Page) {
  await page.getByRole("button", { name: /^Weitere Aktionen/ }).click();
  await page.getByRole("menuitem", { name: "Gruppen-Regeln" }).click();
  await page.getByRole("dialog", { name: "Host-Gruppen" }).waitFor();
}

const puts = (page: Page) =>
  page.evaluate(() => (window as unknown as { teamRules: { puts: unknown[] } }).teamRules.puts);

test.skipIf(!url)(
  "an editor shares a rule from the dialog and a conflict keeps it open",
  async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await openRules(page, "editor", []);
      const share = page.getByRole("button", { name: "Mit dem Team teilen" });
      expect(await share.getAttribute("aria-pressed")).toBe("false");
      await share.click();
      expect(await share.getAttribute("aria-pressed")).toBe("true");
      await page.getByRole("button", { name: "Regel", exact: true }).click();
      expect(await page.getByLabel("Host-Muster").first().inputValue()).toBe("");
      if (process.env.L8DB_HOST_GROUPS_SCREENSHOT)
        await page.screenshot({ path: process.env.L8DB_HOST_GROUPS_SCREENSHOT });
      await page.getByRole("button", { name: "Speichern", exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      expect(await puts(page)).toEqual([
        { server: "https://l8db.example.com", rules: [shop], rev: 0 },
      ]);
      await page.getByText("Shop", { exact: true }).first().waitFor();

      await openDialog(page);
      expect(await share.getAttribute("aria-pressed")).toBe("true");
      await page.getByLabel("Host-Muster").fill("db-shop*,db-lab");
      await share.click();
      await page.getByRole("button", { name: "Speichern", exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      expect((await puts(page)).at(-1)).toEqual({
        server: "https://l8db.example.com",
        rules: [],
        rev: 1,
      });
      await openDialog(page);
      expect(await share.getAttribute("aria-pressed")).toBe("false");
      expect(await page.getByLabel("Host-Muster").inputValue()).toBe("db-shop*,db-lab");
      await share.click();
      await page.evaluate(() => {
        (window as unknown as { teamRules: { conflict: boolean } }).teamRules.conflict = true;
      });
      await page.getByLabel("Gruppenname").fill("Laden");
      await page.getByRole("button", { name: "Speichern", exact: true }).click();
      await page.getByText(/inzwischen geändert/).waitFor();
      expect(await page.getByRole("dialog").count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60000,
);

test.skipIf(!url)(
  "a viewer sees shared rules but cannot change them",
  async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      await openRules(page, "viewer", [shop]);
      for (const label of ["Gruppenname", "Host-Muster", "Mit dem Team teilen", "Regel entfernen"])
        expect(await page.getByLabel(label).isDisabled()).toBe(true);
      await page.getByRole("button", { name: "Regel", exact: true }).click();
      expect(await page.getByRole("button", { name: "Mit dem Team teilen" }).count()).toBe(1);
      await page.getByLabel("Gruppenname").first().fill("Labor");
      await page.getByLabel("Host-Muster").first().fill("db-lab*");
      await page.getByRole("button", { name: "Speichern", exact: true }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      expect(await puts(page)).toEqual([]);
      await page.getByText("Labor", { exact: true }).first().waitFor();
    } finally {
      await browser.close();
    }
  },
  60000,
);
