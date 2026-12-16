import { afterAll, expect, test } from "bun:test";
import { reportScenario } from "../scripts/performance-report";

const { watchFeatureVideoEnvironment } = await import("../src/features/updates/feature-video-host");

type Listener = () => void;
let clock = 1_000_000;
const timers = new Map<number, { at: number; run: Listener }>();
let nextTimer = 0;
let timerRuns = 0;
let domChecks = 0;
let visibleDialogs = 0;
const listeners = new Map<string, Set<Listener>>();
const observers = new Set<{ callback: Listener; connected: boolean }>();

const target = {
  addEventListener: (name: string, listener: Listener) => {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name)?.add(listener);
  },
  removeEventListener: (name: string, listener: Listener) => listeners.get(name)?.delete(listener),
};
const fire = (name: string) => {
  for (const listener of listeners.get(name) ?? []) listener();
};
const listenerCount = () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0);

const saved = {
  document: Object.getOwnPropertyDescriptor(globalThis, "document"),
  window: Object.getOwnPropertyDescriptor(globalThis, "window"),
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  MutationObserver: (globalThis as { MutationObserver?: unknown }).MutationObserver,
  now: Date.now,
};
Object.defineProperty(globalThis, "document", {
  configurable: true,
  value: {
    ...target,
    hidden: false,
    hasFocus: () => true,
    activeElement: null,
    body: {},
    querySelectorAll: () => {
      domChecks++;
      return Array.from({ length: visibleDialogs }, () => ({ getClientRects: () => [{}] }));
    },
  },
});
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: { ...(saved.window?.value ?? {}), ...target },
});
globalThis.setTimeout = ((run: Listener, wait = 0) => {
  timers.set(++nextTimer, { at: clock + wait, run });
  return nextTimer;
}) as unknown as typeof setTimeout;
globalThis.clearTimeout = ((id: number) => void timers.delete(id)) as typeof clearTimeout;
(globalThis as { MutationObserver?: unknown }).MutationObserver = class {
  entry: { callback: Listener; connected: boolean };
  constructor(callback: Listener) {
    this.entry = { callback, connected: false };
  }
  observe() {
    this.entry.connected = true;
    observers.add(this.entry);
  }
  disconnect() {
    this.entry.connected = false;
    observers.delete(this.entry);
  }
};
Date.now = () => clock;

afterAll(() => {
  if (saved.document) Object.defineProperty(globalThis, "document", saved.document);
  else delete (globalThis as { document?: unknown }).document;
  if (saved.window) Object.defineProperty(globalThis, "window", saved.window);
  globalThis.setTimeout = saved.setTimeout;
  globalThis.clearTimeout = saved.clearTimeout;
  (globalThis as { MutationObserver?: unknown }).MutationObserver = saved.MutationObserver;
  Date.now = saved.now;
});

const advance = (ms: number) => {
  const end = clock + ms;
  for (;;) {
    const due = [...timers.entries()]
      .filter(([, timer]) => timer.at <= end)
      .sort(([, a], [, b]) => a.at - b.at)[0];
    if (!due) break;
    timers.delete(due[0]);
    clock = due[1].at;
    timerRuns++;
    due[1].run();
  }
  clock = end;
};

test("feature video watch checks the DOM once per idle cycle and never polls when idle", () => {
  const updates: { idle: boolean; ready: boolean; blocked: boolean }[] = [];
  const watch = watchFeatureVideoEnvironment((next) => updates.push(next));
  expect(domChecks).toBe(1);

  advance(10_000);
  expect(updates.at(-1)).toMatchObject({ idle: true, ready: true, blocked: false });
  const startupChecks = domChecks;

  timerRuns = 0;
  domChecks = 0;
  advance(60_000);
  const idleTimerRuns = timerRuns;
  const idleChecks = domChecks;
  expect(idleTimerRuns).toBe(0);
  expect(idleChecks).toBe(0);
  expect(timers.size).toBe(0);

  domChecks = 0;
  const cycles = 20;
  for (let cycle = 0; cycle < cycles; cycle++) {
    for (let event = 0; event < 50; event++) {
      fire(event % 2 ? "keydown" : "wheel");
      advance(40);
    }
    expect(updates.at(-1)?.idle).toBe(false);
    advance(5_000);
    expect(updates.at(-1)?.idle).toBe(true);
  }
  const cycleChecks = domChecks;
  expect(cycleChecks).toBeLessThanOrEqual(cycles);

  watch.setShowing(true);
  expect(observers.size).toBe(1);
  domChecks = 0;
  visibleDialogs = 1;
  for (const observer of observers) for (let index = 0; index < 100; index++) observer.callback();
  advance(500);
  expect(domChecks).toBe(1);
  expect(updates.at(-1)?.blocked).toBe(true);
  visibleDialogs = 0;
  for (const observer of observers) observer.callback();
  advance(500);
  expect(updates.at(-1)?.blocked).toBe(false);

  watch.stop();
  expect(timers.size).toBe(0);
  expect(observers.size).toBe(0);
  expect(listenerCount()).toBe(0);

  reportScenario("feature video idle watch", {
    startupChecks,
    idleWindowMs: 60_000,
    idleTimerRuns,
    idleChecks,
    inputCycles: cycles,
    inputEvents: cycles * 50,
    cycleChecks,
    previousChecksPer60s: 120,
  });
});
