import { AreaStacked } from "@/features/dashboard/charts/area-stacked";
import "@/features/dashboard/charts/chart-theme.css";
import { type DatasetShape, DEFAULT_OPTIONS } from "@/lib/dashboards";
import type { MonitorViewState } from "./use-monitor-view";

const SHAPE: DatasetShape = {
  dimension: "label",
  dimension2: null,
  metrics: [{ key: "duration", label: "Laufzeit" }],
  hasDate: false,
};
const OPTIONS = { ...DEFAULT_OPTIONS, unit: "ms", colors: { Laufzeit: "var(--primary)" } };

export function MonitorLatencyChart({
  data,
  className = "h-64 w-full",
}: {
  data: MonitorViewState["latencyData"];
  className?: string;
}) {
  return (
    <div className={className}>
      <AreaStacked rows={data} shape={SHAPE} options={OPTIONS} />
    </div>
  );
}
