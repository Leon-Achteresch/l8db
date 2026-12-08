import { useMemo } from "react";
import { AreaStacked } from "@/features/dashboard/charts/area-stacked";
import "@/features/dashboard/charts/chart-theme.css";
import { type DatasetShape, DEFAULT_OPTIONS } from "@/lib/dashboards";
import { LIVE_CHART_METRICS, type LiveChartMetric, type LiveChartRow } from "./live-chart-metrics";

export function LiveActivityAreaChart({
  rows,
  metric,
}: {
  rows: LiveChartRow[];
  metric: LiveChartMetric;
}) {
  const { shape, options } = useMemo(() => {
    const series = LIVE_CHART_METRICS[metric].series;
    const shape: DatasetShape = {
      dimension: "time",
      dimension2: null,
      metrics: series.map(({ key, label }) => ({ key, label })),
      hasDate: false,
    };
    const colors = Object.fromEntries(series.map(({ label, color }) => [label, color]));
    return { shape, options: { ...DEFAULT_OPTIONS, stacked: false, colors } };
  }, [metric]);
  const data = useMemo(
    () => rows.map((row) => ({ ...row, time: new Date(row.at).toLocaleTimeString("de-DE") })),
    [rows],
  );
  const positions = useMemo(() => rows.map((row) => row.at), [rows]);
  return (
    <div className="h-56 w-full">
      <AreaStacked rows={data} shape={shape} options={options} positions={positions} />
    </div>
  );
}
