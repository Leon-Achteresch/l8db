import { expect, test } from "bun:test";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import type { AppCheckReport } from "../src/lib/dashboard-app/check";
import { emptyDataset } from "../src/lib/dashboards";
import { openSalesDashboard, SALES_DB, salesRows } from "./fixtures/dash-browser";
import { APP_SQL, appDashboard, COCKPIT, HTML_APP } from "./fixtures/dashboard-app";

function sample(name: keyof typeof APP_SQL) {
  const rows = salesRows(APP_SQL[name].replaceAll("{{segment}}", "null::text"));
  return {
    dataset: { ...emptyDataset(name), mode: "expert", sql: APP_SQL[name] },
    columns: Object.keys(rows[0]),
    rows: rows.slice(0, 200),
  };
}

const react = (body: string) =>
  `import { useData } from "l8db";\nexport default function App() {\n${body}\n}`;

test.skipIf(!process.env.L8DB_DASH_E2E)(
  "apps from the AI are rendered once and answered with errors, text and overflow",
  async () => {
    const queue: object[] = [];
    const answers = new Map<string, AppCheckReport>();
    const board = appDashboard(SALES_DB);
    board.widgets = [];
    const { browser, page, log, errors } = await openSalesDashboard(board, {
      commands: {
        mcp_take_open_requests: () => queue.splice(0),
        mcp_answer_app_check: (args) => {
          answers.set(args.id as string, args.report as AppCheckReport);
          return null;
        },
      },
    });
    const segment = { name: "segment", label: "Segment", type: "text", defaultValue: "" };
    const check = async (code: string, names: (keyof typeof APP_SQL)[] = []) => {
      const id = `c${answers.size}`;
      queue.push({
        kind: "check_app",
        id,
        code,
        data: Object.fromEntries(names.map((name) => [name, sample(name)])),
        variables: [segment],
      });
      await page.evaluate(() =>
        import("/src/lib/db/mcp-open.ts" as string).then(async (api) => {
          const { answerCheck } = await import("/src/lib/dashboard-app/check.ts" as string);
          for (const request of await api.takeMcpOpenRequests()) await answerCheck(request);
        }),
      );
      for (let left = 300; left > 0 && !answers.has(id); left--) await Bun.sleep(50);
      const answer = answers.get(id);
      if (!answer) throw new Error("Keine Antwort");
      return answer;
    };
    try {
      await page.getByRole("button", { name: "Bearbeiten" }).first().waitFor();
      const good = await check(COCKPIT, ["umsatz", "kunden"]);
      expect(good.errors).toEqual([]);
      expect(good.overflow).toEqual([]);
      expect(good.elements).toBeGreaterThan(60);
      expect(good.text).toContain("Industrie");

      const html = await check(HTML_APP, ["laender"]);
      expect(html.errors).toEqual([]);
      expect(html.elements).toBeGreaterThan(5);

      const late = await check(
        `<body onload="mark('c')"><p id="out"></p><script>
          const mark = (text) => { document.getElementById("out").textContent += text; };
          document.addEventListener("DOMContentLoaded", () => mark("a"));
          window.onload = () => mark("b");
        </script></body>`,
      );
      expect(late.errors).toEqual([]);
      expect([...late.text].sort().join("")).toBe("abc");

      const colors = await check(
        `import { useEffect, useRef, useState } from "react";
export default function App() {
  const ref = useRef(null);
  const [text, setText] = useState("");
  useEffect(() => {
    const style = getComputedStyle(ref.current);
    setText([style.color, style.backgroundColor, style.borderColor].map((value) => value === "rgba(0, 0, 0, 0)" ? "leer" : "da").join(" "));
  }, []);
  return <p ref={ref} style={{ color: "var(--color-rose-500)", background: "var(--color-primary)", borderColor: "var(--primary)" }}>{text}</p>;
}`,
      );
      expect(colors.text).toBe("da da da");

      const syntax = await check("export default function App() {\n  return <p>;\n}");
      expect(syntax.errors[0]).toMatch(/Zeile \d+/);

      const early = await check(
        react('  const { rows } = useData("laender");\n  return <p>{rows[0].land}</p>;'),
        ["laender"],
      );
      expect(early.errors[0]).toMatch(/undefined/);

      const wide = await check(react('  return <p className="w-[900px]">breit</p>;'));
      expect(wide.errors).toEqual([]);
      expect(wide.overflow.join()).toContain("bei 760 px Breite: p.w-[900px]");

      const empty = await check(react("  return null;"));
      expect(empty.text).toBe("");
      expect(empty.elements).toBeLessThan(2);

      const network = await check('<script src="https://example.com/x.js"></script><p>a</p>');
      expect(network.errors[0]).toContain("Internet");

      expect(await page.locator("iframe").count()).toBe(0);
      expect(
        await page.evaluate(() => localStorage.getItem("l8db.dashboard-app.running")),
      ).toBeNull();
      expect(log).toHaveLength(0);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  90_000,
);

test.skipIf(!process.env.L8DB_DASH_E2E)(
  "an app can be added, edited with its own query and removed in the user interface",
  async () => {
    const board = appDashboard(SALES_DB);
    board.widgets = [];
    board.datasets = [];
    board.pages = undefined;
    board.locked = false;
    const { browser, page, log, errors, shot } = await openSalesDashboard(board);
    try {
      await page.getByRole("button", { name: "Mit KI bauen" }).waitFor();
      await shot("6-leer");
      await page.getByRole("button", { name: "Element hinzufügen" }).click();
      await shot("7-menue");
      await page.getByRole("menuitem", { name: /App \(React oder HTML\)/ }).click();
      const frame = page.frameLocator("iframe");
      await frame.getByRole("heading", { name: "Deine App" }).waitFor();
      await page.waitForTimeout(700);
      await shot("8-starter");
      await page
        .getByRole("button", { name: /bearbeiten/i })
        .last()
        .click();
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Daten" }).click();
      await dialog.locator(".monaco-editor .view-lines").click();
      await page.keyboard.insertText("select count(*) as anzahl from orders");
      await shot("9-editor-daten");
      await dialog.getByRole("button", { name: "Code", exact: true }).click();
      await dialog.locator(".monaco-editor .view-lines").click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.insertText("export default function App() { return <p>; }");
      await dialog.getByRole("button", { name: "Übernehmen" }).click();
      expect(await dialog.getByRole("alert").textContent()).toContain("Zeile 1");
      await dialog.locator(".monaco-editor .view-lines").click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.insertText(
        'import { useData } from "l8db";\nexport default function App() {\n  const { rows } = useData("daten1");\n  return <h1 className="p-8 text-5xl">{rows[0]?.anzahl ?? "…"} Bestellungen</h1>;\n}',
      );
      await shot("10-editor-code");
      await dialog.getByRole("button", { name: "Übernehmen" }).click();
      const [{ n }] = salesRows("select count(*) as n from orders");
      await frame.getByRole("heading", { name: `${n} Bestellungen` }).waitFor();
      expect(log.filter((sql) => sql.includes("anzahl"))).toHaveLength(1);
      await page.evaluate(() => {
        const node = document.querySelector('[data-block-type="app"] iframe')?.parentElement;
        const parent = node?.parentElement;
        if (!node || !parent) throw new Error("App fehlt");
        parent.append(node);
      });
      await frame.getByRole("heading", { name: `${n} Bestellungen` }).waitFor();
      expect(await page.locator('[data-block-type="app"]').getByRole("alert").count()).toBe(0);
      await page.getByRole("button", { name: "Element hinzufügen" }).click();
      await page.getByRole("menuitem", { name: /^Text/ }).click();
      await page.getByText("Kurze Erklärung, was diese Seite zeigt.").waitFor();
      await frame.getByRole("heading", { name: `${n} Bestellungen` }).waitFor();
      expect(log.filter((sql) => sql.includes("anzahl"))).toHaveLength(1);
      await shot("11-app-und-text");
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  },
  60_000,
);

test.skipIf(!process.env.L8DB_DASH_E2E)(
  "a 5,000 row app starts fast and leaves nothing behind",
  async () => {
    const board = appDashboard(SALES_DB);
    board.widgets = [];
    const { browser, page } = await openSalesDashboard(board);
    try {
      await page.getByRole("button", { name: "Bearbeiten" }).first().waitFor();
      const code = react(
        '  const { rows } = useData("viele");\n  return <main><b>{rows.length}</b><Chart type="line" data={rows.slice(0, 200)} x="tag" y="wert" /></main>;',
      ).replace("useData }", "Chart, useData }");
      const start = () =>
        page.evaluate(async (code) => {
          const { mountApp } = await import("/src/lib/dashboard-app/host.ts" as string);
          const { EMPTY_STATE } = await import("/src/lib/dashboard-app/protocol.ts" as string);
          const { readTheme } = await import("/src/lib/dashboard-app/theme.ts" as string);
          const holder = document.createElement("div");
          holder.style.cssText = "position:fixed;inset:0";
          document.body.append(holder);
          const rows = Array.from({ length: 5000 }, (_, id) => ({
            tag: `2026-01-${(id % 28) + 1}`,
            wert: id,
            name: `Kunde ${id}`,
          }));
          const from = performance.now();
          await new Promise<void>((resolve, reject) => {
            void mountApp(
              holder,
              code,
              {
                data: {
                  viele: {
                    columns: ["tag", "wert", "name"],
                    rows,
                    loading: false,
                    error: null,
                    truncated: false,
                  },
                },
                state: EMPTY_STATE,
                theme: readTheme(holder),
              },
              (message: { type: string; message?: string }) => {
                if (message.type === "rendered") resolve();
                if (message.type === "error") reject(new Error(message.message));
              },
            ).then((handle: { dispose: () => void }) => {
              (window as unknown as { __app: typeof handle }).__app = handle;
            }, reject);
          });
          const took = performance.now() - from;
          (window as unknown as { __app: { dispose: () => void } }).__app.dispose();
          holder.remove();
          return took;
        }, code);
      const first = await start();
      const times: number[] = [];
      const timing = await measureScenario(async () => {
        times.push(await start());
      });
      times.sort((a, b) => a - b);
      const median = times[Math.floor(times.length / 2)];
      const p95 = times[Math.ceil(times.length * 0.95) - 1];
      await reportScenario("dashboard-app-start", {
        ...timing,
        coldStartMs: first,
        medianMs: median,
        p95Ms: p95,
        sourceRows: 5000,
        framesLeft: await page.locator("iframe").count(),
        databaseRequests: 0,
      });
      expect(await page.locator("iframe").count()).toBe(0);
      expect(first).toBeLessThan(3000);
      expect(p95).toBeLessThan(1000);
    } finally {
      await browser.close();
    }
  },
  90_000,
);
