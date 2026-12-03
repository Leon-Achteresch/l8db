import { expect, test } from "bun:test";
import { resolveSources } from "../src/features/dashboard/use-chart-sources";
import type { SavedConnection } from "../src/lib/connections";
import {
  confirmExpertSql,
  dashboardSourceParts,
  parseDashboard,
  sanitizeSources,
  serializeDashboard,
} from "../src/lib/dashboard-file";
import {
  type ChartKind,
  chartSources,
  comparePlan,
  type Dashboard,
  type DatasetShape,
  type DatasetSource,
  dashboardSources,
  datasetForSource,
  datasetSql,
  emptyDataset,
  MAX_SOURCES,
  mergeSources,
  SOURCE_KEY,
  sourceKey,
  sourceLabels,
  sourceMetricKeys,
} from "../src/lib/dashboards";
import type { VariableScope } from "../src/lib/dashboards/variables";

const SHAPE: DatasetShape = {
  dimension: "dim",
  dimension2: null,
  metrics: [{ key: "m0", label: "Umsatz", agg: "sum" }],
  hasDate: false,
};
const FLAT: DatasetShape = { ...SHAPE, dimension: null };

function connection(id: string, name: string, kind: SavedConnection["kind"], url: string) {
  return { id, name, kind, connectionString: url } as SavedConnection;
}

const CONNECTIONS = [
  connection("prod", "Produktion", "postgres", "postgres://u@h/shop_prod"),
  connection("stage", "Staging", "postgres", "postgres://u@h/shop_stage"),
  connection("my", "Altsystem", "mysql", "mysql://u@h/shop"),
  connection("lite", "Kasse", "sqlite", "sqlite:/tmp/kasse.db"),
  connection("ms", "Lager", "mssql", "mssql://u@h/lager"),
  connection("ora", "Finanz", "oracle", "oracle://fibu@h:1521/XE"),
];

test("the home connection always leads, duplicates collapse and six databases are the limit", () => {
  const board = {
    connectionId: "prod",
    compare: [
      { connectionId: "stage" },
      { connectionId: "prod" },
      { connectionId: "stage" },
      { connectionId: "stage", database: "archiv" },
      { connectionId: "" },
      ...Array.from({ length: 8 }, (_, index) => ({ connectionId: `kunde-${index}` })),
    ],
  };
  const all = dashboardSources(board);
  expect(all).toHaveLength(MAX_SOURCES);
  expect(all.slice(0, 3)).toEqual([
    { connectionId: "prod" },
    { connectionId: "stage" },
    { connectionId: "stage", database: "archiv" },
  ]);
  expect(new Set(all.map(sourceKey)).size).toBe(MAX_SOURCES);
  expect(sourceKey({ connectionId: "a", database: "b" })).not.toBe(
    sourceKey({ connectionId: "a", schema: "b" }),
  );
});

test("a pinned chart ignores the dashboard comparison and hidden databases never empty a chart", () => {
  const board = {
    connectionId: "prod",
    compare: [{ connectionId: "stage" }, { connectionId: "my" }],
    compareOff: [] as string[],
  };
  expect(chartSources(board, null).map((source) => source.connectionId)).toEqual([
    "prod",
    "stage",
    "my",
  ]);
  expect(chartSources(board, { sources: [{ connectionId: "lite" }] })).toEqual([
    { connectionId: "lite" },
  ]);
  expect(chartSources(board, { sources: [] })).toHaveLength(3);
  board.compareOff = [sourceKey({ connectionId: "stage" })];
  expect(chartSources(board, null).map((source) => source.connectionId)).toEqual(["prod", "my"]);
  board.compareOff = dashboardSources(board).map(sourceKey);
  expect(chartSources(board, null)).toEqual([{ connectionId: "prod" }]);
  expect(chartSources({ connectionId: "prod" }, null)).toEqual([{ connectionId: "prod" }]);
});

test("malformed stored source lists degrade to the home connection instead of throwing", () => {
  const broken = { connectionId: "prod", compare: "stage", compareOff: 7 } as unknown as Dashboard;
  expect(chartSources(broken, { sources: "x" as unknown as DatasetSource[] })).toEqual([
    { connectionId: "prod" },
  ]);
  expect(
    chartSources(
      {
        connectionId: "prod",
        compare: [null, 5, { connectionId: 9 }] as unknown as DatasetSource[],
      },
      null,
    ),
  ).toEqual([{ connectionId: "prod" }]);
  expect(sanitizeSources("x")).toEqual([]);
  expect(
    sanitizeSources([
      null,
      "stage",
      { connectionId: " " },
      { connectionId: "stage", database: 5, schema: "s", name: "Staging", extra: true },
      ...Array.from({ length: 9 }, (_, index) => ({ connectionId: `c${index}` })),
    ]),
  ).toEqual([
    { connectionId: "stage", schema: "s", name: "Staging" },
    ...Array.from({ length: MAX_SOURCES - 1 }, (_, index) => ({ connectionId: `c${index}` })),
  ]);
});

test("labels name the connection, or the database or schema when one connection appears twice", () => {
  const label = (sources: Parameters<typeof sourceLabels>[0]) => sourceLabels(sources);
  expect(
    label([
      { connectionId: "a", name: "Produktion", database: "shop" },
      { connectionId: "b", name: "Staging", database: "shop" },
    ]),
  ).toEqual(["Produktion", "Staging"]);
  expect(
    label([
      { connectionId: "a", name: "Server", database: "shop_prod" },
      { connectionId: "a", name: "Server", database: "shop_stage" },
      { connectionId: "b", name: "Extern", database: "shop_prod" },
    ]),
  ).toEqual(["shop_prod", "shop_stage", "Extern"]);
  expect(
    label([
      { connectionId: "a", name: "Server", database: "db", schema: null, defaultSchema: "public" },
      { connectionId: "a", name: "Server", database: "db", schema: "archiv" },
    ]),
  ).toEqual(["public", "archiv"]);
  expect(
    label([
      { connectionId: "a", name: "Gleich", database: null },
      { connectionId: "b", name: "Gleich", database: null },
    ]),
  ).toEqual(["Gleich", "Gleich (2)"]);
});

test("sources resolve by id, then by name, and missing connections stay visible", () => {
  const resolved = resolveSources(
    [
      { connectionId: "prod" },
      { connectionId: "stage", database: "shop_qa" },
      { connectionId: "renamed-id", name: "Kasse" },
      { connectionId: "gone", name: "Kunde Nord" },
      { connectionId: "gone-2" },
      { connectionId: "my" },
      { connectionId: "ora", schema: "ARCHIV" },
    ],
    "prod",
    "shop_live",
    CONNECTIONS,
    { stage: "ignored", my: "erp" },
  );
  expect(
    resolved.map(({ label, connectionId, database, defaultSchema, home, connection }) => [
      label,
      connectionId,
      database,
      defaultSchema,
      home,
      Boolean(connection),
    ]),
  ).toEqual([
    ["Produktion", "prod", "shop_live", "public", true, true],
    ["Staging", "stage", "shop_qa", "public", false, true],
    ["Kasse", "lite", null, "main", false, true],
    ["Kunde Nord", "gone", null, null, false, false],
    ["Unbekannte Verbindung", "gone-2", null, null, false, false],
    ["Altsystem", "my", "erp", "erp", false, true],
    ["Finanz", "ora", "XE", "FIBU", false, true],
  ]);
  expect(resolved[6].schema).toBe("ARCHIV");
});

test("a builder chart follows each database's own default schema and dialect", () => {
  const dataset = emptyDataset("Bestellungen");
  dataset.simple = {
    ...dataset.simple,
    schema: "public",
    table: "orders",
    metrics: [{ id: "m", agg: "count", column: "", label: "Anzahl" }],
    joins: [
      { id: "j1", schema: "public", table: "customers", fromColumn: "customer_id", toColumn: "id" },
      { id: "j2", schema: "billing", table: "plans", fromColumn: "plan_id", toColumn: "id" },
    ],
  };
  const origin = { schema: null, defaultSchema: "public" };
  const schemas = (target: { schema: string | null; defaultSchema: string | null }) => {
    const moved = datasetForSource(dataset, origin, target).simple;
    return [moved.schema, ...(moved.joins ?? []).map((join) => join.schema)];
  };
  expect(schemas({ schema: null, defaultSchema: "dbo" })).toEqual(["dbo", "dbo", "billing"]);
  expect(schemas({ schema: null, defaultSchema: "main" })).toEqual(["main", "main", "billing"]);
  expect(schemas({ schema: "archiv", defaultSchema: "public" })).toEqual([
    "archiv",
    "archiv",
    "billing",
  ]);
  expect(schemas({ schema: null, defaultSchema: null })).toEqual(["public", "public", "billing"]);
  expect(datasetForSource(dataset, origin, origin)).toBe(dataset);
  expect(datasetForSource(dataset, null, { schema: null, defaultSchema: "dbo" })).toBe(dataset);
  const custom = { ...dataset, simple: { ...dataset.simple, schema: "billing" } };
  expect(datasetForSource(custom, origin, { schema: null, defaultSchema: "dbo" })).toBe(custom);
  const expert = { ...dataset, mode: "expert" as const, sql: "select 1" };
  expect(datasetForSource(expert, origin, { schema: "x", defaultSchema: "dbo" })).toBe(expert);
  expect(dataset.simple.schema).toBe("public");

  const lite = datasetSql(
    datasetForSource(dataset, origin, { schema: null, defaultSchema: "main" }),
    "sqlite",
    "all",
  );
  const mssql = datasetSql(
    datasetForSource(dataset, origin, { schema: null, defaultSchema: "dbo" }),
    "mssql",
    "all",
  );
  expect(lite).toContain('"main"."orders"');
  expect(lite).not.toContain("public");
  expect(mssql).toContain("[dbo].[orders]");
  expect(mssql).toContain("[billing].[plans]");
});

test("every chart type has a comparison layout", () => {
  const plan = (kind: ChartKind, shape: DatasetShape) => {
    const { chart, layout, problem } = comparePlan(kind, shape);
    return `${chart}/${layout}${problem ? "/problem" : ""}`;
  };
  expect(plan("kpi", FLAT)).toBe("sources/list");
  expect(plan("stat", FLAT)).toBe("sources/list");
  expect(plan("gauge", FLAT)).toBe("sources/list");
  expect(plan("bars", FLAT)).toBe("bars/list");
  expect(plan("donut", FLAT)).toBe("donut/list");
  expect(plan("table", FLAT)).toBe("table/list");
  expect(plan("line", SHAPE)).toBe("line/series");
  expect(plan("table", SHAPE)).toBe("table/series");
  expect(plan("kpi", SHAPE)).toBe("line/series");
  expect(plan("donut", SHAPE)).toBe("column/series");
  expect(plan("bars", SHAPE)).toBe("column/series");
  expect(plan("pivot", SHAPE)).toBe("pivot/matrix");
  expect(plan("heatmap", { ...SHAPE, dimension2: "d2" })).toBe("heatmap/matrix/problem");
});

test("without a dimension every database becomes one category", () => {
  const merged = mergeSources(
    FLAT,
    [
      { label: "Produktion", rows: [{ m0: 800 }] },
      { label: "Staging", rows: [{ m0: 520 }] },
      { label: "Altkunde", rows: null },
    ],
    comparePlan("kpi", FLAT),
  );
  expect(merged.shape.dimension).toBe(SOURCE_KEY);
  expect(merged.rows).toEqual([
    { m0: 800, [SOURCE_KEY]: "Produktion" },
    { m0: 520, [SOURCE_KEY]: "Staging" },
  ]);
});

test("with a dimension the databases become series aligned on the same category", () => {
  const merged = mergeSources(
    SHAPE,
    [
      {
        label: "Produktion",
        rows: [
          { dim: "2026-01-01T00:00:00", m0: 10 },
          { dim: "2026-02-01T00:00:00", m0: 20 },
          { dim: "2026-04-01T00:00:00", m0: 40 },
        ],
      },
      {
        label: "Kasse",
        rows: [
          { dim: "2026-02-01", m0: 2 },
          { dim: "2026-03-01", m0: 3 },
        ],
      },
      { label: "Aus", rows: null },
    ],
    comparePlan("line", SHAPE),
  );
  expect(merged.shape.metrics.map((metric) => [metric.key, metric.label])).toEqual([
    ["m0__s0", "Produktion"],
    ["m0__s1", "Kasse"],
    ["m0__s2", "Aus"],
  ]);
  expect(merged.rows).toEqual([
    { dim: "2026-01-01T00:00:00", m0__s0: 10 },
    { dim: "2026-02-01T00:00:00", m0__s0: 20, m0__s1: 2 },
    { dim: "2026-03-01", m0__s1: 3 },
    { dim: "2026-04-01T00:00:00", m0__s0: 40 },
  ]);
});

test("ranked categories keep the first database's order and a two-database table gets a delta", () => {
  const shape: DatasetShape = {
    ...SHAPE,
    metrics: [
      { key: "m0", label: "Umsatz", agg: "sum" },
      { key: "m1", label: "Anzahl", agg: "count" },
    ],
  };
  const merged = mergeSources(
    shape,
    [
      {
        label: "Produktion",
        rows: [
          { dim: "pro", m0: 300.3, m1: 3 },
          { dim: "free", m0: 100.1, m1: 9 },
          { dim: "team", m0: 200, m1: null },
        ],
      },
      {
        label: "Staging",
        rows: [
          { dim: "free", m0: 90, m1: 7 },
          { dim: "enterprise", m0: 1, m1: 1 },
          { dim: "team", m0: "250.5", m1: 4 },
        ],
      },
    ],
    comparePlan("table", shape),
  );
  expect(merged.rows.map((row) => row.dim)).toEqual(["pro", "free", "team", "enterprise"]);
  expect(merged.shape.metrics.map((metric) => metric.label)).toEqual([
    "Umsatz · Produktion",
    "Umsatz · Staging",
    "Anzahl · Produktion",
    "Anzahl · Staging",
    "Δ Umsatz",
    "Δ Anzahl",
  ]);
  expect(merged.rows[1]).toEqual({
    dim: "free",
    m0__s0: 100.1,
    m1__s0: 9,
    m0__s1: 90,
    m1__s1: 7,
    m0__delta: -10.1,
    m1__delta: -2,
  });
  expect(merged.rows[0].m0__delta).toBeNull();
  expect(merged.rows[2]).toMatchObject({ m0__delta: 50.5, m1__delta: null });
  const three = mergeSources(
    shape,
    [
      { label: "A", rows: [] },
      { label: "B", rows: [] },
      { label: "C", rows: [] },
    ],
    comparePlan("table", shape),
  );
  expect(three.shape.metrics).toHaveLength(6);
  expect(three.rows).toEqual([]);
});

test("pivot, heatmap and sankey use the database as second dimension", () => {
  const merged = mergeSources(
    SHAPE,
    [
      { label: "Produktion", rows: [{ dim: "EU", m0: 1 }] },
      { label: "Staging", rows: [{ dim: "EU", m0: 2 }] },
    ],
    comparePlan("pivot", SHAPE),
  );
  expect(merged.shape).toMatchObject({ dimension: "dim", dimension2: SOURCE_KEY });
  expect(merged.rows).toEqual([
    { dim: "EU", m0: 1, [SOURCE_KEY]: "Produktion" },
    { dim: "EU", m0: 2, [SOURCE_KEY]: "Staging" },
  ]);
});

const FILE: Dashboard = {
  id: "local",
  connectionId: "prod",
  database: "shop",
  name: "Vergleich",
  datasets: [{ ...emptyDataset("Zahl"), sources: [{ connectionId: "lite", name: "Kasse" }] }],
  widgets: [],
  refreshSec: 0,
  createdAt: 1,
  compare: [
    { connectionId: "stage", name: "Staging" },
    { connectionId: "my", name: "Altsystem", database: "erp" },
  ],
  compareOff: ["stage\u0000"],
};

test("dashboard files keep the compared databases but not who switched one off", () => {
  const text = serializeDashboard(FILE);
  expect(JSON.parse(text).compare).toEqual(FILE.compare);
  expect(text).not.toContain("compareOff");
  const parsed = parseDashboard(text);
  expect(parsed.compare).toEqual(FILE.compare);
  expect(parsed.datasets[0].sources).toEqual([{ connectionId: "lite", name: "Kasse" }]);
  const hostile = parseDashboard(
    JSON.stringify({
      name: "x",
      widgets: [],
      datasets: [{ ...emptyDataset("a"), sources: "prod" }],
      compare: [{ connectionId: 5 }, "x"],
      compareOff: ["a"],
    }),
  );
  expect(hostile.compare).toBeUndefined();
  expect(hostile.compareOff).toBeUndefined();
  expect(hostile.datasets[0].sources).toBeUndefined();
  expect(JSON.parse(serializeDashboard({ ...FILE, compare: [] })).compare).toBeUndefined();
});

test("importing a dashboard that reads other connections asks first", () => {
  expect(dashboardSourceParts(FILE)).toEqual(["Staging", "Altsystem · erp", "Kasse"]);
  const prompts: string[] = [];
  if (typeof window === "undefined")
    Object.defineProperty(globalThis, "window", { value: {}, configurable: true });
  Object.defineProperty(window, "confirm", {
    value: (message: string) => prompts.push(message) > 1,
    configurable: true,
    writable: true,
  });
  expect(confirmExpertSql(FILE)).toBe(false);
  expect(confirmExpertSql(FILE)).toBe(true);
  expect(prompts[0]).toContain("liest aus weiteren Verbindungen");
  expect(prompts[0]).toContain("Altsystem · erp");
  expect(confirmExpertSql({ ...FILE, compare: [], datasets: [] })).toBe(true);
  expect(prompts).toHaveLength(2);
});

test("a filter variable bound to the home schema still filters the mapped databases", () => {
  const dataset = emptyDataset("Bestellungen");
  dataset.simple = {
    ...dataset.simple,
    schema: "public",
    table: "orders",
    metrics: [{ id: "m", agg: "count", column: "", label: "Anzahl" }],
  };
  const scope = {
    variables: [
      {
        name: "status",
        label: "Status",
        type: "select",
        column: { schema: "public", table: "orders", column: "status" },
      },
    ],
    values: { status: "paid" },
  } as unknown as VariableScope;
  const origin = { schema: null, defaultSchema: "public" };
  const moved = datasetForSource(dataset, origin, { schema: null, defaultSchema: "dbo" });
  expect(moved.simple.schemaOrigin).toBe("public");
  expect(datasetSql(dataset, "postgres", "all", scope)).toContain("'paid'");
  expect(datasetSql(moved, "mssql", "all", scope)).toContain("'paid'");
  const again = datasetForSource(moved, origin, { schema: "archiv", defaultSchema: "dbo" });
  expect(again).toBe(moved);
  const empty = { ...dataset, simple: { ...dataset.simple, schema: "" } };
  expect(
    datasetForSource(empty, origin, { schema: "archiv", defaultSchema: "x" }).simple.schema,
  ).toBe("archiv");
  expect(datasetForSource(empty, origin, { schema: null, defaultSchema: "main" })).toBe(empty);
});

test("time buckets align across dialects that format the bucket differently", () => {
  const shape: DatasetShape = { ...SHAPE, hasDate: true };
  const plan = comparePlan("line", shape);
  const merged = (bucket: "month" | "year" | "quarter" | "day" | "week", a: string, b: string) =>
    mergeSources(
      shape,
      [
        { label: "A", rows: [{ [SHAPE.dimension ?? ""]: a, [SHAPE.metrics[0].key]: 1 }] },
        { label: "B", rows: [{ [SHAPE.dimension ?? ""]: b, [SHAPE.metrics[0].key]: 2 }] },
      ],
      plan,
      bucket,
    ).rows;
  expect(merged("month", "2026-03-01T00:00:00+01:00", "2026-03")).toHaveLength(1);
  expect(merged("year", "2026-01-01 00:00:00", "2026")).toHaveLength(1);
  expect(merged("quarter", "2026-04-01T00:00:00", "2026-Q2")).toHaveLength(1);
  expect(merged("day", "2026-03-09T00:00:00", "2026-03-09")).toHaveLength(1);
  expect(merged("week", "2026-03-09T00:00:00", "2026-W10")).toHaveLength(1);
  expect(merged("month", "2026-03-01T00:00:00", "2026-04")).toHaveLength(2);
  expect(
    mergeSources(
      shape,
      [
        { label: "A", rows: [{ [SHAPE.dimension ?? ""]: "2026-03-01T00:00:00" }] },
        { label: "B", rows: [{ [SHAPE.dimension ?? ""]: "2026-03" }] },
      ],
      plan,
    ).rows,
  ).toHaveLength(2);
});

test("a chart's chosen metrics keep every database's series in a comparison", () => {
  const plan = comparePlan("bars", SHAPE);
  const key = SHAPE.metrics[0].key;
  const part = (label: string) => ({ label, rows: [{ [SHAPE.dimension ?? ""]: "EU", [key]: 1 }] });
  const three = mergeSources(SHAPE, [part("A"), part("B"), part("C")], plan).shape;
  expect(sourceMetricKeys(three, [key])).toEqual(
    three.metrics.filter((metric) => metric.key.startsWith(key)).map((metric) => metric.key),
  );
  expect(sourceMetricKeys(three, [key]).length).toBe(3);
  expect(sourceMetricKeys(three, ["fehlt"])).toEqual([]);
});

test("stored source lists are trimmed and oversized fields dropped instead of cut", () => {
  expect(
    sanitizeSources([
      { connectionId: " c2 ", database: " shop ", schema: "x".repeat(201), name: " Stage " },
    ]),
  ).toEqual([{ connectionId: "c2", database: "shop", name: "Stage" }]);
  expect(sanitizeSources([{ connectionId: "x".repeat(201) }])).toEqual([]);
});

test("week buckets align across the year boundary and value rankings keep their order", () => {
  const shape: DatasetShape = { ...SHAPE, hasDate: true };
  const dim = SHAPE.dimension ?? "";
  const key = SHAPE.metrics[0].key;
  const week = (a: string, b: string) =>
    mergeSources(
      shape,
      [
        { label: "A", rows: [{ [dim]: a, [key]: 1 }] },
        { label: "B", rows: [{ [dim]: b, [key]: 2 }] },
      ],
      comparePlan("line", shape),
      "week",
    ).rows;
  expect(week("2025-12-29T00:00:00", "2026-W00")).toHaveLength(1);
  expect(week("2025-12-31", "2025-W52")).toHaveLength(1);
  expect(week("2026-01-05", "2026-W01")).toHaveLength(1);
  expect(week("2026-01-05", "2026-W00")).toHaveLength(2);

  const ranked = (byDimension?: boolean) =>
    mergeSources(
      SHAPE,
      [
        {
          label: "A",
          rows: [
            { [dim]: "Pro", [key]: 9 },
            { [dim]: "Enterprise", [key]: 3 },
          ],
        },
        { label: "B", rows: [{ [dim]: "Enterprise", [key]: 5 }] },
      ],
      comparePlan("bars", SHAPE),
      undefined,
      byDimension,
    ).rows.map((row) => row[dim]);
  expect(ranked(false)).toEqual(["Pro", "Enterprise"]);
  expect(ranked(undefined)).toEqual(["Pro", "Enterprise"]);
  const sorted = (byDimension: boolean) =>
    mergeSources(
      SHAPE,
      [
        {
          label: "A",
          rows: [
            { [dim]: "Enterprise", [key]: 1 },
            { [dim]: "Team", [key]: 2 },
          ],
        },
        { label: "B", rows: [{ [dim]: "Pro", [key]: 3 }] },
      ],
      comparePlan("bars", SHAPE),
      undefined,
      byDimension,
    ).rows.map((row) => row[dim]);
  expect(sorted(true)).toEqual(["Enterprise", "Pro", "Team"]);
  expect(sorted(false)).toEqual(["Enterprise", "Team", "Pro"]);
});

test("a result column named like the database column keeps its values", () => {
  const flat: DatasetShape = { ...FLAT, metrics: [{ key: SOURCE_KEY, label: "x", agg: "sum" }] };
  const merged = mergeSources(
    flat,
    [
      { label: "A", rows: [{ [SOURCE_KEY]: 4 }] },
      { label: "B", rows: [{ [SOURCE_KEY]: 7 }] },
    ],
    comparePlan("kpi", flat),
  );
  const tag = merged.shape.dimension ?? "";
  expect(tag).not.toBe(SOURCE_KEY);
  expect(merged.rows.map((row) => [row[tag], row[SOURCE_KEY]])).toEqual([
    ["A", 4],
    ["B", 7],
  ]);
});
