import { ChevronRightIcon } from "lucide-react";
import { NewBadge } from "@/components/new-badge";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import type { TransactionChange } from "@/lib/transactions";
import { DiffValue, formatDiffValue } from "./transaction-diff-value";

export function DiffUpdateEntry({ change }: { change: TransactionChange }) {
  const { ref, isNew } = useNewFeatureVisibility<HTMLDivElement>(
    change.fromSql ? "query.transaction.changes" : undefined,
  );
  const oldVals = change.oldValues ?? {};
  const newVals = change.newValues ?? {};
  const allKeys = Array.from(new Set([...Object.keys(oldVals), ...Object.keys(newVals)])).filter(
    (k) => k !== "__ctid__",
  );

  return (
    <div ref={ref} className="rounded border border-border/60 bg-background overflow-hidden">
      <div
        className="flex items-center gap-1.5 border-b border-border/40 bg-muted/40 px-2.5 py-1.5"
        title={change.ctid ? `ctid ${change.ctid}` : undefined}
      >
        <ChevronRightIcon className="size-3 text-muted-foreground" />
        <span className="min-w-0 truncate font-mono text-[11px] font-semibold text-foreground/80">
          {[change.schema, change.table].filter(Boolean).join(".")}
        </span>
        {isNew && <NewBadge />}
        {change.planned && (
          <span className="text-[10px] text-muted-foreground">
            Geplant · Ausführung beim Commit
          </span>
        )}
        {change.rowKey && (
          <span
            title={change.rowKey}
            className="ml-auto min-w-0 truncate font-mono text-[10px] text-muted-foreground"
          >
            {change.rowKey}
          </span>
        )}
      </div>
      <div className="font-mono text-[11px] leading-[1.7]">
        {allKeys.map((key) => {
          return (
            <div key={key}>
              <div className="flex bg-red-500/[0.07] text-red-600 dark:text-red-400 px-2.5">
                <span className="w-4 shrink-0 select-none text-red-500/60">-</span>
                <span className="shrink-0 text-red-500/70">{key}: </span>
                <DiffValue value={formatDiffValue(oldVals[key])} />
              </div>
              <div className="flex bg-emerald-500/[0.07] text-emerald-600 dark:text-emerald-400 px-2.5">
                <span className="w-4 shrink-0 select-none text-emerald-500/60">+</span>
                <span className="shrink-0 text-emerald-500/70">{key}: </span>
                <DiffValue value={formatDiffValue(newVals[key])} />
              </div>
            </div>
          );
        })}
        {allKeys.length === 0 && (
          <div className="px-2.5 py-1 text-muted-foreground">Keine sichtbaren Unterschiede</div>
        )}
      </div>
    </div>
  );
}
