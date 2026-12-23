export type GridColumnKind = "text" | "number" | "boolean" | "date" | "json" | "key" | "uuid";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i;
const DAY = 86_400_000;
const CATEGORY_MAX_LENGTH = 24;
const CATEGORY_TOKEN = /^(?:[a-z0-9]+(?:[ _.-][a-z0-9]+)*|[A-Z0-9]+(?:[ _.-][A-Z0-9]+)*)$/;
const PLAIN_TYPES =
  /char|text|string|clob|name|citext|xml|json|bytea|blob|binary|rowversion|inet|cidr|macaddr|tsvector|tsquery|point|line|polygon|geometry|geography|interval|bit|money|ltree|hstore|vector/i;

export const CATEGORY_COLORS = 8;
const CATEGORY_LIMIT = CATEGORY_COLORS;

export function shortUuid(value: string): string {
  return UUID.test(value) ? `${value.slice(0, 8)}…${value.slice(-4)}` : value;
}

export function splitEmail(value: string): [string, string] | null {
  if (!EMAIL.test(value)) return null;
  const at = value.lastIndexOf("@");
  return [value.slice(0, at), value.slice(at)];
}

function dateFromTimestampMatch(match: RegExpMatchArray): Date | null {
  const [, year, month, day, hour, minute, second, fraction, zone] = match;
  const time = hour
    ? `${hour}:${minute}:${second ?? "00"}${(fraction ?? "").slice(0, 4)}`
    : "00:00:00";
  const offset = !zone
    ? ""
    : zone.toUpperCase() === "Z"
      ? "Z"
      : zone.length === 3
        ? `${zone}:00`
        : zone.includes(":")
          ? zone
          : `${zone.slice(0, 3)}:${zone.slice(3)}`;
  const date = new Date(`${year}-${month}-${day}T${time}${offset}`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function parseDbTimestamp(raw: string): Date | null {
  const match = raw.trim().match(TIMESTAMP);
  if (!match) return null;
  return dateFromTimestampMatch(match);
}

const relativeFormat = new Intl.RelativeTimeFormat("de", { numeric: "auto" });

function relativeLabel(date: Date, now: Date): string | null {
  const diff = date.getTime() - now.getTime();
  const abs = Math.abs(diff);
  if (abs >= 30 * DAY) return null;
  if (abs < 60_000) return relativeFormat.format(Math.round(diff / 1000), "second");
  if (abs < 3_600_000) return relativeFormat.format(Math.round(diff / 60_000), "minute");
  if (abs < DAY) return relativeFormat.format(Math.round(diff / 3_600_000), "hour");
  return relativeFormat.format(Math.round(diff / DAY), "day");
}

export type TimestampDisplay = { primary: string; secondary: string };

export function timestampDisplay(raw: string, now = new Date()): TimestampDisplay | null {
  const match = raw.trim().match(TIMESTAMP);
  const date = match ? dateFromTimestampMatch(match) : null;
  if (!match || !date) return null;
  const [, year, month, day, hour, minute] = match;
  const primary = `${day}.${month}.${year}`;
  if (!hour) return { primary, secondary: "" };
  const relative = relativeLabel(date, now);
  const time = `${hour}:${minute}`;
  return { primary, secondary: relative ? `${time} · ${relative}` : time };
}

export function categoryColorIndex(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  hash += hash << 13;
  hash ^= hash >>> 7;
  hash += hash << 3;
  hash ^= hash >>> 17;
  hash += hash << 5;
  return (hash >>> 0) % CATEGORY_COLORS;
}

export function categoryColorMap(values: Iterable<unknown>): Map<string, number> {
  const distinct = new Set<string>();
  for (const value of values) if (typeof value === "string") distinct.add(value);
  const colors = new Map<string, number>();
  const used = new Set<number>();
  for (const value of [...distinct].sort()) {
    let index = categoryColorIndex(value);
    if (used.size < CATEGORY_COLORS) while (used.has(index)) index = (index + 1) % CATEGORY_COLORS;
    used.add(index);
    colors.set(value, index);
  }
  return colors;
}

export function isEnumDataType(dataType: string | undefined): boolean {
  return !!dataType && !PLAIN_TYPES.test(dataType);
}

export function isCategorical(values: readonly unknown[], enumType = false): boolean {
  let presentCount = 0;
  const distinct = new Set<string>();
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (value === null || value === undefined) continue;
    presentCount++;
    if (typeof value !== "string") return false;
    if (distinct.has(value)) continue;
    if (value.length === 0 || value.length > CATEGORY_MAX_LENGTH || value.includes("\n"))
      return false;
    if (!enumType && !CATEGORY_TOKEN.test(value)) return false;
    distinct.add(value);
    if (distinct.size > CATEGORY_LIMIT) return false;
  }
  if (presentCount < 4) return false;
  return distinct.size <= Math.ceil(presentCount / 2);
}

export function extractCategoriesFromRows(
  rows: readonly Record<string, unknown>[],
  column: string,
  enumType = false,
): Set<string> | null {
  let presentCount = 0;
  const distinct = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const value = rows[i][column];
    if (value === null || value === undefined) continue;
    presentCount++;
    if (typeof value !== "string") return null;
    if (distinct.has(value)) continue;
    if (value.length === 0 || value.length > CATEGORY_MAX_LENGTH || value.includes("\n"))
      return null;
    if (!enumType && !CATEGORY_TOKEN.test(value)) return null;
    distinct.add(value);
    if (distinct.size > CATEGORY_LIMIT) return null;
  }
  if (presentCount < 4 || distinct.size > Math.ceil(presentCount / 2)) return null;
  return distinct;
}

export function jsonEntries(value: unknown, limit = 3): [string, string][] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const entries: [string, string][] = [];
  for (const key in record) {
    if (!Object.hasOwn(record, key)) continue;
    if (entries.length === limit) break;
    const entry = record[key];
    entries.push([
      key,
      entry !== null && typeof entry === "object"
        ? Array.isArray(entry)
          ? `[${entry.length}]`
          : "{…}"
        : String(entry),
    ]);
  }
  return entries.length ? entries : null;
}
