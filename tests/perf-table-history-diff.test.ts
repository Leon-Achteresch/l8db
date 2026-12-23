import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import type { TableDiffKind, TableSnapshotDiff } from "../src/lib/db";
import { diffColumnOrder, diffRowMask } from "../src/lib/table-history";

const ROWS = 10_000;
const COLUMNS = 120;
const KINDS: TableDiffKind[] = ["added", "changed", "removed"];

function largeDiff(): TableSnapshotDiff {
  return {
    columns: Array.from({ length: COLUMNS }, (_, index) => ({
      name: index ? `spalte_${index}` : "id",
      dataType: "text",
      key: index === 0,
    })),
    counts: { added: 3334, changed: 3333, removed: 3333, equal: 0 },
    rows: Array.from({ length: ROWS }, (_, row) => ({
      kind: KINDS[row % 3],
      cells: Array.from({ length: COLUMNS }, (_, index) => `wert ${row} ${index}`),
      before: row % 3 === 1 ? [[100, `alt ${row}`]] : [],
    })),
    truncated: false,
    notes: [],
  };
}

test("a 10,000 × 120 diff masks only the rows on screen", async () => {
  const diff = largeDiff();
  const masks = Array.from({ length: 10 }, (_, index) => ({
    column: `spalte_${index + 95}`,
    mode: "hash" as const,
  }));
  const order = await measureScenario(() => {
    expect(diffColumnOrder(diff).slice(0, 3)).toEqual([0, 100, 1]);
  });
  const visible = await measureScenario(() => {
    const mask = diffRowMask(diff, masks);
    for (let row = 4_000; row < 4_040; row++) {
      const masked = mask(diff.rows[row]);
      expect(masked.cells[95]).not.toBe(diff.rows[row].cells[95]);
      expect(masked.cells[1]).toBe(diff.rows[row].cells[1]);
    }
  });
  await reportScenario("table-history-diff-masking", {
    rows: ROWS,
    columns: COLUMNS,
    order,
    visible,
    limits: { orderP95Ms: 30, visibleP95Ms: 60 },
  });
  expect(order.p95Ms).toBeLessThan(30);
  expect(visible.p95Ms).toBeLessThan(60);
});

test.skipIf(!process.env.L8DB_PERF_BROWSER)(
  "scrolling a 10,000 × 120 diff keeps mounted rows and cells untouched",
  async () => {
    const source = resolve(import.meta.dir, "../src");
    const bundle = await Bun.build({
      entrypoints: ["history-diff-entry"],
      target: "browser",
      minify: true,
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [
        {
          name: "history-diff",
          setup(build) {
            build.onResolve({ filter: /^history-diff-entry$/ }, () => ({
              path: resolve(import.meta.dir, "history-diff-entry.tsx"),
              namespace: "entry",
            }));
            build.onLoad({ filter: /.*/, namespace: "entry" }, () => ({
              loader: "tsx",
              contents: `
                import { createRoot } from "react-dom/client";
                import { SnapshotDiffGrid } from "@/features/table/table-history-panel/snapshot-diff-grid";
                const same = (row) => row;
                window.mountDiff = (diff) =>
                  createRoot(document.getElementById("root")).render(
                    <SnapshotDiffGrid diff={diff} rows={diff.rows} maskRow={same} />,
                  );
              `,
            }));
            build.onResolve({ filter: /^@\// }, ({ path }) => ({
              path: Bun.resolveSync(resolve(source, path.slice(2)), source),
            }));
            build.onResolve({ filter: /^react(-dom|\/|$)/ }, ({ path }) => ({
              path: Bun.resolveSync(path, source),
            }));
          },
        },
      ],
    });
    if (!bundle.success) throw new Error(bundle.logs.map(String).join("\n"));
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1200, height: 700 } });
      await page.setContent(
        `<style>#root{display:flex;flex-direction:column;height:700px}.absolute{position:absolute}.relative{position:relative}.sticky{position:sticky}.top-0{top:0}.left-0{left:0}.flex{display:flex}.flex-col{flex-direction:column}.h-full{height:100%}.min-h-0{min-height:0}.flex-1{flex:1 1 0%}.overflow-auto{overflow:auto}.truncate{overflow:hidden;white-space:nowrap}.w-full{width:100%}</style><div id="root"></div>`,
      );
      await page.addScriptTag({ content: await bundle.outputs[0].text() });
      await page.evaluate(
        (diff) => (window as unknown as { mountDiff: (value: unknown) => void }).mountDiff(diff),
        largeDiff(),
      );
      await page.waitForSelector("[data-diff-row]");
      const result = await page.evaluate(async () => {
        const grid = document.querySelector("section");
        if (!grid) throw new Error("Diff grid is missing");
        const frame = () => new Promise(requestAnimationFrame);
        let changed = 0;
        const observer = new MutationObserver((records) => {
          changed += records.filter((record) => record.type !== "childList").length;
        });
        const nodes = () => grid.querySelectorAll("*").length;
        const kept = grid.querySelectorAll("[data-diff-row]")[10];
        observer.observe(grid, { attributes: true, characterData: true, subtree: true });
        const frames: number[] = [];
        let peak = nodes();
        for (let step = 0; step < 40; step++) {
          const started = performance.now();
          if (step < 20) grid.scrollTop += 20;
          else grid.scrollLeft += 200;
          await frame();
          frames.push(performance.now() - started);
          peak = Math.max(peak, nodes());
        }
        await frame();
        await frame();
        observer.disconnect();
        frames.sort((a, b) => a - b);
        return {
          changed,
          peak,
          keptRow: kept.isConnected,
          medianMs: frames[20],
          p95Ms: frames[37],
        };
      });
      await reportScenario("table-history-diff-scroll", {
        ...result,
        rows: ROWS,
        columns: COLUMNS,
        engine: "chromium",
        databaseRequests: 0,
        limits: { peakNodes: 1_100, p95Ms: 100 },
      });
      expect(result.keptRow).toBe(true);
      expect(result.changed).toBe(0);
      expect(result.peak).toBeLessThan(1_100);
      expect(result.p95Ms).toBeLessThan(100);
    } finally {
      await browser.close();
    }
  },
  60_000,
);
