import {
  type ColumnFormat,
  type CompareMode,
  PERIOD_LABEL,
  type Period,
  type PresetPeriod,
  type TimeBucket,
  type WidgetOptions,
} from "./model";
import { isPresetPeriod, parseCustomPeriod } from "./sql";

type ValueFormat = Pick<WidgetOptions, "unit" | "decimals"> & { prefix?: string };

const MONTHS = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
const MONTHS_LONG = [
  "Januar",
  "Februar",
  "März",
  "April",
  "Mai",
  "Juni",
  "Juli",
  "August",
  "September",
  "Oktober",
  "November",
  "Dezember",
];

const formatters = new Map<string, Intl.NumberFormat>();

function numberFormat(min: number, max: number): Intl.NumberFormat {
  const key = `${min}-${max}`;
  let format = formatters.get(key);
  if (!format) {
    format = new Intl.NumberFormat("de-DE", {
      minimumFractionDigits: min,
      maximumFractionDigits: max,
    });
    formatters.set(key, format);
  }
  return format;
}

function withUnit(text: string, unit: string, prefix = ""): string {
  const body = unit ? `${text} ${unit}` : text;
  return prefix && body.startsWith("-") ? `-${prefix}${body.slice(1)}` : `${prefix}${body}`;
}

export function fmtNumber(value: number, decimals: number | null = null): string {
  if (decimals === null) {
    if (Number.isInteger(value) && value > -1000 && value < 1000) {
      return value === 0 && Object.is(value, -0) ? "-0" : String(value);
    }
    return numberFormat(0, 2).format(value);
  }
  if (decimals === 0 && Number.isInteger(value) && value > -1000 && value < 1000) {
    return value === 0 && Object.is(value, -0) ? "-0" : String(value);
  }
  return numberFormat(decimals, decimals).format(value);
}

export function fmtCompact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${numberFormat(0, 1).format(value / 1e9)} Mrd.`;
  if (abs >= 1e6) return `${numberFormat(0, 1).format(value / 1e6)} Mio.`;
  if (abs >= 1e4) return `${numberFormat(0, abs >= 1e5 ? 0 : 1).format(value / 1e3)} Tsd.`;
  return numberFormat(0, abs >= 10 ? 0 : 2).format(value);
}

export function fmtValue(value: number, format: ValueFormat): string {
  return withUnit(fmtNumber(value, format.decimals), format.unit, format.prefix);
}

export function fmtValueCompact(value: number, format: ValueFormat): string {
  const abs = Math.abs(value);
  const text =
    abs < 1e4 && format.decimals !== null ? fmtNumber(value, format.decimals) : fmtCompact(value);
  return withUnit(text, format.unit, format.prefix);
}

export function fmtShare(part: number, total: number): string {
  const share = total ? (part / total) * 100 : 0;
  return `${numberFormat(0, share < 10 ? 1 : 0).format(share)} %`;
}

export type DimKind = Exclude<TimeBucket, "none"> | "category";

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_MONTH = /^(\d{4})-(\d{2})$/;
const ISO_QUARTER = /^(\d{4})-Q([1-4])$/;
const ISO_WEEK = /^(\d{4})-W(\d{1,2})$/;
const ISO_YEAR = /^(\d{4})$/;

export function dimKind(values: string[], bucket: TimeBucket | null = null): DimKind {
  const sample = values.filter((value) => value && value !== "—");
  if (!sample.length) return "category";
  if (sample.every((v) => ISO_QUARTER.test(v))) return "quarter";
  if (sample.every((v) => ISO_WEEK.test(v))) return "week";
  if (sample.every((v) => ISO_MONTH.test(v))) return "month";
  if (bucket === "year" && sample.every((v) => ISO_YEAR.test(v) || ISO_DAY.test(v))) return "year";
  if (!sample.every((v) => ISO_DAY.test(v))) return "category";
  if (bucket && bucket !== "none") return bucket;
  if (sample.every((v) => v.endsWith("-01-01")) && sample.length > 1) return "year";
  if (sample.every((v) => v.endsWith("-01")) && sample.length > 1) return "month";
  return "day";
}

function parts(value: string) {
  const day = ISO_DAY.exec(value);
  if (day) return { year: day[1], month: Number(day[2]), day: Number(day[3]) };
  const month = ISO_MONTH.exec(value);
  if (month) return { year: month[1], month: Number(month[2]), day: 1 };
  const year = ISO_YEAR.exec(value);
  if (year) return { year: year[1], month: 1, day: 1 };
  return null;
}

export function fmtDim(value: string, kind: DimKind, first = false): string {
  if (kind === "category") return value;
  const quarter = ISO_QUARTER.exec(value);
  if (quarter) return `Q${quarter[2]} ’${quarter[1].slice(2)}`;
  const week = ISO_WEEK.exec(value);
  if (week) return `KW ${Number(week[2])}`;
  const p = parts(value);
  if (!p) return value;
  switch (kind) {
    case "year":
      return p.year;
    case "quarter":
      return `Q${Math.ceil(p.month / 3)} ’${p.year.slice(2)}`;
    case "month":
      return first || p.month === 1
        ? `${MONTHS[p.month - 1]} ’${p.year.slice(2)}`
        : MONTHS[p.month - 1];
    default:
      return `${p.day}. ${MONTHS[p.month - 1]}`;
  }
}

export function fmtDimLong(value: string, kind: DimKind): string {
  if (kind === "category") return value;
  const quarter = ISO_QUARTER.exec(value);
  if (quarter) return `${quarter[2]}. Quartal ${quarter[1]}`;
  const week = ISO_WEEK.exec(value);
  if (week) return `KW ${Number(week[2])} ${week[1]}`;
  const p = parts(value);
  if (!p) return value;
  switch (kind) {
    case "year":
      return p.year;
    case "quarter":
      return `${Math.ceil(p.month / 3)}. Quartal ${p.year}`;
    case "month":
      return `${MONTHS_LONG[p.month - 1]} ${p.year}`;
    case "week":
      return `Woche ab ${p.day}. ${MONTHS[p.month - 1]} ${p.year}`;
    default:
      return `${p.day}. ${MONTHS_LONG[p.month - 1]} ${p.year}`;
  }
}

function germanDay(iso: string): string {
  const [year, month, day] = iso.split("-");
  return `${day}.${month}.${year}`;
}

export function periodLabel(period: Period): string {
  if (isPresetPeriod(period)) return PERIOD_LABEL[period];
  const custom = parseCustomPeriod(period);
  if (!custom) return PERIOD_LABEL.all;
  return custom.start === custom.end
    ? germanDay(custom.start)
    : `${germanDay(custom.start)} – ${germanDay(custom.end)}`;
}

const PREVIOUS_LABEL: Record<Exclude<PresetPeriod, "all">, string> = {
  "7d": "ggü. Vorwoche",
  "30d": "ggü. vorherigen 30 Tagen",
  "90d": "ggü. vorherigen 90 Tagen",
  "12m": "ggü. vorherigen 12 Monaten",
  quarter: "ggü. Vorquartal",
  year: "ggü. Vorjahr",
};

const PREVIOUS_SHORT: Record<Exclude<PresetPeriod, "all">, string> = {
  "7d": "Vorwoche",
  "30d": "Vorperiode",
  "90d": "Vorperiode",
  "12m": "Vorperiode",
  quarter: "Vorquartal",
  year: "Vorjahr",
};

export function compareLabel(period: Exclude<Period, "all">, compare: CompareMode): string {
  if (compare === "year") return "ggü. Vorjahr";
  return isPresetPeriod(period) ? PREVIOUS_LABEL[period] : "ggü. Vorperiode";
}

export function compareShortLabel(period: Exclude<Period, "all">, compare: CompareMode): string {
  if (compare === "year") return "Vorjahr";
  return isPresetPeriod(period) ? PREVIOUS_SHORT[period] : "Vorperiode";
}

const STEP_LABEL: Record<DimKind, string> = {
  day: "ggü. Vortag",
  week: "ggü. Vorwoche",
  month: "ggü. Vormonat",
  quarter: "ggü. Vorquartal",
  year: "ggü. Vorjahr",
  category: "ggü. Vorwert",
};

export function stepLabel(kind: DimKind): string {
  return STEP_LABEL[kind];
}

const BUCKET_ADVERB: Record<Exclude<TimeBucket, "none">, string> = {
  day: "Täglich",
  week: "Wöchentlich",
  month: "Monatlich",
  quarter: "Quartalsweise",
  year: "Jährlich",
};

export function autoSubtitle(
  bucket: TimeBucket | null,
  period: Period | null,
  unit: string,
): string {
  return [
    bucket && bucket !== "none" ? BUCKET_ADVERB[bucket] : "",
    period && period !== "all" ? periodLabel(period) : "",
    unit ? `in ${unit}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function stepColor(steps: unknown, value: number | null): string | undefined {
  if (value === null || !Number.isFinite(value) || !Array.isArray(steps)) return undefined;
  let hit: string | undefined;
  let best = -Infinity;
  for (const step of steps as { value: number; color: string }[])
    if (step && value >= step.value && step.value >= best) {
      best = step.value;
      hit = step.color;
    }
  return hit;
}

export function cellNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint") return Number(value);
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function fmtCell(value: unknown, format: ColumnFormat | undefined, numeric = false): string {
  if (value === null || value === undefined) return "–";
  const number = cellNumber(value);
  if (
    number !== null &&
    (numeric ||
      typeof value === "number" ||
      format?.unit ||
      format?.prefix ||
      format?.decimals !== undefined)
  )
    return fmtValue(number, {
      unit: format?.unit ?? "",
      decimals: format?.decimals ?? null,
      prefix: format?.prefix,
    });
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

export function cellColor(value: unknown, format: ColumnFormat | undefined): string | undefined {
  if (!format || value === null || value === undefined) return undefined;
  const badges = format.badges;
  const key = String(value);
  if (badges && typeof badges === "object" && Object.hasOwn(badges, key)) return badges[key];
  return stepColor(format.thresholds, cellNumber(value));
}

export function columnFormat(
  columns: Record<string, ColumnFormat> | null | undefined,
  ...names: (string | undefined)[]
): ColumnFormat | undefined {
  if (!columns || typeof columns !== "object") return undefined;
  for (const name of names)
    if (name !== undefined && Object.hasOwn(columns, name)) return columns[name];
  return undefined;
}

export function stageProgress(
  value: unknown,
  format: ColumnFormat | undefined,
): { step: number; count: number } {
  const stages = Array.isArray(format?.stages) ? format.stages : [];
  const count = Math.min(12, Math.max(1, stages.length || Math.round(Number(format?.max) || 5)));
  const named = stages.indexOf(String(value ?? ""));
  const number = named >= 0 ? named + 1 : cellNumber(value);
  return { step: Math.min(count, Math.max(0, Math.round(number ?? 0))), count };
}

export function columnTotal(values: unknown[], total: ColumnFormat["total"]): number | null {
  if (total === "count")
    return values.filter((value) => value !== null && value !== undefined).length;
  const numbers = values.map(cellNumber).filter((value): value is number => value !== null);
  if (!numbers.length) return null;
  if (total === "sum") return numbers.reduce((sum, value) => sum + value, 0);
  if (total === "avg") return numbers.reduce((sum, value) => sum + value, 0) / numbers.length;
  if (total === "min") return Math.min(...numbers);
  if (total === "max") return Math.max(...numbers);
  return null;
}

export const MARK_OPEN = "\uE000";
export const MARK_CLOSE = "\uE001";
export const MARK_TOKEN = /\uE000(\d+)\uE001/g;

export interface TemplateMark {
  text: string;
  color: string;
}

const TEMPLATE_TOKEN = /\{\{\s*([^{}\s][^{}]*?)\s*\}\}/g;

export function fillTemplate(
  template: string,
  row: Record<string, unknown> | undefined,
  columns: Record<string, ColumnFormat> | null | undefined,
  markdown = false,
  fallback: (name: string) => string | undefined = () => undefined,
  marks?: TemplateMark[],
): string {
  const source = marks ? template.replace(/[\uE000\uE001]/g, "") : template;
  if (!source.includes("{{")) return source;
  return source.replace(TEMPLATE_TOKEN, (token, name: string) => {
    const own = row && Object.hasOwn(row, name);
    const format = own ? columnFormat(columns, name) : undefined;
    const text = own ? fmtCell(row[name], format) : fallback(name);
    if (text === undefined) return token;
    const color = own && marks ? cellColor(row[name], format) : undefined;
    if (color && marks) {
      marks.push({ text: text.replace(/\n/g, " "), color });
      return `${MARK_OPEN}${marks.length - 1}${MARK_CLOSE}`;
    }
    return markdown ? text.replace(/[\\`*[\]|#>-]/g, "\\$&").replace(/\n/g, " ") : text;
  });
}
