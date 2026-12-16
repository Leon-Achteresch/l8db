import { useConnectionsStore } from "@/lib/connections";
import { type ProcessStats, processStats } from "@/lib/db/process-stats";
import { useTableTabs } from "@/lib/table-tabs";
import {
  currentRoute,
  type MetricSample,
  type PerformanceState,
  performanceMetricsAllowed,
  processMetricSamples,
  recordPerformance,
} from "@/lib/telemetry";

export const PROCESS_METRICS_INTERVAL_MS = 5 * 60_000;

type PageState = Pick<Document, "visibilityState" | "getElementsByTagName"> & {
  documentElement: Pick<HTMLElement, "hasAttribute">;
};

export function performanceState(windows: number, page: PageState = document): PerformanceState {
  const { activeId, connections } = useConnectionsStore.getState();
  return {
    uptimeMs: performance.now(),
    windows,
    tabs: useTableTabs.getState().tabs.length,
    idle: page.documentElement.hasAttribute("data-user-idle"),
    visible: page.visibilityState === "visible",
    kind: connections.find((connection) => connection.id === activeId)?.kind ?? null,
    route: currentRoute(),
  };
}

export function processSamples(stats: ProcessStats, page: PageState = document): MetricSample[] {
  return processMetricSamples(
    stats,
    performanceState(stats.windows, page),
    page.getElementsByTagName("*").length,
  );
}

let last: { at: number; stats: ProcessStats } | null = null;

export function recentProcessStats(): ProcessStats | null {
  return last && Date.now() - last.at < 2 * PROCESS_METRICS_INTERVAL_MS ? last.stats : null;
}

interface ProcessMetricsOptions {
  sample?: () => Promise<ProcessStats>;
  enabled?: () => boolean;
  record?: (stats: ProcessStats) => void;
  intervalMs?: number;
}

export function startProcessMetrics({
  sample = processStats,
  enabled = performanceMetricsAllowed,
  record = (stats) => recordPerformance(processSamples(stats)),
  intervalMs = PROCESS_METRICS_INTERVAL_MS,
}: ProcessMetricsOptions = {}): () => void {
  let running = false;
  let stopped = false;
  const tick = () => {
    if (running || stopped || !enabled()) return;
    running = true;
    sample()
      .then((stats) => {
        if (stopped || !enabled()) return;
        last = { at: Date.now(), stats };
        record(stats);
      })
      .catch(() => undefined)
      .finally(() => {
        running = false;
      });
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
