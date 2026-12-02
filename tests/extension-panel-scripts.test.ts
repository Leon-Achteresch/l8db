import { expect, test } from "bun:test";
import { validateManifest } from "../packages/extension-api/src/manifest";
import { panelSrcDoc } from "../src/lib/extensions/panel-scripts";

test("panel inline scripts move to the CSP-safe runtime", () => {
  const result = panelSrcDoc(
    '<!doctype html><html><head><script>var a = 1;</script><script src="https://x/y.js"></script></head><body><p>x</p><script type="text/javascript">\nrun("</p>")\n</script></body></html>',
  );
  expect(result.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"')).toBe(true);
  expect(result).toContain("connect-src 'none'");
  expect(result).toContain("<body><p>x</p></body>");
  expect(result).toContain('src="/extension-panel-runtime.js" data-scripts="');
  expect(result).toContain("var a = 1;");
  expect(result).toContain("&quot;");
  expect(panelSrcDoc("<p>static</p>")).toContain("connect-src 'none'");
  expect(panelSrcDoc("<p>static</p>")).not.toContain("extension-panel-runtime.js");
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
