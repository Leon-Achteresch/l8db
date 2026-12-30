import { describeElement } from "@/lib/problem-reports/context";
import { onProblemSignal } from "@/lib/problem-reports/dom";
import { useSettingsStore } from "@/lib/settings";
import {
  currentRoute,
  frustrationSample,
  INTERACTION_TYPES,
  interactionSample,
  type MetricSample,
  performanceBudget,
  performanceMetricsAllowed,
  recordPerformance,
  stallSample,
} from "@/lib/telemetry";

export const STALL_TICK_MS = 50;
export const STALL_MIN_MS = 100;
export const STALL_MAX_MS = 30_000;
export const STALL_LIMIT = 20;
export const INTERACTION_LIMIT = 30;
export const INTERACTION_THRESHOLD_MS = 16;
export const FRUSTRATION_LIMIT = 10;
const INTERACTION_SEEN_LIMIT = 200;

type PageState = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener"> & {
  documentElement: HTMLElement;
};

interface MonitorOptions {
  page?: PageState;
  record?: (samples: MetricSample[]) => void;
  enabled?: () => boolean;
  now?: () => number;
  tickMs?: number;
  focused?: () => boolean;
}

export function startStallMonitor({
  page = document,
  record = recordPerformance,
  enabled = performanceMetricsAllowed,
  now = () => performance.now(),
  tickMs = STALL_TICK_MS,
  focused = () => globalThis.document?.hasFocus?.() ?? true,
}: MonitorOptions = {}): () => void {
  const root = page.documentElement;
  const allow = performanceBudget(STALL_LIMIT, now);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = 0;
  const active = () =>
    page.visibilityState === "visible" &&
    focused() &&
    !root.hasAttribute("data-user-idle") &&
    enabled();
  const schedule = () => {
    due = now() + tickMs;
    timer = setTimeout(tick, tickMs);
  };
  const tick = () => {
    timer = undefined;
    const late = now() - due;
    if (!active()) return;
    if (late >= STALL_MIN_MS && late <= STALL_MAX_MS && allow())
      record([stallSample(late, currentRoute())]);
    schedule();
  };
  const update = () => {
    if (!active()) {
      clearTimeout(timer);
      timer = undefined;
    } else if (timer === undefined) schedule();
  };
  const observer = new MutationObserver(update);
  observer.observe(root, { attributes: true, attributeFilter: ["data-user-idle"] });
  page.addEventListener("visibilitychange", update);
  globalThis.addEventListener?.("focus", update);
  globalThis.addEventListener?.("blur", update);
  const unsubscribe = useSettingsStore.subscribe(update);
  update();
  return () => {
    clearTimeout(timer);
    timer = undefined;
    observer.disconnect();
    page.removeEventListener("visibilitychange", update);
    globalThis.removeEventListener?.("focus", update);
    globalThis.removeEventListener?.("blur", update);
    unsubscribe();
  };
}

interface InteractionOptions {
  record?: (samples: MetricSample[]) => void;
  enabled?: () => boolean;
  now?: () => number;
  Observer?: typeof PerformanceObserver;
}

export function startInteractionMonitor({
  record = recordPerformance,
  enabled = performanceMetricsAllowed,
  now = () => performance.now(),
  Observer = globalThis.PerformanceObserver,
}: InteractionOptions = {}): () => void {
  if (!Observer?.supportedEntryTypes?.includes("event")) return () => undefined;
  const allow = performanceBudget(INTERACTION_LIMIT, now);
  const reported = new Set<number>();
  const observer = new Observer((list) => {
    if (!enabled()) return;
    const worst = new Map<number, { name: string; duration: number }>();
    for (const entry of list.getEntries() as PerformanceEventTiming[]) {
      const id = entry.interactionId;
      if (!id || reported.has(id) || !Object.hasOwn(INTERACTION_TYPES, entry.name)) continue;
      const seen = worst.get(id);
      if (!seen) worst.set(id, { name: entry.name, duration: entry.duration });
      else if (entry.duration > seen.duration) seen.duration = entry.duration;
    }
    if (reported.size > INTERACTION_SEEN_LIMIT) reported.clear();
    const samples: MetricSample[] = [];
    for (const [id, entry] of worst) {
      reported.add(id);
      if (allow())
        samples.push(
          interactionSample(entry.duration, INTERACTION_TYPES[entry.name], currentRoute()),
        );
    }
    if (samples.length > 0) record(samples);
  });
  observer.observe({
    type: "event",
    durationThreshold: INTERACTION_THRESHOLD_MS,
  } as PerformanceObserverInit);
  return () => observer.disconnect();
}

interface FrustrationOptions {
  record?: (samples: MetricSample[]) => void;
  enabled?: () => boolean;
  now?: () => number;
  subscribe?: typeof onProblemSignal;
}

export function startFrustrationMonitor({
  record = recordPerformance,
  enabled = performanceMetricsAllowed,
  now = () => performance.now(),
  subscribe = onProblemSignal,
}: FrustrationOptions = {}): () => void {
  const allow = performanceBudget(FRUSTRATION_LIMIT, now);
  let stop: (() => void) | null = null;
  const update = () => {
    if (enabled() === (stop !== null)) return;
    if (stop) {
      stop();
      stop = null;
      return;
    }
    stop = subscribe(({ kind, target, reacted }) => {
      if (kind !== "error" && !reacted && target && allow())
        record([frustrationSample(kind, currentRoute(), describeElement(target, false))]);
    });
  };
  const unsubscribe = useSettingsStore.subscribe(update);
  update();
  return () => {
    unsubscribe();
    stop?.();
    stop = null;
  };
}

export function startResponsivenessMetrics(): () => void {
  const stops = [startStallMonitor(), startInteractionMonitor(), startFrustrationMonitor()];
  return () => {
    for (const stop of stops) stop();
  };
}
