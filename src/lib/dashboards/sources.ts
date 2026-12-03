import type { ChartKind, Dashboard, Dataset, DatasetSource, TimeBucket } from "./model";
import { type DatasetShape, numberOrNull } from "./shape";

export const MAX_SOURCES = 6;
export const SOURCE_KEY = "Datenbank";
export const DELTA_SUFFIX = "__delta";

export type CompareChart = ChartKind | "sources";
export type CompareLayout = "list" | "series" | "matrix";
type Row = Record<string, unknown>;

export interface ComparePlan {
  chart: CompareChart;
  layout: CompareLayout;
  problem?: string;
}

export interface SourcePart {
  label: string;
  rows: Row[] | null;
}

export function sourceKey(
  source: Pick<DatasetSource, "connectionId" | "database" | "schema">,
): string {
  return `${source.connectionId}\u0000${source.database ?? ""}${source.schema ? `\u0000${source.schema}` : ""}`;
}

export interface SourceSchema {
  schema: string | null;
  defaultSchema: string | null;
}

export function datasetForSource<T extends Pick<Dataset, "mode" | "simple">>(
  dataset: T,
  origin: SourceSchema | null,
  target: SourceSchema | null,
): T {
  if (dataset.mode !== "simple" || !target) return dataset;
  const from = dataset.simple.schema;
  const originDefault = origin ? (origin.schema ?? origin.defaultSchema) : null;
  const to =
    from === ""
      ? (target.schema ?? from)
      : originDefault !== null && from === originDefault
        ? (target.schema ?? target.defaultSchema ?? from)
        : from;
  if (to === from) return dataset;
  const move = <J extends { schema: string }>(join: J): J =>
    join.schema === from ? { ...join, schema: to } : join;
  return {
    ...dataset,
    simple: {
      ...dataset.simple,
      schema: to,
      schemaOrigin: dataset.simple.schemaOrigin ?? from,
      join: dataset.simple.join ? move(dataset.simple.join) : null,
      joins: dataset.simple.joins?.map(move),
    },
  };
}

function unique(sources: unknown): DatasetSource[] {
  if (!Array.isArray(sources)) return [];
  const seen = new Set<string>();
  return (sources as DatasetSource[])
    .filter((source) => {
      if (!source || typeof source.connectionId !== "string" || !source.connectionId) return false;
      const key = sourceKey(source);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_SOURCES);
}

export function dashboardSources(
  dashboard: Pick<Dashboard, "connectionId" | "compare">,
): DatasetSource[] {
  return unique([{ connectionId: dashboard.connectionId }, ...unique(dashboard.compare)]);
}

export function chartSources(
  dashboard: Pick<Dashboard, "connectionId" | "compare" | "compareOff">,
  dataset: Pick<Dataset, "sources"> | null,
): DatasetSource[] {
  const own = unique(dataset?.sources);
  if (own.length) return own;
  const all = dashboardSources(dashboard);
  const off = new Set(Array.isArray(dashboard.compareOff) ? dashboard.compareOff : []);
  const active = all.filter((source) => !off.has(sourceKey(source)));
  return active.length ? active : all.slice(0, 1);
}

export function sourceLabels(
  sources: {
    connectionId: string;
    name: string;
    database: string | null;
    schema?: string | null;
    defaultSchema?: string | null;
  }[],
): string[] {
  const perConnection = new Map<string, number>();
  for (const source of sources)
    perConnection.set(source.connectionId, (perConnection.get(source.connectionId) ?? 0) + 1);
  const labels = sources.map((source) => {
    if ((perConnection.get(source.connectionId) ?? 0) < 2) return source.name;
    const twins = sources.filter((other) => other.connectionId === source.connectionId);
    const sameDatabase = twins.every((other) => other.database === source.database);
    return (
      (sameDatabase ? (source.schema ?? source.defaultSchema) : source.database) ?? source.name
    );
  });
  const seen = new Map<string, number>();
  return labels.map((label) => {
    const count = (seen.get(label) ?? 0) + 1;
    seen.set(label, count);
    return count === 1 ? label : `${label} (${count})`;
  });
}

const SERIES: ChartKind[] = ["area", "line", "column", "radar", "table"];
const MATRIX: ChartKind[] = ["pivot", "heatmap", "sankey"];
const CATEGORY: ChartKind[] = [
  "bars",
  "donut",
  "rings",
  "funnel",
  "treemap",
  "share",
  "column",
  "table",
];

export function comparePlan(kind: ChartKind, shape: DatasetShape): ComparePlan {
  if (!shape.dimension)
    return { chart: CATEGORY.includes(kind) ? kind : "sources", layout: "list" };
  if (MATRIX.includes(kind))
    return shape.dimension2
      ? {
          chart: kind,
          layout: "matrix",
          problem:
            "Der Vergleich mehrerer Datenbanken belegt die zweite Aufteilung. Entferne sie oder wähle Säulen.",
        }
      : { chart: kind, layout: "matrix" };
  if (SERIES.includes(kind)) return { chart: kind, layout: "series" };
  return { chart: kind === "kpi" ? "line" : "column", layout: "series" };
}

function mergeKey(value: unknown): string {
  if (value === null || value === undefined) return "\u0000";
  if (typeof value === "string") {
    const midnight = /^(\d{4}-\d{2}-\d{2})[T ]00:00(?::00(?:\.0+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/.exec(
      value,
    );
    return midnight ? midnight[1] : value;
  }
  return String(value);
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/;
const WEEK = /^(\d{4})-W(\d{2})$/;
const DAY_MS = 86_400_000;

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function weekStart(key: string): string | null {
  const week = WEEK.exec(key);
  if (week) {
    const jan1 = Date.UTC(Number(week[1]), 0, 1);
    const firstMonday = jan1 + ((8 - new Date(jan1).getUTCDay()) % 7) * DAY_MS;
    return isoDay(firstMonday + (Number(week[2]) - 1) * 7 * DAY_MS);
  }
  const date = DATE.exec(key);
  if (!date) return null;
  const at = Date.UTC(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
  return isoDay(at - ((new Date(at).getUTCDay() + 6) % 7) * DAY_MS);
}

function bucketKey(value: unknown, bucket: TimeBucket | undefined): string {
  const key = mergeKey(value);
  if (bucket === "week") return weekStart(key) ?? key;
  const date = bucket && bucket !== "none" ? DATE.exec(key) : null;
  if (!date) return key;
  const [, year, month, day] = date;
  if (bucket === "year") return year;
  if (bucket === "month") return `${year}-${month}`;
  if (bucket === "quarter") return `${year}-Q${Math.ceil(Number(month) / 3)}`;
  return `${year}-${month}-${day}`;
}

function freeKey(shape: DatasetShape, parts: SourcePart[]): string {
  const taken = new Set([
    shape.dimension,
    shape.dimension2,
    ...shape.metrics.map((metric) => metric.key),
    ...parts.flatMap((part) => Object.keys(part.rows?.[0] ?? {})),
  ]);
  let key = SOURCE_KEY;
  while (taken.has(key)) key = `${key} `;
  return key;
}

function compareKeys(a: string, b: string): number {
  const x = a === "" ? Number.NaN : Number(a);
  const y = b === "" ? Number.NaN : Number(b);
  if (Number.isFinite(x) && Number.isFinite(y)) return x - y;
  return a < b ? -1 : a > b ? 1 : 0;
}

function direction(keys: string[]): 1 | -1 | 0 {
  let up = true;
  let down = true;
  for (let i = 1; i < keys.length; i++) {
    const order = compareKeys(keys[i - 1], keys[i]);
    if (order > 0) up = false;
    if (order < 0) down = false;
  }
  return up ? 1 : down ? -1 : 0;
}

export function sourceMetricKey(key: string, source: number): string {
  return `${key}__s${source}`;
}

export function sourceMetricKeys(shape: DatasetShape, keys: string[]): string[] {
  return keys.flatMap((key) =>
    shape.metrics
      .map((metric) => metric.key)
      .filter(
        (merged) =>
          merged === key || merged.startsWith(`${key}__s`) || merged === `${key}${DELTA_SUFFIX}`,
      ),
  );
}

export function mergeSources(
  shape: DatasetShape,
  parts: SourcePart[],
  plan: ComparePlan,
  bucket?: TimeBucket,
  byDimension?: boolean,
): { shape: DatasetShape; rows: Row[] } {
  const tag = freeKey(shape, parts);
  if (plan.layout !== "series") {
    const rows = parts.flatMap((part) =>
      (part.rows ?? []).map((row) => ({ ...row, [tag]: part.label })),
    );
    return plan.layout === "list"
      ? { shape: { ...shape, dimension: tag }, rows }
      : { shape: { ...shape, dimension2: tag }, rows };
  }
  const single = shape.metrics.length === 1;
  const metrics = shape.metrics.flatMap((metric) =>
    parts.map((part, index) => ({
      key: sourceMetricKey(metric.key, index),
      label: single ? part.label : `${metric.label} · ${part.label}`,
      agg: metric.agg,
    })),
  );
  const delta = plan.chart === "table" && parts.length === 2;
  if (delta)
    for (const metric of shape.metrics)
      metrics.push({
        key: `${metric.key}${DELTA_SUFFIX}`,
        label: single ? "Δ" : `Δ ${metric.label}`,
        agg: metric.agg,
      });
  const dimension = shape.dimension ?? tag;
  const merged = new Map<string, Row>();
  let order: 1 | -1 | 0 | null = null;
  parts.forEach((part, index) => {
    if (!part.rows) return;
    const keys: string[] = [];
    for (const row of part.rows) {
      const first = bucketKey(row[dimension], bucket);
      keys.push(first);
      const key = shape.dimension2 ? `${first}\u0001${mergeKey(row[shape.dimension2])}` : first;
      let target = merged.get(key);
      if (!target) {
        target = { [dimension]: row[dimension] };
        if (shape.dimension2) target[shape.dimension2] = row[shape.dimension2];
        merged.set(key, target);
      }
      for (const metric of shape.metrics)
        target[sourceMetricKey(metric.key, index)] = row[metric.key];
    }
    if (order === null && keys.length > (byDimension ? 1 : 2))
      order = byDimension === false ? 0 : direction(keys);
  });
  const rows = [...merged.entries()];
  if (order) {
    const sign = order;
    rows.sort(([a], [b]) => sign * compareKeys(a.split("\u0001")[0], b.split("\u0001")[0]));
  }
  if (delta)
    for (const [, row] of rows)
      for (const metric of shape.metrics) {
        const base = numberOrNull(row[sourceMetricKey(metric.key, 0)]);
        const other = numberOrNull(row[sourceMetricKey(metric.key, 1)]);
        row[`${metric.key}${DELTA_SUFFIX}`] =
          base === null || other === null ? null : Number((other - base).toPrecision(12));
      }
  return { shape: { ...shape, metrics }, rows: rows.map(([, row]) => row) };
}
