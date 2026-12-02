import { identifierStyleForKind, quoteIdentifier } from "@/lib/export";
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

const pad = (value: string) => value.padStart(2, "0");

export function oracleMoment(
  value: string,
): { day: string; time: string; fraction: string; zone: string } | null {
  const text = value.trim();
  const iso =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(\.\d{1,9})?)?(?: ?(Z|[+-]\d{2}:\d{2}))?)?$/i.exec(
      text,
    );
  const german = iso
    ? null
    : /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:,? (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  const parts = iso
    ? { year: iso[1], month: iso[2], date: iso[3], rest: iso.slice(4) }
    : german
      ? { year: german[3], month: pad(german[2]), date: pad(german[1]), rest: german.slice(4) }
      : null;
  if (!parts) return null;
  const day = `${parts.year}-${parts.month}-${pad(parts.date)}`;
  const time = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== day) return null;
  const [hours, minutes, seconds = "00", fraction = "", zone = ""] = parts.rest;
  if (hours === undefined) return { day, time: "", fraction: "", zone: "" };
  if (Number(hours) > 23 || Number(minutes) > 59 || Number(seconds) > 59) return null;
  return {
    day,
    time: `${pad(hours)}:${minutes}:${seconds}`,
    fraction,
    zone: zone.toUpperCase() === "Z" ? "+00:00" : zone,
  };
}

function oracleTemporalLiteral(value: string, type: string): string | null {
  if (!/^(?:date|timestamp)\b/.test(type)) return null;
  const moment = oracleMoment(value);
  if (!moment) return null;
  if (!moment.time) return `DATE '${moment.day}'`;
  if (type === "date" && !moment.fraction && !moment.zone)
    return `TO_DATE('${moment.day} ${moment.time}', 'YYYY-MM-DD HH24:MI:SS')`;
  return `TIMESTAMP '${moment.day} ${moment.time}${moment.fraction}${moment.zone ? ` ${moment.zone}` : ""}'`;
}

export function quoteLiteral(value: string, kind?: FilterKind, dataType?: string): string {
  const trimmed = value.trim();
  const type = (dataType?.toLowerCase() ?? "").replace(
    /^(?:nullable|lowcardinality)\((.*)\)$/,
    "$1",
  );
  const temporal = kind === "oracle" ? oracleTemporalLiteral(trimmed, type.trim()) : null;
  if (temporal) return temporal;
  if (
    kind === "cassandra" &&
    /^(time)?uuid$/.test(type) &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(trimmed)
  )
    return trimmed;
  if (
    type &&
    !/^(?:tinyint|smallint|mediumint|bigint|int(?:eger|\d+)?|uint\d+|float\d*|double(?: precision)?|decimal|numeric|number|real|money|smallmoney|bool(?:ean)?|bit)(?:\b|\()/.test(
      type,
    )
  )
    return quoteString(value, kind);
  if (kind === "mssql" && type === "bit" && /^(true|false)$/i.test(trimmed))
    return trimmed.toLowerCase() === "true" ? "1" : "0";
  const strict = kind === "oracle" || kind === "mssql";
  if (!strict && /^-?\d+(\.\d+)?$/.test(trimmed)) return trimmed;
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
