import { type GridColumnKind, parseDbTimestamp } from "@/lib/grid-cell-format";

export type ColumnProfile =
  | { type: "histogram"; bins: number[]; min: string; max: string; nullRatio: number }
  | {
      type: "categories";
      parts: { value: string; count: number }[];
      total: number;
      nullRatio: number;
    }
  | { type: "boolean"; trueRatio: number; nullRatio: number }
  | { type: "distinct"; distinct: number; total: number; nullRatio: number }
  | { type: "empty" };

const numberFormat = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 2 });

function dateLabel(time: number): string {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${String(date.getFullYear()).slice(2)}`;
}

function numericValue(value: unknown, kind: GridColumnKind): number | null {
  if (kind === "date") {
    if (value instanceof Date) return value.getTime();
    if (typeof value !== "string") return null;
    return parseDbTimestamp(value)?.getTime() ?? null;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function histogram(numbers: number[], min: number, max: number, binCount: number): number[] {
  const span = max - min;
  const bins = Array.from({ length: span === 0 ? 1 : binCount }, () => 0);
  for (let i = 0; i < numbers.length; i++) {
    const index =
      span === 0 ? 0 : Math.min(binCount - 1, Math.floor(((numbers[i] - min) / span) * binCount));
    bins[index]++;
  }
  return bins;
}

export function columnProfile(
  values: readonly unknown[],
  kind: GridColumnKind,
  categorical: boolean,
  binCount = 12,
): ColumnProfile {
  const total = values.length;
  if (total === 0) return { type: "empty" };
  let presentCount = 0;
  for (let i = 0; i < total; i++) {
    if (values[i] !== null && values[i] !== undefined) presentCount++;
  }
  const nullRatio = (total - presentCount) / total;
  if (presentCount === 0) return { type: "distinct", distinct: 0, total, nullRatio };

  if (kind === "boolean") {
    let trues = 0;
    for (let i = 0; i < total; i++) {
      const value = values[i];
      if (value === true || value === "true" || value === 1) trues++;
    }
    return { type: "boolean", trueRatio: trues / presentCount, nullRatio };
  }

  if (categorical) {
    const counts = new Map<string, number>();
    for (let i = 0; i < total; i++) {
      const value = values[i];
      if (value === null || value === undefined) continue;
      const key = String(value);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const parts = [...counts]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
    return { type: "categories", parts, total, nullRatio };
  }

  if (kind === "number" || kind === "date") {
    const numbers: number[] = [];
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    let allNumeric = true;
    for (let i = 0; i < total; i++) {
      const value = values[i];
      if (value === null || value === undefined) continue;
      const number = numericValue(value, kind);
      if (number === null) {
        allNumeric = false;
        break;
      }
      if (number < min) min = number;
      if (number > max) max = number;
      numbers.push(number);
    }
    if (allNumeric && numbers.length === presentCount) {
      const label = kind === "date" ? dateLabel : (value: number) => numberFormat.format(value);
      return {
        type: "histogram",
        bins: histogram(numbers, min, max, binCount),
        min: label(min),
        max: label(max),
        nullRatio,
      };
    }
  }

  const distinct = new Set<string>();
  for (let i = 0; i < total; i++) {
    const value = values[i];
    if (value === null || value === undefined) continue;
    distinct.add(typeof value === "object" ? JSON.stringify(value) : String(value));
  }
  return { type: "distinct", distinct: distinct.size, total: presentCount, nullRatio };
}
