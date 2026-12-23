import type { TableDiffKind } from "@/lib/db";
import { cn } from "@/lib/utils";

interface Props {
  kind: TableDiffKind;
  value: string | null;
  before?: string | null;
  changed: boolean;
}

const NULL = <span className="italic opacity-60">NULL</span>;

export function SnapshotDiffCell({ kind, value, before, changed }: Props) {
  return (
    <div
      className={cn(
        "flex h-full min-w-0 flex-col justify-center px-2.5 font-mono text-xs",
        kind === "changed" && !changed && "text-muted-foreground",
        changed && "bg-amber-500/12",
      )}
    >
      {changed ? (
        <del
          className="truncate text-rose-600 decoration-rose-500/50 dark:text-rose-400"
          title={before ?? "NULL"}
        >
          {before ?? NULL}
        </del>
      ) : null}
      {changed ? (
        <ins
          className="truncate text-emerald-700 no-underline dark:text-emerald-400"
          title={value ?? "NULL"}
        >
          {value ?? NULL}
        </ins>
      ) : (
        <span className="truncate" title={value ?? "NULL"}>
          {value ?? NULL}
        </span>
      )}
    </div>
  );
}
