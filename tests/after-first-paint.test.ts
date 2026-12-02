import { afterEach, beforeEach, expect, test } from "bun:test";
import { afterFirstPaint } from "../src/lib/after-first-paint";

const scope = globalThis as unknown as Record<string, unknown>;
const original = {
  document: scope.document,
  requestAnimationFrame: scope.requestAnimationFrame,
  setTimeout: scope.setTimeout,
  clearTimeout: scope.clearTimeout,
};

let frames: (() => void)[];
let listeners: Set<() => void>;
let timers: Map<number, { run: () => void; delay: number }>;
let hidden: boolean;
let runs: number;

function frame() {
  const pending = frames;
  frames = [];
  for (const callback of pending) callback();
}

function twoFrames() {
  frame();
  frame();
}

function setHidden(value: boolean) {
  hidden = value;
  for (const listener of [...listeners]) listener();
}

beforeEach(() => {
  frames = [];
  listeners = new Set();
  timers = new Map();
  hidden = false;
  runs = 0;
  let nextTimer = 1;
  scope.document = {
    get hidden() {
      return hidden;
    },
    addEventListener: (type: string, listener: () => void) => {
      if (type === "visibilitychange") listeners.add(listener);
    },
    removeEventListener: (type: string, listener: () => void) => {
      if (type === "visibilitychange") listeners.delete(listener);
    },
  };
  scope.requestAnimationFrame = (callback: () => void) => frames.push(callback);
  scope.setTimeout = (run: () => void, delay: number) => {
    timers.set(nextTimer, { run, delay });
    return nextTimer++;
  };
  scope.clearTimeout = (id: number) => timers.delete(id);
});

afterEach(() => {
  Object.assign(scope, original);
});

const start = () => afterFirstPaint(() => runs++);

test("a visible window waits for two frames", () => {
  start();
  expect(runs).toBe(0);
  frame();
  expect(runs).toBe(0);
  frame();
  expect(runs).toBe(1);
});

test("a window that starts hidden does not wait for frames that never come", () => {
  hidden = true;
  start();
  expect(runs).toBe(1);
});

test("a window that gets hidden before its first frames starts then", () => {
  start();
  frame();
  setHidden(true);
  expect(runs).toBe(1);
});

test("becoming visible again changes nothing while frames are still pending", () => {
  start();
  setHidden(false);
  expect(runs).toBe(0);
});

test("without frames and without a visibility change the fallback starts it", () => {
  start();
  expect([...timers.values()].map((timer) => timer.delay)).toEqual([10_000]);
  for (const timer of [...timers.values()]) timer.run();
  expect(runs).toBe(1);
});

test("it runs once and leaves no timer or listener behind", () => {
  for (const trigger of [twoFrames, () => setHidden(true)]) {
    runs = 0;
    hidden = false;
    start();
    trigger();
    expect(runs).toBe(1);
    expect(timers.size).toBe(0);
    expect(listeners.size).toBe(0);
    frame();
    frame();
    setHidden(false);
    setHidden(true);
    expect(runs).toBe(1);
  }
});

test("1,000 pending starts settle in one frame pair without leftovers", () => {
  for (let index = 0; index < 1_000; index++) start();
  expect(timers.size).toBe(1_000);
  expect(listeners.size).toBe(1_000);
  const began = performance.now();
  frame();
  frame();
  const elapsed = performance.now() - began;
  expect(runs).toBe(1_000);
  expect(timers.size).toBe(0);
  expect(listeners.size).toBe(0);
  expect(frames.length).toBe(0);
  expect(elapsed).toBeLessThan(50);
});
