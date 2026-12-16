import { memo } from "react";
import type { ColumnWindowItem } from "@/lib/hooks/use-column-window";
import type { NumberDisplayOptions } from "@/lib/number-display";
import type { ResultRow } from "@/lib/result-grid";
import type { TimestampOptions } from "@/lib/timestamp-display";
import { QueryResultCell } from "./query-result-cell";

type QueryResultRowProps = {
  row: ResultRow;
  rowIdx: number;
  originalIndex: number;
  isMarked: boolean;
  toggleRowMarker: (row: ResultRow) => void;
  selectionKey: string | null;
  activeColumn: string | undefined;
  rowHeight: number;
  stripedRows: boolean;
  fontSize: number;
  columnScale: number;
  columnWindow: ColumnWindowItem[];
  gridLayout: boolean;
  columns: string[];
  timestamps?: TimestampOptions;
  numbers?: NumberDisplayOptions;
  onInspect?: (column: string, value: unknown, row: number) => void;
  measureElement?: (element: HTMLTableRowElement | null) => void;
};

const ROW_BUTTON_BASE =
  "block w-full cursor-pointer px-3 py-[calc(var(--ui-cell-padding)-0.125rem)] text-right tabular-nums focus-visible:outline-2 focus-visible:outline-ring";

export const QueryResultRow = memo(function QueryResultRow({
  row,
  rowIdx,
  originalIndex,
  isMarked,
  toggleRowMarker,
  selectionKey,
  activeColumn,
  rowHeight,
  stripedRows,
  fontSize,
  columnScale,
  columnWindow,
  gridLayout,
  columns,
  timestamps,
  numbers,
  onInspect,
  measureElement,
}: QueryResultRowProps) {
  const rowClassName = isMarked
    ? "group bg-primary/10"
    : stripedRows && rowIdx % 2 !== 0
      ? "group bg-muted/20 grid-hover:bg-muted/50"
      : "group bg-background grid-hover:bg-muted/50";
  return (
    <tr
      ref={measureElement}
      role={gridLayout ? "row" : undefined}
      data-index={rowIdx}
      data-marked={isMarked || undefined}
      style={{
        height: rowHeight,
      }}
      className={rowClassName}
    >
      <td
        role={gridLayout ? "cell" : undefined}
        aria-colindex={gridLayout ? 1 : undefined}
        style={gridLayout ? { gridColumn: 1 } : undefined}
        className="sticky left-0 z-10 border-b border-r bg-inherit p-0 text-right font-mono text-xs text-muted-foreground"
      >
        <button
          type="button"
          aria-label={`Zeile ${rowIdx + 1} markieren`}
          aria-pressed={isMarked}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") event.stopPropagation();
          }}
          title="Zeile markieren / Markierung aufheben"
          onClick={() => toggleRowMarker(row)}
          className={isMarked ? `${ROW_BUTTON_BASE} text-primary` : ROW_BUTTON_BASE}
        >
          {rowIdx + 1}
        </button>
      </td>
      {columnWindow.map((item) => {
        const col = columns[item.index - 1];
        return (
          <QueryResultCell
            key={gridLayout ? item.key : `col-${item.index}`}
            gridColumn={gridLayout ? item.index + 1 : undefined}
            column={col}
            value={row[col]}
            row={row}
            rowIndex={rowIdx}
            originalIndex={originalIndex}
            selectionKey={selectionKey}
            active={activeColumn === col}
            fontSize={fontSize}
            width={item.width * columnScale}
            timestamps={timestamps}
            numbers={numbers}
            onInspect={onInspect}
          />
        );
      })}
    </tr>
  );
});
