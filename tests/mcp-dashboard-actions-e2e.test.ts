import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright";
import { FALLBACK_PROVIDERS } from "../src/lib/providers";
import { PSQL, postgresUrl } from "./fixtures/psql-lab";

const BASE = process.env.L8DB_DASH_URL ?? "http://localhost:1420";
const DB = process.env.L8DB_APPS_DB ?? "l8db_apps";
const BIN = process.env.L8DB_BIN ?? `${import.meta.dir}/../src-tauri/target/debug/l8db`;
const DIR = join(tmpdir(), `l8db-mcp-apps-${process.pid}`);
const BOARDS = join(DIR, "mcp-dashboards");
const SHOTS = process.env.L8DB_APPS_SHOTS ?? DIR;

type Row = Record<string, unknown>;

function psql(database: string, ...args: string[]): string {
  return execFileSync(PSQL, ["-d", database, "-v", "ON_ERROR_STOP=1", "-Atq", ...args], {
    encoding: "utf8",
  });
}

function rows(sql: string): Row[] {
  const out = psql(
    DB,
    "-c",
    `select coalesce(json_agg(row_to_json(q)), '[]') from (${sql.replace(/;\s*$/, "")}) q`,
  );
  return JSON.parse(out.trim() || "[]") as Row[];
}

function write(sql: string): number {
  const out = execFileSync(PSQL, ["-d", DB, "-v", "ON_ERROR_STOP=1", "-c", sql], {
    encoding: "utf8",
  });
  return Number(/(\d+)\s*$/.exec(out.trim())?.[1] ?? 0);
}

function mcp(...calls: Record<string, unknown>[]): { ok: boolean; text: string }[] {
  const lines = [
    { jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    ...calls.map((args, i) => ({
      jsonrpc: "2.0",
      id: i + 1,
      method: "tools/call",
      params: { name: "dashboard", arguments: args },
    })),
  ];
  const run = spawnSync(BIN, ["--mcp"], {
    input: `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
    env: { ...process.env, L8DB_MCP_CONFIG: join(DIR, "mcp.json") },
    encoding: "utf8",
  });
  return run.stdout
    .trim()
    .split("\n")
    .slice(1)
    .map((line) => {
      const result = JSON.parse(line).result;
      return { ok: !result.isError, text: result.content[0].text as string };
    });
}

function boardFiles(): Row[] {
  return readdirSync(BOARDS)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const text = readFileSync(join(BOARDS, f), "utf8");
      return {
        ...JSON.parse(text),
        trusted: true,
        stamp: createHash("sha1").update(text).digest("hex"),
      };
    });
}

const executed: string[] = [];

function result(list: Row[]) {
  return {
    columns: list.length ? Object.keys(list[0]) : [],
    rows: list,
    rows_affected: null,
    execution_time_ms: 1,
  };
}

function backend(cmd: string, args: Record<string, unknown>): unknown {
  switch (cmd) {
    case "mcp_dashboards":
      return boardFiles();
    case "mcp_dashboard_save": {
      const board = args.dashboard as Row;
      const text = `${JSON.stringify({ ...board, createdAt: 1 }, null, 2)}\n`;
      writeFileSync(join(BOARDS, `${board.id}.json`), text);
      return createHash("sha1").update(text).digest("hex");
    }
    case "mcp_dashboard_delete":
      rmSync(join(BOARDS, `${args.id}.json`), { force: true });
      return null;
    case "organization_policy":
      return { managed: false, settings: {} };
    case "list_providers":
      return FALLBACK_PROVIDERS;
    case "list_databases":
      return [DB];
    case "list_schemas":
      return ["public"];
    case "preview_dml": {
      const request = args.request as { countSql: string; sampleSql: string };
      return {
        count: result(rows(request.countSql)),
        sample: result(rows(request.sampleSql)),
        readOnly: true,
        searchPath: null,
      };
    }
    case "execute_query": {
      const sql = String(args.sql);
      try {
        if (/^\s*(insert|update|delete|merge)\b/i.test(sql)) {
          executed.push(sql);
          return { ...result([]), rows_affected: write(sql) };
        }
        return result(rows(sql));
      } catch (error) {
        return { __error: String((error as { stderr?: unknown }).stderr ?? error) };
      }
    }
    default:
      return null;
  }
}

function initScript(readOnly: boolean): string {
  return `
window.__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" }, windows: [{label:"main"}], webviews: [{label:"main", windowLabel:"main"}] },
  transformCallback: (cb) => { const id = Math.floor(Math.random()*1e9); window["_" + id] = cb; return id; },
  convertFileSrc: (p) => p, plugins: {},
  invoke: async (cmd, args) => { const r = await window.__db(cmd, args ?? {}); if (r && r.__error) throw r.__error; return r; }
};
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
if (!sessionStorage.getItem("seeded")) {
  sessionStorage.setItem("seeded", "1");
  localStorage.setItem("l8db.settings", JSON.stringify({ state: { tourFinished: true, onboardingDone: true }, version: 0 }));
  localStorage.setItem("l8db.connections", JSON.stringify({ state: { connections: [{ id: "c1", name: "Apps", kind: "postgres", connectionString: "${postgresUrl(DB)}", sslMode: "disable"${readOnly ? ", readOnly: true" : ""} }], activeId: "c1", favoriteServerKeys: [], serverOrder: [] }, version: 0 }));
}
`;
}

const TICKETS = {
  action: "create",
  connection: "Apps",
  name: "Ticket-Board",
  actions: [
    { name: "Erledigt", sql: "UPDATE tickets SET status = 'erledigt' WHERE id = {{id}}" },
    {
      name: "Status ändern",
      sql: "UPDATE tickets SET status = {{status}} WHERE id = {{id}}",
      params: [
        { name: "id", type: "number" },
        {
          name: "status",
          label: "Neuer Status",
          type: "select",
          options: ["offen", "in Arbeit", "erledigt"],
        },
      ],
    },
    {
      name: "Neues Ticket",
      sql: "INSERT INTO tickets (title, priority, due) VALUES ({{title}}, {{priority}}, {{due}})",
      params: [
        { name: "title", label: "Titel" },
        { name: "priority", label: "Priorität", type: "number", default: 2 },
        { name: "due", label: "Fällig", type: "date", optional: true },
      ],
    },
  ],
  charts: [
    { type: "link", text: "Neues Ticket", action: "Neues Ticket", w: 3, h: 1 },
    {
      type: "table",
      title: "Tickets",
      sql: "SELECT id, title, status, priority FROM tickets ORDER BY id",
      options: { rowActions: ["Erledigt", "Status ändern"], columns: { id: { hidden: true } } },
      w: 12,
      h: 8,
    },
  ],
};

const APPROVALS = {
  action: "create",
  connection: "Apps",
  name: "Freigaben",
  actions: [
    {
      name: "Genehmigen",
      sql: "UPDATE expenses SET state = 'approved' WHERE id = {{id}} AND state = 'open'",
    },
    {
      name: "Ablehnen",
      sql: "UPDATE expenses SET state = 'rejected' WHERE id = {{id}} AND state = 'open'",
      danger: true,
    },
  ],
  charts: [
    {
      type: "table",
      title: "Offene Auslagen",
      sql: "SELECT id, requester, amount, state FROM expenses ORDER BY id",
      options: {
        rowActions: ["Genehmigen", "Ablehnen"],
        columns: { id: { hidden: true }, amount: { unit: "€", decimals: 2 } },
      },
      w: 12,
      h: 7,
    },
  ],
};

const CLEANUP = {
  action: "create",
  connection: "Apps",
  name: "Aufräumen",
  actions: [{ name: "Löschen", sql: "DELETE FROM sessions WHERE id = {{id}}", danger: true }],
  charts: [
    {
      type: "table",
      title: "Sitzungen",
      sql: "SELECT id, user_name, last_seen FROM sessions ORDER BY id",
      options: { rowActions: ["Löschen"] },
      w: 12,
      h: 6,
    },
  ],
};

async function open(page: Page, name: string) {
  const picker = page.getByRole("button", { name: "Dashboard auswählen" });
  await picker.waitFor({ timeout: 15_000 });
  if ((await picker.textContent())?.trim() !== name) {
    await picker.click();
    await page.getByRole("menuitemradio", { name }).click();
  }
  await page.waitForFunction(
    (expected) =>
      document.querySelector('[aria-label="Dashboard auswählen"]')?.textContent?.trim() ===
      expected,
    name,
  );
}

async function rowAction(page: Page, text: string, action: string) {
  await page
    .locator("tr", { hasText: text })
    .getByRole("button", { name: action, exact: true })
    .click();
  return page.getByRole("dialog");
}

async function approveAndRun(page: Page, expectPreview: RegExp) {
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Noch nicht freigegeben").waitFor();
  await dialog.getByRole("button", { name: "Freigeben" }).click();
  await dialog.getByText(expectPreview).waitFor();
  await dialog.getByRole("button", { name: "Ausführen" }).click();
  await dialog.waitFor({ state: "detached" });
}

async function launch(browser: Browser, readOnly: boolean, errors: string[]) {
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.exposeFunction("__db", (cmd: string, args: Record<string, unknown>) => {
    try {
      return backend(cmd, args);
    } catch (error) {
      return { __error: String(error) };
    }
  });
  await page.addInitScript(initScript(readOnly));
  await page.goto(`${BASE}/dashboard`);
  return page;
}

test.skipIf(!process.env.L8DB_APP_ACTIONS_E2E)(
  "AI-built apps run approved actions with preview against a real database",
  async () => {
    const exists = psql("postgres", "-c", `select 1 from pg_database where datname = '${DB}'`);
    if (!exists.trim()) psql("postgres", "-c", `create database "${DB}"`);
    psql(DB, "-f", `${import.meta.dir}/fixtures/dashboard-apps-seed.sql`);
    rmSync(DIR, { recursive: true, force: true });
    mkdirSync(BOARDS, { recursive: true });
    writeFileSync(
      join(DIR, "mcp.json"),
      JSON.stringify({
        enabled: true,
        connections: [
          {
            id: "c1",
            name: "Apps",
            kind: "postgres",
            connectionString: postgresUrl(DB),
            exposed: true,
            readOnly: true,
          },
        ],
      }),
    );
    const created = mcp(TICKETS, APPROVALS, CLEANUP, {
      action: "update",
      dashboard: "Aufräumen",
      actions: [{ name: "Alles", sql: "DELETE FROM sessions" }],
    });
    expect(created.slice(0, 3).map((reply) => reply.ok)).toEqual([true, true, true]);
    expect(created[0].text).toContain(
      "3 Aktionen (laufen erst nach Freigabe in l8db, nie über MCP)",
    );
    expect(created[3].ok).toBe(false);
    expect(created[3].text).toContain("DELETE ohne WHERE");
    expect(rows("SELECT count(*)::int AS n FROM sessions")[0].n).toBe(2);
    expect(executed).toEqual([]);

    const browser = await chromium.launch();
    const errors: string[] = [];
    try {
      const page = await launch(browser, false, errors);

      await open(page, "Ticket-Board");
      await page.locator("tr", { hasText: "Drucker kaputt" }).waitFor();
      await rowAction(page, "Drucker kaputt", "Erledigt");
      await page.screenshot({ path: join(SHOTS, "app-approve.png") });
      await approveAndRun(page, /^1 Zeile betroffen$/);
      expect(rows("SELECT status FROM tickets WHERE title = 'Drucker kaputt'")[0].status).toBe(
        "erledigt",
      );
      await page
        .locator("tr", { hasText: "Drucker kaputt" })
        .getByText("erledigt", { exact: true })
        .waitFor();

      const second = await rowAction(page, "VPN langsam", "Erledigt");
      await second.getByText(/^1 Zeile betroffen$/).waitFor();
      expect(await second.getByText("Noch nicht freigegeben").count()).toBe(0);
      await second.getByRole("button", { name: "Ausführen" }).click();
      await second.waitFor({ state: "detached" });
      expect(rows("SELECT status FROM tickets WHERE title = 'VPN langsam'")[0].status).toBe(
        "erledigt",
      );

      const change = await rowAction(page, "Neuer Laptop", "Status ändern");
      await change.getByRole("combobox", { name: "Neuer Status" }).click();
      await page.getByRole("option", { name: "offen", exact: true }).click();
      await change.getByRole("button", { name: "Weiter" }).click();
      await change.getByText("UPDATE tickets SET status = 'offen' WHERE id = 3").waitFor();
      await approveAndRun(page, /^1 Zeile betroffen$/);
      expect(rows("SELECT status FROM tickets WHERE id = 3")[0].status).toBe("offen");

      await page.getByRole("button", { name: "Neues Ticket" }).click();
      const form = page.getByRole("dialog");
      await expect(form.getByRole("button", { name: "Weiter" }).isDisabled()).resolves.toBe(true);
      await form.getByLabel("Titel").fill("x'); DROP TABLE tickets; --");
      await form.getByLabel("Priorität").fill("1");
      await page.screenshot({ path: join(SHOTS, "app-form.png") });
      await form.getByRole("button", { name: "Weiter" }).click();
      await approveAndRun(page, /^Legt neue Zeilen an\.$/);
      expect(rows("SELECT title, priority, due FROM tickets WHERE id = 4")).toEqual([
        { title: "x'); DROP TABLE tickets; --", priority: 1, due: null },
      ]);
      await page.locator("tr", { hasText: "DROP TABLE" }).waitFor();

      const [changed] = mcp({
        action: "update",
        dashboard: "Ticket-Board",
        actions: [
          {
            name: "Erledigt",
            sql: "UPDATE tickets SET status = 'erledigt', priority = 0 WHERE id = {{id}}",
          },
          TICKETS.actions[1],
          TICKETS.actions[2],
        ],
      });
      expect(changed.ok).toBe(true);
      await page.waitForTimeout(2600);
      const tampered = await rowAction(page, "Neuer Laptop", "Erledigt");
      await tampered.getByText("priority = 0").waitFor();
      await tampered.getByText("Noch nicht freigegeben").waitFor();
      await page.keyboard.press("Escape");
      await tampered.waitFor({ state: "detached" });

      await open(page, "Freigaben");
      await rowAction(page, "Anna", "Genehmigen");
      await approveAndRun(page, /^1 Zeile betroffen$/);
      await rowAction(page, "Ben", "Ablehnen");
      await approveAndRun(page, /^1 Zeile betroffen$/);
      const already = await rowAction(page, "Cem", "Genehmigen");
      await already.getByText(/^0 Zeilen betroffen$/).waitFor();
      await page.keyboard.press("Escape");
      expect(rows("SELECT requester, state FROM expenses ORDER BY id")).toEqual([
        { requester: "Anna", state: "approved" },
        { requester: "Ben", state: "rejected" },
        { requester: "Cem", state: "approved" },
      ]);

      await open(page, "Aufräumen");
      await rowAction(page, "alt", "Löschen");
      await page.getByRole("dialog").getByRole("button", { name: "Freigeben" }).click();
      await page
        .getByRole("dialog")
        .getByText(/^1 Zeile betroffen$/)
        .waitFor();
      await page.getByRole("dialog").getByRole("cell", { name: "alt", exact: true }).waitFor();
      await page.screenshot({ path: join(SHOTS, "app-delete-preview.png") });
      await page.getByRole("dialog").getByRole("button", { name: "Ausführen" }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      expect(rows("SELECT user_name FROM sessions")).toEqual([{ user_name: "aktiv" }]);

      await page.getByRole("button", { name: "Aktionen", exact: true }).click();
      await page.getByRole("button", { name: "Freigegeben" }).first().waitFor();
      await page.screenshot({ path: join(SHOTS, "app-actions-drawer.png") });
      await page.keyboard.press("Escape");

      const locked = await launch(browser, true, errors);
      await open(locked, "Aufräumen");
      await rowAction(locked, "aktiv", "Löschen");
      await locked.getByRole("dialog").getByText("Verbindung ist schreibgeschützt").waitFor();
      await expect(
        locked.getByRole("dialog").getByRole("button", { name: "Ausführen" }).isDisabled(),
      ).resolves.toBe(true);

      expect(executed).toEqual([
        "UPDATE tickets SET status = 'erledigt' WHERE id = 1",
        "UPDATE tickets SET status = 'erledigt' WHERE id = 2",
        "UPDATE tickets SET status = 'offen' WHERE id = 3",
        "INSERT INTO tickets (title, priority, due) VALUES ('x''); DROP TABLE tickets; --', 1, NULL)",
        "UPDATE expenses SET state = 'approved' WHERE id = 1 AND state = 'open'",
        "UPDATE expenses SET state = 'rejected' WHERE id = 2 AND state = 'open'",
        "DELETE FROM sessions WHERE id = 1",
      ]);
      expect(errors).toEqual([]);
    } catch (error) {
      for (const [index, context] of browser.contexts().entries())
        for (const page of context.pages())
          await page
            .screenshot({ path: join(SHOTS, `failure-${index}.png`) })
            .catch(() => undefined);
      console.log(JSON.stringify(errors));
      throw error;
    } finally {
      await browser.close();
      if (!process.env.L8DB_APPS_SHOTS) rmSync(DIR, { recursive: true, force: true });
    }
  },
  120_000,
);
