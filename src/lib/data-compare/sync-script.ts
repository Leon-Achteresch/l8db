import type { DatabaseKind } from "@/lib/db";
import {
  type CsvLineEnding,
  identifierStyleForKind,
  qualifiedTarget,
  quoteIdentifier,
  quoteSqlString,
  sqlLiteral,
  UnsupportedValueError,
} from "@/lib/export";
import { valuesEqual } from "./compare";
import type { DataDiffCategory, DataDiffRow } from "./types";

export type SyncDirection = "left_to_right" | "right_to_left";

export interface SyncScriptInput {
  rows: DataDiffRow[];
  direction: SyncDirection;
  target: { schema?: string | null; table: string };
  keyColumns: string[];
  compareColumns: string[];
  kind?: DatabaseKind | null;
  columnTypes?: Record<string, string>;
  includeDeletes?: boolean;
  lineEnding?: CsvLineEnding;
}

export interface SyncScriptResult {
  sql: string;
  insertCount: number;
  updateCount: number;
  deleteCount: number;
  keys: string[];
}

const BINARY_TYPE = /binary|blob|bytea|image|raw/i;
const TEMPORAL_TYPE = /date|time/i;
const INEXACT_TYPE = /float|real|double/i;
const ORACLE_NO_LITERAL = /xmltype|sdo_geometry|bfile|^long/i;
const ORACLE_CLOB_CHUNK = 1000;
const UNCOMPARABLE_TYPE: Partial<Record<DatabaseKind, RegExp>> = {
  mssql: /^(n?text|image|xml|geography|geometry|sql_variant)$/i,
  mysql: /json|geometry|point|linestring|polygon/i,
  oracle: /lob|^long|xmltype|bfile|sdo_geometry/i,
};

function sourceOf(row: DataDiffRow, direction: SyncDirection): Record<string, unknown> | null {
  return direction === "left_to_right" ? row.left : row.right;
}

function targetOf(row: DataDiffRow, direction: SyncDirection): Record<string, unknown> | null {
  return direction === "left_to_right" ? row.right : row.left;
}

function insertCategory(direction: SyncDirection): DataDiffCategory {
  return direction === "left_to_right" ? "only_left" : "only_right";
}

function deleteCategory(direction: SyncDirection): DataDiffCategory {
  return direction === "left_to_right" ? "only_right" : "only_left";
}

function formatKey(row: DataDiffRow, keyColumns: string[]): string {
  return keyColumns.map((column) => `${column}=${String(row.keyValues[column])}`).join(", ");
}

const SINGLE_QUOTE_RE = /'/g;
const CLOB_PREFIX = [84, 79, 95, 67, 76, 79, 66, 40, 39];
const CLOB_SEP = [39, 41, 32, 124, 124, 32, 84, 79, 95, 67, 76, 79, 66, 40, 39];
const UTF8_DECODER = new TextDecoder("utf-8");

function oracleClobAscii(text: string): string | null {
  const len = text.length;
  const chunks = Math.ceil(len / ORACLE_CLOB_CHUNK);
  const buf = new Uint8Array(len * 2 + chunks * 16 + 16);
  let pos = 0;
  for (let k = 0; k < CLOB_PREFIX.length; k++) buf[pos++] = CLOB_PREFIX[k];
  for (let start = 0; start < len; start += ORACLE_CLOB_CHUNK) {
    if (start > 0) {
      for (let k = 0; k < CLOB_SEP.length; k++) buf[pos++] = CLOB_SEP[k];
    }
    const end = Math.min(start + ORACLE_CLOB_CHUNK, len);
    for (let i = start; i < end; i++) {
      const code = text.charCodeAt(i);
      if (code >= 128) return null;
      buf[pos++] = code;
      if (code === 39) buf[pos++] = 39;
    }
  }
  buf[pos++] = 39;
  buf[pos++] = 41;
  return UTF8_DECODER.decode(buf.subarray(0, pos));
}

function oracleClob(text: string): string {
  const len = text.length;
  const hasQuote = text.indexOf("'") >= 0;
  if (hasQuote) {
    const fast = oracleClobAscii(text);
    if (fast !== null) return fast;
  }
  const parts: string[] = [];
  for (let start = 0; start < len; ) {
    let end = start + ORACLE_CLOB_CHUNK;
    if (end > len) end = len;
    if (end < len) {
      const code = text.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    }
    const slice = text.slice(start, end);
    const quoted =
      hasQuote && slice.indexOf("'") >= 0 ? slice.replace(SINGLE_QUOTE_RE, "''") : slice;
    parts.push(`TO_CLOB('${quoted}')`);
    start = end;
  }
  return parts.join(" || ");
}

function hstoreText(value: Record<string, unknown>): string {
  const quote = (text: string) => `"${text.replace(/[\\"]/g, "\\$&")}"`;
  return Object.entries(value)
    .map(
      ([key, item]) =>
        `${quote(key)}=>${item === null || item === undefined ? "NULL" : quote(typeof item === "string" ? item : JSON.stringify(item))}`,
    )
    .join(", ");
}

function postgresLiteral(
  value: unknown,
  column: string,
  type: string,
  rowType: string | null,
): string {
  const structured =
    typeof value === "object" &&
    value !== null &&
    !(value instanceof Date) &&
    !ArrayBuffer.isView(value) &&
    !(value instanceof ArrayBuffer);
  const name = type.trim();
  if (!structured || !name || /^jsonb?$/i.test(name)) return sqlLiteral(value, column);
  if (/(?:^|\.)"?hstore"?$/i.test(name) && !Array.isArray(value))
    return quoteSqlString(hstoreText(value as Record<string, unknown>));
  if (!rowType) return sqlLiteral(value, column);
  return `(jsonb_populate_record(NULL::${rowType}, ${quoteSqlString(JSON.stringify({ [column]: value }))}::jsonb)).${quoteIdentifier(column, "double")}`;
}

export function dialectLiteral(
  value: unknown,
  column: string,
  kind: DatabaseKind | null | undefined,
  type = "",
  rowType: string | null = null,
): string {
  if (!kind || kind === "postgres") return postgresLiteral(value, column, type, rowType);
  if (value === null || value === undefined) return "NULL";
  if (kind === "oracle" && ORACLE_NO_LITERAL.test(type))
    throw new UnsupportedValueError(
      column,
      `Oracle-Typ ${type} lässt sich nicht als SQL-Literal schreiben.`,
    );
  if (/json/i.test(type)) return quoteSqlString(JSON.stringify(value), kind);
  if (typeof value === "boolean") return value ? "1" : "0";
  if (
    typeof value === "string" &&
    BINARY_TYPE.test(type) &&
    /^(?:\\x|0x)([0-9a-f]{2})*$/i.test(value)
  ) {
    const hex = value.slice(2).toUpperCase();
    if (kind === "mssql") return hex ? `0x${hex}` : "0x";
    if (kind === "oracle" && hex.length > 4000)
      throw new UnsupportedValueError(
        column,
        "Binärwerte über 2000 Byte passen nicht in ein Oracle-Literal.",
      );
    if (kind === "oracle") return `HEXTORAW('${hex}')`;
    return `X'${hex}'`;
  }
  if (typeof value === "string") {
    if (value.includes("\u0000"))
      throw new UnsupportedValueError(column, "Text enthält ein Nullbyte.");
    if (kind === "oracle" && /clob/i.test(type) && value.length > ORACLE_CLOB_CHUNK)
      return oracleClob(value);
    if (kind === "mssql" && TEMPORAL_TYPE.test(type)) {
      return quoteSqlString(
        value.replace(/^(\d{4}-\d{2}-\d{2}) (?=\d)/, "$1T").replace(/(\.\d{7})\d+/, "$1"),
        kind,
      );
    }
    return quoteSqlString(value, kind);
  }
  if (typeof value === "object" && !(value instanceof Date) && !ArrayBuffer.isView(value)) {
    return quoteSqlString(JSON.stringify(value), kind);
  }
  const literal = sqlLiteral(value, column);
  return literal.startsWith("'")
    ? quoteSqlString(literal.slice(1, -1).split("''").join("'"), kind)
    : literal;
}

function nullSafeEquals(
  column: string,
  literal: string,
  kind: DatabaseKind | null | undefined,
): string {
  if (!kind || kind === "postgres") return `${column} IS NOT DISTINCT FROM ${literal}`;
  if (literal === "NULL") return `${column} IS NULL`;
  if (kind === "mysql") return `${column} <=> ${literal}`;
  if (kind === "sqlite") return `${column} IS ${literal}`;
  return `${column} = ${literal}`;
}

function checkable(kind: DatabaseKind | null | undefined, type: string): boolean {
  if (!kind || kind === "postgres" || kind === "sqlite") return true;
  return !INEXACT_TYPE.test(type) && !UNCOMPARABLE_TYPE[kind]?.test(type);
}

export function buildSyncScript(input: SyncScriptInput): SyncScriptResult {
  const kind = input.kind;
  const style = identifierStyleForKind(kind);
  const eol = input.lineEnding ?? "\n";
  const target = qualifiedTarget(input.target.schema, input.target.table, style);
  const keyColumns = input.keyColumns;
  const compareColumns = input.compareColumns;
  const allColumns = [...keyColumns, ...compareColumns];
  const columnTypes = input.columnTypes;
  const typeByCol = new Map<string, string>();
  const quotedByCol = new Map<string, string>();
  for (let i = 0; i < allColumns.length; i++) {
    const column = allColumns[i];
    if (!quotedByCol.has(column)) {
      quotedByCol.set(column, quoteIdentifier(column, style));
      typeByCol.set(column, columnTypes?.[column] ?? "");
    }
  }
  const quotedKeyCols = keyColumns.map((column) => quotedByCol.get(column) as string);
  const keyColTypes = keyColumns.map((column) => typeByCol.get(column) ?? "");
  const quotedCompareCols = compareColumns.map((column) => quotedByCol.get(column) as string);
  const compareColTypes = compareColumns.map((column) => typeByCol.get(column) ?? "");
  const allColTypes = allColumns.map((column) => typeByCol.get(column) ?? "");
  const checkableCompareIndices: number[] = [];
  for (let i = 0; i < compareColumns.length; i++) {
    if (checkable(kind, compareColTypes[i])) checkableCompareIndices.push(i);
  }
  const insertPrefix = `INSERT INTO ${target} (${allColumns.map((column) => quotedByCol.get(column) as string).join(", ")}) VALUES (`;
  const guarded = !kind || kind === "postgres";
  const deleteCat = deleteCategory(input.direction);
  const insertCat = insertCategory(input.direction);
  const setJoin = `,${eol}       `;
  const andJoin = `${eol}   AND `;
  const deletes: string[] = [];
  const inserts: string[] = [];
  const updates: string[] = [];
  const keys: string[] = [];

  for (let r = 0; r < input.rows.length; r++) {
    const row = input.rows[r];
    if (row.category === "equal") continue;
    if (row.category === "changed") {
      const source = sourceOf(row, input.direction);
      const current = targetOf(row, input.direction);
      if (!source || !current) continue;
      const assignments: string[] = [];
      for (let i = 0; i < compareColumns.length; i++) {
        const column = compareColumns[i];
        const nextVal = source[column];
        if (!valuesEqual(nextVal, current[column])) {
          assignments.push(
            `${quotedCompareCols[i]} = ${dialectLiteral(nextVal, column, kind, compareColTypes[i], target)}`,
          );
        }
      }
      if (assignments.length === 0) continue;
      const conditions = new Array<string>(keyColumns.length + checkableCompareIndices.length);
      for (let i = 0; i < keyColumns.length; i++) {
        const column = keyColumns[i];
        conditions[i] =
          `${quotedKeyCols[i]} = ${dialectLiteral(current[column], column, kind, keyColTypes[i], target)}`;
      }
      for (let i = 0; i < checkableCompareIndices.length; i++) {
        const idx = checkableCompareIndices[i];
        const column = compareColumns[idx];
        conditions[keyColumns.length + i] = nullSafeEquals(
          quotedCompareCols[idx],
          dialectLiteral(current[column], column, kind, compareColTypes[idx], target),
          kind,
        );
      }
      const key = formatKey(row, keyColumns);
      updates.push(
        `UPDATE ${target}${eol}   SET ${assignments.join(setJoin)}${eol} WHERE ${conditions.join(andJoin)};${
          guarded
            ? `${eol}IF NOT FOUND THEN${eol}  RAISE EXCEPTION USING MESSAGE = '${`Zielzeile wurde seit dem Vergleich geändert: ${key}`.replaceAll("'", "''")}';${eol}END IF;`
            : ""
        }`,
      );
      keys.push(key);
      continue;
    }
    if (row.category === deleteCat) {
      const current = targetOf(row, input.direction);
      if (!input.includeDeletes || !current) continue;
      const keyConds = new Array<string>(keyColumns.length);
      for (let i = 0; i < keyColumns.length; i++) {
        const column = keyColumns[i];
        keyConds[i] =
          `${quotedKeyCols[i]} = ${dialectLiteral(current[column], column, kind, keyColTypes[i], target)}`;
      }
      deletes.push(`DELETE FROM ${target} WHERE ${keyConds.join(" AND ")};`);
      keys.push(formatKey(row, keyColumns));
      continue;
    }
    if (row.category !== insertCat) continue;
    const source = sourceOf(row, input.direction);
    if (!source) continue;
    const values = new Array<string>(allColumns.length);
    for (let i = 0; i < allColumns.length; i++) {
      const column = allColumns[i];
      values[i] = dialectLiteral(source[column], column, kind, allColTypes[i], target);
    }
    inserts.push(`${insertPrefix}${values.join(", ")})`);
    keys.push(formatKey(row, keyColumns));
  }

  const insertCount = inserts.length;
  let insertBlock = inserts.map((statement) => `${statement};`);
  if (kind === "mssql" && insertCount > 0) {
    const object = target.replaceAll("'", "''");
    const identity = (state: string) =>
      `IF OBJECTPROPERTY(OBJECT_ID(N'${object}'), 'TableHasIdentity') = 1 SET IDENTITY_INSERT ${target} ${state}`;
    insertBlock = [`${[identity("ON"), ...inserts, identity("OFF")].join(eol)};`];
  }
  const statements = [...deletes, ...insertBlock, ...updates];
  let body = statements.join(eol);
  if (guarded && statements.length > 0) {
    let tag = "$l8db_sync$";
    for (let index = 2; body.includes(tag); index++) tag = `$l8db_sync_${index}$`;
    body = `DO ${tag}${eol}BEGIN${eol}${body}${eol}END${eol}${tag};`;
  }
  return {
    sql: statements.length > 0 ? `${body}${eol}` : "",
    insertCount,
    updateCount: updates.length,
    deleteCount: deletes.length,
    keys,
  };
}
