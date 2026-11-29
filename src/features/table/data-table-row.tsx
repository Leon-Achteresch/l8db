import type {
  Column,
  ColumnDef,
  ColumnPinningState,
  ColumnSizingState,
  Row,
  Table,
  VisibilityState,
} from "@tanstack/react-table";
import {
  type CSSProperties,
  type Dispatch,
  memo,
  type SetStateAction,
  useCallback,
  useMemo,
} from "react";
import type { ForeignKeyInfo } from "@/lib/db";
import type { GridCellRef } from "@/lib/grid-selection";
import type { ColumnWindowItem } from "@/lib/hooks/use-column-window";
import { rowRuleColor } from "@/lib/row-rules";
import { stagedMarkOf } from "@/lib/staged-edits";
import type { RowRule } from "@/lib/table-view-state";
import { cn } from "@/lib/utils";
import { DataTableCell } from "./data-table-cell";
import type {
  DataTableProps,
  EditingCell,
  FkPickerCell,
  InspectCell,
  TableRow,
} from "./data-table-types";

export type DataTableRowProps = {
  row: Row<TableRow>;
  table: Table<TableRow>;
  visibleColumns: Column<TableRow>[];
  customCellColumns: Set<string>;
  monochromeCells: boolean;
  isMarked: boolean;
  rules: RowRule[];
  changed: boolean;
  isContextMenuTarget?: boolean;
  toggleRowMarker: (row: TableRow, extend?: boolean) => void;
  columnWindow: ColumnWindowItem[];
  gridLayout: boolean;
  measureElement: (
    element: HTMLTableRowElement | null,
    dynamicHeight: boolean,
  ) => undefined | (() => void);
  editingCell: EditingCell | null;
  activeCell: GridCellRef | null;
  activeMatch: GridCellRef | null;
  selectedColumns: Set<string> | undefined;
  matchColumns: Set<string> | undefined;
  isSaving: boolean;
  canPickFk: boolean;
  outgoingFkByColumn: Map<string, ForeignKeyInfo>;
  canEditCell: DataTableProps["canEditCell"];
  canSave: boolean;
  focusCell: (cell: GridCellRef | null, extend?: boolean, additive?: boolean) => void;
  handleCellEdit: (row: Row<TableRow>, columnId: string, initial?: string) => void;
  handleCellCopy: (value: unknown) => void;
  setEditingCell: Dispatch<SetStateAction<EditingCell | null>>;
  commitEditingCell: () => void;
  setInspectCell: Dispatch<SetStateAction<InspectCell | null>>;
  setFkPickerCell: Dispatch<SetStateAction<FkPickerCell | null>>;
  columnSizing: ColumnSizingState;
  columnOrder: string[];
  columnVisibility: VisibilityState;
  columnPinning: ColumnPinningState;
  columns: ColumnDef<TableRow>[];
  pageOffset: number;
  fontSize: number;
  columnScale: number;
};

export const DataTableRow = memo(function DataTableRow({
  row,
  table,
  visibleColumns,
  customCellColumns,
  monochromeCells,
  isMarked,
  rules,
  changed,
  isContextMenuTarget,
  toggleRowMarker,
  pageOffset,
  fontSize,
  columnScale,
  columnWindow,
  gridLayout,
  measureElement,
  editingCell,
  activeCell,
  activeMatch,
  selectedColumns,
  matchColumns,
  isSaving,
  canPickFk,
  outgoingFkByColumn,
  canSave,
  canEditCell,
  focusCell,
  handleCellEdit,
  handleCellCopy,
  setEditingCell,
  commitEditingCell,
  setInspectCell,
  setFkPickerCell,
}: DataTableRowProps) {
  const rowIndex = row.index;
  const rowCtid = row.original.__ctid__ as string | undefined;
  const isRowEditing = !!rowCtid && editingCell?.ctid === rowCtid;
  const dynamicHeight = isRowEditing || customCellColumns.size > 0;
  const measureRow = useCallback(
    (element: HTMLTableRowElement | null) => measureElement(element, dynamicHeight),
    [measureElement, dynamicHeight],
  );
  const ruleColor =
    useMemo(() => rowRuleColor(row.original, rules), [row.original, rules]) ??
    (changed ? "var(--primary)" : undefined);
  const staged = stagedMarkOf(row.original);
  const stagedColor = staged?.failed
    ? "var(--destructive) 18%"
    : staged?.type === "insert"
      ? "var(--color-emerald-500) 18%"
      : staged?.type === "delete"
        ? "var(--destructive) 8%"
        : null;
  const ruleBackground =
    !isMarked && !isRowEditing && (stagedColor || ruleColor)
      ? `color-mix(in oklab, ${stagedColor ?? `${ruleColor} 18%`}, var(--background))`
      : undefined;
  return (
    <tr
      ref={measureRow}
      role={gridLayout ? "row" : undefined}
      data-index={rowIndex}
      data-row-index={rowIndex}
      data-ctid={rowCtid}
      data-marked={isMarked || undefined}
      data-context-menu-target={isContextMenuTarget || undefined}
      data-dynamic-height={dynamicHeight || undefined}
      data-staged={staged?.type}
      style={
        ruleBackground
          ? ({ "--row-bg": ruleBackground, backgroundColor: ruleBackground } as CSSProperties)
          : undefined
      }
      className={cn(
        "group/row",
        isMarked
          ? "bg-primary/10"
          : isRowEditing
            ? "bg-primary/[0.03]"
            : "bg-background grid-hover:bg-muted/15",
        staged?.type === "delete" && "[&>td]:line-through [&>td]:opacity-60",
      )}
    >
      {columnWindow.map((item) => {
        const cellIndex = item.index;
        const column = visibleColumns[cellIndex];
        const columnId = column.id;
        const isCellEditing = isRowEditing && editingCell?.columnId === columnId;
        const isActive =
          !isRowEditing && activeCell?.rowIndex === rowIndex && activeCell.columnId === columnId;
        const pinnedOffset =
          cellIndex > 0 && column.getIsPinned() === "left" ? column.getStart("left") : null;
        const isSelected = !!selectedColumns?.has(columnId);
        const isMatch = !!matchColumns?.has(columnId);
        const isActiveMatch =
          activeMatch?.rowIndex === rowIndex && activeMatch.columnId === columnId;

        return (
          <DataTableCell
            key={gridLayout ? item.key : columnId}
            gridColumn={gridLayout ? cellIndex + 1 : undefined}
            row={row}
            isMarked={isMarked}
            toggleRowMarker={toggleRowMarker}
            pageOffset={pageOffset}
            fontSize={fontSize}
            isSaving={isSaving && isCellEditing}
            canPickFk={canPickFk}
            canSave={canSave}
            canEditCell={canEditCell}
            focusCell={focusCell}
            handleCellEdit={handleCellEdit}
            handleCellCopy={handleCellCopy}
            setEditingCell={setEditingCell}
            commitEditingCell={commitEditingCell}
            setInspectCell={setInspectCell}
            setFkPickerCell={setFkPickerCell}
            editingCell={isCellEditing ? editingCell : null}
            table={table}
            column={column}
            hasCustomContent={customCellColumns.has(columnId)}
            monochromeCells={monochromeCells}
            cellIndex={cellIndex}
            width={column.getSize()}
            previewWidth={column.getSize() * columnScale}
            pinnedOffset={pinnedOffset}
            isActive={isActive}
            isSelected={isSelected}
            isMatch={isMatch}
            isActiveMatch={isActiveMatch}
            hasOutgoingFk={outgoingFkByColumn.has(columnId)}
          />
        );
      })}
    </tr>
  );
});
