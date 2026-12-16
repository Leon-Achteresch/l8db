export type GridCellRef = {
  rowIndex: number;
  columnId: string;
};

export type GridSelection = {
  anchor: GridCellRef;
  focus: GridCellRef;
};

export type GridSelectionRange = {
  rowStart: number;
  rowEnd: number;
  columnIds: string[];
};

export type NumericCell =
  | { kind: "null" }
  | { kind: "number"; value: number }
  | { kind: "text" }
  | { kind: "unsupported" };

export type SelectionStats = {
  cellCount: number;
  rowCount: number;
  columnCount: number;
  nullCount: number;
  numericCount: number;
  textCount: number;
  unsupportedCount: number;
  sum: number | null;
  min: number | null;
  max: number | null;
  average: number | null;
};

const NUMERIC_PATTERN = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;
const MAX_SIGNIFICANT_DIGITS = 15;

export function selectionRange(
  selection: GridSelection | null,
  columnIds: string[],
): GridSelectionRange | null {
  if (!selection) return null;
  const anchorColumn = columnIds.indexOf(selection.anchor.columnId);
  const focusColumn = columnIds.indexOf(selection.focus.columnId);
  if (anchorColumn === -1 || focusColumn === -1) return null;
  const rowStart = Math.min(selection.anchor.rowIndex, selection.focus.rowIndex);
  const rowEnd = Math.max(selection.anchor.rowIndex, selection.focus.rowIndex);
  if (rowStart < 0) return null;
  return {
    rowStart,
    rowEnd,
    columnIds: columnIds.slice(
      Math.min(anchorColumn, focusColumn),
      Math.max(anchorColumn, focusColumn) + 1,
    ),
  };
}

export function selectionCellCount(range: GridSelectionRange | null): number {
  if (!range) return 0;
  return (range.rowEnd - range.rowStart + 1) * range.columnIds.length;
}

export function cellKey(rowIndex: number, columnId: string): string {
  return `${rowIndex}:${columnId}`;
}

export function rangeCells(range: GridSelectionRange | null): GridCellRef[] {
  if (!range) return [];
  const cells: GridCellRef[] = [];
  for (let rowIndex = range.rowStart; rowIndex <= range.rowEnd; rowIndex += 1) {
    for (const columnId of range.columnIds) cells.push({ rowIndex, columnId });
  }
  return cells;
}

export function mergeSelectionCells(
  range: GridSelectionRange | null,
  extra: GridCellRef[],
): GridCellRef[] {
  const seen = new Set<string>();
  const cells: GridCellRef[] = [];
  for (const cell of [...extra, ...rangeCells(range)]) {
    const key = cellKey(cell.rowIndex, cell.columnId);
    if (seen.has(key)) continue;
    seen.add(key);
    cells.push(cell);
  }
  return cells;
}

export function cellsByRow(cells: GridCellRef[]): Map<number, Set<string>> {
  const rows = new Map<number, Set<string>>();
  for (const cell of cells) {
    const columns = rows.get(cell.rowIndex);
    if (columns) columns.add(cell.columnId);
    else rows.set(cell.rowIndex, new Set([cell.columnId]));
  }
  return rows;
}

export function cellsToTsv(
  rows: Record<string, unknown>[],
  cells: GridCellRef[],
  columnIds: string[],
): string {
  if (cells.length === 0) return "";
  const usedColumns = columnIds.filter((columnId) =>
    cells.some((cell) => cell.columnId === columnId),
  );
  const rowIndices = [...new Set(cells.map((cell) => cell.rowIndex))].sort((a, b) => a - b);
  const selected = new Set(cells.map((cell) => cellKey(cell.rowIndex, cell.columnId)));
  const lines: string[] = [];
  for (const rowIndex of rowIndices) {
    const row = rows[rowIndex];
    if (!row) continue;
    lines.push(
      usedColumns
        .map((columnId) =>
          selected.has(cellKey(rowIndex, columnId)) ? serializeSelectionCell(row[columnId]) : "",
        )
        .join("\t"),
    );
  }
  return lines.join("\n");
}

export function isCellInSelection(
  range: GridSelectionRange | null,
  rowIndex: number,
  columnId: string,
): boolean {
  if (!range) return false;
  if (rowIndex < range.rowStart || rowIndex > range.rowEnd) return false;
  return range.columnIds.includes(columnId);
}

export function serializeSelectionCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return String(value);
  const text =
    typeof value === "string"
      ? value
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);
  if (
    text.length > 0 &&
    (text.charCodeAt(0) === 34 ||
      text.indexOf("\t") >= 0 ||
      text.indexOf("\n") >= 0 ||
      text.indexOf("\r") >= 0)
  ) {
    return `"${text.indexOf('"') >= 0 ? text.replace(/"/g, '""') : text}"`;
  }
  return text;
}

export function selectionToTsv(
  rows: Record<string, unknown>[],
  range: GridSelectionRange | null,
  options?: { includeHeader?: boolean },
): string {
  if (!range) return "";
  const cols = range.columnIds;
  const colCount = cols.length;
  const start = Math.max(0, range.rowStart);
  const end = Math.min(rows.length - 1, range.rowEnd);
  const lines: string[] = [];
  if (options?.includeHeader) lines.push(cols.join("\t"));
  const cells = new Array<string>(colCount);
  for (let rowIndex = start; rowIndex <= end; rowIndex += 1) {
    const row = rows[rowIndex];
    if (!row) continue;
    for (let c = 0; c < colCount; c += 1) {
      cells[c] = serializeSelectionCell(row[cols[c]]);
    }
    lines.push(cells.join("\t"));
  }
  return lines.join("\n");
}

export function classifyNumericCell(value: unknown): NumericCell {
  if (value === null || value === undefined) return { kind: "null" };
  if (typeof value === "boolean") return { kind: "text" };
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return { kind: "unsupported" };
    return { kind: "number", value };
  }
  if (typeof value === "bigint") {
    if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
      return { kind: "unsupported" };
    }
    return { kind: "number", value: Number(value) };
  }
  if (typeof value !== "string") return { kind: "text" };
  const text = value.trim();
  if (text === "") return { kind: "text" };
  if (!NUMERIC_PATTERN.test(text)) return { kind: "text" };
  const digits = text.replace(/^[+-]/, "").split(/[eE]/)[0].replace(".", "").replace(/^0+/, "");
  if (digits.replace(/0+$/, "").length > MAX_SIGNIFICANT_DIGITS) return { kind: "unsupported" };
  const parsed = Number(text);
  if (!Number.isFinite(parsed)) return { kind: "unsupported" };
  return { kind: "number", value: parsed };
}

type SelectionTotals = { stats: SelectionStats; sum: number; min: number; max: number };

function startTotals(rowCount: number, columnCount: number): SelectionTotals {
  return {
    stats: {
      cellCount: 0,
      rowCount,
      columnCount,
      nullCount: 0,
      numericCount: 0,
      textCount: 0,
      unsupportedCount: 0,
      sum: null,
      min: null,
      max: null,
      average: null,
    },
    sum: 0,
    min: Number.POSITIVE_INFINITY,
    max: Number.NEGATIVE_INFINITY,
  };
}

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);

function isNumericStart(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    code === 43 ||
    code === 45 ||
    code === 46 ||
    code <= 32 ||
    code > 127
  );
}

function countCell(totals: SelectionTotals, value: unknown) {
  const { stats } = totals;
  stats.cellCount += 1;
  if (value === null || value === undefined) {
    stats.nullCount += 1;
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      stats.unsupportedCount += 1;
      return;
    }
    stats.numericCount += 1;
    totals.sum += value;
    if (value < totals.min) totals.min = value;
    if (value > totals.max) totals.max = value;
    return;
  }
  if (typeof value === "string") {
    const len = value.length;
    if (len === 0 || !isNumericStart(value.charCodeAt(0))) {
      stats.textCount += 1;
      return;
    }
    const text = value.trim();
    if (text === "" || !NUMERIC_PATTERN.test(text)) {
      stats.textCount += 1;
      return;
    }
    const digits = text.replace(/^[+-]/, "").split(/[eE]/)[0].replace(".", "").replace(/^0+/, "");
    if (digits.replace(/0+$/, "").length > MAX_SIGNIFICANT_DIGITS) {
      stats.unsupportedCount += 1;
      return;
    }
    const parsed = Number(text);
    if (!Number.isFinite(parsed)) {
      stats.unsupportedCount += 1;
      return;
    }
    stats.numericCount += 1;
    totals.sum += parsed;
    if (parsed < totals.min) totals.min = parsed;
    if (parsed > totals.max) totals.max = parsed;
    return;
  }
  if (typeof value === "bigint") {
    if (value > MAX_SAFE_BIGINT || value < MIN_SAFE_BIGINT) {
      stats.unsupportedCount += 1;
      return;
    }
    const num = Number(value);
    stats.numericCount += 1;
    totals.sum += num;
    if (num < totals.min) totals.min = num;
    if (num > totals.max) totals.max = num;
    return;
  }
  stats.textCount += 1;
}

function finishTotals({ stats, sum, min, max }: SelectionTotals): SelectionStats {
  if (stats.numericCount > 0) {
    stats.sum = sum;
    stats.min = min;
    stats.max = max;
    stats.average = sum / stats.numericCount;
  }
  return stats;
}

export function summarizeSelection(
  rows: Record<string, unknown>[],
  range: GridSelectionRange | null,
): SelectionStats | null {
  if (!range || range.columnIds.length === 0) return null;
  const cols = range.columnIds;
  const colCount = cols.length;
  const totals = startTotals(range.rowEnd - range.rowStart + 1, colCount);
  const start = Math.max(0, range.rowStart);
  const end = Math.min(rows.length - 1, range.rowEnd);
  for (let rowIndex = start; rowIndex <= end; rowIndex += 1) {
    const row = rows[rowIndex];
    if (!row) continue;
    for (let c = 0; c < colCount; c += 1) countCell(totals, row[cols[c]]);
  }
  return finishTotals(totals);
}

export function summarizeCells(
  rows: Record<string, unknown>[],
  cells: GridCellRef[],
): SelectionStats | null {
  if (cells.length === 0) return null;
  const totals = startTotals(
    new Set(cells.map((cell) => cell.rowIndex)).size,
    new Set(cells.map((cell) => cell.columnId)).size,
  );
  for (const { rowIndex, columnId } of cells) {
    const row = rows[rowIndex];
    if (row) countCell(totals, row[columnId]);
  }
  return finishTotals(totals);
}

export function formatSelectionNumber(value: number): string {
  if (Number.isInteger(value) && Math.abs(value) < Number.MAX_SAFE_INTEGER) return String(value);
  return String(Number(value.toPrecision(12)));
}

export function describeSelectionStats(stats: SelectionStats | null): string {
  if (!stats || stats.cellCount === 0) return "";
  const parts = [`${stats.cellCount} Zellen`];
  if (stats.nullCount > 0) parts.push(`${stats.nullCount} NULL`);
  if (stats.numericCount > 0 && stats.sum !== null && stats.average !== null) {
    parts.push(`Σ ${formatSelectionNumber(stats.sum)}`);
    parts.push(`Ø ${formatSelectionNumber(stats.average)}`);
    if (stats.min !== null) parts.push(`Min ${formatSelectionNumber(stats.min)}`);
    if (stats.max !== null) parts.push(`Max ${formatSelectionNumber(stats.max)}`);
  }
  if (stats.unsupportedCount > 0) parts.push(`${stats.unsupportedCount} nicht berechenbar`);
  return parts.join(" · ");
}
