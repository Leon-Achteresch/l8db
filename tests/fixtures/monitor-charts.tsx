import { useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ConvexLogsChart } from "@/features/baas/convex-studio/logs/convex-logs-chart";
import { LiveActivityAreaChart } from "@/features/monitor/live-monitor/live-activity-area-chart";
import type { LiveChartRow } from "@/features/monitor/live-monitor/live-chart-metrics";
import { MonitorLatencyChart } from "@/features/monitor/monitor-view/monitor-latency-chart";
import "@/index.css";

declare global {
  interface Window {
    measureLiveUpdates: (updates: number) => number[];
  }
}

const params = new URLSearchParams(location.search);
const liveCount = Number(params.get("rows") ?? 240);
const start = Date.UTC(2026, 11, 5, 9, 0, 0);
const wave = (index: number, period: number, size: number) =>
  Math.round(size * (1.2 + Math.sin(index / period)));
const liveRow = (index: number): LiveChartRow => ({
  at: start + index * 5_000,
  a: wave(index, 9, 900),
  b: wave(index, 5, 300),
  c: wave(index, 13, 80),
});

const latency = Array.from({ length: 30 }, (_, index) => ({
  label: new Date(start + index * 61_000).toLocaleTimeString("de-DE", { timeZone: "UTC" }),
  duration: 40 + wave(index, 3, 30) + (index % 7 === 0 ? 90 : 0),
}));
const buckets = Array.from({ length: 24 }, (_, index) => ({
  at: start + index * 60_000,
  requests: wave(index, 2, 20),
  errors: index % 5 === 0 ? 4 : index % 3,
}));

function Live() {
  const [offset, setOffset] = useState(0);
  window.measureLiveUpdates = (updates) => {
    const times: number[] = [];
    for (let step = 1; step <= updates; step++) {
      const begin = performance.now();
      flushSync(() => setOffset((value) => value + 1));
      times.push(performance.now() - begin);
    }
    return times;
  };
  const rows = Array.from({ length: liveCount }, (_, index) => liveRow(index + offset));
  return <LiveActivityAreaChart rows={rows} metric="queries" />;
}

createRoot(document.getElementById("root") as HTMLElement).render(
  <main className="grid max-w-3xl gap-6 bg-background p-6 text-foreground">
    <section aria-label="Laufzeit" className="rounded-xl bg-muted/30 p-3">
      <MonitorLatencyChart data={latency} />
    </section>
    <section aria-label="Live" className="rounded-xl bg-muted/30 p-3">
      <Live />
    </section>
    <section aria-label="Convex">
      <ConvexLogsChart buckets={buckets} size={60_000} />
    </section>
  </main>,
);
