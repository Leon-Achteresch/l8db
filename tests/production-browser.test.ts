import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { type BrowserContext, chromium, type Page, webkit } from "playwright";
import config from "../src-tauri/tauri.conf.json";
import { seedApp } from "./fixtures/perf-app";

function serveBuild() {
  const root = resolve("dist");
  const policy = Object.entries(config.app.security.csp)
    .map(([name, value]) => `${name} ${value}`)
    .join("; ");
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const pathname = new URL(request.url).pathname;
      const path = resolve(root, `.${pathname}`);
      if (!path.startsWith(`${root}/`) && path !== root) return new Response(null, { status: 403 });
      const file = Bun.file(path);
      if (pathname !== "/" && (await file.exists())) return new Response(file);
      return new Response(Bun.file(resolve(root, "index.html")), {
        headers: { "Content-Type": "text/html", "Content-Security-Policy": policy },
      });
    },
  });
  return server;
}

test.skipIf(!process.env.L8DB_PRODUCTION_BROWSER)(
  "built app loads its editor and workers under production CSP",
  async () => {
    const server = serveBuild();
    const engine = process.env.L8DB_PRODUCTION_BROWSER === "webkit" ? webkit : chromium;
    const browser = await engine.launch();
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      const workers: string[] = [];
      page.on("worker", (worker) => workers.push(worker.url()));
      await seedApp(page, 20);
      await page.addInitScript(() => {
        const violations: string[] = [];
        Object.assign(window, { productionViolations: violations });
        document.addEventListener("securitypolicyviolation", (event) =>
          violations.push(`${event.violatedDirective}: ${event.blockedURI}`),
        );
      });
      await page.goto(`http://localhost:${server.port}/query`);
      await page.locator(".monaco-editor").first().waitFor({ timeout: 30000 });
      await page
        .getByRole("button", { name: "Statement ausführen", exact: true })
        .first()
        .waitFor();
      await page.waitForFunction(() => document.fonts.status === "loaded");
      if (workers.length === 0) await page.waitForEvent("worker", { timeout: 10000 });
      expect(workers.length).toBeGreaterThan(0);
      await page.locator(".monaco-editor .view-lines").first().click();
      await page.keyboard.insertText("select id from users");
      await page.keyboard.press("Alt+Shift+f");
      await page.waitForFunction(() =>
        document.querySelector(".monaco-editor .view-lines")?.textContent?.includes("SELECT"),
      );
      expect(workers.some((url) => url.includes("sql-format-worker"))).toBe(true);
      expect(
        await page.evaluate(
          () => (window as unknown as { productionViolations: string[] }).productionViolations,
        ),
      ).toEqual([]);
      await page.goto(`http://localhost:${server.port}/tables/public/table_0000`);
      await page.getByRole("button", { name: "Filter", exact: true }).click();
      await page.getByRole("tab", { name: "SQL", exact: true }).click();
      const compactEditor = page.locator(".cm-editor .cm-content");
      await compactEditor.click();
      await page.keyboard.insertText("select id from users");
      await page.keyboard.press("Alt+Shift+f");
      await page.waitForFunction(() =>
        document.querySelector(".cm-editor .cm-content")?.textContent?.startsWith("SELECT"),
      );
      expect(
        await page.evaluate(
          () => (window as unknown as { productionViolations: string[] }).productionViolations,
        ),
      ).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  45000,
);

test.skipIf(!process.env.L8DB_PRODUCTION_BROWSER)(
  "dashboard apps run under production CSP and cannot leave their frame",
  async () => {
    const server = serveBuild();
    const leaks: string[] = [];
    const outside = Bun.serve({
      port: 0,
      fetch(request) {
        leaks.push(request.url);
        return new Response("ok");
      },
    });
    const app = (id: string, page: string, code: string) => ({
      id,
      chart: "table",
      datasetId: null,
      title: id,
      period: "all",
      page,
      block: { type: "app", code, data: {} },
      x: 0,
      y: 0,
      w: 12,
      h: 12,
    });
    const target = `http://localhost:${outside.port}/leak`;
    const dashboard = {
      id: "apps",
      connectionId: "perf",
      database: "l8db_perf",
      name: "Apps",
      datasets: [],
      widgets: [
        app(
          "React",
          "a",
          'import { motion } from "motion/react";\nimport { Star } from "lucide-react";\nexport default function App() { return <motion.h1 className="text-[33px]"><Star /> Hallo</motion.h1>; }',
        ),
        app(
          "Flucht",
          "b",
          `<p>x</p><script>const image = new Image(); image.src = "${target}?image"; fetch("${target}?fetch").catch(() => {}); setTimeout(() => { location.href = "${target}?navigate"; }, 300);</script>`,
        ),
      ],
      pages: [
        { id: "a", name: "Eins" },
        { id: "b", name: "Zwei" },
      ],
      refreshSec: 0,
      locked: true,
      createdAt: 1,
    };
    const engine = process.env.L8DB_PRODUCTION_BROWSER === "webkit" ? webkit : chromium;
    const browser = await engine.launch();
    try {
      const page = await browser.newPage();
      await seedApp(page, 20);
      await page.addInitScript((entry) => {
        if (window.top !== window) return;
        localStorage.setItem(
          "l8db-dashboards",
          JSON.stringify({ state: { dashboards: [entry], active: { perf: "apps" } }, version: 2 }),
        );
      }, dashboard);
      await page.goto(`http://localhost:${server.port}/dashboard`);
      const heading = page.frameLocator("iframe").getByRole("heading", { name: "Hallo" });
      await heading.waitFor({ timeout: 15000 });
      expect(await heading.locator("svg").count()).toBe(1);
      await page.waitForTimeout(200);
      expect(await heading.evaluate((node) => getComputedStyle(node).fontSize)).toBe("33px");
      await page.getByRole("button", { name: "Zwei", exact: true }).click();
      await page.getByText("eine andere Seite zu laden").waitFor({ timeout: 10000 });
      expect(await page.locator("iframe").count()).toBe(0);
      expect(leaks).toEqual([]);
    } finally {
      await browser.close();
      server.stop(true);
      outside.stop(true);
    }
  },
  45000,
);

type Call = { command: string; args: Record<string, unknown> };
type Box = [text: string, left: number, top: number, right: number, bottom: number];
type StartWindow = {
  calls: Call[];
  listeners: Record<string, number>;
  violations: string[];
  frames: { cover: Box[]; root: Box[] }[];
};

async function openStart(context: BrowserContext, view: string | null) {
  const page = await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await seedApp(page, 3000);
  await page.addInitScript((view) => {
    const state: StartWindow = { calls: [], listeners: {}, violations: [], frames: [] };
    Object.assign(window, state, { isTauri: true });
    if (view)
      Object.assign(window, { __L8DB_STARTUP__: { covered: true, through: true, dark: null } });
    document.addEventListener("securitypolicyviolation", (event) =>
      state.violations.push(`${event.violatedDirective}: ${event.blockedURI}`),
    );
    const texts = (root: Element | null): Box[] | null => {
      if (!root) return null;
      const boxes: Box[] = [];
      const range = document.createRange();
      for (const element of root.querySelectorAll("*")) {
        const parts = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE);
        const text = parts.map((node) => node.textContent).join("");
        if (!text.trim() || !element.checkVisibility({ visibilityProperty: true })) continue;
        range.setStartBefore(parts[0]);
        range.setEndAfter(parts[parts.length - 1]);
        const { left, top, right, bottom } = range.getBoundingClientRect();
        boxes.push([text, left, top, right, bottom]);
      }
      return boxes;
    };
    let placed = false;
    const frame = () => {
      const page = window as unknown as { __L8DB_COVER__?: (view: string) => void };
      if (view && !placed && page.__L8DB_COVER__) {
        placed = true;
        page.__L8DB_COVER__(view);
      }
      const cover = texts(document.getElementById("startup-view"));
      const waiting = window.__L8DB_PRESS__ !== undefined;
      if (cover && waiting)
        state.frames.push({ cover, root: texts(document.getElementById("root")) ?? [] });
      if (!state.frames.length || waiting) requestAnimationFrame(frame);
    };
    if (view) requestAnimationFrame(frame);
    new MutationObserver(() => {
      for (const row of document.querySelectorAll("#root a[data-name]:not([data-press])"))
        row.setAttribute("data-press", "");
    }).observe(document, { childList: true, subtree: true });

    const store = (key: string, state: unknown, version = 0) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ state, version }));
    };
    const table = { kind: "table", schema: "public", entityType: "table" };
    const closed = { closedConnectionId: "perf", closedDatabase: "l8db_perf", closedAt: 1 };
    const sql = "select SECRET_SQL from table_0002";
    const query = { kind: "query", id: "q1", title: "Umsatz", sql, savedSql: sql };
    store(
      "l8db.table-tabs",
      {
        tabsByConnection: { perf: [{ ...table, table: "table_0001" }, query] },
        recentlyClosed: [{ ...table, ...closed, table: "table_0005" }],
      },
      4,
    );
    store("l8db.query-history", {
      retentionLimit: 500,
      entries: Array.from({ length: 12 }, (_, index) => ({
        id: `h${index}`,
        connectionId: "perf",
        database: "l8db_perf",
        sql: `select SECRET_HISTORY from table_0001 where id = ${index}`,
        ranAt: Date.now() - index * 60_000,
        durationMs: 12,
        rowCount: 3,
        error: index === 0 ? "SECRET_ERROR" : null,
      })),
    });
    const internals = (
      window as unknown as {
        __TAURI_INTERNALS__: { invoke: (...call: [string, Call["args"]]) => Promise<unknown> };
      }
    ).__TAURI_INTERNALS__;
    const { invoke } = internals;
    internals.invoke = async (command, args) => {
      state.calls.push({ command, args });
      if (command === "plugin:event|listen")
        state.listeners[String(args.event)] = Number(args.handler);
      if (command === "startup_close") return "picture";
      if (command === "startup_leaving")
        return !(sessionStorage.getItem("back") && sessionStorage.getItem("l8db.startup.capture"));
      if (command === "startup_painted") document.getElementById("startup-view")?.remove();
      if (command === "plugin:window|destroy")
        sessionStorage.setItem("closed", JSON.stringify(state.calls));
      return invoke(command, args);
    };
  }, view);
  return { page, errors };
}

const requestClose = (page: Page) =>
  page.evaluate(() => {
    const start = window as unknown as StartWindow & Record<string, (event: unknown) => void>;
    start[`_${start.listeners["tauri://close-requested"]}`]({ payload: null });
  });

test.skipIf(!process.env.L8DB_PRODUCTION_BROWSER)(
  "closing saves a start view with names only and the next start takes over without a jump",
  async () => {
    const server = serveBuild();
    const engine = process.env.L8DB_PRODUCTION_BROWSER === "webkit" ? webkit : chromium;
    const browser = await engine.launch();
    const url = `http://localhost:${server.port}/`;
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const first = await openStart(context, null);
      await first.page.goto(url);
      await first.page.locator('[data-atlas-index="0"]').waitFor({ timeout: 30000 });
      await first.page.getByText("SECRET_HISTORY").first().waitFor();
      const row = await first.page.locator('a[data-name="table_0007"]').first().boundingBox();
      if (!row) throw new Error("Seitenleiste fehlt");
      const closedAt = Date.now();
      await requestClose(first.page);
      await first.page.waitForFunction(() => sessionStorage.getItem("closed"), null, {
        timeout: 30000,
      });
      const closeMs = Date.now() - closedAt;
      const calls: Call[] = JSON.parse(
        (await first.page.evaluate(() => sessionStorage.getItem("closed"))) ?? "[]",
      );
      const saved = calls.find((call) => call.command === "startup_remember")?.args as {
        html: string;
        state: { view: string };
      };
      expect(saved.state.view).not.toBe("");
      for (const shown of ["table_0007", "table_0001", "Umsatz", "table_0005"])
        expect(saved.html).toContain(shown);
      expect(
        saved.html.match(/SECRET\w*| (on\w+|href|id|title|aria-label|data-name|value)=.{0,40}/g) ??
          [],
      ).toEqual([]);
      expect(
        calls.filter(({ command, args }) => args?.connectionString || command === "load_secret"),
      ).toEqual([]);
      expect(closeMs).toBeLessThan(3000);
      expect(saved.html.length).toBeLessThan(600_000);
      expect(first.errors).toEqual([]);

      const second = await openStart(context, saved.html);
      await second.page.route(/\/assets\/index-[^/]+\.js$/, async (route) => {
        await Bun.sleep(400);
        await route.continue();
      });
      await second.page.goto(url, { waitUntil: "commit" });
      await second.page.locator("#startup-view").waitFor();
      await second.page.mouse.click(row.x + row.width / 2, row.y + row.height / 2);
      await second.page.waitForURL("**/tables/public/table_0007", { timeout: 30000 });
      await second.page.locator("#startup-view").waitFor({ state: "detached" });
      const { frames, violations } = await second.page.evaluate(() => {
        const { frames, violations } = window as unknown as StartWindow;
        return { frames: frames.slice(-1), violations };
      });
      const { cover, root } = frames[0];
      const near = (a: Box, b: Box) =>
        a[0] === b[0] && a.slice(1).every((side, i) => Math.abs(+side - +b[i + 1]) <= 0.5);
      expect(cover.length).toBeGreaterThan(40);
      expect(cover.filter((box) => !root.some((other) => near(box, other)))).toEqual([]);
      expect(await second.page.locator("html[data-startup-wait]").count()).toBe(0);
      expect(violations).toEqual([]);
      expect(second.errors).toEqual([]);
      console.log(
        `start view: ${Math.round(saved.html.length / 1000)} kB, closed after ${closeMs} ms, ${cover.length} texts in place`,
      );
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  90000,
);

test.skipIf(!process.env.L8DB_PRODUCTION_BROWSER)(
  "coming back while the start view is taken loads the app again",
  async () => {
    const server = serveBuild();
    const engine = process.env.L8DB_PRODUCTION_BROWSER === "webkit" ? webkit : chromium;
    const browser = await engine.launch();
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const { page, errors } = await openStart(context, null);
      await page.goto(`http://localhost:${server.port}/`);
      await page.locator('[data-atlas-index="0"]').waitFor({ timeout: 30000 });
      await page.evaluate(() => {
        sessionStorage.setItem("back", "1");
        Object.assign(window, { before: true });
      });
      await requestClose(page);
      await page.waitForFunction(
        () =>
          !("before" in window) &&
          !sessionStorage.getItem("l8db.startup.capture") &&
          document.querySelector('[data-atlas-index="0"]'),
        null,
        { timeout: 30000 },
      );
      expect(await page.evaluate(() => sessionStorage.getItem("closed"))).toBeNull();
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  90000,
);

test.skipIf(!process.env.L8DB_PRODUCTION_BROWSER)(
  "a press held during the start only reaches elements that take one",
  async () => {
    const bundle = await Bun.build({ entrypoints: [resolve("src/lib/startup-view.ts")] });
    const code = await bundle.outputs[0].text();
    const html =
      '<button id="drop">Löschen</button><a id="row" data-press>table_0001</a><input id="find">';
    const hold = (await Bun.file("index.html").text()).match(/<script>.*?<\/script>/s);
    const held = `<script>window.__L8DB_STARTUP__={covered:true}</script>${hold}<a href="/">Start</a>`;
    const server = Bun.serve({
      port: 0,
      fetch: ({ url }) =>
        new Response(url.endsWith("/held") ? held : html, {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
    });
    const engine = process.env.L8DB_PRODUCTION_BROWSER === "webkit" ? webkit : chromium;
    const browser = await engine.launch();
    try {
      const page = await browser.newPage();
      await page.goto(`http://localhost:${server.port}/`);
      await page.addScriptTag({
        type: "module",
        content: `${code}\nObject.assign(window, { release: releaseHeldPress });`,
      });
      await page.waitForFunction(() => "release" in window);
      const press = (id: string, released: boolean) =>
        page.evaluate(
          ([id, released]) => {
            const seen: string[] = [];
            const { x, y, width, height } = (
              document.getElementById(id) as HTMLElement
            ).getBoundingClientRect();
            const at = { bubbles: true, clientX: x + width / 2, clientY: y + height / 2 };
            for (const type of ["mousedown", "mouseup", "click"])
              document.body.addEventListener(type, (event) =>
                seen.push(`${event.type} ${(event.target as Element).id}`),
              );
            (document.activeElement as HTMLElement | null)?.blur();
            window.__L8DB_PRESS__ = {
              down: new MouseEvent("mousedown", at),
              up: released ? new MouseEvent("mouseup", at) : null,
            };
            (window as unknown as { release: () => void }).release();
            return [...seen, `focus ${document.activeElement?.id}`];
          },
          [id, released] as const,
        );
      expect(await press("drop", true)).toEqual(["focus "]);
      expect(await press("find", true)).toEqual(["focus find"]);
      expect(await press("row", false)).toEqual(["mousedown row", "focus "]);
      expect(await press("row", true)).toEqual([
        "mousedown row",
        "mouseup row",
        "click row",
        "focus ",
      ]);
      await page.goto(`http://localhost:${server.port}/held`);
      await page.click("a");
      await page.waitForTimeout(300);
      expect(await page.evaluate(() => window.__L8DB_PRESS__?.up?.type)).toBe("mouseup");
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  20000,
);
