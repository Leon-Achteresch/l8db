import { identifierStyleForKind, quoteIdentifier } from "@/lib/sql-quote-core";
import type { FilterKind } from "./operators";

export function quoteIdent(name: string, kind?: FilterKind): string {
  if (kind === "bigquery")
    return name
      .split(".")
      .map((part) => `\`${part.replace(/\\/g, "\\\\").replace(/`/g, "\\`")}\``)
      .join(".");
  return quoteIdentifier(
    kind === "clickhouse" ? name.replace(/\\/g, "\\\\") : name,
    identifierStyleForKind(kind),
  );
}

export function previewQuery(
  schema: string,
  name: string,
  kind?: FilterKind,
  language?: string,
): string {
  if (language === "json") return JSON.stringify({ find: name, filter: {} }, null, 2);
  if (language === "redis") return "SCAN 0 MATCH * COUNT 100";
  const table = `${schema ? `${quoteIdent(schema, kind)}.` : ""}${quoteIdent(name, kind)}`;
  if (kind === "mssql") return `SELECT TOP (100) * FROM ${table}`;
  if (kind === "oracle") return `SELECT * FROM ${table} FETCH FIRST 100 ROWS ONLY`;
  return `SELECT * FROM ${table} LIMIT 100`;
}

const pad = (value: string) => (value.length < 2 ? `0${value}` : value);
const padNum = (value: number) => (value < 10 ? `0${value}` : String(value));
const padYear = (value: number) =>
  value < 10
    ? `000${value}`
    : value < 100
      ? `00${value}`
      : value < 1000
        ? `0${value}`
        : String(value);

const MONTH_DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function daysInCalendarMonth(year: number, month: number): number {
  if (month === 2) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  }
  return MONTH_DAYS[month] ?? 0;
}

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInCalendarMonth(year, month);
}

export function nextCalendarDay(year: number, month: number, day: number): string {
  let y = year;
  let m = month;
  let d = day + 1;
  if (d > daysInCalendarMonth(y, m)) {
    d = 1;
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return `${padYear(y)}-${padNum(m)}-${padNum(d)}`;
}

const ISO_MOMENT =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?(?: ?(Z|[+-]\d{2}:\d{2}))?)?$/i;
const GERMAN_MOMENT = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:,? (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const ORACLE_TEMPORAL_TYPE = /^(?:date|timestamp)\b/;
const WRAPPED_FILTER_TYPE = /^(?:nullable|lowcardinality)\((.*)\)$/;
const UUID_TYPE = /^(time)?uuid$/;
const UUID_VALUE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const NUMERIC_OR_BOOL_TYPE =
  /^(?:tinyint|smallint|mediumint|bigint|int(?:eger|\d+)?|uint\d+|float\d*|double(?: precision)?|decimal|numeric|number|real|money|smallmoney|bool(?:ean)?|bit)(?:\b|\()/;
const NUMERIC_LITERAL = /^-?\d+(\.\d+)?$/;

function parse2(text: string, offset: number): number {
  const a = text.charCodeAt(offset) - 48;
  const b = text.charCodeAt(offset + 1) - 48;
  if (a < 0 || a > 9 || b < 0 || b > 9) return -1;
  return a * 10 + b;
}

function parse4(text: string, offset: number): number {
  const hi = parse2(text, offset);
  const lo = parse2(text, offset + 2);
  if (hi < 0 || lo < 0) return -1;
  return hi * 100 + lo;
}

export function oracleMoment(
  value: string,
): {
  day: string;
  time: string;
  fraction: string;
  zone: string;
  year: number;
  month: number;
  date: number;
} | null {
  const text = value.trim();
  const len = text.length;
  if (len === 10) {
    if (text.charCodeAt(4) === 45 && text.charCodeAt(7) === 45) {
      const yearNum = parse4(text, 0);
      const monthNum = parse2(text, 5);
      const dateNum = parse2(text, 8);
      if (
        yearNum >= 0 &&
        monthNum >= 1 &&
        dateNum >= 1 &&
        isValidCalendarDate(yearNum, monthNum, dateNum)
      ) {
        return {
          day: text,
          time: "",
          fraction: "",
          zone: "",
          year: yearNum,
          month: monthNum,
          date: dateNum,
        };
      }
      return null;
    }
    if (text.charCodeAt(2) === 46 && text.charCodeAt(5) === 46) {
      const dateNum = parse2(text, 0);
      const monthNum = parse2(text, 3);
      const yearNum = parse4(text, 6);
      if (
        yearNum >= 0 &&
        monthNum >= 1 &&
        dateNum >= 1 &&
        isValidCalendarDate(yearNum, monthNum, dateNum)
      ) {
        return {
          day: `${text.slice(6, 10)}-${text.slice(3, 5)}-${text.slice(0, 2)}`,
          time: "",
          fraction: "",
          zone: "",
          year: yearNum,
          month: monthNum,
          date: dateNum,
        };
      }
      return null;
    }
  } else if (
    len === 16 &&
    text.charCodeAt(4) === 45 &&
    text.charCodeAt(7) === 45 &&
    (text.charCodeAt(10) === 32 || text.charCodeAt(10) === 84 || text.charCodeAt(10) === 116) &&
    text.charCodeAt(13) === 58
  ) {
    const yearNum = parse4(text, 0);
    const monthNum = parse2(text, 5);
    const dateNum = parse2(text, 8);
    const hoursNum = parse2(text, 11);
    const minsNum = parse2(text, 14);
    if (
      yearNum >= 0 &&
      monthNum >= 1 &&
      dateNum >= 1 &&
      hoursNum >= 0 &&
      hoursNum <= 23 &&
      minsNum >= 0 &&
      minsNum <= 59 &&
      isValidCalendarDate(yearNum, monthNum, dateNum)
    ) {
      return {
        day: text.slice(0, 10),
        time: `${text.slice(11, 16)}:00`,
        fraction: "",
        zone: "",
        year: yearNum,
        month: monthNum,
        date: dateNum,
      };
    }
    return null;
  }
  const iso = ISO_MOMENT.exec(text);
  let yearNum: number;
  let monthNum: number;
  let dateNum: number;
  let day: string;
  let hours: string | undefined;
  let minutes: string | undefined;
  let seconds: string;
  let fraction: string;
  let zone: string;
  if (iso) {
    yearNum = Number(iso[1]);
    monthNum = Number(iso[2]);
    dateNum = Number(iso[3]);
    if (!isValidCalendarDate(yearNum, monthNum, dateNum)) return null;
    day = `${iso[1]}-${iso[2]}-${iso[3]}`;
    hours = iso[4];
    minutes = iso[5];
    seconds = iso[6] ?? "00";
    fraction = iso[7] ?? "";
    zone = iso[8] ?? "";
  } else {
    const german = GERMAN_MOMENT.exec(text);
    if (!german) return null;
    yearNum = Number(german[3]);
    monthNum = Number(german[2]);
    dateNum = Number(german[1]);
    if (!isValidCalendarDate(yearNum, monthNum, dateNum)) return null;
    day = `${german[3]}-${pad(german[2])}-${pad(german[1])}`;
    hours = german[4];
    minutes = german[5];
    seconds = german[6] ?? "00";
    fraction = "";
    zone = "";
  }
  if (hours === undefined) {
    return { day, time: "", fraction: "", zone: "", year: yearNum, month: monthNum, date: dateNum };
  }
  if (Number(hours) > 23 || Number(minutes) > 59 || Number(seconds) > 59) return null;
  return {
    day,
    time: `${pad(hours)}:${minutes}:${seconds}`,
    fraction,
    zone: zone === "Z" || zone === "z" ? "+00:00" : zone,
    year: yearNum,
    month: monthNum,
    date: dateNum,
  };
}

export function formatOracleTemporalLiteral(
  moment: { day: string; time: string; fraction: string; zone: string },
  type: string,
): string {
  if (!moment.time) return `DATE '${moment.day}'`;
  if (type === "date" && !moment.fraction && !moment.zone)
    return `TO_DATE('${moment.day} ${moment.time}', 'YYYY-MM-DD HH24:MI:SS')`;
  return `TIMESTAMP '${moment.day} ${moment.time}${moment.fraction}${moment.zone ? ` ${moment.zone}` : ""}'`;
}

function oracleTemporalLiteral(value: string, type: string): string | null {
  if (!ORACLE_TEMPORAL_TYPE.test(type)) return null;
  const moment = oracleMoment(value);
  if (!moment) return null;
  return formatOracleTemporalLiteral(moment, type);
}

export function quoteLiteral(value: string, kind?: FilterKind, dataType?: string): string {
  const trimmed = value.trim();
  let type = dataType ? dataType.toLowerCase() : "";
  if (type.length > 0 && type.charCodeAt(type.length - 1) === 41) {
    const unwrapped = WRAPPED_FILTER_TYPE.exec(type);
    if (unwrapped) type = unwrapped[1];
  }
  if (kind === "oracle") {
    const temporal = oracleTemporalLiteral(trimmed, type.trim());
    if (temporal) return temporal;
  }
  if (kind === "cassandra" && UUID_TYPE.test(type) && UUID_VALUE.test(trimmed)) return trimmed;
  if (type && !NUMERIC_OR_BOOL_TYPE.test(type)) return quoteString(value, kind);
  if (kind === "mssql" && type === "bit" && /^(true|false)$/i.test(trimmed))
    return trimmed.toLowerCase() === "true" ? "1" : "0";
  const strict = kind === "oracle" || kind === "mssql";
  if (!strict && NUMERIC_LITERAL.test(trimmed)) return trimmed;
  if (!strict && (trimmed === "true" || trimmed === "false")) return trimmed;
  return quoteString(value, kind);
}

export function quoteString(value: string, kind?: FilterKind): string {
  if (kind === "mysql" && value.includes("\\")) {
    return `CONCAT(${value
      .split("\\")
      .map((part) => quoteString(part, kind))
      .join(", CHAR(92 USING utf8mb4), ")})`;
  }
  if (kind === "bigquery")
    return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n")}'`;
  const postgresEscape = (!kind || kind === "postgres") && value.includes("\\");
  const escaped =
    kind === "clickhouse" || kind === "snowflake" || postgresEscape
      ? value.replace(/\\/g, "\\\\")
      : value;
  return `${kind === "mssql" ? "N" : postgresEscape ? "E" : ""}'${escaped.replace(/'/g, "''")}'`;
}

export function quoteLike(value: string, kind?: FilterKind): string {
  const backslash = kind === "clickhouse" || kind === "influxdb" || kind === "bigquery";
  const escapeCharacter = backslash ? "\\" : "!";
  const special = backslash ? /[%_\\]/g : kind === "mssql" ? /[!%_[]/g : /[!%_]/g;
  return value.replace(special, (character) => `${escapeCharacter}${character}`);
}

export function textMatch(columnExpression: string, pattern: string, kind?: FilterKind): string {
  const literal = quoteString(pattern, kind);
  switch (kind) {
    case "oracle":
      return `UPPER(TO_CHAR(${columnExpression})) LIKE UPPER(${literal}) ESCAPE '!'`;
    case "mssql":
      return `CAST(${columnExpression} AS NVARCHAR(MAX)) LIKE ${literal} ESCAPE '!'`;
    case "mysql":
      return `CAST(${columnExpression} AS CHAR) LIKE ${literal} ESCAPE '!'`;
    case "sqlite":
    case "sqlite_http":
      return `CAST(${columnExpression} AS TEXT) LIKE ${literal} ESCAPE '!'`;
    case "elasticsearch":
      return `${columnExpression} LIKE ${literal} ESCAPE '!'`;
    case "influxdb":
      return `CAST(${columnExpression} AS VARCHAR) ILIKE ${literal} ESCAPE '\\'`;
    case "clickhouse":
      return `toString(${columnExpression}) ILIKE ${literal}`;
    case "odbc":
      return `UPPER(CAST(${columnExpression} AS VARCHAR(4000))) LIKE UPPER(${literal}) ESCAPE '!'`;
    case "duckdb":
    case "snowflake":
      return `CAST(${columnExpression} AS VARCHAR) ILIKE ${literal} ESCAPE '!'`;
    case "athena":
      return `LOWER(CAST(${columnExpression} AS VARCHAR)) LIKE LOWER(${literal}) ESCAPE '!'`;
    case "bigquery":
      return `LOWER(CAST(${columnExpression} AS STRING)) LIKE LOWER(${literal})`;
    case "cassandra":
    case "mongodb":
    case "redis":
      return "";
    default:
      return `${columnExpression}::text ILIKE ${literal} ESCAPE '!'`;
  }
}
