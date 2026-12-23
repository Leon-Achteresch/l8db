import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { reportScenario } from "../scripts/performance-report";
import { SidebarNav } from "../src/components/primitives/sidebar-nav";
import { selectAiHistory } from "../src/lib/ai/history-entries";
import type { AiSession } from "../src/lib/ai/store";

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

test("streaming into one of 1,000 chats keeps the history entries untouched", async () => {
  const chat = (index: number): AiSession => ({
    id: `chat-${index}`,
    title: `Gespräch ${index}`,
    profileId: "codex",
    nativeId: null,
    cwd: "",
    messages: [],
    connectionIds: [],
    updatedAt: index,
    ...(index % 10 ? {} : { deleted: true }),
  });
  let sessions = Array.from({ length: 1_000 }, (_, index) => chat(index));
  const change = (index: number, patch: Partial<AiSession>) => {
    sessions = sessions.map((entry, position) =>
      position === index ? { ...entry, ...patch } : entry,
    );
    return selectAiHistory({ sessions });
  };
  const started = change(500, { deleted: undefined, updatedAt: 2_000 });
  expect(started).toHaveLength(901);
  expect(started[0]).toEqual({
    id: "chat-500",
    title: "Gespräch 500",
    icon: undefined,
    failed: undefined,
  });
  expect(started[1].id).toBe("chat-999");
  const durations: number[] = [];
  let rebuilt = 0;
  for (let frame = 0; frame < 300; frame++) {
    sessions = sessions.map((entry, index) =>
      index === 500
        ? {
            ...entry,
            updatedAt: 2_001 + frame,
            messages: [{ role: "assistant", text: "x".repeat(frame) }],
          }
        : entry,
    );
    const start = performance.now();
    if (selectAiHistory({ sessions }) !== started) rebuilt++;
    durations.push(performance.now() - start);
  }
  const timing = percentiles(durations);
  await reportScenario("ai-chat-history-streaming", { chats: sessions.length, rebuilt, ...timing });
  expect(rebuilt).toBe(0);
  expect(timing.p95Ms).toBeLessThan(5);
  expect(change(500, { title: "Umbenannt" })[0].title).toBe("Umbenannt");
  expect(change(500, { failed: true })[0].failed).toBe(true);
  expect(change(500, { deleted: true }).some((entry) => entry.id === "chat-500")).toBe(false);
  expect(change(1, { updatedAt: 9_000 })[0].id).toBe("chat-1");
});
