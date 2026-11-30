import { expect, mock, test } from "bun:test";

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
mock.module("@tauri-apps/api/core", () => ({
  Resource: class {},
  Channel: class {},
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    calls.push({ cmd, args });
    return null;
  },
}));

const { isChoiceClosed, isChoiceRequest, useDashboardChoiceStore } = await import(
  "@/lib/dashboards/choice"
);

const request = (id: string) => ({
  kind: "choose" as const,
  id,
  connectionId: "c1",
  question: "Welche Ansicht?",
  variants: [
    { id: "a", name: "A", label: "Tabelle" },
    { id: "b", name: "B", label: "Diagramm" },
  ],
});

test("nur vollständige Auswahl-Anfragen öffnen das Modal", () => {
  expect(isChoiceRequest(request("x"))).toBe(true);
  expect(isChoiceRequest({ ...request("x"), variants: [request("x").variants[0]] })).toBe(false);
  expect(isChoiceRequest({ connectionId: "c1", table: "orders" })).toBe(false);
  expect(isChoiceRequest(null)).toBe(false);
});

test("Antwort geht einmal an das MCP-Tool, eine neue Frage beantwortet die alte mit keiner", async () => {
  const store = useDashboardChoiceStore.getState();
  store.ask(request("first"));
  store.ask(request("second"));
  expect(calls).toEqual([{ cmd: "mcp_answer_choice", args: { id: "first", choice: null } }]);
  await useDashboardChoiceStore.getState().answer(1);
  await useDashboardChoiceStore.getState().answer(0);
  expect(calls.slice(1)).toEqual([{ cmd: "mcp_answer_choice", args: { id: "second", choice: 1 } }]);
  expect(useDashboardChoiceStore.getState().request).toBeNull();
});

test("nach Ablauf schließt das MCP-Tool nur die eigene Frage, ohne zu antworten", () => {
  const before = calls.length;
  useDashboardChoiceStore.getState().ask(request("late"));
  expect(isChoiceClosed({ kind: "choose_closed", id: "late" })).toBe(true);
  expect(isChoiceClosed(request("late"))).toBe(false);
  useDashboardChoiceStore.getState().close("other");
  expect(useDashboardChoiceStore.getState().request?.id).toBe("late");
  useDashboardChoiceStore.getState().close("late");
  expect(useDashboardChoiceStore.getState().request).toBeNull();
  expect(calls.length).toBe(before);
});
