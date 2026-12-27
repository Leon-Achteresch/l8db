import type { Dashboard, Dataset, DatasetSource, Period, Widget } from "./model";
import { toLabel, toNumber } from "./shape";
import { chartSources } from "./sources";
import { customPeriod, DIM_KEY, isoDate, periodRange } from "./sql";

export const TIMELINE_MONTHS = 24;

const SHORT = new Intl.DateTimeFormat("de-DE", { month: "short" });
const LONG = new Intl.DateTimeFormat("de-DE", { month: "long", year: "numeric" });

export interface TimelineMonth {
  key: string;
  start: string;
  end: string;
  label: string | null;
  long: string;
}

export interface TimelineRange {
  from: number;
  to: number;
}

export function timelineMonths(now: Date): TimelineMonth[] {
  return Array.from({ length: TIMELINE_MONTHS }, (_, index) => {
    const first = new Date(now.getFullYear(), now.getMonth() - TIMELINE_MONTHS + 1 + index, 1);
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
    const year = index === 0 || first.getMonth() === 0;
    return {
      key: isoDate(first).slice(0, 7),
      start: isoDate(first),
      end: isoDate(last),
      label: year
        ? String(first.getFullYear())
        : first.getMonth() % 3 === 0
          ? SHORT.format(first).replace(".", "")
          : null,
      long: LONG.format(first),
    };
  });
}

export function timelineSource(
  dashboard: Pick<Dashboard, "connectionId" | "datasets" | "compare" | "compareOff">,
  widgets: Widget[],
): { widget: Widget; dataset: Dataset } | null {
  const elsewhere = (sources: DatasetSource[]) =>
    sources.some(
      (source) =>
        source.connectionId !== dashboard.connectionId || source.database || source.schema,
    );
  for (const widget of [...widgets].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const dataset = dashboard.datasets.find((entry) => entry.id === widget.datasetId);
    if (!dataset || elsewhere(chartSources(dashboard, dataset))) continue;
    const dated =
      dataset.mode === "simple"
        ? dataset.simple.table && dataset.simple.dateColumn && dataset.simple.metrics.length
        : dataset.sql.trim() && dataset.mapping.dateColumn && dataset.mapping.metrics.length;
    if (dated) return { widget, dataset };
  }
  return null;
}

export function timelineValues(
  months: TimelineMonth[],
  rows: Record<string, unknown>[],
  metric: string,
): (number | null)[] {
  const values = new Map<string, number>();
  for (const row of rows) values.set(toLabel(row[DIM_KEY]).slice(0, 7), toNumber(row[metric]));
  return months.map((month) => values.get(month.key) ?? null);
}

export function timelineSelection(
  months: TimelineMonth[],
  period: Period | null,
): TimelineRange | null {
  if (!period) return null;
  const { start, end } = periodRange(period);
  if (!start && !end) return null;
  const inside = (month: TimelineMonth) =>
    (!start || month.end >= start) && (!end || month.start < end);
  const from = months.findIndex(inside);
  return from < 0 ? null : { from, to: months.map(inside).lastIndexOf(true) };
}

export function timelinePeriod(months: TimelineMonth[], a: number, b: number): Period | null {
  return customPeriod(months[Math.min(a, b)].start, months[Math.max(a, b)].end);
}

export function timelineStep(
  selection: TimelineRange | null,
  step: 1 | -1,
  extend: boolean,
): TimelineRange {
  const last = TIMELINE_MONTHS - 1;
  if (!selection) return { from: last, to: last };
  const { from, to } = selection;
  if (extend) return { from, to: Math.max(from, Math.min(last, to + step)) };
  return from + step < 0 || to + step > last ? selection : { from: from + step, to: to + step };
}
