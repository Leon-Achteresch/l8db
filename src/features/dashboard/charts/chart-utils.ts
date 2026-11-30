import {
  ACCENT,
  type DatasetShape,
  type DimKind,
  dimKind,
  fmtDim,
  fmtDimLong,
  numberOrNull,
  OTHER_LABEL,
  PALETTE,
  type Period,
  toLabel,
  toNumber,
  type WidgetOptions,
} from "@/lib/dashboards";
import { niceTicks } from "./svg-geometry";

export type Row = Record<string, unknown>;

export interface ChartComparison {
  rows: Row[];
  values: (number | null)[];
  label: string;
  short: string;
}

export interface ChartTotals {
  complete: boolean;
  pending: boolean;
  grand: Row | null;
  rows: Row[] | null;
  columns: Row[] | null;
}

export interface ChartProps {
  rows: Row[];
  shape: DatasetShape;
  options: WidgetOptions;
  compare?: ChartComparison | null;
  period?: Period;
  totals?: ChartTotals | null;
  interactive?: boolean;
}

export const axisTick = { fontSize: 11, fill: "var(--muted-foreground)" } as const;
export const CHAR_WIDTH = 6.2;

export type AxisLabel = { pos: number; text: string; anchor?: "start" | "middle" | "end" };

export function xAxisLabels(
  labels: string[],
  x: (i: number) => number,
  spacing: number,
  right: number,
): AxisLabel[] {
  const longest = Math.max(0, ...labels.map((label) => label.length));
  const step = Math.max(1, Math.ceil((longest * CHAR_WIDTH + 16) / Math.max(spacing, 1)));
  return labels.flatMap((text, i) => {
    if (i % step !== 0) return [];
    const pos = x(i);
    const half = (text.length * CHAR_WIDTH) / 2;
    const anchor = pos - half < 0 ? "start" : pos + half > right ? "end" : "middle";
    return [{ pos, text, anchor }];
  });
}

export function color(index: number): string {
  return PALETTE[index % PALETTE.length];
}

export function accent(options: WidgetOptions): string {
  return options.colorOffset ? color(options.colorOffset) : ACCENT;
}

export function axisTicks(
  min: number,
  max: number,
  count: number,
  options: Pick<WidgetOptions, "yMin" | "yMax">,
): number[] {
  const low = options.yMin ?? min;
  const high = options.yMax ?? max;
  if (!(low < high)) return niceTicks(min, max, count);
  const ticks = niceTicks(low, high, count);
  const from = options.yMin ?? ticks[0];
  const to = options.yMax ?? ticks[ticks.length - 1];
  return [from, ...ticks.filter((tick) => tick > from && tick < to), to];
}

export function clamped(
  map: (value: number) => number,
  from: number,
  to: number,
): (value: number) => number {
  const low = Math.min(from, to);
  const high = Math.max(from, to);
  return (value) => Math.min(high, Math.max(low, map(value)));
}

export function namedColor(
  options: Pick<WidgetOptions, "colors">,
  name: string,
): string | undefined {
  const colors = options.colors;
  return colors && Object.hasOwn(colors, name) ? colors[name] : undefined;
}

export function thresholdColor(options: WidgetOptions, value: number | null): string | undefined {
  if (value === null || !Number.isFinite(value)) return undefined;
  let hit: string | undefined;
  let best = -Infinity;
  if (!Array.isArray(options.thresholds)) return undefined;
  for (const step of options.thresholds)
    if (step && value >= step.value && step.value >= best) {
      best = step.value;
      hit = step.color;
    }
  return hit;
}

export function valueColor(options: WidgetOptions, value: number, fallback: string): string {
  return thresholdColor(options, value) ?? fallback;
}

export const OTHER_COLOR = "var(--dash-other)";

export function seriesColor(index: number, shape: DatasetShape, options: WidgetOptions): string {
  const label = shape.metrics[index]?.label;
  const named = label === undefined ? undefined : namedColor(options, label);
  if (named) return named;
  if (shape.metrics.length === 1) return accent(options);
  return label === OTHER_LABEL ? OTHER_COLOR : color(index + options.colorOffset);
}

export function categories(
  rows: Row[],
  shape: DatasetShape,
  options?: Pick<WidgetOptions, "colorOffset" | "colors">,
  metricIndex = 0,
) {
  const key = shape.metrics[metricIndex]?.key ?? "";
  return rows.map((row, i) => {
    const name = shape.dimension ? toLabel(row[shape.dimension]) : `#${i + 1}`;
    return {
      raw: shape.dimension ? row[shape.dimension] : undefined,
      name,
      value: toNumber(row[key]),
      color: (options && namedColor(options, name)) ?? color(i + (options?.colorOffset ?? 0)),
    };
  });
}

export function series(rows: Row[], shape: DatasetShape) {
  return rows.map((row) => {
    const out: Row = { name: shape.dimension ? toLabel(row[shape.dimension]) : "" };
    for (const m of shape.metrics) out[m.key] = numberOrNull(row[m.key]);
    return out;
  });
}

export function dimensionLabels(names: string[]): {
  kind: DimKind;
  short: string[];
  long: string[];
} {
  const kind = dimKind(names);
  return {
    kind,
    short: names.map((name, i) => fmtDim(name, kind, i === 0)),
    long: names.map((name) => fmtDimLong(name, kind)),
  };
}

export function change(now: number, before: number | null | undefined): number | null {
  return before === null || before === undefined || before === 0
    ? null
    : ((now - before) / Math.abs(before)) * 100;
}

export function goodness(delta: number | null, invert: boolean): boolean | null {
  return delta === null || Math.abs(delta) < 0.05 ? null : delta > 0 !== invert;
}

export function hoveredIndex(target: EventTarget) {
  const index = (target as Element).closest?.("[data-index]")?.getAttribute("data-index");
  return index == null ? null : Number(index);
}

export function dimAttr(value: unknown): string {
  return JSON.stringify(value === undefined ? null : value);
}
