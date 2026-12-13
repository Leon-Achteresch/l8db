import { AnimatePresence, motion } from "motion/react";
import { useDeferredValue, useMemo, useRef } from "react";
import { PanelErrorBoundary } from "@/components/error-boundary/panel-error-boundary";
import { appear } from "@/lib/motion-presets";
import {
  buildChartData,
  profileColumns,
  type ResultChartConfig,
  sanitizeConfig,
  suggestChart,
} from "@/lib/result-chart";
import { ResultChartActions } from "./result-chart-actions";
import { ResultChartCanvas } from "./result-chart-canvas";
import { ResultChartSettings } from "./result-chart-settings";
import type { ResultChartBinding } from "./types";

export function ResultChartView({
  columns,
  rows,
  binding,
}: {
  columns: string[];
  rows: Record<string, unknown>[];
  binding: ResultChartBinding;
}) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const roles = useMemo(() => profileColumns(columns, rows), [columns, rows]);
  const stored = binding.state.config;
  const config = useMemo(
    () => (stored ? sanitizeConfig(stored, columns) : suggestChart(columns, rows)),
    [stored, columns, rows],
  );
  const deferred = useDeferredValue(config);
  const data = useMemo(() => buildChartData(rows, deferred), [rows, deferred]);
  const update = (patch: Partial<ResultChartConfig>) =>
    binding.onChange({ ...binding.state, config: { ...config, ...patch } });
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ResultChartSettings config={config} roles={roles} onChange={update} />
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1 text-[11px] text-muted-foreground">
        <AnimatePresence initial={false}>
          {!stored && (
            <motion.span key="presence" {...appear("fade")}>
              Automatisch vorgeschlagen
            </motion.span>
          )}
        </AnimatePresence>
        <AnimatePresence initial={false}>
          {data.truncated && (
            <motion.span
              key="presence"
              {...appear("fade")}
              className="text-amber-600 dark:text-amber-400"
            >
              Zeigt die ersten {data.rows.length.toLocaleString("de-DE")} von{" "}
              {data.total.toLocaleString("de-DE")} Punkten. Aggregation oder Top N verwenden.
            </motion.span>
          )}
        </AnimatePresence>
        <div className="ml-auto">
          <ResultChartActions binding={binding} config={config} canvasRef={canvasRef} />
        </div>
      </div>
      <div className="min-h-0 flex-1">
        <PanelErrorBoundary
          label="Das Diagramm"
          source="result-chart"
          resetKeys={[deferred.chart, data]}
        >
          <ResultChartCanvas ref={canvasRef} chart={deferred.chart} data={data} />
        </PanelErrorBoundary>
      </div>
    </div>
  );
}
