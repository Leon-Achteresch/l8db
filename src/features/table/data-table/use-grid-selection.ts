import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { copyText } from "@/lib/clipboard";
import {
  cellKey,
  cellsByRow,
  cellsToTsv,
  type GridCellRef,
  mergeSelectionCells,
  selectionCellCount,
  selectionRange,
  selectionToTsv,
  summarizeCells,
  summarizeSelection,
} from "@/lib/grid-selection";
import { MasterSelectionContext, useMasterDetail } from "@/lib/master-detail";
import type { TableRow } from "../data-table-types";
import { INDEX_COLUMN } from "./constants";

export interface SelectedByRow {
  readonly size: number;
  get(rowIndex: number): Set<string> | undefined;
}

const NO_CELLS: SelectedByRow = {
  size: 0,
  get: () => undefined,
};

export function useGridSelection(
  activeCell: GridCellRef | null,
  setActiveCell: Dispatch<SetStateAction<GridCellRef | null>>,
  visibleColumnIds: string[],
  data: TableRow[],
  totalCount?: number | null,
) {
  const [selectionAnchor, setSelectionAnchor] = useState<GridCellRef | null>(null);
  const [extraCells, setExtraCells] = useState<GridCellRef[]>([]);

  const selection = useMemo(
    () =>
      activeCell &&
      selectionAnchor &&
      activeCell.columnId !== INDEX_COLUMN &&
      selectionAnchor.columnId !== INDEX_COLUMN
        ? { anchor: selectionAnchor, focus: activeCell }
        : null,
    [activeCell, selectionAnchor],
  );
  const selectedRange = useMemo(
    () => selectionRange(selection, visibleColumnIds),
    [selection, visibleColumnIds],
  );
  const selectedCells = useMemo(
    () => (extraCells.length === 0 ? null : mergeSelectionCells(selectedRange, extraCells)),
    [selectedRange, extraCells],
  );
  const selectedCount = selectedCells ? selectedCells.length : selectionCellCount(selectedRange);
  const selectedByRow = useMemo<SelectedByRow>(() => {
    if (selectedCount <= 1) return NO_CELLS;
    if (selectedCells) return cellsByRow(selectedCells);
    if (!selectedRange) return NO_CELLS;
    const columns = new Set(selectedRange.columnIds);
    const start = selectedRange.rowStart;
    const end = selectedRange.rowEnd;
    const size = end >= start ? end - start + 1 : 0;
    return {
      size,
      get: (row: number) => (row >= start && row <= end ? columns : undefined),
    };
  }, [selectedCount, selectedCells, selectedRange]);
  const selectionStats = useMemo(() => {
    if (selectedCount <= 1) return null;
    return selectedCells
      ? summarizeCells(data, selectedCells)
      : summarizeSelection(data, selectedRange);
  }, [selectedCount, data, selectedCells, selectedRange]);

  const selectionKey = useContext(MasterSelectionContext);
  const masterRows = useMemo(() => {
    if (!selectionKey || selectedByRow.size < 2) return undefined;
    if (selectedCells) {
      const rowSet = new Set<number>();
      for (let i = 0; i < selectedCells.length; i++) rowSet.add(selectedCells[i].rowIndex);
      if (rowSet.size < 2) return undefined;
      return [...rowSet]
        .sort((a, b) => a - b)
        .flatMap((index) => (data[index] ? [data[index]] : []));
    }
    if (!selectedRange) return undefined;
    const start = Math.max(0, selectedRange.rowStart);
    const end = Math.min(data.length - 1, selectedRange.rowEnd);
    if (end < start) return undefined;
    return start === 0 && end === data.length - 1 ? data : data.slice(start, end + 1);
  }, [selectionKey, selectedByRow, selectedCells, selectedRange, data]);
  useEffect(() => {
    if (!selectionKey) return;
    const row = activeCell ? data[activeCell.rowIndex] : undefined;
    useMasterDetail.getState().selectCell(
      selectionKey,
      activeCell && row && Object.hasOwn(row, activeCell.columnId)
        ? {
            column: activeCell.columnId,
            rowIndex: activeCell.rowIndex,
            value: row[activeCell.columnId],
            row,
            rows: masterRows,
          }
        : null,
    );
  }, [selectionKey, activeCell, data, masterRows]);

  const committedRef = useRef({ selectedRange, extraCells });
  committedRef.current = { selectedRange, extraCells };
  const focusCell = useCallback(
    (cell: GridCellRef | null, extend = false, additive = false) => {
      if (additive && cell && cell.columnId !== INDEX_COLUMN) {
        const { selectedRange, extraCells } = committedRef.current;
        const key = cellKey(cell.rowIndex, cell.columnId);
        const committed = mergeSelectionCells(selectedRange, extraCells);
        const wasSelected = committed.some(
          (entry) => cellKey(entry.rowIndex, entry.columnId) === key,
        );
        const next = wasSelected
          ? committed.filter((entry) => cellKey(entry.rowIndex, entry.columnId) !== key)
          : [...committed, cell];
        setExtraCells(next);
        const nextActive = wasSelected ? (next[0] ?? null) : cell;
        setActiveCell(nextActive);
        setSelectionAnchor(nextActive);
        return;
      }
      setExtraCells([]);
      setActiveCell(cell);
      if (!extend) setSelectionAnchor(cell);
    },
    [setActiveCell],
  );

  const copySelection = useCallback(() => {
    if (selectedCount <= 1) return false;
    const tsv = selectedCells
      ? cellsToTsv(data, selectedCells, visibleColumnIds)
      : selectionToTsv(data, selectedRange);
    if (tsv === "") return false;
    const rows = selectedCells
      ? new Set(selectedCells.map((cell) => cell.rowIndex)).size
      : selectedRange
        ? selectedRange.rowEnd - selectedRange.rowStart + 1
        : 0;
    const loaded =
      totalCount != null && totalCount > data.length && rows === data.length
        ? ` (${data.length.toLocaleString("de-DE")} von ${totalCount.toLocaleString("de-DE")} Zeilen)`
        : "";
    void copyText(tsv, `${selectedCount} Zellen als TSV kopiert${loaded}.`);
    return true;
  }, [selectedCells, selectedRange, selectedCount, data, visibleColumnIds, totalCount]);

  return {
    setSelectionAnchor,
    setExtraCells,
    selectedCount,
    selectedByRow,
    selectionStats,
    focusCell,
    copySelection,
  };
}
