import { memo, useMemo } from "react";
import { DataTableCellBadge } from "@/features/table/data-table-cell/data-table-cell-badge";
import { useMasterDetail } from "@/lib/master-detail";
import { type NumberDisplayOptions, numberCellText } from "@/lib/number-display";
import { useQueryQolSettings } from "@/lib/query-qol-settings";
import { resultCellText } from "@/lib/result-grid";
import { cellPreviewLimit, truncateCellPreview } from "@/lib/table-cell-preview";
import { type TimestampOptions, timestampCellText } from "@/lib/timestamp-display";
import { cellValueBadge } from "@/lib/value-viewers/detect";

type QueryResultCellProps = {
  column: string;
  value: unknown;
  row: Record<string, unknown>;
  rowIndex: number;
  originalIndex: number;
  selectionKey: string | null;
  active: boolean;
  fontSize: number;
  width: number;
  gridColumn?: number;
  timestamps?: TimestampOptions;
  numbers?: NumberDisplayOptions;
  onInspect?: (column: string, value: unknown, row: number) => void;
};

const RESULT_CELL_BASE =
  "max-w-xs overflow-hidden text-ellipsis whitespace-nowrap border-b border-r px-3 py-[calc(var(--ui-cell-padding)-0.125rem)] font-mono";

export const QueryResultCell = memo(function QueryResultCell({
  column,
  value,
  row,
  rowIndex,
  originalIndex,
  selectionKey,
  active,
  fontSize,
  width,
  gridColumn,
  timestamps: timestampsProp,
  numbers: numbersProp,
  onInspect,
}: QueryResultCellProps) {
  const isNull = value === null || value === undefined;
  const timestamps = timestampsProp ?? useQueryQolSettings.getState().timestamps;
  const numbers = numbersProp ?? useQueryQolSettings.getState().numbers;
  const number = numberCellText(value, numbers);
  const text = number ?? timestampCellText(value, timestamps) ?? resultCellText(value);
  const badge = useMemo(() => cellValueBadge(value), [value]);
  const display = isNull
    ? "NULL"
    : truncateCellPreview(badge?.text ?? text, cellPreviewLimit(width, fontSize));
  const selectMaster = () => {
    if (selectionKey)
      useMasterDetail.getState().selectCell(selectionKey, {
        column,
        rowIndex: originalIndex,
        value,
        row,
      });
  };
  let className = RESULT_CELL_BASE;
  if (active) className += " ring-1 ring-inset ring-primary bg-primary/10";
  if (isNull) className += " text-muted-foreground italic";
  return (
    <td
      tabIndex={selectionKey ? 0 : undefined}
      onFocus={selectMaster}
      onClick={selectMaster}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          selectMaster();
        }
      }}
      data-col={column}
      role={gridColumn ? "cell" : undefined}
      aria-colindex={gridColumn}
      style={{ fontSize: `${fontSize}px`, gridColumn }}
      title={isNull ? undefined : number !== null ? String(value) : onInspect ? display : text}
      className={className}
    >
      {onInspect ? (
        <button
          type="button"
          className="block w-full truncate text-left focus-visible:outline-2 focus-visible:outline-ring"
          title="Vollständigen Zellwert anzeigen"
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            onInspect(column, value, rowIndex + 1);
          }}
        >
          {badge && <DataTableCellBadge badge={badge} />}
          {display}
        </button>
      ) : (
        <>
          {badge && <DataTableCellBadge badge={badge} />}
          {display}
        </>
      )}
    </td>
  );
});
