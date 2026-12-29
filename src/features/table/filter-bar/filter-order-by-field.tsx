import { lazy, Suspense } from "react";
import { filterIdentifier } from "@/lib/filter-bar-format";
import { cn } from "@/lib/utils";
import type { FilterOrderBy } from "./use-filter-order-by";

const SqlEditor = lazy(() =>
  import("@/features/table/sql-editor").then((module) => ({ default: module.SqlEditor })),
);

export function FilterOrderByField({
  order,
  invalid = false,
  onSubmit,
  onBackTab,
  className,
}: {
  order: FilterOrderBy;
  invalid?: boolean;
  onSubmit: () => void;
  onBackTab?: () => boolean;
  className?: string;
}) {
  return (
    <div
      data-order-by
      aria-invalid={invalid || undefined}
      className={cn(
        "flex h-7 min-w-40 items-center gap-1.5 rounded-md bg-muted/40 pl-2 transition-colors focus-within:bg-muted/70",
        className,
      )}
    >
      <span
        className={cn(
          "shrink-0 font-mono text-[11px] font-medium",
          invalid ? "text-destructive" : "text-muted-foreground",
        )}
      >
        ORDER BY
      </span>
      <Suspense fallback={<div className="h-7 min-w-0 flex-1" />}>
        <div className="min-w-0 flex-1">
          <SqlEditor
            singleLine
            ariaLabel="ORDER BY"
            value={order.text}
            onChange={order.setText}
            onSubmit={onSubmit}
            onTab={(shift) => shift && (onBackTab?.() ?? false)}
            columns={order.columns}
            placeholder={order.columns[0] ? `${filterIdentifier(order.columns[0])} DESC` : "DESC"}
            className="h-7 rounded-none border-0 bg-transparent py-0 shadow-none focus-within:after:ring-0 dark:bg-transparent"
          />
        </div>
      </Suspense>
    </div>
  );
}
