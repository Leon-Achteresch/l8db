import { expect, mock, test } from "bun:test";
import * as React from "react";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import type { NotebookCell, NotebookOutput } from "../src/lib/notebook";

const realMarkdown = { ...(await import("../src/lib/markdown")) };
const parse = realMarkdown.parseMarkdown;
let parses = 0;
mock.module("@/lib/markdown", () => ({
  ...realMarkdown,
  parseMarkdown: (source: string) => {
    parses++;
    return parse(source);
  },
}));

const { Markdown } = await import("../src/components/markdown");
const { notebookCellProps, notebookCounters } = await import("../src/features/notebook/cell-props");
const { useNotebookStore } = await import("../src/lib/notebook");

type Dispatcher = { useMemo: <T>(factory: () => T, deps: unknown[]) => T };
const internals = (
  React as unknown as {
    __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: Dispatcher | null };
  }
).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

test("Markdown parses a source once across re-renders", () => {
  let slot: { deps: unknown[]; value: unknown } | null = null;
  internals.H = {
    useMemo: <T>(factory: () => T, deps: unknown[]) => {
      const cached = slot;
      if (cached && deps.every((dep, index) => Object.is(dep, cached.deps[index])))
        return cached.value as T;
      const value = factory();
      slot = { deps, value };
      return value;
    },
  };
  const source = Array.from(
    { length: 200 },
    (_, index) =>
      `## ORDERS ${index}\n\n- **SCOTT** \`id\` [link](https://db.example.com/${index})`,
  ).join("\n\n");
  try {
    parses = 0;
    for (let render = 0; render < 50; render++) Markdown({ source });
    const sameSource = parses;
    Markdown({ source: `${source}\n\nnew` });
    reportScenario("markdown memo", { renders: 51, parses });
    expect(sameSource).toBe(1);
    expect(parses).toBe(2);
  } finally {
    internals.H = null;
  }
});

test("editing one notebook cell keeps sibling cell props stable", async () => {
  const cells: NotebookCell[] = Array.from({ length: 40 }, (_, index) =>
    index % 3 === 0
      ? { id: `c${index}`, type: "markdown", source: `# ORDERS ${index}` }
      : { id: `c${index}`, type: "sql", source: `SELECT * FROM ORDERS WHERE id = ${index}` },
  );
  const outputs: Record<string, NotebookOutput> = Object.fromEntries(
    cells
      .filter((cell) => cell.type === "sql")
      .map((cell, index) => [
        cell.id,
        {
          columns: ["ID"],
          rows: [{ ID: index }],
          rowsAffected: null,
          executionMs: 1,
          ranAt: index,
        },
      ]),
  );
  useNotebookStore.setState((state) => ({
    doc: { ...state.doc, cells },
    outputs,
    running: {},
  }));
  const snapshot = () => {
    const state = useNotebookStore.getState();
    const counters = notebookCounters(state.outputs);
    return state.doc.cells.map((cell, index) =>
      notebookCellProps(
        cell,
        index,
        state.doc.cells.length,
        state.outputs,
        state.running,
        counters,
      ),
    );
  };
  const before = snapshot();
  let typed = 0;
  let churn = 0;
  let edited = 0;
  const edit = await measureScenario(() => {
    for (let index = 0; index < 50; index++) {
      useNotebookStore
        .getState()
        .updateCell("c0", (cell) =>
          cell.type === "markdown" ? { ...cell, source: `# ORDERS ${typed++}` } : cell,
        );
      const after = snapshot();
      if (after[0].cell !== before[0].cell) edited++;
      for (let position = 1; position < after.length; position++) {
        const next = after[position] as Record<string, unknown>;
        const previous = before[position] as Record<string, unknown>;
        if (Object.keys(next).some((key) => !Object.is(next[key], previous[key]))) churn++;
      }
    }
  });
  reportScenario("notebook cell edit", { cells: 40, edits: 50 * 11, edit, churn, edited });
  expect(churn).toBe(0);
  expect(edited).toBe(50 * 11);
  expect(edit.p95Ms / 50).toBeLessThan(2);
});
