import { useMemo } from "react";
import { Columns } from "@/features/dashboard/charts/columns";
import "@/features/dashboard/charts/chart-theme.css";
import { type DatasetShape, DEFAULT_OPTIONS } from "@/lib/dashboards";
import type { LogBucket } from "./convex-logs-buffer";

const SHAPE: DatasetShape = {
  dimension: "time",
  dimension2: null,
  metrics: [
    { key: "requests", label: "Ausführungen" },
    { key: "errors", label: "Fehler" },
  ],
  hasDate: false,
};
const OPTIONS = {
  ...DEFAULT_OPTIONS,
  stacked: false,
  decimals: 0,
  colors: { Ausführungen: "var(--chart-1)", Fehler: "var(--destructive)" },
};

const clock = (value: number) =>
  new Date(value).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });

export function ConvexLogsChart({ buckets, size }: { buckets: LogBucket[]; size: number }) {
  const minutes = size / 60_000;
  const rows = useMemo(
    () => buckets.map((bucket) => ({ ...bucket, time: clock(bucket.at) })),
    [buckets],
  );
  return (
    <div className="rounded-xl p-3 bg-muted/30">
      <p className="mb-2 text-xs text-muted-foreground">
        Ausführungen und Fehler {minutes === 1 ? "pro Minute" : `pro ${minutes} Minuten`} im Puffer
      </p>
      {buckets.length === 0 ? (
        <p className="py-8 text-center text-xs text-muted-foreground">Noch keine Ausführungen.</p>
      ) : (
        <div className="h-36 w-full">
          <Columns rows={rows} shape={SHAPE} options={OPTIONS} />
        </div>
      )}
    </div>
  );
}
