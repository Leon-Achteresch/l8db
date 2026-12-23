import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { chromium, type Page, webkit } from "playwright";
import { reportScenario } from "../scripts/performance-report";
import { seedApp } from "./fixtures/perf-app";

const CONNECTIONS = 2000;
const EXPOSED = 60;
const PAGE_SIZE = 120;
const TILE = '[role="switch"][aria-label$=" freigeben"]';
const OPEN_MEDIAN_MS = Number(process.env.L8DB_MCP_OPEN_MEDIAN ?? 600);
const OPEN_P95_MS = Number(process.env.L8DB_MCP_OPEN_P95 ?? 1200);
const TOGGLE_MEDIAN_MS = Number(process.env.L8DB_MCP_TOGGLE_MEDIAN ?? 100);
const TOGGLE_P95_MS = Number(process.env.L8DB_MCP_TOGGLE_P95 ?? 200);
const PAGE_COMMANDS = [
  "mcp_config",
  "mcp_save_config",
  "mcp_clients",
  "mcp_server_command",
  "mcp_audit_tail",
  "mcp_redact_preview",
];
const IDLE_TASK_MS = Number(process.env.L8DB_MCP_IDLE_TASK_MS ?? 60);
const SETTLE_MS = Number(process.env.L8DB_MCP_SETTLE_MS ?? 20000);
const TAB_P95_MS = Number(process.env.L8DB_MCP_TAB_P95 ?? 300);
const ACTIVITY_MS = Number(process.env.L8DB_MCP_ACTIVITY_MS ?? 2600);
const BEAMS = ".mcp-flow .mcp-surge";
const GUIDE_OPEN_P95_MS = Number(process.env.L8DB_MCP_GUIDE_OPEN_P95 ?? 300);

type McpLog = { calls: string[]; saves: number };

function percentiles(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    runs: sorted.length,
    medianMs: Math.round(sorted[Math.floor(sorted.length / 2)]),
    p95Ms: Math.round(sorted[Math.ceil(sorted.length * 0.95) - 1]),
    maxMs: Math.round(sorted.at(-1) ?? 0),
  };
}

async function launch() {
  const devUrl = process.env.L8DB_MCP_DEV_URL;
  if (!devUrl && !(await Bun.file("dist/index.html").exists()))
    throw new Error("dist fehlt – vor dem Perf-Test 'bun run build' ausführen.");
  const server = devUrl
    ? null
    : Bun.serve({
        port: 0,
        fetch: async (request) => {
          const pathname = new URL(request.url).pathname;
          const file = Bun.file(resolve("dist", pathname.replace(/^\//, "")));
          if (pathname !== "/" && (await file.exists())) return new Response(file);
          return new Response(Bun.file("dist/index.html"), {
            headers: { "Content-Type": "text/html" },
          });
        },
      });
  const engine = process.env.L8DB_PERF_ENGINE === "webkit" ? webkit : chromium;
  const browser = await engine.launch({
    headless: true,
    channel: process.env.L8DB_BROWSER_CHANNEL,
  });
  return {
    browser,
    base: devUrl ?? `http://localhost:${server?.port}`,
    close: async () => {
      await browser.close();
      server?.stop(true);
    },
  };
}

async function seedMcp(page: Page) {
  await seedApp(page, 4);
  await page.addInitScript(
    ({ total, exposed }) => {
      const kinds = ["postgres", "mysql", "sqlite", "oracle"];
      const connections = Array.from({ length: total }, (_, index) => ({
        id: `c${index}`,
        name: `db_${String(index).padStart(4, "0")}`,
        kind: kinds[index % kinds.length],
        connectionString: `postgresql://app@host${index % 40}.internal:5432/db_${index}`,
      }));
      const saved = JSON.parse(localStorage.getItem("l8db.connections") ?? "{}");
      saved.state.connections = connections;
      localStorage.setItem("l8db.connections", JSON.stringify(saved));
      let config = {
        enabled: true,
        maxRows: 200,
        maxCellChars: 500,
        maxChars: 40000,
        queryTimeout: 30,
        workflows: false,
        testViews: false,
        autoIssueReports: true,
        autoImprovementReports: false,
        redaction: { replacement: "***", columns: [], values: [] },
        connections: connections.map((connection, index) => ({
          ...connection,
          schemas: [],
          ssh: false,
          exposed: index < exposed,
          readOnly: true,
          allowDdl: false,
          allowScripts: false,
          redactColumns: [],
          maskRules: [],
          environment: null,
          allowProductionWrites: false,
        })),
      };
      const clients = [
        "claude-code",
        "cursor",
        "codex",
        "vscode",
        "windsurf",
        "gemini",
        "opencode",
      ].map((id, index) => ({
        id,
        name: id,
        configPath: `~/.${id}/mcp.json`,
        installed: index < 4,
        registered: index < 2,
        lastSeen: null as number | null,
      }));
      const guided = {
        id: "deutschlandgpt",
        name: "DeutschlandGPT",
        configPath: "~/.deutschlandgpt/mcp.json",
        installed: true,
        registered: false,
        lastSeen: null as number | null,
      };
      clients.unshift(guided);
      const audit = Array.from({ length: 50 }, (_, index) => ({
        ts: new Date(Date.UTC(2026, 10, 29, 12, 0, index)).toISOString(),
        connection: `db_${index}`,
        tool: "query",
        sql: "select 1",
        ok: true,
        ms: index,
      }));
      const log: McpLog = { calls: [], saves: 0 };
      let auditHandler = 0;
      const internals = (
        window as unknown as {
          __TAURI_INTERNALS__: { invoke: (command: string, args?: unknown) => Promise<unknown> };
        }
      ).__TAURI_INTERNALS__;
      const inner = internals.invoke;
      Object.assign(window, {
        __mcp: log,
        __mcpSeen: () => {
          guided.lastSeen = Date.now();
        },
        __mcpActivity: (connection: string) => {
          audit.unshift({
            ts: new Date().toISOString(),
            connection,
            tool: "query",
            sql: "select 1",
            ok: true,
            ms: 1,
          });
          (window as unknown as Record<string, (event: unknown) => void>)[`_${auditHandler}`]({
            event: "mcp-audit-changed",
            id: 1,
            payload: null,
          });
        },
      });
      internals.invoke = async (command, args) => {
        log.calls.push(command);
        switch (command) {
          case "mcp_config":
            return config;
          case "mcp_save_config":
            log.saves++;
            config = (args as { config: typeof config }).config;
            return null;
          case "mcp_clients":
            return structuredClone(clients);
          case "mcp_register":
            guided.registered = (args as { on: boolean }).on;
            guided.lastSeen = null;
            return structuredClone(clients);
          case "mcp_server_command":
            return "l8db mcp";
          case "mcp_audit_tail":
            return audit;
          case "plugin:event|listen": {
            const listener = args as { event: string; handler: number };
            if (listener.event === "mcp-audit-changed") auditHandler = listener.handler;
            return listener.handler;
          }
          default:
            return inner(command, args);
        }
      };
    },
    { total: CONNECTIONS, exposed: EXPOSED },
  );
}

const readLog = (page: Page) =>
  page.evaluate(() => structuredClone((window as unknown as { __mcp: McpLog }).__mcp));

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  "mcp page stays responsive with 2000 connections and idles without requests",
  async () => {
    const app = await launch();
    try {
      const openSamples: number[] = [];
      const errors: string[] = [];
      let page: Page | null = null;
      for (let run = 0; run < 5; run++) {
        await page?.close();
        page = await app.browser.newPage({ viewport: { width: 1600, height: 900 } });
        page.on("pageerror", (error) => errors.push(error.message));
        await seedMcp(page);
        await page.goto(`${app.base}/mcp?tab=connections`);
        await page.waitForFunction(
          ({ selector, total }) => document.querySelectorAll(selector).length === total,
          { selector: TILE, total: PAGE_SIZE },
          { timeout: 30000 },
        );
        openSamples.push(await page.evaluate(() => performance.now()));
      }
      const open = percentiles(openSamples);
      if (!page) throw new Error("MCP-Seite nicht geöffnet");
      expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe(
        "Verbindung suchen",
      );
      await page.waitForTimeout(4000);
      const owned = (calls: string[]) =>
        calls.reduce<Record<string, number>>((all, call) => {
          if (PAGE_COMMANDS.includes(call)) all[call] = (all[call] ?? 0) + 1;
          return all;
        }, {});
      const loaded = owned((await readLog(page)).calls);
      expect(loaded.mcp_clients).toBe(1);
      expect(loaded.mcp_server_command).toBe(1);
      expect(loaded.mcp_audit_tail).toBe(1);
      expect(loaded.mcp_config).toBeLessThanOrEqual(2);
      expect(loaded.mcp_save_config).toBeUndefined();
      const flowChips = await page
        .locator('[data-flow-side][data-flow-key]:not([data-flow-key="empty"])')
        .count();
      expect(flowChips).toBeLessThanOrEqual(8);

      const cdp =
        process.env.L8DB_PERF_ENGINE === "webkit" ? null : await page.context().newCDPSession(page);
      await cdp?.send("Performance.enable");
      const taskSeconds = async () =>
        cdp
          ? ((await cdp.send("Performance.getMetrics")).metrics.find(
              (metric) => metric.name === "TaskDuration",
            )?.value ?? 0)
          : 0;
      const settleStarted = Date.now();
      await page.mouse.move(0, 0);
      await page.waitForFunction(
        () =>
          (document.querySelector(".mcp-flow")?.getAnimations({ subtree: true }) ?? []).every(
            (animation) => animation.playState !== "running",
          ),
        undefined,
        { timeout: 30000, polling: 250 },
      );
      const animationSettleMs = Date.now() - settleStarted;
      const taskBefore = await taskSeconds();
      const idleBefore = (await readLog(page)).calls.length;
      await page.waitForTimeout(3000);
      const idleCalls = Object.values(owned((await readLog(page)).calls.slice(idleBefore))).reduce(
        (sum, count) => sum + count,
        0,
      );
      const idleTaskMs = Math.round(((await taskSeconds()) - taskBefore) * 1000);
      const domNodes = await page.evaluate(() => document.getElementsByTagName("*").length);
      expect(domNodes).toBeLessThan(5000);
      expect(idleCalls).toBe(0);
      if (cdp) expect(idleTaskMs).toBeLessThan(IDLE_TASK_MS);
      expect(animationSettleMs).toBeLessThan(SETTLE_MS);
      const idlePolls = (await readLog(page)).calls
        .slice(idleBefore)
        .filter((call) => call.startsWith("mcp_"));
      expect(idlePolls).toEqual([]);
      expect(await page.locator(BEAMS).count()).toBe(0);

      const tailsBefore = (await readLog(page)).calls.filter(
        (call) => call === "mcp_audit_tail",
      ).length;
      const activityStarted = Date.now();
      await page.evaluate(() =>
        (window as unknown as { __mcpActivity: (name: string) => void }).__mcpActivity("db_0000"),
      );
      await page.locator(BEAMS).first().waitFor({ state: "attached", timeout: 10000 });
      const activityMs = Date.now() - activityStarted;
      const activityTails =
        (await readLog(page)).calls.filter((call) => call === "mcp_audit_tail").length -
        tailsBefore;
      expect(activityMs).toBeLessThan(ACTIVITY_MS);
      expect(activityTails).toBe(1);
      const quietStarted = Date.now();
      await page.waitForFunction((selector) => !document.querySelector(selector), BEAMS, {
        timeout: 10000,
      });
      const quietMs = Date.now() - quietStarted;

      const switches = page.locator(TILE);
      const toggleSamples: number[] = [];
      for (let index = 0; index < 12; index++) {
        const target = switches.nth(EXPOSED + index);
        const started = await page.evaluate(() => performance.now());
        await target.click();
        await page.waitForFunction(
          ({ selector, index }) =>
            document.querySelectorAll(selector)[index]?.getAttribute("aria-checked") === "true",
          { selector: TILE, index: EXPOSED + index },
        );
        if (index >= 2)
          toggleSamples.push((await page.evaluate(() => performance.now())) - started);
      }
      const toggle = percentiles(toggleSamples);
      await page.waitForTimeout(600);
      const savesAfterToggles = (await readLog(page)).saves;

      const burstStart = (await readLog(page)).saves;
      for (let index = 0; index < 5; index++) await switches.nth(index).click({ delay: 0 });
      await page.waitForTimeout(700);
      const burstSaves = (await readLog(page)).saves - burstStart;
      expect(burstSaves).toBe(1);

      const moreStarted = await page.evaluate(() => performance.now());
      await page.getByRole("button", { name: /weitere anzeigen/ }).click();
      await page.waitForFunction(
        ({ selector, total }) => document.querySelectorAll(selector).length === total,
        { selector: TILE, total: PAGE_SIZE * 2 },
      );
      const moreMs = Math.round((await page.evaluate(() => performance.now())) - moreStarted);
      expect(moreMs).toBeLessThan(300);

      const tabSamples: number[] = [];
      for (const [label, heading] of [
        ["Clients", "Clients"],
        ["Limits", "Limits"],
        ["Audit", "Audit"],
        ["Verbindungen", "Verbindungen"],
      ] as const) {
        const started = await page.evaluate(() => performance.now());
        await page.getByRole("navigation", { name: "MCP-Bereiche" }).getByText(label).click();
        await page.getByRole("heading", { level: 2, name: heading }).waitFor();
        tabSamples.push((await page.evaluate(() => performance.now())) - started);
      }
      const tabs = percentiles(tabSamples);
      const heapMb = await page.evaluate(() => {
        const memory = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
        return memory ? Math.round(memory.usedJSHeapSize / 1024 / 1024) : null;
      });
      expect(errors).toEqual([]);

      await reportScenario(`mcp-page-${process.env.L8DB_PERF_ENGINE ?? "chromium"}`, {
        connections: CONNECTIONS,
        loaded,
        exposed: EXPOSED,
        open,
        toggle,
        tabs,
        savesAfterToggles,
        burstSaves,
        idleCalls,
        idlePolls,
        activityMs,
        activityTails,
        quietMs,
        idleTaskMs,
        animationSettleMs,
        domNodes,
        moreMs,
        flowChips,
        heapMb,
      });
      expect(open.medianMs).toBeLessThan(OPEN_MEDIAN_MS);
      expect(open.p95Ms).toBeLessThan(OPEN_P95_MS);
      expect(toggle.medianMs).toBeLessThan(TOGGLE_MEDIAN_MS);
      expect(toggle.p95Ms).toBeLessThan(TOGGLE_P95_MS);
      expect(tabs.p95Ms).toBeLessThan(TAB_P95_MS);
    } finally {
      await app.close();
    }
  },
  120000,
);

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  "DeutschlandGPT guide opens fast, polls only while it waits and continues on its own",
  async () => {
    const app = await launch();
    try {
      const page = await app.browser.newPage({ viewport: { width: 1600, height: 900 } });
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await seedMcp(page);
      await page.goto(`${app.base}/mcp?tab=clients`);
      const dialog = page.getByRole("dialog");
      const setup = page.getByRole("button", { name: "Einrichten" });
      const clientReads = async () =>
        (await readLog(page)).calls.filter((call) => call === "mcp_clients").length;

      const openSamples: number[] = [];
      for (let run = 0; run < 8; run++) {
        await setup.waitFor();
        const started = await page.evaluate(() => performance.now());
        await setup.click();
        await dialog
          .locator(TILE)
          .nth(PAGE_SIZE - 1)
          .waitFor({ state: "attached" });
        if (run >= 2) openSamples.push((await page.evaluate(() => performance.now())) - started);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
      }
      const open = percentiles(openSamples);

      await setup.click();
      expect(await dialog.locator(TILE).count()).toBe(PAGE_SIZE);
      expect(await clientReads()).toBe(1);
      await dialog.getByRole("button", { name: "Weiter", exact: true }).click();
      await dialog.getByRole("heading", { name: "Einmal in DeutschlandGPT erlauben" }).waitFor();
      const calls = (await readLog(page)).calls;
      expect(calls.filter((call) => call === "mcp_register").length).toBe(1);

      const waitingBefore = await clientReads();
      await page.waitForTimeout(5000);
      const waitingReads = (await clientReads()) - waitingBefore;
      expect(waitingReads).toBeGreaterThanOrEqual(1);
      expect(waitingReads).toBeLessThanOrEqual(3);

      await page.evaluate(() => (window as unknown as { __mcpSeen: () => void }).__mcpSeen());
      await dialog.getByRole("heading", { name: "Verbunden. So stellst du Fragen" }).waitFor();
      const connectedBefore = await clientReads();
      await page.waitForTimeout(3000);
      expect(await clientReads()).toBe(connectedBefore);

      await dialog.getByRole("button", { name: "Fertig" }).click();
      await dialog.waitFor({ state: "detached" });
      await page.getByRole("button", { name: "Anleitung" }).waitFor();
      expect(errors).toEqual([]);

      await reportScenario(`mcp-guide-${process.env.L8DB_PERF_ENGINE ?? "chromium"}`, {
        connections: CONNECTIONS,
        open,
        waitingReads,
      });
      expect(open.p95Ms).toBeLessThan(GUIDE_OPEN_P95_MS);
    } finally {
      await app.close();
    }
  },
  60000,
);
