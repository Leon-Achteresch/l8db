import { expect, test } from "bun:test";
import { validateManifest } from "../packages/extension-api/src/manifest";
import { splitPanelScripts } from "../src/lib/extensions/panel-scripts";

test("panel inline scripts move to the CSP-safe runtime", () => {
  const result = splitPanelScripts(
    '<!doctype html><html><head><script>var a = 1;</script><script src="https://x/y.js"></script></head><body><p>x</p><script type="text/javascript">\nrun("</p>")\n</script></body></html>',
  );
  expect(result.scripts).toEqual(["var a = 1;", '\nrun("</p>")\n']);
  expect(result.html).toBe(
    '<!doctype html><html><head><script src="https://x/y.js"></script></head><body><p>x</p><script src="/extension-panel-runtime.js"></script></body></html>',
  );
  expect(splitPanelScripts("<p>static</p>")).toEqual({ html: "<p>static</p>", scripts: [] });
  expect(splitPanelScripts("<p>x</p><script>go()</script>").html).toBe(
    '<p>x</p><script src="/extension-panel-runtime.js"></script>',
  );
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
