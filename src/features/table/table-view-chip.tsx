import { XIcon } from "lucide-react";
import { useTableRowCountQuery } from "@/lib/queries";
import { shortRowCount } from "@/lib/row-count";
import { cn } from "@/lib/utils";

interface TableViewChipProps {
  schema: string;
  table: string;
  label: string;
  filter: string;
  filterRaw?: boolean;
  sort?: string;
  color: string;
  active: boolean;
  onSelect: () => void;
  onRemove?: () => void;
}

export function TableViewChip({
  schema,
  table,
  label,
  filter,
  filterRaw,
  sort,
  color,
  active,
  onSelect,
  onRemove,
}: TableViewChipProps) {
  const count = useTableRowCountQuery(schema, table, filter, filterRaw);
  return (
    <div
      className={cn(
        "group flex h-6 shrink-0 items-center rounded-full px-0.5 text-xs",
        active ? "border bg-background shadow-xs" : "text-muted-foreground hover:bg-muted/60",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={active}
        title={[filter, sort].filter(Boolean).join(" · ") || undefined}
        className="flex h-full items-center gap-1.5 rounded-full px-2 focus-visible:outline-2"
      >
        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
        <span>{label}</span>
        {count.data !== undefined && (
          <span className="text-muted-foreground tabular-nums">{shortRowCount(count.data)}</span>
        )}
      </button>
      {onRemove && (
        <button
          type="button"
          aria-label={`Ansicht ${label} entfernen`}
          onClick={onRemove}
          className="rounded-full p-1 opacity-50 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2"
        >
          <XIcon className="size-3" />
        </button>
      )}
    </div>
  );
}
