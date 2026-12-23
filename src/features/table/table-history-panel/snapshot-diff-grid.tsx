import { useVirtualizer } from "@tanstack/react-virtual";
import { KeyRoundIcon } from "lucide-react";
import { useMemo, useRef } from "react";
import type { TableDiffKind, TableDiffRow, TableSnapshotDiff } from "@/lib/db";
import { diffColumnOrder } from "@/lib/table-history";
import { cn } from "@/lib/utils";
import { SnapshotDiffCell } from "./snapshot-diff-cell";

const HEADER = 32;
const MARKER = 40;
const COLUMN = 190;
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
  diff: TableSnapshotDiff;
  rows: TableDiffRow[];
}

export function SnapshotDiffGrid({ diff, rows }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const order = useMemo(() => diffColumnOrder(diff), [diff]);
  const vertical = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => (rows[index].kind === "changed" ? 44 : 30),
    getItemKey: (index) => index,
    overscan: 8,
    scrollMargin: HEADER,
    useFlushSync: false,
  });
  const horizontal = useVirtualizer({
    horizontal: true,
    count: order.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => COLUMN,
    overscan: 2,
    scrollMargin: MARKER,
    useFlushSync: false,
  });
  const columns = horizontal.getVirtualItems();
  const width = MARKER + horizontal.getTotalSize();

  return (
    <section
      ref={scrollRef}
      aria-label="Unterschiede"
      className="relative min-h-0 flex-1 overflow-auto"
    >
      <div className="sticky top-0 z-10 bg-background" style={{ height: HEADER, width }}>
        {columns.map((item) => {
          const column = diff.columns[order[item.index]];
          return (
            <div
              key={item.key}
              className="absolute top-0 flex h-full items-center gap-1.5 px-2.5 text-xs font-medium"
              style={{ left: item.start, width: item.size }}
              title={`${column.name} · ${column.dataType}`}
            >
              {column.key ? <KeyRoundIcon className="size-3 shrink-0 text-amber-500" /> : null}
              <span className="truncate">{column.name}</span>
            </div>
          );
        })}
      </div>
      <div className="relative" style={{ height: vertical.getTotalSize(), width }}>
        {vertical.getVirtualItems().map((line) => {
          const row = rows[line.index];
          const mark = MARKS[row.kind];
          const before = new Map(row.before);
          return (
            <div
              key={line.key}
              data-diff-row={row.kind}
              className={cn("absolute left-0 w-full border-b border-border/40", mark.row)}
              style={{ top: line.start - HEADER, height: line.size }}
            >
              <span
                role="img"
                aria-label={mark.label}
                title={mark.label}
                className={cn(
                  "sticky left-0 z-[1] flex h-full items-center justify-center font-mono text-sm font-semibold",
                  mark.signClass,
                )}
                style={{ width: MARKER }}
              >
                {mark.sign}
              </span>
              {columns.map((item) => {
                const index = order[item.index];
                return (
                  <div
                    key={item.key}
                    className="absolute top-0 h-full"
                    style={{ left: item.start, width: item.size }}
                  >
                    <SnapshotDiffCell
                      kind={row.kind}
                      value={row.cells[index]}
                      before={before.get(index)}
                      changed={before.has(index)}
                    />
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </section>
  );
}
