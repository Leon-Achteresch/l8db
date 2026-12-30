import { type ProcessStats, processStats } from "@/lib/db/process-stats";
import { performanceState, processSamples, recentProcessStats } from "@/lib/process-metrics";
import {
  countSample,
  currentRoute,
  databaseOperationSamples,
  frustrationSample,
  interactionSample,
  type MetricSample,
  recordedStartup,
  searchSample,
  stallSample,
  startupNativeSample,
  startupSample,
  startupShellSample,
  userQuerySamples,
  viewActivitySample,
  viewLoadSample,
  viewSamples,
} from "@/lib/telemetry";

export interface TelemetrySample {
  name: string;
  value: number;
  unit: "millisecond" | "megabyte" | "percent" | "none";
  attributes: Record<string, string>;
  live: boolean;
}

const MEGABYTE = 1024 ** 2;
const REPRESENTATIVE_STATS: ProcessStats = {
  memoryBytes: 480 * MEGABYTE,
  hostMemoryBytes: 140 * MEGABYTE,
  footprintBytes: 260 * MEGABYTE,
  hostFootprintBytes: 70 * MEGABYTE,
  cpuPercent: 2.4,
  hostCpuPercent: 0.6,
  processes: 4,
  windows: 1,
  totalMemoryBytes: 16 * 1024 * MEGABYTE,
  cores: 8,
};

function toSample({ name, value, unit, attributes }: MetricSample, live: boolean): TelemetrySample {
  return { name, value, unit, attributes, live };
}

export async function telemetryExample(): Promise<TelemetrySample[]> {
  const stats = recentProcessStats() ?? (await processStats().catch(() => null));
  const footprint = stats?.footprintBytes !== null;
  const measured = new Map(
    (stats ? processSamples(stats) : []).map((sample) => [sample.name, sample] as const),
  );
  const representative = processSamples({
    ...REPRESENTATIVE_STATS,
    footprintBytes: footprint ? REPRESENTATIVE_STATS.footprintBytes : null,
    hostFootprintBytes: footprint ? REPRESENTATIVE_STATS.hostFootprintBytes : null,
    windows: stats?.windows ?? 1,
  });
  const route = currentRoute();
  const kind = performanceState(1).kind ?? "postgres";
  const shell = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0;
  const startup = recordedStartup();
  const liveShell = startupShellSample(shell);
  return [
    ...representative.map((sample) => {
      const real = measured.get(sample.name);
      return real ? toSample(real, true) : toSample(sample, sample.name === "ui.dom.nodes");
    }),
    toSample(startup ?? startupSample(1400, true), startup !== null),
    toSample(startupNativeSample(420) as MetricSample, false),
    toSample(liveShell ?? (startupShellSample(450) as MetricSample), liveShell !== null),
    toSample(viewLoadSample(180, route), false),
    toSample(interactionSample(72, "pointer", route), false),
    toSample(stallSample(160, route), false),
    toSample(frustrationSample("dead-click", route, "button icon=download"), false),
    toSample(searchSample("palette", "empty"), false),
    toSample(countSample("session.start", {}), true),
    ...viewSamples(route, route === "query" ? "home" : "query").map((sample) =>
      toSample(sample, sample.name === "view.open"),
    ),
    toSample(viewActivitySample(route, 45_000), false),
    ...userQuerySamples(kind, "ok", 240).map((sample) => toSample(sample, false)),
    ...databaseOperationSamples("execute_query", kind, "ok", 85).map((sample) =>
      toSample(sample, false),
    ),
  ];
}
