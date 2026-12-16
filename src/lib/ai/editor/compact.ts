import type { ExplainNode } from "@/lib/db/rows";
import { normalizeExplainResult } from "@/lib/explain-normalize";

const STATS_SAMPLE = 10_000;

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function cutAt(text: string, index: number): number {
  return index > 0 && index < text.length && isLowSurrogate(text.charCodeAt(index))
    ? index - 1
    : index;
}

function binaryLength(value: unknown): number | null {
  if (value instanceof Uint8Array) return value.byteLength;
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  return null;
}

function stringify(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint" || typeof value === "boolean")
    return String(value);
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString();
  const bytes = binaryLength(value);
  if (bytes !== null) return `<binary ${bytes} bytes>`;
  try {
    const json = JSON.stringify(value, (_key, inner) =>
      typeof inner === "bigint" ? inner.toString() : inner,
    );
    return json ?? String(value);
  } catch {
    return String(value);
  }
}

export function truncateValue(value: unknown, max = 80): string {
  const text = stringify(value);
  const limit = Math.max(0, max);
  if (text.length <= limit) return text;
  const cut = cutAt(text, limit);
  return `${text.slice(0, cut)}…(+${text.length - cut} chars)`;
}

type ValueKind = "int" | "number" | "bool" | "date" | "text" | "json" | "binary";

const KINDS: ValueKind[] = ["int", "number", "bool", "date", "text", "json", "binary"];
const INT = 0;
const NUMBER = 1;
const BOOL = 2;
const DATE = 3;
const TEXT = 4;
const JSON_KIND = 5;
const BINARY = 6;

const INT_TEXT = /^-?\d{1,30}$/;
const NUMBER_TEXT = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const DATE_TEXT = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)?)?$/;

function isDigitCode(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isIsoDateFast(value: string): boolean {
  const len = value.length;
  if (len < 10) return false;
  if (value.charCodeAt(4) !== 45 || value.charCodeAt(7) !== 45) return false;
  if (
    !isDigitCode(value.charCodeAt(0)) ||
    !isDigitCode(value.charCodeAt(1)) ||
    !isDigitCode(value.charCodeAt(2)) ||
    !isDigitCode(value.charCodeAt(3)) ||
    !isDigitCode(value.charCodeAt(5)) ||
    !isDigitCode(value.charCodeAt(6)) ||
    !isDigitCode(value.charCodeAt(8)) ||
    !isDigitCode(value.charCodeAt(9))
  ) {
    return false;
  }
  return len === 10 || DATE_TEXT.test(value);
}

function stringKind(value: string): number {
  const len = value.length;
  if (len === 0 || len > 40) return TEXT;
  const first = value.charCodeAt(0);
  if (!((first >= 48 && first <= 57) || first === 45 || first === 46)) return TEXT;
  if (len >= 10 && value.charCodeAt(4) === 45 && isIsoDateFast(value)) return DATE;
  if (INT_TEXT.test(value)) return INT;
  if (NUMBER_TEXT.test(value)) return NUMBER;
  if (DATE_TEXT.test(value)) return DATE;
  return TEXT;
}

function kindOf(value: unknown): number {
  switch (typeof value) {
    case "number":
      return Number.isInteger(value) ? INT : NUMBER;
    case "bigint":
      return INT;
    case "boolean":
      return BOOL;
    case "string":
      return stringKind(value);
    default:
      if (value instanceof Date) return DATE;
      if (binaryLength(value) !== null) return BINARY;
      return JSON_KIND;
  }
}

function numericValue(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  return Number(value);
}

function dateValue(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function distinctKey(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return `d:${value.getTime()}`;
  const bytes = binaryLength(value);
  if (bytes !== null) return value;
  return `j:${stringify(value)}`;
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (Number.isInteger(value)) return String(value);
  const abs = Math.abs(value);
  return abs >= 100 ? value.toFixed(0) : String(Number(value.toPrecision(4)));
}

function percent(part: number, total: number): string {
  if (total === 0 || part === 0) return "0%";
  const share = (part / total) * 100;
  return share < 1 ? "<1%" : `${Math.round(share)}%`;
}

function tsvCell(value: unknown, max: number): string {
  return truncateValue(value, max).replace(/[\t\r\n]+/g, " ");
}

export function compactResult(
  result: {
    columns: string[];
    rows: Record<string, unknown>[];
    totalRows?: number | null;
    truncated?: boolean;
  },
  options: { sampleRows?: number; maxCell?: number; includeValues?: boolean } = {},
): string {
  const { columns, rows } = result;
  const includeValues = options.includeValues === true;
  const sampleRows = Math.max(0, options.sampleRows ?? 8);
  const maxCell = Math.max(1, options.maxCell ?? 80);
  const total = rows.length;
  const colCount = columns.length;
  const header = [`${total} Zeilen`];
  if (result.totalRows != null && result.totalRows !== total)
    header[0] += ` von ${result.totalRows}`;
  header.push(`${colCount} Spalten`);
  if (result.truncated) header.push("gekürzt");
  const lines = [header.join(", ")];
  const sampled = total > STATS_SAMPLE;
  const sampleCount = sampled ? STATS_SAMPLE : total;
  const approx = sampled ? "~" : "";
  const nulls = new Int32Array(colCount);
  const kinds = new Int32Array(colCount);
  const minLength = new Int32Array(colCount).fill(0x7fffffff);
  const maxLength = new Int32Array(colCount);
  const minNumber = includeValues
    ? new Float64Array(colCount).fill(Number.POSITIVE_INFINITY)
    : null;
  const maxNumber = includeValues
    ? new Float64Array(colCount).fill(Number.NEGATIVE_INFINITY)
    : null;
  const minDate = includeValues ? new Array<string | null>(colCount).fill(null) : null;
  const maxDate = includeValues ? new Array<string | null>(colCount).fill(null) : null;
  const distincts = new Array<Set<unknown>>(colCount);
  for (let c = 0; c < colCount; c++) distincts[c] = new Set<unknown>();

  for (let i = 0; i < sampleCount; i++) {
    const row = rows[sampled ? Math.floor((i * total) / STATS_SAMPLE) : i];
    if (!row) {
      for (let c = 0; c < colCount; c++) nulls[c]++;
      continue;
    }
    for (let c = 0; c < colCount; c++) {
      const value = row[columns[c]];
      if (value === null || value === undefined) {
        nulls[c]++;
        continue;
      }
      const valueType = typeof value;
      let kind: number;
      if (valueType === "number") {
        kind = Number.isInteger(value) ? INT : NUMBER;
        distincts[c].add(value);
        if (minNumber !== null && maxNumber !== null) {
          if ((value as number) < minNumber[c]) minNumber[c] = value as number;
          if ((value as number) > maxNumber[c]) maxNumber[c] = value as number;
        }
      } else if (valueType === "string") {
        kind = stringKind(value as string);
        distincts[c].add(value);
        if (kind === TEXT) {
          const length = (value as string).length;
          if (length < minLength[c]) minLength[c] = length;
          if (length > maxLength[c]) maxLength[c] = length;
        } else if (includeValues) {
          if (kind === INT || kind === NUMBER) {
            const num = Number(value);
            if (minNumber !== null && maxNumber !== null) {
              if (num < minNumber[c]) minNumber[c] = num;
              if (num > maxNumber[c]) maxNumber[c] = num;
            }
          } else if (kind === DATE && minDate !== null && maxDate !== null) {
            if (minDate[c] === null || (value as string) < (minDate[c] as string))
              minDate[c] = value as string;
            if (maxDate[c] === null || (value as string) > (maxDate[c] as string))
              maxDate[c] = value as string;
          }
        }
      } else {
        kind = kindOf(value);
        distincts[c].add(distinctKey(value));
        if (includeValues) {
          if ((kind === INT || kind === NUMBER) && minNumber !== null && maxNumber !== null) {
            const num = numericValue(value);
            if (num < minNumber[c]) minNumber[c] = num;
            if (num > maxNumber[c]) maxNumber[c] = num;
          } else if (kind === DATE && minDate !== null && maxDate !== null) {
            const text = dateValue(value);
            if (minDate[c] === null || text < (minDate[c] as string)) minDate[c] = text;
            if (maxDate[c] === null || text > (maxDate[c] as string)) maxDate[c] = text;
          }
        }
      }
      kinds[c] |= 1 << kind;
    }
  }
  for (let c = 0; c < colCount; c++) {
    const column = columns[c];
    const colNulls = nulls[c];
    const colKinds = kinds[c];
    const nonNull = sampleCount - colNulls;
    let type: string;
    if (colKinds === 0) type = "null";
    else if ((colKinds & (colKinds - 1)) === 0) type = KINDS[31 - Math.clz32(colKinds)];
    else if (colKinds === ((1 << INT) | (1 << NUMBER))) type = "number";
    else type = "mixed";
    const parts = [`${column}: ${type}`];
    if (colNulls > 0) parts.push(`${approx}${percent(colNulls, sampleCount)} NULL`);
    if (nonNull > 0) {
      const distinctCount = distincts[c].size;
      const unique = distinctCount === nonNull && !sampled ? " (unique)" : "";
      parts.push(`${sampled ? "≥" : ""}${distinctCount} distinct${unique}`);
    }
    if (colKinds & (1 << TEXT) && maxLength[c] > 0) {
      parts.push(
        minLength[c] === maxLength[c]
          ? `len ${minLength[c]}`
          : `len ${minLength[c]}–${maxLength[c]}`,
      );
    }
    if (includeValues) {
      if (
        (type === "int" || type === "number") &&
        minNumber !== null &&
        maxNumber !== null &&
        Number.isFinite(minNumber[c])
      ) {
        parts.push(`${formatNumber(minNumber[c])}…${formatNumber(maxNumber[c])}`);
      } else if (type === "date" && minDate !== null && maxDate !== null && minDate[c] !== null) {
        parts.push(`${truncateValue(minDate[c], maxCell)}…${truncateValue(maxDate[c], maxCell)}`);
      }
    }
    lines.push(`- ${parts.join(", ")}`);
  }
  if (includeValues && sampleRows > 0 && total > 0 && colCount > 0) {
    const shown = Math.min(sampleRows, total);
    lines.push(`Beispielzeilen (${shown}):`);
    lines.push(columns.map((column) => tsvCell(column, maxCell)).join("\t"));
    for (let index = 0; index < shown; index++) {
      const row = rows[index];
      lines.push(columns.map((column) => tsvCell(row?.[column], maxCell)).join("\t"));
    }
  }
  return lines.join("\n");
}

type PlanNode = Partial<ExplainNode> & Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function shortText(value: unknown, max = 160): string | undefined {
  if (typeof value === "string" && value.trim()) return truncateValue(value.trim(), max);
  if (Array.isArray(value) && value.length) return truncateValue(value.join(", "), max);
  return undefined;
}

function nodeTime(node: PlanNode): number | undefined {
  const time = finite(node["Actual Total Time"]);
  if (time === undefined) return undefined;
  return time * (finite(node["Actual Loops"]) ?? 1);
}

function planLine(node: PlanNode): string {
  const parts: string[] = [String(node["Node Type"] ?? "?")];
  const join = shortText(node["Join Type"], 20);
  if (join && join !== "Inner") parts[0] += ` (${join})`;
  const relation = shortText(node["Relation Name"], 80);
  if (relation) {
    const schema = shortText(node.Schema, 40);
    const alias = shortText(node.Alias, 40);
    parts.push(
      `on ${schema ? `${schema}.` : ""}${relation}${alias && alias !== relation ? ` ${alias}` : ""}`,
    );
  }
  const indexName = shortText(node["Index Name"], 80);
  if (indexName) parts.push(`[${indexName}]`);
  const cost = finite(node["Total Cost"]);
  if (cost !== undefined) parts.push(`cost=${formatNumber(cost)}`);
  const estimate = finite(node["Plan Rows"]);
  const actual = finite(node["Actual Rows"]);
  if (estimate !== undefined && actual !== undefined) {
    const ratio = Math.max(actual, 1) / Math.max(estimate, 1);
    parts.push(
      `rows ${formatNumber(estimate)}→${formatNumber(actual)}${ratio >= 10 || ratio <= 0.1 ? " !rows" : ""}`,
    );
  } else if (estimate !== undefined) parts.push(`rows ${formatNumber(estimate)}`);
  else if (actual !== undefined) parts.push(`rows →${formatNumber(actual)}`);
  const loops = finite(node["Actual Loops"]);
  if (loops !== undefined && loops > 1) parts.push(`loops=${formatNumber(loops)}`);
  const time = finite(node["Actual Total Time"]);
  if (time !== undefined) parts.push(`time=${formatNumber(time)}ms`);
  for (const [key, label] of [
    ["Index Cond", "cond"],
    ["Hash Cond", "cond"],
    ["Merge Cond", "cond"],
    ["Join Filter", "join"],
    ["Filter", "filter"],
    ["Sort Key", "sort"],
    ["Group Key", "group"],
  ] as const) {
    const value = shortText(node[key]);
    if (value) parts.push(`${label}=${value}`);
  }
  const removed = finite(node["Rows Removed by Filter"]);
  if (removed) parts.push(`removed=${formatNumber(removed)}`);
  return parts.join(" ");
}

function fallbackJson(plan: unknown): string {
  let text: string;
  try {
    text = typeof plan === "string" ? plan : (JSON.stringify(plan) ?? String(plan));
  } catch {
    text = String(plan);
  }
  return text.length > 4000 ? `${text.slice(0, cutAt(text, 4000))}…` : text;
}

export function compactExplain(
  plan: unknown,
  options: { maxNodes?: number; minShare?: number } = {},
): string {
  const maxNodes = Math.max(1, options.maxNodes ?? 30);
  const minShare = Math.max(0, options.minShare ?? 0.02);
  let root: PlanNode | null = null;
  if (isRecord(plan) && typeof plan["Node Type"] === "string") root = plan as PlanNode;
  else {
    try {
      root = normalizeExplainResult(plan) as PlanNode | null;
    } catch {
      root = null;
    }
  }
  if (!root) return fallbackJson(plan);
  if (typeof root["Plan Text"] === "string" && !Array.isArray(root.Plans))
    return fallbackJson(root["Plan Text"]);
  const rootTime = nodeTime(root);
  const rootCost = finite(root["Total Cost"]);
  const useTime = rootTime !== undefined && rootTime > 0;
  const total = useTime ? (rootTime as number) : (rootCost ?? 0);
  const lines: string[] = [];
  let skipped = 0;
  let overflow = 0;
  const stack: { node: PlanNode; depth: number }[] = [{ node: root, depth: 0 }];
  while (stack.length) {
    const { node, depth } = stack.pop() as { node: PlanNode; depth: number };
    const children = Array.isArray(node.Plans) ? (node.Plans as PlanNode[]) : [];
    for (let index = children.length - 1; index >= 0; index--) {
      if (isRecord(children[index])) stack.push({ node: children[index], depth: depth + 1 });
    }
    const value = useTime ? nodeTime(node) : finite(node["Total Cost"]);
    const relevant = depth === 0 || total <= 0 || value === undefined || value / total >= minShare;
    if (!relevant) skipped++;
    else if (lines.length >= maxNodes) overflow++;
    else lines.push(`${"  ".repeat(Math.min(depth, 20))}${planLine(node)}`);
  }
  if (skipped) lines.push(`… ${skipped} Knoten unter ${formatNumber(minShare * 100)}% ausgelassen`);
  if (overflow) lines.push(`… ${overflow} weitere Knoten (Limit ${maxNodes})`);
  return lines.join("\n");
}

const STACK_LINE = /^\s*(at\s|\d+:\s+0x|stack backtrace:|Backtrace|\s*in\s+\S+\.rs:\d+)/;

export function compactError(
  sql: string,
  error: { message: string; code?: string | null; position?: number | null; line?: number | null },
  context = 2,
): string {
  const message = error.message
    .split(/\r?\n/)
    .filter((line) => line.trim() && !STACK_LINE.test(line))
    .join("\n");
  const cut = message.length > 600 ? `${message.slice(0, cutAt(message, 600))}…` : message;
  const out = [`Fehler${error.code ? ` [${error.code}]` : ""}: ${cut}`];
  const lines = sql.split(/\r?\n/);
  let lineNumber: number | null = null;
  let column: number | null = null;
  if (error.position != null && error.position >= 1) {
    const offset = Math.min(error.position - 1, sql.length);
    const lineStart = sql.lastIndexOf("\n", offset - 1) + 1;
    let count = 1;
    for (
      let index = sql.indexOf("\n");
      index >= 0 && index < lineStart;
      index = sql.indexOf("\n", index + 1)
    )
      count++;
    lineNumber = count;
    column = offset - lineStart + 1;
  } else if (error.line != null && error.line >= 1) {
    lineNumber = Math.min(error.line, lines.length);
  }
  if (lineNumber === null || !sql.trim()) return out.join("\n");
  const span = Math.max(0, context);
  const first = Math.max(1, lineNumber - span);
  const last = Math.min(lines.length, lineNumber + span);
  const width = String(last).length;
  for (let number = first; number <= last; number++) {
    let text = lines[number - 1];
    let caret = column;
    if (text.length > 240) {
      const center = number === lineNumber && caret !== null ? caret - 1 : 0;
      const from = Math.max(0, Math.min(center - 120, text.length - 240));
      text = `${from > 0 ? "…" : ""}${text.slice(from, from + 240)}${from + 240 < text.length ? "…" : ""}`;
      if (caret !== null) caret = caret - from + (from > 0 ? 1 : 0);
    }
    out.push(`${String(number).padStart(width)} | ${text}`);
    if (number === lineNumber && caret !== null) {
      out.push(`${" ".repeat(width)} | ${" ".repeat(Math.max(0, caret - 1))}^`);
    }
  }
  return out.join("\n");
}
