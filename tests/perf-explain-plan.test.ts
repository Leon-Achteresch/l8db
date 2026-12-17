import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ExplainNodeCard } from "../src/features/query/explain-node-card";
import type { ExplainNode } from "../src/lib/db";

function plan(count: number): ExplainNode {
  const node = (n: number) =>
    ({
      "Node Type": n % 3 === 0 ? "Seq Scan" : n % 3 === 1 ? "Hash Join" : "Index Scan",
      "Relation Name": `ORDERS_${n}`,
      "Startup Cost": n,
      "Total Cost": n * 2,
      "Plan Rows": n * 10,
      Filter: n % 4 === 0 ? `(id > ${n})` : undefined,
      Plans: [],
    }) as unknown as ExplainNode & { Plans: ExplainNode[] };
  const root = node(0);
  const queue = [root];
  for (let created = 1; created < count; created++) {
    const parent = queue[0];
    const child = node(created);
    parent.Plans.push(child);
    queue.push(child);
    if (parent.Plans.length === 4) queue.shift();
  }
  return root;
}

function render(root: ExplainNode, selectedId: string | null) {
  return renderToStaticMarkup(
    createElement(ExplainNodeCard, { node: root, depth: 0, selectedId, onSelect: () => undefined }),
  );
}

describe("Performancebudget: Explain-Plan", () => {
  test("2.000 Knoten rendern in begrenzter Zeit", () => {
    expect((ExplainNodeCard as unknown as { $$typeof: symbol }).$$typeof).toBe(
      Symbol.for("react.memo"),
    );
    const root = plan(2_000);
    const timings: number[] = [];
    let html = "";
    for (let run = 0; run < 5; run++) {
      const start = performance.now();
      html = render(root, "0.1.2");
      timings.push(performance.now() - start);
    }
    timings.sort((a, b) => a - b);
    console.info(`Explain 2.000 Knoten: median ${timings[2].toFixed(1)} ms`);
    expect(html.split("<details").length - 1).toBe(2_000);
    expect(html.split("ring-primary/50").length - 1).toBe(1);
    expect(timings[2]).toBeLessThan(400);
  });
});
