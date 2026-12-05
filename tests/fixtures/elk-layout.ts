import type { StepGraph } from "@/lib/automation/step-graph";
import type { ERTable, ForeignKeyInfo } from "@/lib/db";
import type { PlanAnalysis } from "@/lib/explain-analysis";

type Kind = "plan" | "step" | "er";

declare global {
  interface Window {
    elkBench: {
      load: () => Promise<void>;
      workers: () => { created: number; alive: number };
      run: (kind: Kind, count: number) => Promise<number[]>;
      restart: () => Promise<{ ms: number; aliveAfterAbort: number }>;
    };
  }
}

const created: Worker[] = [];
const terminated = new Set<Worker>();
const NativeWorker = window.Worker;
window.Worker = class extends NativeWorker {
  constructor(url: string | URL, options?: WorkerOptions) {
    super(url, options);
    created.push(this);
  }
  terminate() {
    terminated.add(this);
    super.terminate();
  }
};

const plan = {
  ops: Array.from({ length: 200 }, (_, index) => ({
    id: `op${index}`,
    parentId: index === 0 ? null : `op${Math.floor((index - 1) / 2)}`,
    warnings: index % 7 === 0 ? ["w"] : [],
  })),
} as unknown as PlanAnalysis;

function stepGraph(): StepGraph {
  const nodes: { id: string; kind: string; parentId: string | null }[] = [
    { id: "__start", kind: "start", parentId: null },
  ];
  const edges: { id: string; source: string; target: string; role: string }[] = [];
  let previous = "__start";
  for (let index = 0; index < 40; index++) {
    const id = `s${index}`;
    nodes.push({ id, kind: "step", parentId: null });
    edges.push({ id: `e${id}`, source: previous, target: id, role: "sequence" });
    previous = id;
  }
  nodes.push({ id: "__end_success", kind: "end_success", parentId: null });
  nodes.push({ id: "__end_failure", kind: "end_failure", parentId: null });
  edges.push({ id: "eend", source: previous, target: "__end_success", role: "sequence" });
  return { nodes, edges } as unknown as StepGraph;
}

const tables: ERTable[] = Array.from({ length: 120 }, (_, index) => ({
  schema: "public",
  name: `t${index}`,
  columns: Array.from({ length: 8 }, (_, column) => ({
    name: column === 0 ? "id" : `c${column}`,
    data_type: "integer",
    is_primary_key: column === 0,
    is_nullable: column > 1,
  })),
}));
const foreignKeys: ForeignKeyInfo[] = tables.slice(1).map((table, index) => ({
  constraint_name: `fk_${table.name}`,
  from_schema: "public",
  from_table: table.name,
  from_column: "c1",
  to_schema: "public",
  to_table: `t${Math.floor(index / 3)}`,
  to_column: "id",
}));

let layouts: Record<Kind, (signal?: AbortSignal) => Promise<unknown>> | null = null;

window.elkBench = {
  async load() {
    const [planModule, stepModule, erModule] = await Promise.all([
      import("@/features/explain/plan-graph-layout"),
      import("@/features/automation/step-graph-layout"),
      import("@/features/er-diagram/er-diagram-view/layout"),
    ]);
    const graph = stepGraph();
    layouts = {
      plan: (signal) => planModule.layoutPlanGraph(plan, "DOWN", signal),
      step: (signal) => stepModule.layoutStepGraph(graph, 1, signal),
      er: () => erModule.computeElkLayout(tables, foreignKeys),
    };
  },
  workers: () => ({ created: created.length, alive: created.length - terminated.size }),
  async run(kind, count) {
    if (!layouts) throw new Error("load() fehlt");
    const times: number[] = [];
    for (let index = 0; index < count; index++) {
      const begin = performance.now();
      await layouts[kind]();
      times.push(performance.now() - begin);
    }
    return times;
  },
  async restart() {
    if (!layouts) throw new Error("load() fehlt");
    const controller = new AbortController();
    const stale = layouts.plan(controller.signal).catch(() => null);
    controller.abort();
    await stale;
    const aliveAfterAbort = window.elkBench.workers().alive;
    const begin = performance.now();
    await layouts.step();
    return { ms: performance.now() - begin, aliveAfterAbort };
  },
};
