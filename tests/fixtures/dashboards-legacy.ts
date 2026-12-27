const NO_MAPPING = { dimension: null, dimension2: null, metrics: [], dateColumn: null };
const REVENUE = { id: "m0", agg: "sum", column: "total", label: "Umsatz" };
const COUNT = { id: "m1", agg: "count", column: null, label: "Bestellungen" };
const AVERAGE = { id: "m2", agg: "avg", column: "total", label: "Bestellwert" };
const MONTHLY = { column: "created_at", bucket: "month" };
const CATEGORY = { column: "category", bucket: "none" };
const CUSTOMERS = {
  schema: "public",
  table: "customers",
  fromColumn: "customer_id",
  toColumn: "id",
};

type Json = Record<string, unknown>;

function orders(patch: Json): Json {
  return {
    mode: "simple",
    simple: {
      schema: "public",
      table: "orders",
      join: null,
      dimension: MONTHLY,
      dimension2: null,
      metrics: [REVENUE],
      filters: [],
      dateColumn: "created_at",
      sort: "dimension",
      limit: 50,
      ...patch,
    },
    sql: "",
    mapping: NO_MAPPING,
  };
}

function expert(sql: string, mapping: Json): Json {
  return {
    mode: "expert",
    simple: { ...(orders({}).simple as Json), schema: "", table: "", metrics: [] },
    sql,
    mapping: { ...NO_MAPPING, ...mapping },
  };
}

function build(charts: [string, Json, Json?][]) {
  const datasets = charts.map(([chart, dataset], index) => ({
    id: `d${index}`,
    name: `${chart} ${index}`,
    ...dataset,
  }));
  const widgets = charts.map(([chart, , widget], index) => ({
    id: `w${index}`,
    chart,
    datasetId: `d${index}`,
    title: `${chart} ${index}`,
    period: "all",
    x: (index % 3) * 4,
    y: Math.floor(index / 3) * 8,
    w: 4,
    h: 8,
    ...widget,
  }));
  return { datasets, widgets };
}

const FIRST_CHARTS: [string, Json, Json?][] = [
  ["kpi", orders({})],
  ["area", orders({ metrics: [REVENUE, COUNT] }), { options: { stacked: false } }],
  ["line", orders({}), { period: "90d", options: { curve: "linear", labels: true } }],
  ["column", orders({ dimension2: "category" })],
  ["bars", orders({ dimension: CATEGORY, sort: "metric_desc" })],
  ["funnel", orders({ dimension: CATEGORY, metrics: [COUNT], sort: "metric_desc" })],
  ["donut", orders({ dimension: CATEGORY }), { options: { colorOffset: 2, sortBy: "desc" } }],
  ["rings", orders({ dimension: CATEGORY })],
  ["radar", orders({ dimension: CATEGORY, metrics: [REVENUE, COUNT] })],
  ["scatter", orders({ dimension: CATEGORY, metrics: [COUNT, AVERAGE] })],
  [
    "sankey",
    expert(
      "select c.segment, o.category, sum(o.total) as umsatz from public.orders o join public.customers c on c.id = o.customer_id group by 1, 2 order by 1, 2",
      { dimension: "segment", dimension2: "category", metrics: ["umsatz"] },
    ),
  ],
  [
    "score",
    expert(
      "select category, count(*) as ist, 8000 as soll from public.orders group by 1 order by 1",
      { dimension: "category", metrics: ["ist", "soll"] },
    ),
  ],
  [
    "gauge",
    expert("select sum(total) as umsatz, 20000000 as ziel from public.orders", {
      metrics: ["umsatz", "ziel"],
    }),
  ],
  ["treemap", orders({ dimension: CATEGORY })],
  [
    "heatmap",
    orders({
      join: CUSTOMERS,
      dimension: { column: "join:country", bucket: "none" },
      dimension2: "category",
    }),
  ],
  [
    "table",
    orders({
      join: CUSTOMERS,
      dimension: { column: "join:segment", bucket: "none" },
      metrics: [REVENUE, COUNT, AVERAGE],
      filters: [{ id: "f0", column: "category", operator: "=", value: "Regale" }],
    }),
  ],
];

const CURRENT_CHARTS: [string, Json, Json?][] = [
  ...FIRST_CHARTS,
  [
    "pivot",
    orders({ dimension: CATEGORY, dimension2: "customer_id", metrics: [COUNT] }),
    { period: "30d", page: "details" },
  ],
  [
    "stat",
    orders({ dimension: null, metrics: [AVERAGE] }),
    { h: 3, options: { unit: "€", decimals: 1, headline: "total", compare: "year" } },
  ],
  ["share", orders({ dimension: CATEGORY }), { options: { showPercent: true } }],
  [
    "card",
    orders({ dimension: null, metrics: [REVENUE, COUNT] }),
    { options: { template: "**{{Umsatz}}** aus {{Bestellungen}}" } },
  ],
];

const blocks = [
  { type: "text", text: "### Vertrieb\n\nAlle Beträge in Euro.", variant: "card" },
  { type: "divider", text: "Abschnitt" },
  { type: "link", text: "Details", page: "details", variant: "accent", align: "left" },
].map((block, index) => ({
  id: `b${index}`,
  chart: "kpi",
  datasetId: null,
  title: "",
  period: "all",
  block,
  x: 0,
  y: 60 + index * 3,
  w: 6,
  h: 2,
}));

const current = build(CURRENT_CHARTS);

export const FIRST_RELEASE_DASHBOARD = {
  id: "first",
  connectionId: "c1",
  database: null,
  name: "Aus v0.3.32",
  ...build(FIRST_CHARTS),
  refreshSec: 0,
  locked: false,
  createdAt: 1,
};

export const PREVIOUS_RELEASE_DASHBOARD = {
  id: "previous",
  connectionId: "c1",
  database: null,
  name: "Aus v0.24.0",
  datasets: current.datasets,
  widgets: [...current.widgets, ...blocks],
  variables: [
    {
      id: "v0",
      name: "category",
      label: "Artikelgruppe",
      type: "select",
      defaultValue: "",
      column: { schema: "public", table: "orders", column: "category", dataType: "text" },
    },
  ],
  pages: [
    { id: "main", name: "Übersicht" },
    { id: "details", name: "Details" },
  ],
  theme: {
    brand: "Beispiel GmbH",
    primary: "#0f766e",
    palette: ["#0f766e", "#f59e0b"],
    card: "elevated",
    density: "normal",
    radius: 12,
    header: true,
    nav: "tabs",
  },
  design: { css: ".dashboard-widget { border-radius: 4px; }", enabled: true },
  refreshSec: 300,
  locked: true,
  createdAt: 1,
};
