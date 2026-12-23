import type { VirtualItem } from "@tanstack/react-virtual";
import { memo, useMemo } from "react";
import type { TableDiffKind, TableDiffRow } from "@/lib/db";
import type { DiffRowMask } from "@/lib/table-history";
import { cn } from "@/lib/utils";
import { SnapshotDiffCell } from "./snapshot-diff-cell";

const MARKS: Record<
  TableDiffKind,
  { sign: string; label: string; row: string; signClass: string }
> = {
  added: {
    sign: "+",
    label: "Neu",
    row: "bg-emerald-500/10",
    signClass: "text-emerald-600 dark:text-emerald-400",
  },
  changed: {
    sign: "~",
    label: "Geändert",
    row: "",
    signClass: "text-amber-600 dark:text-amber-400",
  },
  removed: {
    sign: "−",
    label: "Gelöscht",
    row: "bg-rose-500/10",
    signClass: "text-rose-600 dark:text-rose-400",
  },
};

interface Props {
  row: TableDiffRow;
  maskRow: DiffRowMask;
  order: number[];
  columns: VirtualItem[];
  top: number;
  height: number;
  markerWidth: number;
}

export const SnapshotDiffRow = memo(function SnapshotDiffRow({
  row,
  maskRow,
  order,
  columns,
  top,
  height,
  markerWidth,
}: Props) {
  const { cells, before } = useMemo(() => {
    const masked = maskRow(row);
    return { cells: masked.cells, before: new Map(masked.before) };
  }, [maskRow, row]);
  const mark = MARKS[row.kind];
  return (
    <div
      data-diff-row={row.kind}
      className={cn("absolute left-0 w-full border-b border-border/40", mark.row)}
      style={{ top, height }}
    >
      <span
        role="img"
        aria-label={mark.label}
        title={mark.label}
        className={cn(
          "sticky left-0 z-[1] flex h-full items-center justify-center font-mono text-sm font-semibold",
          mark.signClass,
        )}
        style={{ width: markerWidth }}
      >
        {mark.sign}
      </span>
      {columns.map((item) => {
        const index = order[item.index];
        return (
          <SnapshotDiffCell
            key={item.key}
            kind={row.kind}
            value={cells[index]}
            before={before.get(index)}
            changed={before.has(index)}
            left={item.start}
            width={item.size}
          />
        );
      })}
    </div>
  );
});
