import { type Column, createCell, flexRender } from "@tanstack/react-table";
import { CopyIcon, LinkIcon, Maximize2Icon } from "lucide-react";
import { type CSSProperties, memo, useContext, useMemo } from "react";
import { isLargeCellValue, valueToUpdateText } from "@/lib/cell-editor";
import { shortUuid } from "@/lib/grid-cell-format";
import { numberCellText } from "@/lib/number-display";
import { useQueryQolSettings } from "@/lib/query-qol-settings";
import { stagedMarkOf } from "@/lib/staged-edits";
import { cellPreviewLimit, tableCellPreview, truncateCellPreview } from "@/lib/table-cell-preview";
import { isQuietTableStyle, type TableStyle } from "@/lib/table-style";
import { timestampCellText } from "@/lib/timestamp-display";
import { cellValueBadge } from "@/lib/value-viewers/detect";
import { GridStyleContext } from "./data-table/grid-style-context";
import { DataTableCellBadge } from "./data-table-cell/data-table-cell-badge";
import { DataTableEditingCell } from "./data-table-cell/data-table-editing-cell";
import { SemanticCellValue } from "./data-table-cell/semantic-cell-value";
import { VALUE_CLASSES } from "./data-table-cell/value-classes";
import type { DataTableRowProps } from "./data-table-row";
import type { TableRow } from "./data-table-types";

const CONTROL = "button, a, input, textarea, select";
const EDITOR = "input, textarea, select, [contenteditable='true']";
let pressedCell: Element | null = null;

export type DataTableCellProps = Pick<
  DataTableRowProps,
  | "row"
  | "table"
  | "isMarked"
  | "toggleRowMarker"
  | "pageOffset"
  | "fontSize"
  | "editingCell"
  | "isSaving"
  | "canPickFk"
  | "canSave"
  | "canEditCell"
  | "focusCell"
  | "handleCellEdit"
  | "handleCellCopy"
  | "setEditingCell"
  | "commitEditingCell"
  | "setInspectCell"
  | "setFkPickerCell"
> & {
  column: Column<TableRow>;
  hasCustomContent: boolean;
  monochromeCells: boolean;
  cellIndex: number;
  gridColumn?: number;
  width: number;
  previewWidth: number;
  pinnedOffset: number | null;
  isActive: boolean;
  isSelected: boolean;
  isMatch: boolean;
  isActiveMatch: boolean;
  hasOutgoingFk: boolean;
};

export const DataTableCell = memo(function DataTableCell({
  row,
  isMarked,
  toggleRowMarker,
  pageOffset,
  fontSize,
  editingCell,
  isSaving,
  canPickFk,
  canSave,
  canEditCell,
  focusCell,
  handleCellEdit,
  handleCellCopy,
  setEditingCell,
  commitEditingCell,
  setInspectCell,
  setFkPickerCell,
  table,
  column,
  hasCustomContent,
  monochromeCells,
  cellIndex,
  gridColumn,
  width,
  previewWidth,
  pinnedOffset,
  isActive,
  isSelected,
  isMatch,
  isActiveMatch,
  hasOutgoingFk,
}: DataTableCellProps) {
  const cell = useMemo(
    () => (hasCustomContent ? createCell(table, row, column, column.id) : null),
    [table, row, column, hasCustomContent],
  );
  const rowIndex = row.index;
  const rowCtid = row.original.__ctid__ as string | undefined;
  const columnId = column.id;
  const editable = canSave && (!canEditCell || canEditCell(row.original, columnId));
  const value = cellIndex > 0 ? row.getValue(columnId) : undefined;
  const dataType = column.columnDef.meta?.dataType;
  const gridStyle = useContext(GridStyleContext);
  const timestamps = gridStyle.timestamps ?? useQueryQolSettings.getState().timestamps;
  const numbers = gridStyle.numbers ?? useQueryQolSettings.getState().numbers;
  const kind = gridStyle.databaseKind;
  const timestamp = useMemo(
    () => timestampCellText(value, timestamps, kind, dataType),
    [value, timestamps, kind, dataType],
  );
  const number = useMemo(
    () => (cellIndex > 0 && !hasCustomContent ? numberCellText(value, numbers, dataType) : null),
    [cellIndex, hasCustomContent, value, numbers, dataType],
  );
  const badge = useMemo(
    () => (cellIndex > 0 && !hasCustomContent ? cellValueBadge(value, dataType) : null),
    [value, dataType, cellIndex, hasCustomContent],
  );
  const tableStyle = gridStyle.style;
  const columnStyle = cellIndex > 0 ? gridStyle.columns.get(columnId) : undefined;
  const previewLimit =
    tableStyle === "classic"
      ? cellPreviewLimit(previewWidth, fontSize)
      : Math.max(8, Math.ceil(previewWidth / (fontSize * 0.5)));
  const preview = useMemo(
    () =>
      badge?.text
        ? { text: truncateCellPreview(badge.text, previewLimit), kind: "text" as const }
        : number !== null
          ? { text: truncateCellPreview(number, previewLimit), kind: "number" as const }
          : tableCellPreview(value, previewLimit),
    [value, previewLimit, badge, number],
  );
  const isCellEditing = !!editingCell;
  if (isCellEditing && editingCell) {
    return (
      <DataTableEditingCell
        editingCell={editingCell}
        isSaving={isSaving}
        setEditingCell={setEditingCell}
        commitEditingCell={commitEditingCell}
        width={width}
        gridColumn={gridColumn}
      />
    );
  }

  const staged = stagedMarkOf(row.original);
  const stagedCell =
    staged?.type === "update" && cellIndex > 0 && staged.columns?.has(columnId) === true;
  const isSticky = cellIndex === 0 || pinnedOffset !== null;
  const quiet = isQuietTableStyle(tableStyle);
  const stickyTint = isActiveMatch
    ? "rgb(251 191 36 / 0.3)"
    : isMatch
      ? "rgb(251 191 36 / 0.15)"
      : isSelected
        ? "color-mix(in oklab, var(--primary) 10%, transparent)"
        : isActive
          ? "color-mix(in oklab, var(--primary) 3%, transparent)"
          : cellIndex === 0
            ? isMarked
              ? "color-mix(in oklab, var(--primary) 15%, transparent)"
              : quiet
                ? "transparent"
                : "color-mix(in oklab, var(--muted) 40%, transparent)"
            : "transparent";

  const cellClassName = buildCellClassName({
    tableStyle,
    cellIndex,
    previewKind: preview.kind,
    monochromeCells,
    columnStyle,
    hasBadge: !!badge,
    hasCustomContent,
    isMarked,
    isSticky,
    isPinned: pinnedOffset !== null,
    stagedCell,
    isSelected,
    isMatch,
    isActiveMatch,
    isActive,
  });

  return (
    <td
      onMouseDown={(event) => {
        pressedCell = null;
        if (!(event.shiftKey || event.ctrlKey || event.metaKey)) {
          const target = event.target as Element;
          if (event.button !== 0 || cellIndex === 0 || isActive || target.closest(CONTROL)) return;
          if (document.activeElement?.closest(EDITOR)) return;
          pressedCell = event.currentTarget;
          setEditingCell(null);
          focusCell({ rowIndex, columnId }, false, false);
          return;
        }
        event.preventDefault();
        event.currentTarget
          .closest<HTMLElement>("[data-grid-scroll]")
          ?.focus({ preventScroll: true });
      }}
      onClick={(event) => {
        if (pressedCell === event.currentTarget) {
          pressedCell = null;
          return;
        }
        if (cellIndex === 0) {
          toggleRowMarker(row.original, event.shiftKey);
          return;
        }
        const extend = event.shiftKey;
        const additive = !extend && (event.ctrlKey || event.metaKey);
        if (
          isActive &&
          !extend &&
          !additive &&
          editable &&
          cellIndex > 0 &&
          (window.getSelection()?.isCollapsed ?? true)
        ) {
          handleCellEdit(row, columnId);
          return;
        }
        setEditingCell(null);
        if (extend || additive) window.getSelection()?.removeAllRanges();
        focusCell({ rowIndex, columnId }, extend, additive);
      }}
      onDoubleClick={
        editable && cellIndex > 0
          ? (e) => {
              e.stopPropagation();
              handleCellEdit(row, columnId);
            }
          : undefined
      }
      role={gridColumn ? "cell" : undefined}
      aria-colindex={gridColumn}
      data-row-index={rowIndex}
      data-col={cellIndex > 0 ? columnId : undefined}
      data-staged={stagedCell || undefined}
      style={
        isSticky
          ? ({
              gridColumn,
              left: pinnedOffset ?? undefined,
              "--cell-tint": stickyTint,
            } as CSSProperties)
          : gridColumn
            ? { gridColumn }
            : undefined
      }
      className={cellClassName}
    >
      {cellIndex === 0 ? (
        <button
          type="button"
          aria-label={`Zeile ${rowIndex + 1 + pageOffset} markieren`}
          aria-pressed={isMarked}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") event.stopPropagation();
          }}
          title="Zeile markieren / Markierung aufheben"
          className="block h-5 w-full cursor-pointer text-center tabular-nums focus-visible:outline-2 focus-visible:outline-ring"
          onClick={(event) => {
            event.stopPropagation();
            toggleRowMarker(row.original, event.shiftKey);
          }}
        >
          {rowIndex + 1 + pageOffset}
        </button>
      ) : cell ? (
        flexRender(cell.column.columnDef.cell, cell.getContext())
      ) : badge ? (
        <>
          <DataTableCellBadge badge={badge} />
          {preview.text}
        </>
      ) : number !== null ? (
        <span title={String(value)}>{preview.text}</span>
      ) : timestamp !== null && !(tableStyle === "semantic" && timestamps.mode === "raw") ? (
        <span
          title={
            timestamps.mode === "business" && timestamp !== value
              ? `${timestamp} · ${timestamps.timeZone}\nOriginal ${String(value)}`
              : String(value)
          }
        >
          {truncateCellPreview(timestamp, previewLimit)}
        </span>
      ) : tableStyle === "semantic" ? (
        <SemanticCellValue
          value={value}
          preview={preview}
          column={columnStyle}
          now={gridStyle.now}
        />
      ) : tableStyle !== "classic" && preview.kind === "uuid" ? (
        shortUuid(String(value))
      ) : (
        preview.text
      )}
      {isActive && cellIndex > 0 && (
        <div className="absolute top-1/2 right-1 -translate-y-1/2 flex items-center gap-0.5 bg-background pl-1 py-0.5 rounded shadow-sm border border-border/80 z-20">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handleCellCopy(value);
            }}
            title="Kopieren"
            className="p-0.5 rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
          >
            <CopyIcon className="size-3" />
          </button>
          {(isLargeCellValue(value) || !!badge || (editable && !!rowCtid)) && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setInspectCell({
                  columnName: columnId,
                  value,
                  ctid: rowCtid,
                  originalValues: { ...row.original },
                });
              }}
              title={editable ? "Anzeigen / bearbeiten" : "Anzeigen"}
              className="p-0.5 rounded text-muted-foreground hover:text-foreground hover:bg-muted transition-colors cursor-pointer"
            >
              <Maximize2Icon className="size-3" />
            </button>
          )}
          {canPickFk && !!rowCtid && hasOutgoingFk && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setFkPickerCell({
                  columnName: columnId,
                  ctid: rowCtid,
                  originalValues: { ...row.original },
                  currentValue: valueToUpdateText(value),
                });
              }}
              title="Fremdschlüsselwert wählen"
              className="p-0.5 rounded text-muted-foreground hover:text-blue-500 hover:bg-muted transition-colors cursor-pointer"
            >
              <LinkIcon className="size-3" />
            </button>
          )}
        </div>
      )}
    </td>
  );
});

const CELL_BASE =
  "align-middle border-b cursor-default overflow-hidden whitespace-nowrap text-ellipsis text-xs leading-5";

function buildCellClassName(p: {
  tableStyle: TableStyle;
  cellIndex: number;
  previewKind: keyof typeof VALUE_CLASSES;
  monochromeCells: boolean;
  columnStyle: { primaryKey: boolean; numeric: boolean; kind: string } | undefined;
  hasBadge: boolean;
  hasCustomContent: boolean;
  isMarked: boolean;
  isSticky: boolean;
  isPinned: boolean;
  stagedCell: boolean;
  isSelected: boolean;
  isMatch: boolean;
  isActiveMatch: boolean;
  isActive: boolean;
}): string {
  const font =
    (p.tableStyle === "semantic" || p.tableStyle === "striped") &&
    p.cellIndex > 0 &&
    !p.columnStyle?.numeric &&
    p.columnStyle?.kind !== "key" &&
    p.columnStyle?.kind !== "uuid"
      ? "font-sans"
      : "font-mono";
  const padX =
    p.cellIndex === 0 && p.tableStyle !== "classic"
      ? "px-1"
      : p.tableStyle === "classic"
        ? "px-3"
        : "px-2";
  const padY =
    p.tableStyle === "classic"
      ? "py-[var(--ui-cell-padding)]"
      : p.tableStyle === "semantic" || p.tableStyle === "striped"
        ? "py-[max(0rem,calc(var(--ui-cell-padding)-0.125rem))]"
        : "py-[max(0rem,calc(var(--ui-cell-padding)-0.25rem))]";
  const quiet = isQuietTableStyle(p.tableStyle);
  const border = quiet
    ? p.tableStyle === "striped"
      ? "border-r border-transparent"
      : "border-r border-r-transparent border-b-border/40"
    : p.isSticky
      ? "border-r border-border"
      : "border-r border-border/30";
  const select = p.cellIndex === 0 ? "select-none" : "select-text";
  const align =
    p.cellIndex === 0
      ? "text-center"
      : p.tableStyle !== "classic" && p.columnStyle?.numeric
        ? "text-right tabular-nums"
        : "text-left";
  let textColor = "";
  if (p.cellIndex === 0) {
    textColor = p.isMarked ? "text-primary" : "text-muted-foreground";
  } else if (p.tableStyle === "semantic") {
    textColor = p.hasCustomContent
      ? "text-blue-600 dark:text-blue-400"
      : p.columnStyle?.primaryKey && !p.hasBadge
        ? "text-amber-600 dark:text-amber-400"
        : p.columnStyle?.numeric
          ? "text-foreground"
          : p.columnStyle?.kind === "uuid"
            ? "text-foreground/85"
            : "text-foreground/90";
  } else if (p.tableStyle !== "classic" && p.previewKind === "null") {
    textColor = "text-muted-foreground italic";
  } else if (p.monochromeCells) {
    textColor = p.previewKind === "number" ? "text-foreground tabular-nums" : "text-foreground";
  } else {
    textColor = VALUE_CLASSES[p.previewKind];
  }
  let out = `${CELL_BASE} ${border} ${select} ${align} ${font} ${padX} ${padY} ${textColor}`;
  if (p.isSticky) {
    out +=
      p.cellIndex === 0
        ? " w-12 sticky left-0 z-10"
        : " sticky z-10 shadow-[1px_0_0_0_var(--border)]";
    if (p.cellIndex === 0 && p.isPinned) out += " shadow-[1px_0_0_0_var(--border)]";
    out +=
      " after:pointer-events-none after:absolute after:inset-0 after:-z-10 after:bg-[var(--cell-tint)]";
    if (p.stagedCell && !p.isSelected) out += " bg-amber-400/20";
    else
      out += p.isMarked
        ? " bg-[color-mix(in_oklab,var(--primary)_10%,var(--background))]"
        : quiet
          ? " bg-[var(--row-bg,var(--background))]"
          : " bg-[var(--row-bg,var(--background))] row-hover:bg-[color-mix(in_oklab,var(--muted)_15%,var(--row-bg,var(--background)))]";
  } else {
    if (p.isActive) out += " relative z-1 bg-primary/[0.03]";
    else if (p.isActiveMatch) out += " relative z-2 bg-amber-400/30";
    else if (p.isMatch) out += " bg-amber-400/15";
    else if (p.isSelected) out += " bg-primary/10";
    else if (p.stagedCell) out += " bg-amber-400/20";
    if (!quiet && !p.isActive && p.cellIndex > 0) out += " grid-hover:bg-muted/10";
  }
  if (p.isActive)
    out +=
      " outline outline-2 outline-inset -outline-offset-2 outline-primary/70 shadow-[inset_0_0_0_1px_rgba(59,130,246,0.1)]";
  else if (p.isActiveMatch) out += " outline outline-2 -outline-offset-2 outline-amber-500";
  return out;
}
