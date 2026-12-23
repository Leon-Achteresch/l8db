import {
  classifyNumericCell,
  type GridCellRef,
  type GridSelectionRange,
  type SelectionStats,
  selectionCellCount,
  serializeSelectionCell,
} from "@/lib/grid-selection";

type RowColumns = ReadonlyMap<number, ReadonlySet<string>>;

type CellRun = { rowIndex: number; columnIds: readonly string[] };

export type CellSelection = {
  base: GridSelectionRange | null;
  baseColumns: ReadonlySet<string>;
  removed: RowColumns;
  added: readonly CellRun[];
  addedByRow: RowColumns;
  size: number;
};

export type SelectedColumnsByRow = {
  readonly size: number;
  get(rowIndex: number): Set<string> | undefined;
};

const EMPTY_ROWS: RowColumns = new Map();

export const NO_EXTRA_CELLS: CellSelection = {
  base: null,
  baseColumns: new Set(),
  removed: EMPTY_ROWS,
  added: [],
  addedByRow: EMPTY_ROWS,
  size: 0,
};

function inRange(range: GridSelectionRange | null, rowIndex: number): range is GridSelectionRange {
  return range !== null && rowIndex >= range.rowStart && rowIndex <= range.rowEnd;
}

function inBase(cells: CellSelection, rowIndex: number, columnId: string): boolean {
  return inRange(cells.base, rowIndex) && cells.baseColumns.has(columnId);
}

export function hasSelectedCell(cells: CellSelection, rowIndex: number, columnId: string): boolean {
  if (cells.addedByRow.get(rowIndex)?.has(columnId)) return true;
  return inBase(cells, rowIndex, columnId) && !cells.removed.get(rowIndex)?.has(columnId);
}

function withColumn(rows: RowColumns, rowIndex: number, columnId: string, present: boolean) {
  const next = new Map(rows);
  const columns = new Set(rows.get(rowIndex));
  if (present) columns.add(columnId);
  else columns.delete(columnId);
  if (columns.size > 0) next.set(rowIndex, columns);
  else next.delete(rowIndex);
  return next;
}

function fromRange(range: GridSelectionRange | null): CellSelection {
  if (!range) return NO_EXTRA_CELLS;
  return {
    ...NO_EXTRA_CELLS,
    base: range,
    baseColumns: new Set(range.columnIds),
    size: selectionCellCount(range),
  };
}

function addRuns(cells: CellSelection, runs: CellRun[]): CellSelection {
  if (runs.length === 0) return cells;
  const addedByRow = new Map(cells.addedByRow);
  const shared = new Map<readonly string[], Set<string>>();
  let size = cells.size;
  for (const { rowIndex, columnIds } of runs) {
    const present = addedByRow.get(rowIndex);
    let columns = present ? undefined : shared.get(columnIds);
    if (!columns) {
      columns = new Set(present);
      for (const columnId of columnIds) columns.add(columnId);
      if (!present) shared.set(columnIds, columns);
    }
    addedByRow.set(rowIndex, columns);
    size += columnIds.length;
  }
  return { ...cells, added: [...cells.added, ...runs], addedByRow, size };
}

function removeCell(cells: CellSelection, cell: GridCellRef): CellSelection {
  const { rowIndex, columnId } = cell;
  if (cells.addedByRow.get(rowIndex)?.has(columnId)) {
    return {
      ...cells,
      added: cells.added.flatMap((run) => {
        if (run.rowIndex !== rowIndex || !run.columnIds.includes(columnId)) return run;
        const columnIds = run.columnIds.filter((column) => column !== columnId);
        return columnIds.length > 0 ? { rowIndex, columnIds } : [];
      }),
      addedByRow: withColumn(cells.addedByRow, rowIndex, columnId, false),
      size: cells.size - 1,
    };
  }
  return {
    ...cells,
    removed: withColumn(cells.removed, rowIndex, columnId, true),
    size: cells.size - 1,
  };
}

function commitRange(cells: CellSelection, range: GridSelectionRange | null): CellSelection {
  if (cells.size === 0) return fromRange(range);
  if (!range) return cells;
  const missing: CellRun[] = [];
  for (let rowIndex = range.rowStart; rowIndex <= range.rowEnd; rowIndex += 1) {
    const columnIds =
      inRange(cells.base, rowIndex) || cells.addedByRow.has(rowIndex)
        ? range.columnIds.filter((columnId) => !hasSelectedCell(cells, rowIndex, columnId))
        : range.columnIds;
    if (columnIds.length > 0) missing.push({ rowIndex, columnIds });
  }
  return addRuns(cells, missing);
}

function firstCell(cells: CellSelection): GridCellRef | null {
  const { base } = cells;
  if (base) {
    for (let rowIndex = base.rowStart; rowIndex <= base.rowEnd; rowIndex += 1) {
      const removed = cells.removed.get(rowIndex);
      const columnId = removed
        ? base.columnIds.find((column) => !removed.has(column))
        : base.columnIds[0];
      if (columnId !== undefined) return { rowIndex, columnId };
    }
  }
  const first = cells.added[0];
  return first ? { rowIndex: first.rowIndex, columnId: first.columnIds[0] } : null;
}

export function toggleCellSelection(
  cells: CellSelection,
  range: GridSelectionRange | null,
  cell: GridCellRef,
): { cells: CellSelection; active: GridCellRef | null } {
  const committed = commitRange(cells, range);
  if (!hasSelectedCell(committed, cell.rowIndex, cell.columnId)) {
    const run = { rowIndex: cell.rowIndex, columnIds: [cell.columnId] };
    return { cells: addRuns(committed, [run]), active: cell };
  }
  const next = removeCell(committed, cell);
  return { cells: next.size === 0 ? NO_EXTRA_CELLS : next, active: firstCell(next) };
}

function shiftRows(rows: RowColumns, delta: number): RowColumns {
  if (rows.size === 0) return rows;
  return new Map([...rows].map(([rowIndex, columns]) => [rowIndex - delta, columns]));
}

export function shiftCellSelection(cells: CellSelection, delta: number): CellSelection {
  if (cells.size === 0 || delta === 0) return cells;
  return {
    ...cells,
    base: cells.base && {
      ...cells.base,
      rowStart: cells.base.rowStart - delta,
      rowEnd: cells.base.rowEnd - delta,
    },
    removed: shiftRows(cells.removed, delta),
    added: cells.added.map((cell) => ({ ...cell, rowIndex: cell.rowIndex - delta })),
    addedByRow: shiftRows(cells.addedByRow, delta),
  };
}

function overlap(cells: CellSelection, range: GridSelectionRange): number {
  let count = 0;
  const { base } = cells;
  const rangeColumns = new Set(range.columnIds);
  if (base) {
    const rows = Math.min(range.rowEnd, base.rowEnd) - Math.max(range.rowStart, base.rowStart) + 1;
    if (rows > 0) {
      count += rows * range.columnIds.filter((column) => cells.baseColumns.has(column)).length;
      for (const [rowIndex, columns] of cells.removed) {
        if (!inRange(range, rowIndex)) continue;
        for (const column of columns) if (rangeColumns.has(column)) count -= 1;
      }
    }
  }
  for (const run of cells.added) {
    if (!inRange(range, run.rowIndex)) continue;
    for (const column of run.columnIds) if (rangeColumns.has(column)) count += 1;
  }
  return count;
}

export function selectionSize(cells: CellSelection, range: GridSelectionRange | null): number {
  if (cells.size === 0) return selectionCellCount(range);
  if (!range) return cells.size;
  return cells.size + selectionCellCount(range) - overlap(cells, range);
}

export function selectedRowIndexes(
  cells: CellSelection,
  range: GridSelectionRange | null,
): number[] {
  const rows = new Set<number>();
  const { base } = cells;
  if (base) {
    for (let rowIndex = base.rowStart; rowIndex <= base.rowEnd; rowIndex += 1) {
      if ((cells.removed.get(rowIndex)?.size ?? 0) < base.columnIds.length) rows.add(rowIndex);
    }
  }
  for (const cell of cells.added) rows.add(cell.rowIndex);
  if (range)
    for (let rowIndex = range.rowStart; rowIndex <= range.rowEnd; rowIndex += 1) rows.add(rowIndex);
  return [...rows].sort((a, b) => a - b);
}

function selectedColumns(cells: CellSelection, range: GridSelectionRange | null): Set<string> {
  const columns = new Set(range?.columnIds);
  for (const run of cells.added) for (const column of run.columnIds) columns.add(column);
  const { base } = cells;
  if (base) {
    const removedPerColumn = new Map<string, number>();
    for (const removed of cells.removed.values()) {
      for (const column of removed) {
        removedPerColumn.set(column, (removedPerColumn.get(column) ?? 0) + 1);
      }
    }
    const rows = base.rowEnd - base.rowStart + 1;
    for (const column of base.columnIds) {
      if ((removedPerColumn.get(column) ?? 0) < rows) columns.add(column);
    }
  }
  return columns;
}

function selectedInRow(
  cells: CellSelection,
  range: GridSelectionRange | null,
  rowIndex: number,
): Set<string> {
  const columns = new Set<string>(inRange(range, rowIndex) ? range.columnIds : undefined);
  if (cells.base && inRange(cells.base, rowIndex)) {
    const removed = cells.removed.get(rowIndex);
    for (const column of cells.base.columnIds) if (!removed?.has(column)) columns.add(column);
  }
  for (const column of cells.addedByRow.get(rowIndex) ?? []) columns.add(column);
  return columns;
}

export function selectedColumnsByRow(
  cells: CellSelection,
  range: GridSelectionRange | null,
): SelectedColumnsByRow {
  const byRow = new Map<number, Set<string> | undefined>();
  let rowCount: number | null = null;
  return {
    get size() {
      rowCount ??= selectedRowIndexes(cells, range).length;
      return rowCount;
    },
    get(rowIndex) {
      if (byRow.has(rowIndex)) return byRow.get(rowIndex);
      const columns = selectedInRow(cells, range, rowIndex);
      const result = columns.size > 0 ? columns : undefined;
      byRow.set(rowIndex, result);
      return result;
    },
  };
}

function forEachSelectedCell(
  cells: CellSelection,
  range: GridSelectionRange | null,
  visit: (rowIndex: number, columnId: string) => void,
) {
  const { base } = cells;
  if (base) {
    for (let rowIndex = base.rowStart; rowIndex <= base.rowEnd; rowIndex += 1) {
      const removed = cells.removed.get(rowIndex);
      for (const columnId of base.columnIds) if (!removed?.has(columnId)) visit(rowIndex, columnId);
    }
  }
  for (const run of cells.added) for (const column of run.columnIds) visit(run.rowIndex, column);
  if (!range) return;
  for (let rowIndex = range.rowStart; rowIndex <= range.rowEnd; rowIndex += 1) {
    for (const columnId of range.columnIds) {
      if (!hasSelectedCell(cells, rowIndex, columnId)) visit(rowIndex, columnId);
    }
  }
}

export function listSelectedCells(
  cells: CellSelection,
  range: GridSelectionRange | null,
): GridCellRef[] {
  const list: GridCellRef[] = [];
  forEachSelectedCell(cells, range, (rowIndex, columnId) => list.push({ rowIndex, columnId }));
  return list;
}

export function cellSelectionToTsv(
  rows: Record<string, unknown>[],
  cells: CellSelection,
  range: GridSelectionRange | null,
  columnIds: string[],
): string {
  const used = selectedColumns(cells, range);
  const columns = columnIds.filter((column) => used.has(column));
  const texts = new Array<string>(columns.length);
  const lines: string[] = [];
  for (const rowIndex of selectedRowIndexes(cells, range)) {
    const row = rows[rowIndex];
    if (!row) continue;
    const selected = selectedInRow(cells, range, rowIndex);
    for (let index = 0; index < columns.length; index += 1) {
      const column = columns[index];
      texts[index] = selected.has(column) ? serializeSelectionCell(row[column]) : "";
    }
    lines.push(texts.join("\t"));
  }
  return lines.join("\n");
}

function numericStart(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    code === 43 ||
    code === 45 ||
    code === 46 ||
    code <= 32 ||
    code > 127
  );
}

export function summarizeCellSelection(
  rows: Record<string, unknown>[],
  cells: CellSelection,
  range: GridSelectionRange | null,
): SelectionStats | null {
  if (selectionSize(cells, range) === 0) return null;
  const stats: SelectionStats = {
    cellCount: 0,
    rowCount: selectedRowIndexes(cells, range).length,
    columnCount: selectedColumns(cells, range).size,
    nullCount: 0,
    numericCount: 0,
    textCount: 0,
    unsupportedCount: 0,
    sum: null,
    min: null,
    max: null,
    average: null,
  };
  let sum = 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  forEachSelectedCell(cells, range, (rowIndex, columnId) => {
    const row = rows[rowIndex];
    if (!row) return;
    const value = row[columnId];
    stats.cellCount += 1;
    if (typeof value === "string" && (value.length === 0 || !numericStart(value.charCodeAt(0)))) {
      stats.textCount += 1;
      return;
    }
    const cell = classifyNumericCell(value);
    if (cell.kind === "null") stats.nullCount += 1;
    else if (cell.kind === "text") stats.textCount += 1;
    else if (cell.kind === "unsupported") stats.unsupportedCount += 1;
    else {
      stats.numericCount += 1;
      sum += cell.value;
      if (cell.value < min) min = cell.value;
      if (cell.value > max) max = cell.value;
    }
  });
  if (stats.numericCount > 0) {
    stats.sum = sum;
    stats.min = min;
    stats.max = max;
    stats.average = sum / stats.numericCount;
  }
  return stats;
}
