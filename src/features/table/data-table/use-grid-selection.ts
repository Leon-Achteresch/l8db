import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useContext,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { copyText } from "@/lib/clipboard";
import {
  cellsToTsv,
  type GridCellRef,
  selectionRange,
  selectionToTsv,
  summarizeSelection,
} from "@/lib/grid-selection";
import { MasterSelectionContext, useMasterDetail } from "@/lib/master-detail";
import type { TableRow } from "../data-table-types";
import {
  type CellSelection,
  listSelectedCells,
  NO_EXTRA_CELLS,
  selectedColumnsByRow,
  selectedRowIndexes,
  selectionSize,
  summarizeCellSelection,
  toggleCellSelection,
} from "./cell-selection";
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
  const [extraCells, setExtraCells] = useState<CellSelection>(NO_EXTRA_CELLS);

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
  const hasExtra = extraCells.size > 0;
  const selectedCount = selectionSize(extraCells, selectedRange);
  const selectedByRow = useMemo<SelectedByRow>(() => {
    if (selectedCount <= 1) return NO_CELLS;
    if (extraCells.size > 0) return selectedColumnsByRow(extraCells, selectedRange);
    if (!selectedRange) return NO_CELLS;
    const columns = new Set(selectedRange.columnIds);
    const start = selectedRange.rowStart;
    const end = selectedRange.rowEnd;
    const size = end >= start ? end - start + 1 : 0;
    return {
      size,
      get: (row: number) => (row >= start && row <= end ? columns : undefined),
    };
  }, [selectedCount, extraCells, selectedRange]);
  const statsRange = useDeferredValue(selectedRange);
  const statsCells = useDeferredValue(extraCells);
  const deferredStats = useMemo(() => {
    if (selectionSize(statsCells, statsRange) <= 1) return null;
    return statsCells.size > 0
      ? summarizeCellSelection(data, statsCells, statsRange)
      : summarizeSelection(data, statsRange);
  }, [data, statsCells, statsRange]);
  const selectionStats = selectedCount > 1 ? deferredStats : null;

  const selectionKey = useContext(MasterSelectionContext);
  const masterRows = useMemo(() => {
    if (!selectionKey || selectedByRow.size < 2) return undefined;
    if (extraCells.size > 0) {
      const rowIndexes = selectedRowIndexes(extraCells, selectedRange);
      if (rowIndexes.length < 2) return undefined;
      return rowIndexes.flatMap((index) => (data[index] ? [data[index]] : []));
    }
    if (!selectedRange) return undefined;
    const start = Math.max(0, selectedRange.rowStart);
    const end = Math.min(data.length - 1, selectedRange.rowEnd);
    if (end < start) return undefined;
    return start === 0 && end === data.length - 1 ? data : data.slice(start, end + 1);
  }, [selectionKey, selectedByRow, extraCells, selectedRange, data]);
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
        const next = toggleCellSelection(extraCells, selectedRange, cell);
        setExtraCells(next.cells);
        setActiveCell(next.active);
        setSelectionAnchor(next.active);
        return;
      }
      setExtraCells(NO_EXTRA_CELLS);
      setActiveCell(cell);
      if (!extend) setSelectionAnchor(cell);
    },
    [setActiveCell],
  );

  const copySelection = useCallback(() => {
    if (selectedCount <= 1) return false;
    const tsv = hasExtra
      ? cellsToTsv(data, listSelectedCells(extraCells, selectedRange), visibleColumnIds)
      : selectionToTsv(data, selectedRange);
    if (tsv === "") return false;
    const rows = hasExtra
      ? selectedRowIndexes(extraCells, selectedRange).length
      : selectedRange
        ? selectedRange.rowEnd - selectedRange.rowStart + 1
        : 0;
    const loaded =
      totalCount != null && totalCount > data.length && rows === data.length
        ? ` (${data.length.toLocaleString("de-DE")} von ${totalCount.toLocaleString("de-DE")} Zeilen)`
        : "";
    void copyText(tsv, `${selectedCount} Zellen als TSV kopiert${loaded}.`);
    return true;
  }, [hasExtra, extraCells, selectedRange, selectedCount, data, visibleColumnIds, totalCount]);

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
