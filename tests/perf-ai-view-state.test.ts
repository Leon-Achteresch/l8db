import { expect, test } from "bun:test";
import { shallow } from "zustand/shallow";
import { reportScenario } from "../scripts/performance-report";
import { createFrameCoalescer } from "../src/features/ai/frame-coalescer";
import { selectAiViewState } from "../src/features/ai/use-ai-view-state";
import type { AiSession } from "../src/lib/ai/store";
import { useAiStore } from "../src/lib/ai/store";

test("AI panel width changes do not notify the view state", () => {
  let previous = selectAiViewState(useAiStore.getState());
  let notifications = 0;
  const unsubscribe = useAiStore.subscribe((state) => {
    const next = selectAiViewState(state);
    if (!shallow(previous, next)) notifications++;
    previous = next;
  });
  const start = performance.now();
  for (let index = 0; index < 200; index++) useAiStore.getState().setWidth(320 + (index % 400));
  const elapsedMs = performance.now() - start;
  unsubscribe();
  reportScenario("ai panel resize", { setWidthCalls: 200, notifications, elapsedMs });
  expect(notifications).toBe(0);
});

test("streamed AI deltas coalesce session saves to animation frames", () => {
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  const globals = globalThis as {
    requestAnimationFrame?: (callback: FrameRequestCallback) => number;
    cancelAnimationFrame?: (handle: number) => void;
  };
  const original = {
    request: globals.requestAnimationFrame,
    cancel: globals.cancelAnimationFrame,
  };
  globals.requestAnimationFrame = (callback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  };
  globals.cancelAnimationFrame = (handle) => void frames.delete(handle);
  let elapsedFrames = 0;
  const tick = () => {
    const pending = [...frames.values()];
    frames.clear();
    elapsedFrames++;
    for (const callback of pending) callback(elapsedFrames * 16);
  };
  try {
    const session: AiSession = {
      id: "perf-stream",
      title: "ORDERS",
      profileId: "codex",
      nativeId: null,
      cwd: "",
      messages: [{ id: "assistant", role: "assistant", text: "" }],
      connectionIds: [],
      updatedAt: Date.now(),
    };
    useAiStore.getState().saveSession(session);
    let live: AiSession = session;
    let saves = 0;
    const coalescer = createFrameCoalescer(() => {
      saves++;
      live = { ...live, updatedAt: Math.max(Date.now(), live.updatedAt + 1) };
      useAiStore.getState().saveSession(live);
    });
    let expected = "";
    const latencies: number[] = [];
    for (let index = 0; index < 2_000; index++) {
      const delta = `t${index} `;
      expected += delta;
      const start = performance.now();
      const messages = [...live.messages];
      const last = messages[messages.length - 1];
      messages[messages.length - 1] = { ...last, text: last.text + delta };
      live = { ...live, messages };
      coalescer.schedule();
      latencies.push(performance.now() - start);
      if (index % 10 === 9) tick();
    }
    coalescer.schedule();
    coalescer.flush();
    latencies.sort((left, right) => left - right);
    const stored = useAiStore.getState().sessions.find((entry) => entry.id === session.id);
    reportScenario("ai streamed deltas", {
      deltas: 2_000,
      elapsedFrames,
      saves,
      medianMs: latencies[Math.floor(latencies.length / 2)],
      p95Ms: latencies[Math.ceil(latencies.length * 0.95) - 1],
    });
    expect(saves).toBeLessThanOrEqual(elapsedFrames + 2);
    expect(stored?.messages.at(-1)?.text).toBe(expected);
    expect(frames.size).toBe(0);
  } finally {
    globals.requestAnimationFrame = original.request;
    globals.cancelAnimationFrame = original.cancel;
  }
});
