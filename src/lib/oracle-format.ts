import { type DateFormat, type SavedConnection, useConnectionsStore } from "@/lib/connections";
import { writesData } from "@/lib/sql-safety";

type FormatTarget = Pick<SavedConnection, "kind" | "dateFormat"> | null | undefined;

const COMMENTS_AND_TEXT =
  /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"[^"]*"|\b[nN]?[qQ]'(?:\[[\s\S]*?\]'|\{[\s\S]*?\}'|\([\s\S]*?\)'|<[\s\S]*?>'|([^\s[{(<])[\s\S]*?\1')|'([^']*(?:''[^']*)*)'/g;
const SESSION_CHANGE = /\bALTER\s+SESSION\b|\bDBMS_SESSION\s*\.\s*SET_NLS\b/i;
const TYPED = /\b(?:DATE|TIMESTAMP|INTERVAL)\s*$/i;
const CONVERTED = /\bTO_(?:DATE|TIMESTAMP|TIMESTAMP_TZ|NUMBER)\s*\(\s*$/i;
const ISO_DATE =
  /^\s*\d{4}(?:[-/.]\d{1,2}[-/.]\d{1,2}(?!\d)|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:\D|\d{6}\s*$|$))/;
const GERMAN_DATE = /^\s*\d{1,2}\.\d{1,2}\.\d{2,4}(?![\d.])/;
const GERMAN_DATE_PARTS =
  /^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})(?: (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const GERMAN_NUMBER = /^(-?)(\d+),(\d+)$/;
const DATE_ERROR = /ORA-018(?:30|4[137]|50|61)/;
const NUMBER_ERROR = /ORA-01722/;
const CONTEXT = 48;

interface Literal {
  start: number;
  end: number;
  text: string;
}

export interface FormatProblem {
  literal: string;
  expected: string;
  canSwitch: boolean;
  fixed: string;
  run: boolean;
}

export function germanFormat(connection: FormatTarget): boolean {
  return connection?.kind === "oracle" && connection.dateFormat === "de";
}

function bareLiterals(sql: string, wanted: (text: string) => boolean): Literal[] {
  const found: Literal[] = [];
  for (const match of sql.matchAll(COMMENTS_AND_TEXT)) {
    const text = match[2];
    if (text === undefined || !wanted(text)) continue;
    const start = match.index;
    const end = start + match[0].length;
    const before = sql.slice(Math.max(0, start - CONTEXT), start);
    if (TYPED.test(before)) continue;
    if (CONVERTED.test(before) && /^\s*,/.test(sql.slice(end, end + CONTEXT))) continue;
    found.push({ start, end, text });
  }
  return found;
}

function changesSession(sql: string): boolean {
  return (
    SESSION_CHANGE.test(sql) &&
    SESSION_CHANGE.test(sql.replace(COMMENTS_AND_TEXT, (part) => (/^[-/]/.test(part) ? " " : part)))
  );
}

export function formatOptions(
  connection: FormatTarget,
  sql: string,
  values: readonly (string | null)[] = [],
): { germanFormat?: true } {
  if (!germanFormat(connection) || changesSession(sql)) return {};
  const texts = [
    ...bareLiterals(sql, (text) => ISO_DATE.test(text) || GERMAN_DATE.test(text)).map(
      ({ text }) => text,
    ),
    ...values.filter((value) => value !== null),
  ];
  const iso = texts.find((text) => ISO_DATE.test(text));
  if (iso === undefined) return { germanFormat: true };
  const german = texts.find((text) => GERMAN_DATE.test(text));
  if (german === undefined) return {};
  throw new Error(
    `Nicht ausgeführt: „${iso}“ und „${german}“ stehen in derselben Abfrage. Oracle würde eines davon falsch lesen. Eindeutig ist DATE '2026-12-24'.`,
  );
}

export function setDateFormat(ids: string[], dateFormat: DateFormat | null): void {
  const targets = new Set(ids);
  useConnectionsStore.setState((state) => ({
    connections: state.connections.map((connection) =>
      targets.has(connection.id) ? { ...connection, dateFormat } : connection,
    ),
  }));
}

const pad = (value: string | undefined) => (value ?? "0").padStart(2, "0");

function isoDate(text: string): { expected: string; sql: string } | null {
  const parts = GERMAN_DATE_PARTS.exec(text);
  if (!parts) return null;
  const [, day, month, year, hour, minute, second] = parts;
  const full = year.length === 2 ? `${Number(year) < 50 ? "20" : "19"}${year}` : year;
  const date = new Date(Date.UTC(Number(full), Number(month) - 1, Number(day)));
  if (date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)) return null;
  const expected = `${full}-${pad(month)}-${pad(day)}`;
  return {
    expected,
    sql: hour
      ? `TIMESTAMP '${expected} ${pad(hour)}:${pad(minute)}:${pad(second)}'`
      : `DATE '${expected}'`,
  };
}

function plainNumber(text: string): { expected: string; sql: string } | null {
  const parts = GERMAN_NUMBER.exec(text);
  if (!parts) return null;
  const expected = `${parts[1]}${parts[2]}.${parts[3]}`;
  return { expected, sql: parts[1] ? `(${expected})` : expected };
}

export function formatProblem(
  connection: FormatTarget,
  sql: string,
  error: string,
): FormatProblem | null {
  if (connection?.kind !== "oracle") return null;
  const numeric = NUMBER_ERROR.test(error);
  if (!numeric && !DATE_ERROR.test(error)) return null;
  const convert = numeric ? plainNumber : isoDate;
  const literals = bareLiterals(sql, (text) => convert(text) !== null);
  const first = literals[0];
  const expected = first && convert(first.text)?.expected;
  if (!expected) return null;
  let fixed = "";
  let end = 0;
  for (const literal of literals) {
    fixed += sql.slice(end, literal.start) + convert(literal.text)?.sql;
    end = literal.end;
  }
  return {
    literal: first.text,
    expected,
    canSwitch: !germanFormat(connection),
    fixed: fixed + sql.slice(end),
    run: literals.length === 1 && !writesData(sql, "oracle"),
  };
}
