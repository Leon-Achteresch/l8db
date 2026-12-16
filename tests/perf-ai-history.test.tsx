import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { reportScenario } from "../scripts/performance-report";
import { SidebarNav } from "../src/components/primitives/sidebar-nav";

function percentiles(durations: number[]) {
  const sorted = [...durations].sort((a, b) => a - b);
  return {
    runs: sorted.length,
    medianMs: Number(sorted[Math.floor(sorted.length / 2)].toFixed(3)),
    p95Ms: Number(sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(3)),
  };
}

test("AI chat history of all connections renders a bounded list per streaming update", async () => {
  const chats = 1_000;
  const items = Array.from({ length: chats }, (_, index) => ({
    id: `chat-${index}`,
    label: `Gespräch ${index} über Verbindung ${index % 12}`,
    icon: createElement("span", null, "•"),
  }));
  const durations: number[] = [];
  let html = "";
  for (let run = 0; run < 30; run++) {
    const start = performance.now();
    html = renderToStaticMarkup(
      createElement(SidebarNav, {
        label: "Gesprächsverlauf",
        items,
        activeId: `chat-${run}`,
        onPick: () => {},
      }),
    );
    durations.push(performance.now() - start);
  }
  const rows = html.match(/data-row/g)?.length ?? 0;
  const timing = percentiles(durations.slice(5));
  expect(rows).toBe(100);
  expect(html).toContain("Ältere anzeigen");
  expect(html.length).toBeLessThan(80_000);
  expect(timing.p95Ms).toBeLessThan(5);
  await reportScenario("ai-chat-history-render", {
    chats,
    rows,
    markupChars: html.length,
    ...timing,
  });
});
