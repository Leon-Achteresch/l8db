import { type ProcessStats, processStats } from "@/lib/db/process-stats";
import { lockedSetting } from "@/lib/organization-state";
import { USAGE_METRICS_CONSENT, useSettingsStore } from "@/lib/settings";
import { metricsEnabled, recordProcessStats } from "@/lib/telemetry";

export const PROCESS_METRICS_INTERVAL_MS = 5 * 60_000;

export function processMetricsAllowed(): boolean {
  return (
    metricsEnabled() &&
    (useSettingsStore.getState().usageMetricsConsent >= USAGE_METRICS_CONSENT ||
      lockedSetting("usageMetrics"))
  );
}

interface ProcessMetricsOptions {
  sample?: () => Promise<ProcessStats>;
  enabled?: () => boolean;
  record?: (stats: ProcessStats) => void;
  intervalMs?: number;
}

export function startProcessMetrics({
  sample = processStats,
  enabled = processMetricsAllowed,
  record = recordProcessStats,
  intervalMs = PROCESS_METRICS_INTERVAL_MS,
}: ProcessMetricsOptions = {}): () => void {
  let running = false;
  let stopped = false;
  const tick = () => {
    if (running || stopped || !enabled()) return;
    running = true;
    sample()
      .then((stats) => {
        if (!stopped && enabled()) record(stats);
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
