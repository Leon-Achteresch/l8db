import { heapStats } from "bun:jsc";
import { expect, mock, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RunLog } from "../src/features/automation/run-log";
import type { GraphBox } from "../src/features/automation/step-graph-layout";
import { TaskList } from "../src/features/automation/task-list";
import { buildNodes } from "../src/features/er-diagram/er-diagram-view/build-graph";
import { buildClusterFrames } from "../src/features/er-diagram/er-diagram-view/cluster-layout";
import { estimateNodeHeight } from "../src/features/er-diagram/er-diagram-view/node-dimensions";
import {
  buildRoutedEdges,
  highlightEdges,
} from "../src/features/er-diagram/er-diagram-view/route-edges";
import { newStep, newTask } from "../src/lib/automation/defaults";
import { buildStepGraph } from "../src/lib/automation/step-graph";
import { useAutomationStore } from "../src/lib/automation/store";
import type { ERSchema, ForeignKeyInfo } from "../src/lib/db";
import type { LogLine, TaskSummary } from "../src/lib/db/automation";
import { buildErClusters } from "../src/lib/er-clusters";
import { erTableKey } from "../src/lib/er-focus";
import { measureScenario, reportScenario } from "./fixtures/usage-performance";

mock.module("elkjs/lib/elk-api.js", () => ({ default: class {} }));
mock.module("elkjs/lib/elk-worker.min.js?url", () => ({ default: "elk-worker.js" }));
const { edgeLanes } = await import("../src/features/automation/step-graph-layout");

const MEBIBYTE = 1024 * 1024;

function erSchema(size: number): ERSchema {
  const names = Array.from({ length: size }, (_, i) => `table_${String(i).padStart(4, "0")}`);
  const foreignKey = (name: string, column: string, target: string): ForeignKeyInfo => ({
    constraint_name: `${name}_${column}_fk`,
    from_schema: "public",
    from_table: name,
    from_column: column,
    to_schema: "public",
    to_table: target,
    to_column: "id",
  });
  const references = ["ref_a", "ref_b", "ref_c"];
  return {
    tables: names.map((name) => ({
      schema: "public",
      name,
      columns: ["id", "parent_id", ...references, "col_0", "col_1", "col_2"].map((column) => ({
        name: column,
        data_type: "integer",
        is_primary_key: column === "id",
        is_nullable: column !== "id",
      })),
    })),
    foreign_keys: names
      .slice(1)
      .flatMap((name, i) => [
        foreignKey(name, "parent_id", names[Math.floor(i / 3)]),
        ...references.map((column, k) =>
          foreignKey(name, column, names[(i * (7919 + k * 31)) % (i + 1)]),
        ),
      ]),
  };
}

function erGraph() {
  const frames = buildClusterFrames(buildErClusters(erSchema(500)).clusters);
  const loaded = new Map(
    frames.map(({ cluster, positions }) => [
      cluster.id,
      buildNodes(cluster.tables, cluster.relatedForeignKeys, positions).map((node, index) => ({
        ...node,
        height: estimateNodeHeight(cluster.tables[index]),
      })),
    ]),
  );
  return { frames, loaded, ids: frames.map((frame) => frame.cluster.id) };
}

test("500 ER tables with 1,996 relationships route within budget", async () => {
  const { frames, loaded, ids } = erGraph();
  const none = new Set<string>();
  const two = new Set(ids.slice(0, 2));
  const all = new Set(ids);
  const partial = await measureScenario(() => {
    buildRoutedEdges(frames, loaded, two, none, false);
  }, 9);
  const cold = await measureScenario(() => {
    buildRoutedEdges(frames, loaded, all, none, false);
  }, 5);

  const routes = new Map();
  const edges = buildRoutedEdges(frames, loaded, all, none, false, routes);
  const cachedRoutes = routes.size;
  buildRoutedEdges(frames, loaded, all, none, false, routes);
  expect(routes.size).toBe(cachedRoutes);

  Bun.gc(true);
  const before = heapStats().heapSize;
  const held = [buildRoutedEdges(frames, loaded, all, none, false)];
  Bun.gc(true);
  const retainedBytes = heapStats().heapSize - before;
  reportScenario("er-routing", {
    tables: 500,
    edges: edges.length,
    clusters: ids.length,
    twoClustersMedianMs: partial.medianMs,
    twoClustersP95Ms: partial.p95Ms,
    allClustersMedianMs: cold.medianMs,
    allClustersP95Ms: cold.p95Ms,
    retainedBytes,
  });
  expect(held[0]).toHaveLength(1996);
  expect(partial.medianMs).toBeLessThan(150);
  expect(partial.p95Ms).toBeLessThan(400);
  expect(cold.medianMs).toBeLessThan(1200);
  expect(cold.p95Ms).toBeLessThan(2500);
  expect(retainedBytes).toBeLessThan(12 * MEBIBYTE);
}, 30_000);

test("selecting another ER table restyles only the relationships of both tables", async () => {
  const { frames, loaded, ids } = erGraph();
  const all = new Set(ids);
  const edges = buildRoutedEdges(frames, loaded, all, new Set(), false);
  expect(highlightEdges(edges, new Set(), false)).toBe(edges);

  const [first, second] = [frames[0].cluster.tables[1], frames[1].cluster.tables[2]].map((table) =>
    erTableKey(table.schema, table.name),
  );
  const touches = (key: string) =>
    edges.filter((edge) => edge.source === key || edge.target === key).length;
  const one = highlightEdges(edges, new Set([first]), false);
  const two = highlightEdges(edges, new Set([second]), false);
  expect(one.filter((edge) => edge.data?.highlighted)).toHaveLength(touches(first));
  const replaced = two.filter((edge, index) => edge !== one[index]).length;
  expect(replaced).toBeGreaterThan(0);
  expect(replaced).toBeLessThanOrEqual(touches(first) + touches(second));
  expect(JSON.stringify(two)).toBe(
    JSON.stringify(buildRoutedEdges(frames, loaded, all, new Set([second]), false)),
  );

  const timing = await measureScenario(() => {
    highlightEdges(edges, new Set([first]), false);
  }, 31);
  reportScenario("er-selection", { edges: edges.length, replaced, ...timing });
  expect(timing.medianMs).toBeLessThan(8);
  expect(timing.p95Ms).toBeLessThan(30);
});

test("edge lanes for 500 automation steps avoid scanning every box per edge", async () => {
  const steps = Array.from({ length: 500 }, (_, i) => ({
    ...newStep("log"),
    id: `s${i}`,
    onFailure:
      i % 3 === 0
        ? ({ type: "goto", stepId: `s${Math.max(0, i - 7)}` } as const)
        : ({ type: "end_failure" } as const),
  }));
  const graph = buildStepGraph(steps);
  const boxes = new Map<string, GraphBox>(
    graph.nodes.map((node, i) => [
      node.id,
      { x: (i % 3) * 10, y: i * 104, width: 252, height: 60 },
    ]),
  );
  let lanes = new Map<string, number>();
  const timing = await measureScenario(() => {
    lanes = edgeLanes(graph, boxes);
  }, 21);
  reportScenario("automation-edge-lanes", {
    nodes: graph.nodes.length,
    edges: graph.edges.length,
    lanes: lanes.size,
    ...timing,
  });
  expect(lanes.size).toBeGreaterThan(100);
  expect(timing.medianMs).toBeLessThan(25);
  expect(timing.p95Ms).toBeLessThan(75);
});

test("a run log with 20,000 lines keeps a bounded number of rows in the DOM", async () => {
  const logs: LogLine[] = Array.from({ length: 20_000 }, (_, seq) => ({
    seq,
    at: "2026-01-01T00:00:00Z",
    level: seq % 20 ? "info" : "warn",
    stepId: null,
    message: `Zeile ${seq}`,
  }));
  let markup = "";
  const timing = await measureScenario(() => {
    markup = renderToStaticMarkup(createElement(RunLog, { logs, steps: [], live: false }));
  }, 15);
  const rows = markup.match(/<li/g)?.length ?? 0;
  reportScenario("automation-run-log", { lines: logs.length, rows, ...timing });
  expect(rows).toBeGreaterThan(0);
  expect(rows).toBeLessThanOrEqual(40);
  expect(timing.medianMs).toBeLessThan(40);
  expect(timing.p95Ms).toBeLessThan(120);
});

test("1,000 automation tasks render a bounded window with their folders", async () => {
  const tasks = Array.from({ length: 1000 }, (_, i) => ({
    task: { ...newTask(`Aufgabe ${i}`), id: `t${i}`, folder: i % 4 ? `Ordner ${i % 10}` : "" },
    state: { lastStatus: "success", nextRunAt: null, disabledReason: null },
    runningRunId: null,
  })) as unknown as TaskSummary[];
  const initial = useAutomationStore.getInitialState();
  const previous = initial.tasks;
  initial.tasks = tasks;
  try {
    let markup = "";
    const timing = await measureScenario(() => {
      markup = renderToStaticMarkup(createElement(TaskList));
    }, 15);
    const rows = markup.match(/data-task-row=/g)?.length ?? 0;
    const items = markup.match(/data-index=/g)?.length ?? 0;
    reportScenario("automation-task-list", { tasks: tasks.length, rows, items, ...timing });
    expect(rows).toBeGreaterThan(0);
    expect(items).toBeLessThanOrEqual(45);
    expect(markup).toContain("Ordner 1");
    expect(timing.medianMs).toBeLessThan(60);
    expect(timing.p95Ms).toBeLessThan(180);
  } finally {
    initial.tasks = previous;
  }
});
