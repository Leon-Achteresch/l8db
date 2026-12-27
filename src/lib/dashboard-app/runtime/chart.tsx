import { memo, useMemo } from "react";
import { CHART_RENDERERS, ChartLegend } from "@/features/dashboard/charts";
import { legendFor } from "@/features/dashboard/charts/chart-summary";
import type { ChartKind, WidgetOptions } from "@/lib/dashboards/model";
import { widgetOptions } from "@/lib/dashboards/model";
import { applyOptions, chartFits, colorSeries, type DatasetShape } from "@/lib/dashboards/shape";
import { cn } from "@/lib/utils";

export interface ChartProps {
  type: ChartKind;
  data: Record<string, unknown>[];
  x?: string;
  y?: string | string[];
  series?: string;
  labels?: Record<string, string>;
  options?: Partial<WidgetOptions>;
  height?: number | string;
  legend?: boolean;
  className?: string;
}

const TYPES = Object.keys(CHART_RENDERERS);

export const Chart = memo(function Chart({
  type,
  data,
  x,
  y = [],
  series,
  labels,
  options: patch,
  height = 240,
  legend = true,
  className,
}: ChartProps) {
  if (!Object.hasOwn(CHART_RENDERERS, type))
    throw new Error(`Chart-Typ „${type}“ gibt es nicht. Möglich: ${TYPES.join(", ")}`);
  if (!Array.isArray(data))
    throw new Error("Chart: data muss die Zeilen aus useData(...).rows sein.");
  const keys = Array.isArray(y) ? y : [y];
  const columns = data[0] ? Object.keys(data[0]) : [];
  const missing = [x, series, ...keys].filter(
    (key) => key && columns.length > 0 && !columns.includes(key),
  );
  if (missing.length)
    throw new Error(`Chart: Spalte ${missing.join(", ")} fehlt. Vorhanden: ${columns.join(", ")}`);
  const signature = JSON.stringify([keys, labels, patch]);
  const view = useMemo(() => {
    const [metrics, names, own]: [string[], ChartProps["labels"], ChartProps["options"]] =
      JSON.parse(signature);
    const options = widgetOptions({ options: own ?? undefined });
    const shape: DatasetShape = {
      dimension: x ?? null,
      dimension2: series ?? null,
      metrics: metrics.map((key) => ({ key, label: names?.[key] ?? key })),
      hasDate: false,
    };
    const applied = applyOptions(shape, data, options);
    const colored = colorSeries(type, applied.shape, applied.rows);
    return { ...colored, options, problem: chartFits(type, shape) };
  }, [type, data, x, series, signature]);
  if (view.problem) throw new Error(`Chart ${type}: ${view.problem}`);
  const Renderer = CHART_RENDERERS[type];
  const items =
    legend && view.options.showLegend ? legendFor(type, view.rows, view.shape, view.options) : [];
  return (
    <div className={cn("flex min-h-0 w-full flex-col gap-2", className)} style={{ height }}>
      <ChartLegend items={items} />
      <div className="min-h-0 flex-1">
        {view.rows.length > 0 && (
          <Renderer
            rows={view.rows}
            shape={view.shape}
            options={view.options}
            interactive={false}
          />
        )}
      </div>
    </div>
  );
});
