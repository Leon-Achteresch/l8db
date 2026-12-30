import type { ProcessStats } from "@/lib/db/process-stats";
import { lockedSetting } from "@/lib/organization-state";
import { USAGE_METRICS_CONSENT, useSettingsStore } from "@/lib/settings";
import type { TelemetrySample } from "@/lib/telemetry-example";
import {
  normalizeUsageKind,
  normalizeUsageView,
  type UsageEvent,
  type UsageOutcome,
  usageStatisticsStore,
} from "@/lib/usage-statistics";

type SentryModule = typeof import("@/lib/sentry");
type MetricAttributes = Record<string, string>;
type Emit = (client: SentryModule) => void;
export type MetricSample = Omit<TelemetrySample, "live"> & { count?: boolean };

export interface PerformanceState {
  uptimeMs: number;
  windows: number;
  tabs: number;
  idle: boolean;
  visible: boolean;
  kind: unknown;
  route: string;
}

const PENDING_LIMIT = 50;
const PERFORMANCE_WINDOW_MS = 5 * 60_000;
const VIEW_LOAD_LIMIT = 30;
const MINUTE = 60_000;
const UPTIME_CLASSES = [
  [10 * MINUTE, "<10m"],
  [60 * MINUTE, "10m-1h"],
  [240 * MINUTE, "1h-4h"],
  [1440 * MINUTE, "4h-24h"],
] as const;
const WINDOW_CLASSES = [
  [1, "1"],
  [2, "2"],
  [3, "3"],
] as const;
const TAB_CLASSES = [
  [0, "0"],
  [3, "1-3"],
  [10, "4-10"],
  [30, "11-30"],
] as const;

let client: SentryModule | null = null;
let crashClient: SentryModule | null = null;
const pending: Emit[] = [];
let route = "home";
let startup: MetricSample | null = null;
const VIEW_LOAD_MAX_MS = 60_000;
let viewLoadStarted: number | null = null;

export function setTelemetryClient(
  next: SentryModule | null,
  discardPending = true,
  crashes: SentryModule | null = null,
): void {
  client = next;
  crashClient = crashes;
  if (!next) {
    if (discardPending) pending.length = 0;
    return;
  }
  for (const send of pending.splice(0)) if (metricsEnabled()) safely(() => send(next));
}

export function metricsEnabled(): boolean {
  return !import.meta.env.DEV && useSettingsStore.getState().usageMetrics;
}

export function performanceMetricsAllowed(): boolean {
  return (
    metricsEnabled() &&
    (useSettingsStore.getState().usageMetricsConsent >= USAGE_METRICS_CONSENT ||
      lockedSetting("usageMetrics"))
  );
}

function emit(fn: Emit): void {
  if (!metricsEnabled()) return;
  if (client) safely(() => fn(client as SentryModule));
  else if (pending.length < PENDING_LIMIT) pending.push(fn);
}

function safely(fn: () => void): void {
  try {
    fn();
  } catch {}
}

function local(event: UsageEvent): void {
  if (useSettingsStore.getState().localUsageStats) safely(() => usageStatisticsStore.record(event));
}

export function usageTrackingEnabled(): boolean {
  return useSettingsStore.getState().localUsageStats || metricsEnabled();
}

function send(samples: readonly MetricSample[]): void {
  if (samples.length === 0) return;
  emit((sentry) => {
    for (const { name, value, unit, attributes, count } of samples)
      safely(() =>
        count
          ? sentry.metrics.count(name, value, { attributes })
          : sentry.metrics.distribution(name, value, { unit, attributes }),
      );
  });
}

export function recordPerformance(samples: readonly MetricSample[]): void {
  if (performanceMetricsAllowed()) send(samples);
}

export function performanceBudget(
  limit: number,
  now: () => number = () => performance.now(),
): () => boolean {
  let started = Number.NEGATIVE_INFINITY;
  let used = 0;
  return () => {
    const time = now();
    if (time - started >= PERFORMANCE_WINDOW_MS) {
      started = time;
      used = 0;
    }
    if (used >= limit) return false;
    used += 1;
    return true;
  };
}

function validDuration(ms: number): boolean {
  return Number.isFinite(ms) && ms >= 0;
}

export function countSample(name: string, attributes: MetricAttributes): MetricSample {
  return { name, value: 1, unit: "none", attributes, count: true };
}

export function durationSample(
  name: string,
  ms: number,
  attributes: MetricAttributes,
): MetricSample {
  return { name, value: Math.round(ms), unit: "millisecond", attributes };
}

function metric(
  name: string,
  value: number | null,
  unit: MetricSample["unit"],
  attributes: MetricAttributes,
): MetricSample | null {
  return value === null ? null : { name, value, unit, attributes };
}

export function recordDuration(name: string, ms: number, attributes: MetricAttributes): void {
  if (validDuration(ms)) send([durationSample(name, ms, attributes)]);
}

export function recordCount(name: string, attributes: MetricAttributes): void {
  send([countSample(name, attributes)]);
}

export function startupSample(ms: number, ready: boolean): MetricSample {
  return durationSample("app.startup", ms, { ready: String(ready) });
}

export function recordStartup(ms: number, ready: boolean): void {
  if (!validDuration(ms)) return;
  local({ type: "startup", ms });
  startup = startupSample(ms, ready);
  send([startup]);
}

export function recordedStartup(): MetricSample | null {
  return startup;
}

export function startupShellSample(ms: number): MetricSample | null {
  return ms > 0 && Number.isFinite(ms)
    ? durationSample("app.startup.shell", ms, { os: osName() })
    : null;
}

export function startupNativeSample(ms: number): MetricSample | null {
  return ms > 0 && Number.isFinite(ms)
    ? durationSample("app.startup.native", ms, { os: osName() })
    : null;
}

function memoryClass(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  for (const limit of [4, 8, 16, 32, 64]) if (gb <= limit * 1.05) return `${limit}`;
  return "64+";
}

function coreClass(cores: number): string {
  for (const limit of [2, 4, 8, 12, 16]) if (cores <= limit) return `${limit}`;
  return "16+";
}

export function osName(): string {
  const platform = typeof navigator === "undefined" ? "" : navigator.platform;
  if (/Mac/i.test(platform)) return "macos";
  if (/Win/i.test(platform)) return "windows";
  if (/Linux/i.test(platform)) return "linux";
  return "other";
}

function classify(
  value: number,
  classes: readonly (readonly [number, string])[],
  rest: string,
): string {
  for (const [limit, label] of classes) if (value <= limit) return label;
  return rest;
}

export function contextAttributes(state: PerformanceState): MetricAttributes {
  return {
    uptime: classify(state.uptimeMs, UPTIME_CLASSES, "24h+"),
    windows: classify(state.windows, WINDOW_CLASSES, "4+"),
    tabs: classify(state.tabs, TAB_CLASSES, "31+"),
    idle: String(state.idle),
    visible: String(state.visible),
    kind: state.kind == null ? "none" : normalizeUsageKind(state.kind),
    route: normalizeUsageView(state.route),
  };
}

function megabytes(bytes: number | null | undefined): number | null {
  return bytes != null && Number.isFinite(bytes) && bytes > 0
    ? Math.round(bytes / 1024 ** 2)
    : null;
}

function percent(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value >= 0 ? Math.round(value * 10) / 10 : null;
}

function rest(total: number | null | undefined, host: number | null | undefined): number | null {
  return total == null || host == null ? null : Math.max(0, total - host);
}

export function processMetricSamples(
  stats: ProcessStats,
  state: PerformanceState,
  domNodes: number,
): MetricSample[] {
  const memory = megabytes(stats.memoryBytes);
  if (memory === null) return [];
  const attributes = {
    os: osName(),
    ram: memoryClass(stats.totalMemoryBytes),
    cores: coreClass(stats.cores),
    ...contextAttributes(state),
  };
  return [
    metric("process.memory", memory, "megabyte", attributes),
    metric("process.memory.host", megabytes(stats.hostMemoryBytes), "megabyte", attributes),
    metric(
      "process.memory.web",
      megabytes(rest(stats.memoryBytes, stats.hostMemoryBytes)),
      "megabyte",
      attributes,
    ),
    metric("process.footprint", megabytes(stats.footprintBytes), "megabyte", attributes),
    metric("process.footprint.host", megabytes(stats.hostFootprintBytes), "megabyte", attributes),
    metric(
      "process.footprint.web",
      megabytes(rest(stats.footprintBytes, stats.hostFootprintBytes)),
      "megabyte",
      attributes,
    ),
    metric("process.cpu", percent(stats.cpuPercent), "percent", attributes),
    metric("process.cpu.host", percent(stats.hostCpuPercent), "percent", attributes),
    metric(
      "process.cpu.web",
      percent(rest(stats.cpuPercent, stats.hostCpuPercent)),
      "percent",
      attributes,
    ),
    metric(
      "ui.dom.nodes",
      Number.isFinite(domNodes) && domNodes > 0 ? Math.round(domNodes) : null,
      "none",
      attributes,
    ),
  ].filter((sample) => sample !== null);
}

export function stallSample(ms: number, view: string): MetricSample {
  return durationSample("ui.stall.duration", ms, { route: normalizeUsageView(view) });
}

export const INTERACTION_TYPES: Readonly<Record<string, "pointer" | "keyboard">> = {
  pointerdown: "pointer",
  pointerup: "pointer",
  click: "pointer",
  keydown: "keyboard",
  keyup: "keyboard",
};

export function interactionSample(
  ms: number,
  type: "pointer" | "keyboard",
  view: string,
): MetricSample {
  return durationSample("ui.interaction.duration", ms, {
    route: normalizeUsageView(view),
    type,
  });
}

export type FrustrationKind = "dead-click" | "rage-click" | "wandering";
export type SearchSource = "palette" | "settings";
export type SearchResult = "opened" | "ai" | "abandoned" | "empty";

export function frustrationSample(
  signal: FrustrationKind,
  view: string,
  element: string,
): MetricSample {
  return countSample("ui.frustration", { signal, route: normalizeUsageView(view), element });
}

export function searchSample(source: SearchSource, result: SearchResult): MetricSample {
  return countSample("ui.search", { source, result, route });
}

export function viewLoadSample(ms: number, view: string): MetricSample {
  return durationSample("view.load.duration", ms, { route: normalizeUsageView(view) });
}

const viewLoads = performanceBudget(VIEW_LOAD_LIMIT);

export function startViewLoad(): void {
  viewLoadStarted = performance.now();
}

export function finishViewLoad(): void {
  if (viewLoadStarted === null) return;
  const ms = performance.now() - viewLoadStarted;
  viewLoadStarted = null;
  if (ms > VIEW_LOAD_MAX_MS) return;
  if (performanceMetricsAllowed() && viewLoads()) send([viewLoadSample(ms, route)]);
}

export function currentRoute(): string {
  return route;
}

export function viewSamples(view: string, previous?: string | null): MetricSample[] {
  const to = normalizeUsageView(view);
  const from = previous ? normalizeUsageView(previous) : null;
  return from && from !== to
    ? [countSample("view.open", { route: to }), countSample("view.transition", { from, to })]
    : [countSample("view.open", { route: to })];
}

export function recordView(view: string, previous?: string | null): void {
  const samples = viewSamples(view, previous);
  const to = samples[0].attributes.route;
  local({ type: "view", view: to });
  if (samples[1]) local({ type: "transition", from: samples[1].attributes.from, to });
  send(samples);
}

export function viewActivitySample(view: string, ms: number): MetricSample {
  return durationSample("view.active.duration", ms, { route: normalizeUsageView(view) });
}

export function recordViewActivity(view: string, ms: number): void {
  if (!Number.isFinite(ms) || ms <= 0) return;
  const sample = viewActivitySample(view, ms);
  local({ type: "active", view: sample.attributes.route, ms });
  send([sample]);
}

export const USAGE_COMMANDS: Readonly<Record<string, string>> = {
  execute_query: "query",
  execute_query_with_params: "query",
  execute_in_transaction: "query",
  execute_in_transaction_with_params: "query",
  execute_script: "query",
  fetch_table_rows: "browse",
  test_connection: "connect",
  test_connection_string: "connect",
  export_table_csv: "export",
  csv_import: "import",
  copy_table_to_connection: "transfer",
  run_transfer: "transfer",
  commit_transaction: "commit",
  rollback_transaction: "rollback",
  open_ssh_tunnel: "tunnel",
  open_proxy_tunnel: "tunnel",
  install_driver: "driver",
  repair_driver: "driver",
};

export function usageOutcome(error: unknown): UsageOutcome {
  if (error == null) return "ok";
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
  if (/timeout|timed out|lock timeout|Zeitüberschreitung/i.test(message)) return "error";
  return /vom Server abgebrochen|bevor sie gestartet|vom Benutzer abgebrochen|zwischen den Statements abgebrochen|cancel(?:led|ed|ing)|SQLSTATE\s*57014|AbortError/i.test(
    message,
  )
    ? "cancelled"
    : "error";
}

export function databaseOperationSamples(
  command: string,
  kind: unknown,
  status: UsageOutcome,
  ms: number,
): MetricSample[] {
  if (
    !Object.hasOwn(USAGE_COMMANDS, command) ||
    !["ok", "error", "cancelled"].includes(status) ||
    !validDuration(ms)
  )
    return [];
  const attributes = {
    command,
    operation: USAGE_COMMANDS[command],
    kind: normalizeUsageKind(kind),
    status,
  };
  return [
    countSample("db.command.count", attributes),
    durationSample("db.command.duration", ms, attributes),
  ];
}

export function recordDatabaseOperation(
  command: string,
  kind: unknown,
  status: UsageOutcome,
  ms: number,
): void {
  const samples = databaseOperationSamples(command, kind, status, ms);
  if (samples.length === 0) return;
  const { operation, kind: family } = samples[0].attributes;
  local({ type: "operation", operation, kind: family, status, ms });
  send(samples);
}

export function userQuerySamples(kind: unknown, status: UsageOutcome, ms: number): MetricSample[] {
  if (!validDuration(ms)) return [];
  const attributes = { kind: normalizeUsageKind(kind), status };
  return [
    countSample("user.query.count", attributes),
    durationSample("user.query.duration", ms, attributes),
  ];
}

export function recordUserQueryOutcome(kind: unknown, error: unknown, ms: number): void {
  const status = usageOutcome(error);
  const samples = userQuerySamples(kind, status, ms);
  if (samples.length === 0) return;
  local({
    type: "operation",
    operation: "user-query",
    kind: samples[0].attributes.kind,
    status,
    ms,
  });
  send(samples);
}

export function trackRoute(next: string, view = next): void {
  route = normalizeUsageView(view);
  crashClient?.addBreadcrumb({ category: "navigation", message: next });
  emit((sentry) => {
    const sentryClient = sentry.getClient();
    if (sentryClient)
      sentry.startBrowserTracingNavigationSpan(sentryClient, {
        name: next,
        attributes: { "sentry.source": "route" },
      });
  });
}

export function traceCommand<T>(
  command: string,
  attributes: MetricAttributes,
  run: () => Promise<T>,
): Promise<T> {
  crashClient?.addBreadcrumb({ category: "tauri.invoke", message: command, data: attributes });
  if (!client || !metricsEnabled()) return run();
  return client.startSpan({ op: "tauri.invoke", name: command, attributes }, run);
}
