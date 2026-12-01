import type { UseQueryResult } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/skeleton";
import { queryErrorMessage } from "@/lib/connection-url";
import { type DatasetShape, DEFAULT_OPTIONS } from "@/lib/dashboards";
import { applyMasks } from "@/lib/masking";
import { useActiveMasks } from "@/lib/masking-display";
import { DataTable } from "./charts/data-table";
import type { ActionPreview as Preview } from "./use-action-run";

const RAW_SHAPE: DatasetShape = { dimension: null, dimension2: null, metrics: [], hasDate: false };
const RAW_OPTIONS = { ...DEFAULT_OPTIONS, totals: false };
const NO_COLUMNS: string[] = [];

export function ActionPreview({ query }: { query: UseQueryResult<Preview> }) {
  const ready = query.data?.status === "ready" ? query.data : null;
  const columns = ready?.sample.columns ?? NO_COLUMNS;
  const { active: masks } = useActiveMasks(columns);
  if (query.isError)
    return (
      <p role="alert" className="text-xs text-destructive">
        Vorschau fehlgeschlagen: {queryErrorMessage(query.error)}
      </p>
    );
  if (query.isPending)
    return query.fetchStatus === "idle" ? null : <Skeleton className="h-16 w-full" />;
  if (query.data.status === "skipped")
    return <p className="text-xs text-muted-foreground">{query.data.reason}</p>;
  const count = query.data.count;
  const rows = applyMasks(columns, query.data.sample.rows, masks);
  return (
    <div className="grid gap-2" data-testid="action-preview">
      <p className="text-sm font-medium tabular-nums">
        {count === null
          ? "Betroffene Zeilen unbekannt"
          : `${count} ${count === 1 ? "Zeile" : "Zeilen"} betroffen`}
      </p>
      {rows.length > 0 && (
        <div className="max-h-48 overflow-hidden rounded-md bg-muted/40">
          <DataTable rows={rows} shape={RAW_SHAPE} options={RAW_OPTIONS} />
        </div>
      )}
    </div>
  );
}
