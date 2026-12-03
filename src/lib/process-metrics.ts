import { createElement } from "react";
import { toast } from "sonner";
import { type ProcessStats, processStats } from "@/lib/db/process-stats";
import { lockedSetting } from "@/lib/organization-state";
import { USAGE_METRICS_CONSENT, useSettingsStore } from "@/lib/settings";
import { metricsEnabled, recordProcessStats } from "@/lib/telemetry";
import { websiteUrl } from "@/lib/website";

export const PROCESS_METRICS_INTERVAL_MS = 5 * 60_000;

export function processMetricsAllowed(): boolean {
  return (
    metricsEnabled() &&
    (useSettingsStore.getState().usageMetricsConsent >= USAGE_METRICS_CONSENT ||
      lockedSetting("usageMetrics"))
  );
}

export const PROCESS_METRICS_DECLINED = 1;

export function processMetricsConsentNeeded(): boolean {
  const { usageMetrics, usageMetricsConsent } = useSettingsStore.getState();
  return (
    metricsEnabled() && usageMetrics && usageMetricsConsent === 0 && !lockedSetting("usageMetrics")
  );
}

export function askProcessMetricsConsent(): void {
  if (!processMetricsConsentNeeded()) return;
  toast("RAM- und CPU-Werte teilen?", {
    id: "process-metrics-consent",
    duration: Number.POSITIVE_INFINITY,
    description: createElement(
      "span",
      null,
      "Zusätzlich zu den Nutzungsdaten alle 5 Minuten RAM- und CPU-Verbrauch von l8db mit Betriebssystem und grober Geräteklasse an Sentry (EU). ",
      createElement(
        "a",
        {
          href: websiteUrl("/datenschutz"),
          target: "_blank",
          rel: "noreferrer",
          className: "underline underline-offset-2",
        },
        "Datenschutzerklärung",
      ),
    ),
    action: {
      label: "Teilen",
      onClick: () => useSettingsStore.getState().setUsageMetrics(true),
    },
    cancel: {
      label: "Nein",
      onClick: () => useSettingsStore.setState({ usageMetricsConsent: PROCESS_METRICS_DECLINED }),
    },
  });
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
