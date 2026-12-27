import {
  type ChartKind,
  type Dashboard,
  type Dataset,
  type ExpertMapping,
  emptyDataset,
  joinId,
  joinRef,
  type SimpleDataset,
  type Widget,
  type WidgetOptions,
} from "../../src/lib/dashboards";

const JOIN = { schema: "public", table: "customers", fromColumn: "customer_id", toColumn: "id" };
const JOIN_ID = joinId(null, JOIN);
const REVENUE = { id: "m0", agg: "sum" as const, column: "total", label: "Umsatz" };
const COUNT = { id: "m0", agg: "count" as const, column: null, label: "Bestellungen" };
const BASKET = { id: "m0", agg: "avg" as const, column: "total", label: "Bestellwert" };
const MONTHLY = { column: "created_at", bucket: "month" as const };
const EURO = { unit: "€" };
const TOTAL = { headline: "total" as const };

const datasets: Dataset[] = [];
const widgets: Widget[] = [];

function place(
  chart: ChartKind,
  title: string,
  box: [number, number, number, number],
  dataset: Partial<Dataset>,
  options: Partial<WidgetOptions>,
) {
  const id = `w${widgets.length}`;
  datasets.push({ ...emptyDataset(title), id: `d${id}`, ...dataset });
  const [x, y, w, h] = box;
  widgets.push({ id, chart, datasetId: `d${id}`, title, period: "12m", options, x, y, w, h });
}

function orders(patch: Partial<SimpleDataset>): Partial<Dataset> {
  return {
    simple: {
      ...emptyDataset("").simple,
      schema: "public",
      table: "orders",
      dateColumn: "created_at",
      dimension: MONTHLY,
      metrics: [REVENUE],
      joins: [{ ...JOIN, id: JOIN_ID, parent: null }],
      ...patch,
    },
  };
}

function expert(sql: string, mapping: Partial<ExpertMapping>): Partial<Dataset> {
  return {
    mode: "expert",
    sql,
    mapping: { dimension: null, dimension2: null, metrics: [], dateColumn: null, ...mapping },
  };
}

place("kpi", "Umsatz", [0, 2, 3, 4], orders({}), { ...EURO, ...TOTAL });
place("kpi", "Bestellungen", [3, 2, 3, 4], orders({ metrics: [COUNT] }), TOTAL);
place("kpi", "Bestellwert", [6, 2, 3, 4], orders({ metrics: [BASKET] }), { ...EURO, ...TOTAL });
place(
  "gauge",
  "Quartalsziel",
  [9, 2, 3, 4],
  expert(
    "select sum(total) as umsatz, 2000000 as ziel from public.orders where created_at >= current_date - 90",
    { metrics: ["umsatz", "ziel"] },
  ),
  EURO,
);
place(
  "area",
  "Umsatz nach Segment",
  [0, 6, 8, 7],
  orders({ dimension2: joinRef(JOIN_ID, "segment") }),
  EURO,
);
place(
  "donut",
  "Umsatz nach Land",
  [8, 6, 4, 7],
  orders({
    dimension: { column: joinRef(JOIN_ID, "country"), bucket: "none" },
    sort: "metric_desc",
  }),
  EURO,
);
place("column", "Bestellungen je Monat", [0, 13, 6, 6], orders({ metrics: [COUNT] }), {});
place(
  "bars",
  "Umsatz nach Artikelgruppe",
  [6, 13, 6, 6],
  orders({ dimension: { column: "category", bucket: "none" }, sort: "metric_desc" }),
  EURO,
);
place(
  "funnel",
  "Vom Besuch zur Bestellung",
  [0, 19, 6, 6],
  expert(
    "select * from (values ('Besuch', 48210), ('Warenkorb', 17840), ('Kasse', 11260), ('Bezahlt', 9480)) as t(stufe, besucher)",
    { dimension: "stufe", metrics: ["besucher"] },
  ),
  {},
);
place(
  "heatmap",
  "Wann bestellt wird",
  [6, 19, 6, 6],
  expert(
    "select (array['Mo','Di','Mi','Do','Fr','Sa','So'])[extract(isodow from created_at)::int] as tag, to_char(created_at, 'HH24') || ' Uhr' as stunde, count(*) as bestellungen from public.orders group by extract(isodow from created_at), 1, 2 order by extract(isodow from created_at), 2",
    { dimension: "tag", dimension2: "stunde", metrics: ["bestellungen"] },
  ),
  {},
);
widgets.push({
  id: "intro",
  chart: "kpi",
  datasetId: null,
  title: "",
  period: "all",
  block: {
    type: "text",
    text: "### Vertrieb im Jahresverlauf\n\nUmsatz und Bestellungen aus allen Vertriebskanälen, alle Beträge in Euro ohne Umsatzsteuer.",
  },
  x: 0,
  y: 0,
  w: 12,
  h: 2,
});

export function salesDashboard(database: string): Dashboard {
  const pick = (name: string) => ({
    id: name,
    name,
    label: name === "segment" ? "Segment" : "Land",
    type: "select" as const,
    defaultValue: "",
    column: { schema: "public", table: "customers", column: name, dataType: "text" },
  });
  return structuredClone({
    id: "sales",
    connectionId: "c1",
    database,
    name: "Vertrieb",
    datasets,
    widgets,
    variables: [pick("segment"), pick("country")],
    refreshSec: 300,
    locked: true,
    createdAt: 1,
  });
}
