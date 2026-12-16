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

const MIDNIGHT = /^(\d{4}-\d{2}-\d{2})[T ]00:00(?::00(?:\.0+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

function mergeKey(value: unknown): string {
  if (value === null || value === undefined) return "\u0000";
  if (typeof value === "string") {
    const len = value.length;
    if (len >= 16) {
      const sep = value.charCodeAt(10);
      if ((sep === 84 || sep === 32) && value.startsWith("00:00", 11)) {
        const midnight = MIDNIGHT.exec(value);
        if (midnight) return midnight[1];
      }
    }
    return value;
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

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isIsoDatePrefix(key: string): boolean {
  const len = key.length;
  if (len < 10) return false;
  if (len > 10) {
    const sep = key.charCodeAt(10);
    if (sep !== 84 && sep !== 32) return false;
  }
  return (
    key.charCodeAt(4) === 45 &&
    key.charCodeAt(7) === 45 &&
    isDigit(key.charCodeAt(0)) &&
    isDigit(key.charCodeAt(1)) &&
    isDigit(key.charCodeAt(2)) &&
    isDigit(key.charCodeAt(3)) &&
    isDigit(key.charCodeAt(5)) &&
    isDigit(key.charCodeAt(6)) &&
    isDigit(key.charCodeAt(8)) &&
    isDigit(key.charCodeAt(9))
  );
}

function bucketKey(value: unknown, bucket: TimeBucket | undefined): string {
  const key = mergeKey(value);
  if (bucket === "week") return weekStart(key) ?? key;
  if (!bucket || bucket === "none") return key;
  if (!isIsoDatePrefix(key)) return key;
  if (bucket === "year") return key.slice(0, 4);
  if (bucket === "month") return key.slice(0, 7);
  if (bucket === "quarter") {
    const month = (key.charCodeAt(5) - 48) * 10 + (key.charCodeAt(6) - 48);
    return `${key.slice(0, 4)}-Q${Math.ceil(month / 3)}`;
  }
  return key.length === 10 ? key : key.slice(0, 10);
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

function parseFiniteNumericKey(value: string): number {
  const len = value.length;
  if (len === 0) return Number.NaN;
  const first = value.charCodeAt(0);
  if (!((first >= 48 && first <= 57) || first === 45 || first === 43 || first === 46)) {
    return Number.NaN;
  }
  if (len >= 5 && value.charCodeAt(4) === 45) return Number.NaN;
  const last = value.charCodeAt(len - 1);
  if (!((last >= 48 && last <= 57) || last === 46)) return Number.NaN;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function compareKeys(a: string, b: string): number {
  const x = parseFiniteNumericKey(a);
  if (!Number.isNaN(x)) {
    const y = parseFiniteNumericKey(b);
    if (!Number.isNaN(y)) return x - y;
  }
  return a < b ? -1 : a > b ? 1 : 0;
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
  const dimension2 = shape.dimension2;
  const shapeMetrics = shape.metrics;
  const metricCount = shapeMetrics.length;
  const hasBucket = Boolean(bucket && bucket !== "none");
  const merged = new Map<string, Row>();
  let order: 1 | -1 | 0 | null = null;
  let hasNumericKey = false;
  for (let index = 0; index < parts.length; index++) {
    const partRows = parts[index].rows;
    if (!partRows) continue;
    const partKeys = new Array<string>(metricCount);
    const srcKeys = new Array<string>(metricCount);
    for (let m = 0; m < metricCount; m++) {
      srcKeys[m] = shapeMetrics[m].key;
      partKeys[m] = sourceMetricKey(shapeMetrics[m].key, index);
    }
    const trackOrder: boolean =
      order === null && byDimension !== false && partRows.length > (byDimension ? 1 : 2);
    let up = true;
    let down = true;
    let prevFirst = "";
    for (let r = 0; r < partRows.length; r++) {
      const row = partRows[r];
      const first = hasBucket ? bucketKey(row[dimension], bucket) : mergeKey(row[dimension]);
      if (trackOrder) {
        if (r > 0 && (up || down)) {
          const cmp = compareKeys(prevFirst, first);
          if (cmp > 0) up = false;
          else if (cmp < 0) down = false;
        }
        prevFirst = first;
      }
      const key = dimension2 ? `${first}\u0001${mergeKey(row[dimension2])}` : first;
      let target = merged.get(key);
      if (!target) {
        if (!hasNumericKey && !Number.isNaN(parseFiniteNumericKey(first))) hasNumericKey = true;
        target = { [dimension]: row[dimension] };
        if (dimension2) target[dimension2] = row[dimension2];
        merged.set(key, target);
      }
      for (let m = 0; m < metricCount; m++) {
        target[partKeys[m]] = row[srcKeys[m]];
      }
    }
    if (order === null && partRows.length > (byDimension ? 1 : 2)) {
      order = byDimension === false ? 0 : up ? 1 : down ? -1 : 0;
    }
  }
  let outRows: Row[];
  if (order) {
    const sign = order;
    const entries = [...merged.entries()];
    if (dimension2) {
      entries.sort(([a], [b]) => {
        const ai = a.indexOf("\u0001");
        const bi = b.indexOf("\u0001");
        const ak = ai < 0 ? a : a.slice(0, ai);
        const bk = bi < 0 ? b : b.slice(0, bi);
        if (!hasNumericKey) return ak < bk ? -sign : ak > bk ? sign : 0;
        return sign * compareKeys(ak, bk);
      });
    } else if (!hasNumericKey) {
      entries.sort(([a], [b]) => (a < b ? -sign : a > b ? sign : 0));
    } else {
      entries.sort(([a], [b]) => sign * compareKeys(a, b));
    }
    outRows = new Array<Row>(entries.length);
    for (let i = 0; i < entries.length; i++) outRows[i] = entries[i][1];
  } else {
    outRows = [...merged.values()];
  }
  if (delta) {
    const deltaInfo = shapeMetrics.map((metric) => ({
      k0: sourceMetricKey(metric.key, 0),
      k1: sourceMetricKey(metric.key, 1),
      dk: `${metric.key}${DELTA_SUFFIX}`,
    }));
    for (let i = 0; i < outRows.length; i++) {
      const row = outRows[i];
      for (let m = 0; m < deltaInfo.length; m++) {
        const { k0, k1, dk } = deltaInfo[m];
        const base = numberOrNull(row[k0]);
        const other = numberOrNull(row[k1]);
        row[dk] = base === null || other === null ? null : Number((other - base).toPrecision(12));
      }
    }
  }
  return { shape: { ...shape, metrics }, rows: outRows };
}
