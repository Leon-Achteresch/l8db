import { useVirtualizer } from "@tanstack/react-virtual";
import { KeyRoundIcon } from "lucide-react";
import { useMemo, useRef } from "react";
import type { TableDiffRow, TableSnapshotDiff } from "@/lib/db";
import { type DiffRowMask, diffColumnOrder } from "@/lib/table-history";
import { SnapshotDiffRow } from "./snapshot-diff-row";

const HEADER = 32;
const MARKER = 40;
const COLUMN = 190;
interface Props {
  diff: TableSnapshotDiff;
  rows: TableDiffRow[];
  maskRow: DiffRowMask;
}

export function SnapshotDiffGrid({ diff, rows, maskRow }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const order = useMemo(() => diffColumnOrder(diff), [diff]);
  const vertical = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => (rows[index].kind === "changed" ? 44 : 30),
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
        {vertical.getVirtualItems().map((line) => (
          <SnapshotDiffRow
            key={line.key}
            row={rows[line.index]}
            maskRow={maskRow}
            order={order}
            columns={columns}
            top={line.start - HEADER}
            height={line.size}
            markerWidth={MARKER}
          />
        ))}
      </div>
    </section>
  );
}
