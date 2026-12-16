import type { DatabaseKind } from "@/lib/db/providers";
import { type ColumnMask, maskValue, shuffleColumnValues } from "@/lib/masking";
import {
  identifierStyleForKind,
  quoteIdentifier,
  quoteSqlString,
  type SqlIdentifierStyle,
} from "@/lib/sql-quote-core";

export { identifierStyleForKind, quoteIdentifier, quoteSqlString, type SqlIdentifierStyle };

export type CsvLineEnding = "\n" | "\r\n";

export interface CsvOptions {
  delimiter: string;
  quote: string;
  header: boolean;
  nullText: string;
  lineEnding: CsvLineEnding;
  bom: boolean;
  escapeFormulas?: boolean;
}

export const DEFAULT_CSV_OPTIONS: CsvOptions = {
  delimiter: ",",
  quote: '"',
  header: true,
  nullText: "",
  lineEnding: "\n",
  bom: false,
  escapeFormulas: true,
};

export const CSV_DELIMITERS = [
  { value: ",", label: "Komma (,)" },
  { value: ";", label: "Semikolon (;)" },
  { value: "\t", label: "Tabulator" },
  { value: "|", label: "Pipe (|)" },
] as const;

export const CSV_QUOTES = [
  { value: '"', label: 'Doppelt (")' },
  { value: "'", label: "Einfach (')" },
] as const;

export function csvOptionsError(options: CsvOptions): string | null {
  if (options.delimiter.length !== 1) return "Trennzeichen muss genau ein Zeichen sein.";
  if (options.quote.length !== 1) return "Quote-Zeichen muss genau ein Zeichen sein.";
  if (options.delimiter === options.quote)
    return "Trennzeichen und Quote-Zeichen müssen sich unterscheiden.";
  if (options.delimiter === "\r" || options.delimiter === "\n")
    return "Trennzeichen darf kein Zeilenumbruch sein.";
  return null;
}

export function csvValueText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

const NUMERIC_LITERAL_RE = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

export function defuseFormula(text: string): string {
  if (text.length === 0) return text;
  const first = text.charCodeAt(0);
  if (first !== 61 && first !== 43 && first !== 45 && first !== 64 && first !== 9 && first !== 13)
    return text;
  return NUMERIC_LITERAL_RE.test(text) ? text : `'${text}`;
}

export function csvField(value: unknown, options: CsvOptions): string {
  const plain = csvValueText(value);
  const raw = plain !== null && options.escapeFormulas !== false ? defuseFormula(plain) : plain;
  const text = raw ?? options.nullText;
  const len = text.length;
  let needsQuote = raw !== null && (raw === "" || raw === options.nullText);
  if (!needsQuote && len > 0) {
    const first = text.charCodeAt(0);
    const last = text.charCodeAt(len - 1);
    if (
      first <= 32 ||
      last <= 32 ||
      ((first >= 160 || last >= 160) && text !== text.trim()) ||
      text.includes(options.delimiter) ||
      text.includes(options.quote) ||
      text.includes("\n") ||
      text.includes("\r")
    )
      needsQuote = true;
  }
  if (!needsQuote) return text;
  const escaped = text.includes(options.quote)
    ? text.split(options.quote).join(options.quote + options.quote)
    : text;
  return `${options.quote}${escaped}${options.quote}`;
}

function buildCsvMaskPlan(
  columns: string[],
  rows: Record<string, unknown>[],
  masks?: ColumnMask[],
) {
  if (!masks || masks.length === 0) return null;
  const colCount = columns.length;
  const maskByCol: (ColumnMask | null)[] = new Array(colCount);
  const shuffledByCol: (unknown[] | null)[] = new Array(colCount);
  let activeCount = 0;
  for (let c = 0; c < colCount; c++) {
    const col = columns[c];
    let found: ColumnMask | null = null;
    for (let m = 0; m < masks.length; m++) {
      if (masks[m].column === col) {
        found = masks[m];
        break;
      }
    }
    maskByCol[c] = found;
    if (found) {
      activeCount++;
      shuffledByCol[c] = found.mode === "shuffle" ? shuffleColumnValues(rows, col, 0) : null;
    } else {
      shuffledByCol[c] = null;
    }
  }
  return activeCount > 0 ? { maskByCol, shuffledByCol } : null;
}

export function serializeCsv(
  columns: string[],
  rows: Record<string, unknown>[],
  options: CsvOptions,
  masks?: ColumnMask[],
): string {
  const colCount = columns.length;
  const delim = options.delimiter;
  const rowCount = rows.length;
  const lines = new Array<string>(rowCount + (options.header ? 1 : 0));
  const cells = new Array<string>(colCount);
  let write = 0;
  if (options.header) {
    for (let c = 0; c < colCount; c++) cells[c] = csvField(columns[c], options);
    lines[write++] = cells.join(delim);
  }
  const plan = buildCsvMaskPlan(columns, rows, masks);
  if (plan) {
    const { maskByCol, shuffledByCol } = plan;
    for (let r = 0; r < rowCount; r++) {
      const row = rows[r];
      for (let c = 0; c < colCount; c++) {
        const col = columns[c];
        let value = row[col];
        const mask = maskByCol[c];
        if (mask) {
          const shuf = shuffledByCol[c];
          value = shuf ? shuf[r] : maskValue(col, value, mask);
        }
        cells[c] = csvField(value, options);
      }
      lines[write++] = cells.join(delim);
    }
  } else {
    for (let r = 0; r < rowCount; r++) {
      const row = rows[r];
      for (let c = 0; c < colCount; c++) cells[c] = csvField(row[columns[c]], options);
      lines[write++] = cells.join(delim);
    }
  }
  const lastNull = colCount === 1 && lines.length > 0 && lines[lines.length - 1] === "";
  const body = lines.join(options.lineEnding) + (lastNull ? options.lineEnding : "");
  return options.bom ? `\uFEFF${body}` : body;
}

export function csvPreview(
  columns: string[],
  rows: Record<string, unknown>[],
  options: CsvOptions,
  limit = 5,
): string {
  return serializeCsv(columns, rows.slice(0, limit), { ...options, bom: false });
}

export type { ColumnMask, MaskMode } from "@/lib/masking";
export { applyMasks, DEFAULT_MASK_TEXT } from "@/lib/masking";

export function maskedValue(column: string, value: unknown, masks: ColumnMask[]): unknown {
  const mask = masks.find((entry) => entry.column === column);
  return mask ? maskValue(column, value, mask) : value;
}

export function parseCsv(text: string, options: CsvOptions): string[][] {
  const input = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const len = input.length;
  const delim = options.delimiter;
  const quote = options.quote;
  const delimCode = delim.length === 1 ? delim.charCodeAt(0) : -1;
  const quoteCode = quote.length === 1 ? quote.charCodeAt(0) : -1;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let spanStart = 0;
  let quoted = false;
  let i = 0;
  const flushSpan = (end: number) => {
    if (end > spanStart) field += input.slice(spanStart, end);
  };
  const pushField = (end: number) => {
    if (field.length === 0) row.push(input.slice(spanStart, end));
    else {
      flushSpan(end);
      row.push(field);
      field = "";
    }
  };
  const pushRow = (end: number) => {
    pushField(end);
    rows.push(row);
    row = [];
  };
  while (i < len) {
    const code = input.charCodeAt(i);
    if (quoted) {
      if (quoteCode >= 0 ? code === quoteCode : input[i] === quote) {
        if (quoteCode >= 0 ? input.charCodeAt(i + 1) === quoteCode : input[i + 1] === quote) {
          flushSpan(i);
          field += quote;
          i += 2;
          spanStart = i;
          continue;
        }
        flushSpan(i);
        quoted = false;
        i += 1;
        spanStart = i;
        continue;
      }
      i += 1;
      continue;
    }
    if (
      (quoteCode >= 0 ? code === quoteCode : input[i] === quote) &&
      field.length === 0 &&
      i === spanStart
    ) {
      quoted = true;
      i += 1;
      spanStart = i;
      continue;
    }
    if (delimCode >= 0 ? code === delimCode : input[i] === delim) {
      pushField(i);
      i += 1;
      spanStart = i;
      continue;
    }
    if (code === 13 && input.charCodeAt(i + 1) === 10) {
      pushRow(i);
      i += 2;
      spanStart = i;
      continue;
    }
    if (code === 10 || code === 13) {
      pushRow(i);
      i += 1;
      spanStart = i;
      continue;
    }
    i += 1;
  }
  pushRow(len);
  return rows;
}

export class UnsupportedValueError extends Error {
  readonly column: string;

  constructor(column: string, detail: string) {
    super(`Spalte "${column}": ${detail}`);
    this.name = "UnsupportedValueError";
    this.column = column;
  }
}

export function sqlLiteral(value: unknown, column: string, kind?: DatabaseKind | null): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "boolean") {
    if (kind === "mssql") return value ? "1" : "0";
    return value ? "TRUE" : "FALSE";
  }
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new UnsupportedValueError(column, "Zahl ist nicht endlich (NaN/Infinity).");
    return String(value);
  }
  if (typeof value === "string") {
    if (value.includes("\u0000"))
      throw new UnsupportedValueError(column, "Text enthält ein Nullbyte.");
    return quoteSqlString(value, kind);
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new UnsupportedValueError(column, "Ungültiges Datum.");
    return quoteSqlString(value.toISOString(), kind);
  }
  if (typeof value === "object") {
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer)
      throw new UnsupportedValueError(column, "Binärdaten werden nicht unterstützt.");
    try {
      return quoteSqlString(JSON.stringify(value), kind);
    } catch {
      throw new UnsupportedValueError(column, "Wert lässt sich nicht als JSON abbilden.");
    }
  }
  throw new UnsupportedValueError(column, `Typ ${typeof value} wird nicht unterstützt.`);
}

export interface InsertExportInput {
  schema?: string | null;
  table: string;
  columns: string[];
  rows: Record<string, unknown>[];
  kind?: DatabaseKind | null;
  lineEnding?: CsvLineEnding;
}

export function qualifiedTarget(
  schema: string | null | undefined,
  table: string,
  style: SqlIdentifierStyle,
): string {
  const name = quoteIdentifier(table, style);
  return schema ? `${quoteIdentifier(schema, style)}.${name}` : name;
}

export function buildInsertStatements(input: InsertExportInput): string {
  const style = identifierStyleForKind(input.kind);
  const columns = input.columns.filter((c) => c !== "__ctid__");
  if (columns.length === 0) throw new Error("Keine Spalten für den Export vorhanden.");
  const rowCount = input.rows.length;
  if (rowCount === 0) return "";
  const target = qualifiedTarget(input.schema, input.table, style);
  const columnList = columns.map((c) => quoteIdentifier(c, style)).join(", ");
  const prefix = `INSERT INTO ${target} (${columnList}) VALUES (`;
  const eol = input.lineEnding ?? "\n";
  const kind = input.kind;
  const colCount = columns.length;
  const statements = new Array<string>(rowCount);
  const cells = new Array<string>(colCount);
  for (let r = 0; r < rowCount; r++) {
    const row = input.rows[r];
    for (let c = 0; c < colCount; c++) {
      const col = columns[c];
      cells[c] = sqlLiteral(row[col], col, kind);
    }
    statements[r] = `${prefix}${cells.join(", ")});`;
  }
  return `${statements.join(eol)}${eol}`;
}

export const COPY_FORMATS = [
  { value: "json", label: "JSON" },
  { value: "csv", label: "CSV" },
  { value: "tsv", label: "TSV" },
  { value: "markdown", label: "Markdown" },
] as const;

export type CopyFormat = (typeof COPY_FORMATS)[number]["value"];

export function serializeRows(
  columns: string[],
  rows: Record<string, unknown>[],
  format: CopyFormat,
): string {
  if (format === "json") return JSON.stringify(rows, null, 2);
  if (format === "csv") return serializeCsv(columns, rows, DEFAULT_CSV_OPTIONS);
  if (format === "tsv")
    return serializeCsv(columns, rows, { ...DEFAULT_CSV_OPTIONS, delimiter: "\t" });
  const cell = (value: unknown) =>
    (csvValueText(value) ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  return [
    `| ${columns.map(cell).join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
    ...rows.map((row) => `| ${columns.map((c) => cell(row[c])).join(" | ")} |`),
  ].join("\n");
}
