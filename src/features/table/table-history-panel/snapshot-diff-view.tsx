import { CodeIcon, RefreshCwIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { IconButton } from "@/components/icon-button";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { TableDiffKind, TableSnapshotMeta } from "@/lib/db";
import { useActiveMasks } from "@/lib/masking-display";
import { CURRENT_STATE, diffRowMask, snapshotTime } from "@/lib/table-history";
import { cn } from "@/lib/utils";
import { SnapshotDiffGrid } from "./snapshot-diff-grid";
import type { TableComparison } from "./use-table-history";

const FILTERS: { kind: TableDiffKind; label: string; className: string }[] = [
  { kind: "added", label: "neu", className: "text-emerald-600 dark:text-emerald-400" },
  { kind: "changed", label: "geändert", className: "text-amber-600 dark:text-amber-400" },
  { kind: "removed", label: "gelöscht", className: "text-rose-600 dark:text-rose-400" },
];

interface Props {
  base: TableSnapshotMeta;
  snapshots: TableSnapshotMeta[];
  comparison: TableComparison;
  onCompare: (target: string) => void;
  onOpenSql: () => Promise<void>;
}

export function SnapshotDiffView({ base, snapshots, comparison, onCompare, onOpenSql }: Props) {
  const { diff, target } = comparison;
  const [filter, setFilter] = useState<TableDiffKind | null>(null);
  const [opening, setOpening] = useState(false);
  const names = useMemo(() => diff.columns.map((column) => column.name), [diff]);
  const { active: masks } = useActiveMasks(names);
  const maskRow = useMemo(() => diffRowMask(diff, masks), [diff, masks]);
  const rows = useMemo(
    () => (filter ? diff.rows.filter((row) => row.kind === filter) : diff.rows),
    [diff, filter],
  );
  const total = diff.counts.added + diff.counts.changed + diff.counts.removed;
  const format = (value: number) => value.toLocaleString("de-DE");
  const matching = filter ? diff.counts[filter] : total;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-2">
        <span className="max-w-48 truncate text-sm font-medium" title={base.name}>
          {base.name}
        </span>
        <span className="text-xs text-muted-foreground">mit</span>
        <Select value={target} onValueChange={onCompare}>
          <SelectTrigger size="sm" className="h-7 max-w-64 text-xs" aria-label="Vergleichen mit">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={CURRENT_STATE}>Aktueller Stand</SelectItem>
            {snapshots
              .filter((entry) => entry.id !== base.id)
              .map((entry) => (
                <SelectItem key={entry.id} value={entry.id}>
                  {entry.name} · {snapshotTime(entry.createdAt)}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>
        <IconButton
          aria-label="Neu vergleichen"
          size="icon-xs"
          variant="ghost"
          onClick={() => onCompare(target)}
        >
          <RefreshCwIcon />
        </IconButton>
        <fieldset className="flex items-center gap-0.5" aria-label="Unterschiede filtern">
          {FILTERS.map((entry) => (
            <button
              key={entry.kind}
              type="button"
              aria-pressed={filter === entry.kind}
              disabled={diff.counts[entry.kind] === 0}
              onClick={() => setFilter(filter === entry.kind ? null : entry.kind)}
              className={cn(
                "cursor-pointer rounded-full px-2.5 py-1 text-xs font-medium tabular-nums transition-colors hover:bg-muted active:bg-muted/70 disabled:cursor-default disabled:bg-transparent disabled:opacity-40",
                entry.className,
                filter === entry.kind && "bg-muted",
              )}
            >
              {format(diff.counts[entry.kind])} {entry.label}
            </button>
          ))}
          <span className="px-2 text-xs tabular-nums text-muted-foreground">
            {format(diff.counts.equal)} gleich
          </span>
        </fieldset>
        <span
          className="ml-auto"
          title={masks.length ? "Maskierung ausschalten: SQL enthält echte Werte" : undefined}
        >
          <Button
            size="xs"
            variant="secondary"
            disabled={total === 0 || opening || masks.length > 0}
            onClick={() => {
              setOpening(true);
              void onOpenSql().finally(() => setOpening(false));
            }}
          >
            <CodeIcon />
            Rückdreh-SQL öffnen
          </Button>
        </span>
      </div>
      {diff.notes.length || (diff.truncated && rows.length < matching) ? (
        <ul className="shrink-0 space-y-0.5 px-3 pb-2 text-xs text-amber-700 dark:text-amber-400">
          {diff.truncated && rows.length < matching ? (
            <li>
              Anzeige begrenzt: {format(rows.length)} von {format(matching)} Unterschieden. Zahlen
              und SQL umfassen alle.
            </li>
          ) : null}
          {diff.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}
      {rows.length ? (
        <SnapshotDiffGrid key={filter ?? "all"} diff={diff} rows={rows} maskRow={maskRow} />
      ) : (
        <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
          Keine Unterschiede
        </div>
      )}
    </div>
  );
}
