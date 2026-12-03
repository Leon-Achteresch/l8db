import { expect, mock, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import type { SavedConnection } from "../src/lib/connections";
import {
  comparePlan,
  type DatasetShape,
  datasetForSource,
  datasetSql,
  emptyDataset,
  mergeSources,
} from "../src/lib/dashboards";

interface Call {
  connectionString: string;
  sql: string;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const executed: Call[] = [];
const cancelled: string[] = [];
const prepared: string[] = [];
const running = new Map<string, number>();
const peak = new Map<string, number>();
const delay = 4;
let gate: Promise<void> | null = null;
let decline = false;

mock.module("@tauri-apps/api/core", () => ({
  Resource: class {},
  Channel: class {},
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    if (cmd === "cancel_execution") {
      cancelled.push(String(args.jobId));
      return true;
    }
    if (cmd === "validate_read_query") return null;
    if (cmd !== "execute_query") throw new Error(`unexpected ${cmd}`);
    const url = String(args.connectionString);
    executed.push({ connectionString: url, sql: String(args.sql) });
    running.set(url, (running.get(url) ?? 0) + 1);
    peak.set(url, Math.max(peak.get(url) ?? 0, running.get(url) ?? 0));
    await (gate ?? wait(delay));
    running.set(url, (running.get(url) ?? 0) - 1);
    return { columns: ["m0"], rows: [{ m0: 1 }], rows_affected: null, execution_time_ms: 1 };
  },
}));

const { useConnectionsStore } = await import("../src/lib/connections");

mock.module("@/lib/prepare-connection", () => ({
  PASSWORD_DECLINED: "Ohne Passwort kann nicht verbunden werden.",
  prepareConnection: async (id: string) => {
    prepared.push(id);
    await wait(2);
    if (decline) throw new Error("Ohne Passwort kann nicht verbunden werden.");
    const found = useConnectionsStore.getState().connections.find((entry) => entry.id === id);
    if (!found) throw new Error("Die Verbindung existiert nicht mehr.");
    return found;
  },
}));

const { dashboardQueryOptions } = await import("../src/features/dashboard/use-dataset-query");

const CONNECTIONS = [
  { id: "prod", name: "Produktion", kind: "postgres", connectionString: "postgres://u:p@h/prod" },
  { id: "stage", name: "Staging", kind: "postgres", connectionString: "postgres://u:p@h/stage" },
  { id: "lite", name: "Kasse", kind: "sqlite", connectionString: "sqlite:/tmp/kasse.db" },
  { id: "slow", name: "Cloud", kind: "spacetimedb", connectionString: "spacetimedb://t:x@h/db" },
  { id: "locked", name: "Gesperrt", kind: "postgres", connectionString: "postgres://u@h/locked" },
] as SavedConnection[];

useConnectionsStore.setState({ connections: CONNECTIONS, activeId: "prod" });

function reset() {
  executed.length = 0;
  cancelled.length = 0;
  prepared.length = 0;
  running.clear();
  peak.clear();
}

function chartSql(index: number, kind: SavedConnection["kind"], defaultSchema: string | null) {
  const dataset = emptyDataset(`Chart ${index}`);
  dataset.simple = {
    ...dataset.simple,
    schema: "public",
    table: `orders_${index}`,
    metrics: [{ id: "m", agg: "count", column: "", label: "Anzahl" }],
  };
  return datasetSql(
    datasetForSource(
      dataset,
      { schema: null, defaultSchema: "public" },
      { schema: null, defaultSchema },
    ),
    kind,
    "all",
  );
}

const DEFAULTS: Record<string, string | null> = {
  postgres: "public",
  sqlite: "main",
  spacetimedb: null,
};

test("20 charts over 4 databases issue one bounded request per chart and database", async () => {
  const client = new QueryClient();
  const sources = CONNECTIONS.slice(0, 4);
  const load = () =>
    Promise.all(
      Array.from({ length: 20 }, (_, chart) =>
        Promise.all(
          sources.map((source) =>
            client.fetchQuery(
              dashboardQueryOptions(
                source,
                null,
                chartSql(chart, source.kind, DEFAULTS[source.kind]),
              ),
            ),
          ),
        ),
      ),
    );
  reset();
  const started = performance.now();
  await load();
  const coldMs = performance.now() - started;
  const requests = executed.length;
  const distinct = new Set(executed.map((call) => `${call.connectionString}\n${call.sql}`)).size;
  const perConnection = sources.map(
    (source) => executed.filter((call) => call.connectionString === source.connectionString).length,
  );
  const limitedPeak = peak.get(CONNECTIONS[3].connectionString) ?? 0;
  const preparedOnce = [...prepared];
  expect(executed.find((call) => call.connectionString.startsWith("sqlite"))?.sql).toContain(
    '"main"."orders_',
  );

  await load();
  const warmRequests = executed.length - requests;

  const twins = await Promise.all(
    Array.from({ length: 12 }, () =>
      client.fetchQuery(dashboardQueryOptions(sources[1], null, "select 'geteilt' as m0")),
    ),
  );
  const sharedRequests = executed.length - requests - warmRequests;

  const before = executed.length;
  await wait(60);
  const idleRequests = executed.length - before;

  await reportScenario("dashboard-compare-fanout", {
    charts: 20,
    databases: sources.length,
    requests,
    distinct,
    perConnection,
    limitedConnectionPeak: limitedPeak,
    prepareCalls: preparedOnce.length,
    coldMs,
    warmRequests,
    sharedRequests,
    idleRequests,
  });
  expect(requests).toBe(80);
  expect(distinct).toBe(80);
  expect(perConnection).toEqual([20, 20, 20, 20]);
  expect(limitedPeak).toBe(1);
  expect(preparedOnce.sort()).toEqual(["lite", "slow", "stage"]);
  expect(warmRequests).toBe(0);
  expect(twins).toHaveLength(12);
  expect(sharedRequests).toBe(1);
  expect(idleRequests).toBe(0);
  expect(coldMs).toBeLessThan(1_000);
  client.clear();
});

test("a declined password is asked once per connection and never retried by other charts", async () => {
  const client = new QueryClient();
  reset();
  decline = true;
  const locked = CONNECTIONS[4];
  const attempt = () =>
    Promise.allSettled(
      Array.from({ length: 20 }, (_, chart) =>
        client.fetchQuery({
          ...dashboardQueryOptions(locked, null, chartSql(chart, "postgres", "public")),
          retry: false,
        }),
      ),
    );
  const first = await attempt();
  const second = await attempt();
  decline = false;
  await reportScenario("dashboard-compare-declined-source", {
    charts: 20,
    rounds: 2,
    prepareCalls: prepared.length,
    requests: executed.length,
  });
  expect([...first, ...second].every((result) => result.status === "rejected")).toBe(true);
  expect(prepared).toEqual(["locked"]);
  expect(executed).toHaveLength(0);
  client.clear();
});

test("leaving the dashboard cancels running comparison queries and never starts queued ones", async () => {
  const client = new QueryClient();
  reset();
  let release = () => {};
  gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const limited = CONNECTIONS[3];
  const open = CONNECTIONS[1];
  const pending = [
    ...Array.from({ length: 6 }, (_, chart) =>
      client.fetchQuery(dashboardQueryOptions(limited, null, chartSql(chart, limited.kind, null))),
    ),
    ...Array.from({ length: 6 }, (_, chart) =>
      client.fetchQuery(dashboardQueryOptions(open, null, chartSql(chart, open.kind, "public"))),
    ),
  ].map((query) => query.catch(() => undefined));
  await wait(30);
  const startedBefore = executed.length;
  await client.cancelQueries();
  await wait(30);
  release();
  gate = null;
  await Promise.all(pending);
  await wait(30);
  await reportScenario("dashboard-compare-cancel", {
    queries: 12,
    startedBeforeCancel: startedBefore,
    cancelled: cancelled.length,
    startedAfterCancel: executed.length - startedBefore,
  });
  expect(startedBefore).toBe(7);
  expect(cancelled).toHaveLength(7);
  expect(executed.length).toBe(startedBefore);
  client.clear();
});

test("merging 6 databases with 5000 rows and 3 metrics each stays fast and bounded", async () => {
  const shape: DatasetShape = {
    dimension: "dim",
    dimension2: null,
    metrics: [
      { key: "m0", label: "Umsatz", agg: "sum" },
      { key: "m1", label: "Anzahl", agg: "count" },
      { key: "m2", label: "Schnitt", agg: "avg" },
    ],
    hasDate: true,
  };
  const day = (index: number) =>
    new Date(Date.UTC(2010, 0, 1) + index * 86_400_000).toISOString().slice(0, 10);
  const parts = Array.from({ length: 6 }, (_, source) => ({
    label: `Datenbank ${source + 1}`,
    rows: Array.from({ length: 5000 }, (_, index) => ({
      dim: source % 2 ? day(index + source * 200) : `${day(index + source * 200)}T00:00:00`,
      m0: index * 1.5,
      m1: index,
      m2: String(index / 7),
    })),
  }));
  const series = comparePlan("line", shape);
  const table = comparePlan("table", shape);
  const matrix = comparePlan("pivot", shape);
  let merged = mergeSources(shape, parts, series);
  const timing = await measureScenario(() => {
    merged = mergeSources(shape, parts, series);
    mergeSources(shape, parts.slice(0, 2), table);
    mergeSources(shape, parts, matrix);
  }, 21);
  const flat = { ...shape, dimension: null };
  const list = mergeSources(
    flat,
    parts.map((part) => ({ label: part.label, rows: part.rows.slice(0, 1) })),
    comparePlan("kpi", flat),
  );
  await reportScenario("dashboard-compare-merge", {
    ...timing,
    databases: parts.length,
    rowsPerDatabase: 5000,
    metrics: shape.metrics.length,
    mergedRows: merged.rows.length,
    mergedSeries: merged.shape.metrics.length,
    listRows: list.rows.length,
  });
  expect(merged.rows).toHaveLength(6000);
  expect(merged.shape.metrics).toHaveLength(18);
  expect(Object.keys(merged.rows[1000]).length).toBeLessThanOrEqual(19);
  expect(merged.rows[0].dim).toBe("2010-01-01T00:00:00");
  expect(merged.rows.at(-1)?.dim).toBe(day(5999));
  expect(list.rows).toHaveLength(6);
  expect(timing.medianMs).toBeLessThan(60);
  expect(timing.p95Ms).toBeLessThan(120);
});
