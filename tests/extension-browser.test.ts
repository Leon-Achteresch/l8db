import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, webkit } from "playwright";
import { panelSrcDoc } from "../src/lib/extensions/panel-scripts";
import config from "../src-tauri/tauri.conf.json";

const csp = Object.entries(config.app.security.csp)
  .map(([key, value]) => `${key} ${value}`)
  .join("; ");
const engine = process.env.L8DB_EXTENSION_BROWSER === "webkit" ? webkit : chromium;
const launchOptions =
  process.env.L8DB_EXTENSION_BROWSER === "chrome"
    ? { channel: "chrome", headless: true }
    : { headless: true };

test.skipIf(!process.env.L8DB_EXTENSION_BROWSER)(
  "panels share globals before document events and block direct network requests",
  async () => {
    const requests: string[] = [];
    const foreign = Bun.serve({
      port: 0,
      fetch: (request) => {
        requests.push(request.method);
        return new Response("ok", { headers: { "Access-Control-Allow-Origin": "*" } });
      },
    });
    const origin = `http://localhost:${foreign.port}`;
    const runtime = await readFile("public/extension-panel-runtime.js", "utf8");
    const server = Bun.serve({
      port: 0,
      fetch: (request) =>
        new URL(request.url).pathname === "/extension-panel-runtime.js"
          ? new Response(runtime, { headers: { "Content-Type": "text/javascript" } })
          : new Response("<!doctype html><title>Panel test</title>", {
              headers: { "Content-Type": "text/html", "Content-Security-Policy": csp },
            }),
    });
    const browser = await engine.launch(launchOptions);
    try {
      const page = await browser.newPage();
      const diagnostics: string[] = [];
      page.on("console", (message) => diagnostics.push(message.text()));
      page.on("pageerror", (error) => diagnostics.push(error.message));
      await page.goto(`http://localhost:${server.port}`, { timeout: 5000 });
      const html = panelSrcDoc(`
        <!doctype html><html><head><script>
          var shared = "&quot; <button>";
          function getShared() { return shared; }
        </script></head><body><p>Panel</p><script>
          const events = [document.readyState, getShared()];
          document.addEventListener("DOMContentLoaded", () => events.push("ready"));
          window.addEventListener("load", async () => {
            events.push("load");
            const fetches = Promise.allSettled([
              fetch("${origin}/get"),
              fetch("${origin}/post", { method: "POST", body: "payload" }),
            ]);
            navigator.sendBeacon("${origin}/beacon", "payload");
            parent.postMessage({ events, fetches: (await fetches).map((result) => result.status) }, "*");
          });
        </script></body></html>`);
      await page.evaluate((srcdoc) => {
        const frame = document.createElement("iframe");
        frame.sandbox.add("allow-scripts");
        frame.srcdoc = srcdoc;
        const output = document.createElement("output");
        window.addEventListener("message", (event) => {
          if (event.source === frame.contentWindow) output.value = JSON.stringify(event.data);
        });
        document.body.append(output, frame);
      }, html);
      const output = page.locator("output");
      await page
        .waitForFunction(() => document.querySelector("output")?.value, null, {
          timeout: 5000,
        })
        .catch((error) => {
          throw new Error(`${error}\n${diagnostics.join("\n")}`);
        });
      const result = JSON.parse((await output.textContent()) ?? "");
      expect(result.events).toEqual(["loading", "&quot; <button>", "ready", "load"]);
      expect(result.fetches).toEqual(["rejected", "rejected"]);
      await page.waitForRequest(origin + "/beacon", { timeout: 500 }).catch(() => undefined);
      expect(requests).toEqual([]);
    } finally {
      await browser.close();
      server.stop(true);
      foreign.stop(true);
    }
  },
  15_000,
);

test.skipIf(!process.env.L8DB_EXTENSION_BROWSER)(
  "real sandbox: lifecycle, permissions, CSP, timeout and isolation",
  async () => {
    const bundle = await Bun.build({
      entrypoints: ["tests/fixtures/extension-browser.ts"],
      target: "browser",
      format: "esm",
      plugins: [
        {
          name: "raw-worker",
          setup(build) {
            build.onResolve({ filter: /^@\// }, (args) => ({
              path: Bun.resolveSync(`./src/${args.path.slice(2)}`, process.cwd()),
            }));
            build.onResolve({ filter: /\.js\?raw$/ }, (args) => ({
              path: resolve(args.resolveDir, args.path),
              namespace: "raw-worker",
            }));
            build.onLoad({ filter: /\.js\?raw$/, namespace: "raw-worker" }, async (args) => ({
              contents: `export default ${JSON.stringify(await readFile(args.path.replace(/\?raw$/, ""), "utf8"))}`,
              loader: "js",
            }));
          },
        },
      ],
    });
    if (!bundle.success) throw new Error(bundle.logs.map(String).join("\n"));
    const source = await bundle.outputs[0].text();
    const server = Bun.serve({
      port: 0,
      fetch: (request) => {
        const path = new URL(request.url).pathname;
        if (path === "/test.js")
          return new Response(source, { headers: { "Content-Type": "text/javascript" } });
        if (path === "/start.js")
          return new Response('import {run} from "/test.js"; window.result = run();', {
            headers: { "Content-Type": "text/javascript" },
          });
        return new Response(
          '<html><body><script src="/start.js" type="module"></script><script>window.untrustedInlineRan = true</script></body></html>',
          { headers: { "Content-Type": "text/html", "Content-Security-Policy": csp } },
        );
      },
    });
    const browser = await engine.launch(launchOptions);
    try {
      const page = await browser.newPage();
      await page.goto(`http://localhost:${server.port}`);
      await page.waitForFunction(() => "result" in window);
      const result = await page.evaluate(
        () => (window as unknown as { result: Promise<Record<string, unknown>> }).result,
      );
      expect(await page.evaluate(() => "untrustedInlineRan" in window)).toBe(false);
      expect(result.vault).toEqual({
        stored: ["s3cret"],
        withoutWrite: 0,
        loaded: [
          {
            id: "c-1",
            name: "Prod",
            kind: "postgres",
            connectionString: "postgres://app@db/prod",
            password: "s3cret",
            profile: {
              id: "c-1",
              name: "Prod",
              kind: "postgres",
              connectionString: "postgres://app@db/prod",
            },
          },
        ],
      });
      expect(result.command).toBe(true);
      expect(result.eventSeen).toBe(true);
      expect(result.disposed).toBe(true);
      expect(result.restarted).toBe(true);
      expect(result.security).toEqual({
        networkBlocked: true,
        databaseBlocked: true,
        storageBlocked: true,
        noWindow: true,
        noTauri: true,
        noProcess: true,
      });
      expect(result.timeout).toBe(true);
      expect(result.isolated).toBe(true);
      expect(result.remaining).toBe(0);
      expect(result.frames).toBe(0);
    } finally {
      await browser.close();
      server.stop(true);
    }
  },
  30000,
);
