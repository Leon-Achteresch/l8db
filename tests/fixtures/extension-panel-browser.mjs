import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium, webkit } from "playwright";
import { panelSrcDoc } from "../../src/lib/extensions/panel-scripts.ts";

async function serve(handler) {
  const server = createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

const config = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));
const csp = Object.entries(config.app.security.csp)
  .map(([key, value]) => `${key} ${value}`)
  .join("; ");
const runtime = await readFile("public/extension-panel-runtime.js", "utf8");
const requests = [];
const foreign = await serve((request, response) => {
  requests.push(`${request.method} ${request.url}`);
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.end("ok");
});
const { origin } = foreign;
const server = await serve((request, response) => {
  if (request.url === "/extension-panel-runtime.js") {
    response.setHeader("Content-Type", "text/javascript");
    return response.end(runtime);
  }
  if (request.url === "/panel-probe.js") {
    response.setHeader("Content-Type", "text/javascript");
    return response.end("window.earlyRtc = typeof RTCPeerConnection;");
  }
  response.setHeader("Content-Type", "text/html");
  response.setHeader("Content-Security-Policy", csp);
  response.end("<!doctype html><title>Panel test</title>");
});
const target = process.env.L8DB_EXTENSION_BROWSER;
const engine = target === "webkit" ? webkit : chromium;
try {
  const browser = await engine.launch({
    channel: target === "chrome" ? "chrome" : undefined,
    headless: true,
    timeout: 5000,
  });
  try {
    const page = await browser.newPage();
    const diagnostics = [];
    page.on("console", (message) => diagnostics.push(message.text()));
    page.on("pageerror", (error) => diagnostics.push(error.message));
    await page.goto(server.origin, { timeout: 5000 });
    const html = panelSrcDoc(`
        <!doctype html><html><head><script src="/panel-probe.js"></script><script>
          var shared = "&quot; <button>";
          function getShared() { return shared; }
        </script></head><body>
        <p id="styled" style="color: rgb(1, 2, 3)">Panel</p>
        <img id="image" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">
        <script type="application/json" id="data">{"a":1}</script><script>
          const events = [document.readyState, getShared()];
          document.addEventListener("DOMContentLoaded", () => events.push("ready"));
          window.addEventListener("load", async () => {
            events.push("load");
            const fetches = Promise.allSettled([
              fetch("${origin}/get"),
              fetch("${origin}/post", { method: "POST", body: "payload" }),
            ]);
            navigator.sendBeacon("${origin}/beacon", "payload");
            const hint = document.createElement("link");
            hint.rel = "prefetch";
            hint.href = "${origin}/prefetch";
            document.head.append(hint);
            const child = document.createElement("iframe");
            child.srcdoc = "";
            document.body.append(child);
            let childRtc = "inaccessible";
            try { childRtc = typeof child.contentWindow.RTCPeerConnection; } catch {}
            parent.postMessage({
              events,
              fetches: (await fetches).map((result) => result.status),
              data: JSON.parse(document.getElementById("data").textContent),
              color: getComputedStyle(document.getElementById("styled")).color,
              imageWidth: document.getElementById("image").naturalWidth,
              earlyRtc,
              rtc: [typeof RTCPeerConnection, typeof webkitRTCPeerConnection, typeof RTCDataChannel],
              childRtc,
            }, "*");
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
    const output = await page
      .waitForFunction(() => document.querySelector("output")?.value, null, { timeout: 5000 })
      .catch((error) => {
        throw new Error(diagnostics.join("\n"), { cause: error });
      });
    const result = JSON.parse(await output.jsonValue());
    assert.deepEqual(result.events, ["loading", "&quot; <button>", "ready", "load"]);
    assert.deepEqual(result.fetches, ["rejected", "rejected"]);
    assert.deepEqual(result.data, { a: 1 });
    assert.equal(result.color, "rgb(1, 2, 3)");
    assert.equal(result.imageWidth, 1);
    assert.equal(result.earlyRtc, "undefined");
    assert.deepEqual(result.rtc, ["undefined", "undefined", "undefined"]);
    assert.ok(["undefined", "inaccessible"].includes(result.childRtc));
    await page
      .waitForRequest((request) => request.url().startsWith(origin), { timeout: 500 })
      .catch(() => undefined);
    assert.deepEqual(requests, []);
    console.log(engine.name(), browser.version());
  } finally {
    await browser.close();
  }
} finally {
  server.close();
  foreign.close();
}
