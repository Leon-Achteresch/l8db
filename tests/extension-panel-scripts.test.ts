import { expect, test } from "bun:test";
import { validateManifest } from "../packages/extension-api/src/manifest";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import { panelSrcDoc } from "../src/lib/extensions/panel-scripts";

test("panel inline scripts move to the CSP-safe runtime", () => {
  const result = panelSrcDoc(
    '<!doctype html><html><head><script>var a = 1;</script><script src="https://x/y.js"></script></head><body><p>x</p><script type="text/javascript">\nrun("</p>")\n</script></body></html>',
  );
  expect(result.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"')).toBe(true);
  expect(result).toContain("default-src 'none'");
  expect(result).toContain("connect-src 'none'");
  expect(result).toContain("<body><p>x</p></body>");
  expect(result).toContain('src="/extension-panel-runtime.js" data-scripts="');
  expect(result).toContain("var a = 1;");
  expect(result).toContain("&quot;");
  expect(panelSrcDoc("<p>static</p>")).toContain("connect-src 'none'");
  expect(panelSrcDoc("<p>static</p>")).not.toContain("data-scripts=");
});

test("panel data blocks and script-like comments remain in the document", () => {
  const data = [
    '<script type="application/json" id="data">{"a":1}</script>',
    "<script TYPE='text/plain' id='notes'>notes</script>",
    "<script type=module>export const value = 1;</script>",
    '<!-- <script>throw new Error("comment")</script> -->',
  ];
  const classic =
    '<script data-src="fake" title="1 > 0" TYPE=text/javascript>globalThis.ready = true</script>';
  const result = panelSrcDoc(data.join("") + classic);
  expect(result).toContain(data.join(""));
  expect(result).not.toContain(classic);
  expect(result).toContain('data-scripts="[&quot;globalThis.ready = true&quot;]"');
});

test("preparing mixed panel markup stays bounded near the panel HTML limit", async () => {
  const data = '<script type="application/json">{"values":[1,2,3]}</script>';
  const code = "<script>globalThis.count = (globalThis.count ?? 0) + 1;</script>";
  const blocks = 1500;
  const html = (data + code).repeat(blocks);
  const timings = await measureScenario(() => {
    const result = panelSrcDoc(html);
    expect(result.split(data)).toHaveLength(blocks + 1);
    expect(result.split("data-scripts=")).toHaveLength(2);
    expect(result.length).toBeLessThan(html.length * 2);
  }, 15);
  expect(timings.p95Ms).toBeLessThan(30);
  await reportScenario("extension-panel-prepare", {
    ...timings,
    characters: html.length,
    scriptBlocks: blocks * 2,
    limits: { p95Ms: 30 },
  });
});

test("commands can be placed in the navigation rail", () => {
  const manifest = {
    id: "test.nav",
    publisher: "test",
    name: "Nav",
    version: "1.0.0",
    engines: { l8db: ">=0.1.0 <2.0.0", api: "^1.3.0" },
    main: "dist/extension.js",
    activationEvents: ["onCommand:nav.open"],
    contributes: {
      commands: [{ id: "nav.open", title: "Öffnen", icon: "scroll-text" }],
      menus: [{ command: "nav.open", location: "navigation" }],
    },
  };
  expect(validateManifest(manifest).contributes?.menus?.[0].location).toBe("navigation");
  expect(() =>
    validateManifest({
      ...manifest,
      contributes: { ...manifest.contributes, menus: [{ command: "nav.open", location: "rail" }] },
    }),
  ).toThrow();
});
