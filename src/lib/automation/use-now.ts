import { useEffect, useState } from "react";

interface SharedClock {
  listeners: Set<(now: number) => void>;
  timer: ReturnType<typeof setInterval> | null;
}

const clocks = new Map<number, SharedClock>();
let visibilityBound = false;

function isHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

function startClock(intervalMs: number, clock: SharedClock) {
  if (clock.timer !== null || clock.listeners.size === 0 || isHidden()) return;
  clock.timer = setInterval(() => {
    const now = Date.now();
    for (const listener of clock.listeners) listener(now);
  }, intervalMs);
}

function stopClock(clock: SharedClock) {
  if (clock.timer === null) return;
  clearInterval(clock.timer);
  clock.timer = null;
}

function handleVisibility() {
  const hidden = isHidden();
  const now = hidden ? 0 : Date.now();
  for (const [intervalMs, clock] of clocks) {
    if (hidden) {
      stopClock(clock);
    } else {
      for (const listener of clock.listeners) listener(now);
      startClock(intervalMs, clock);
    }
  }
}

function syncVisibilityListener() {
  if (typeof document === "undefined") return;
  if (clocks.size > 0 && !visibilityBound) {
    document.addEventListener("visibilitychange", handleVisibility);
    visibilityBound = true;
  } else if (clocks.size === 0 && visibilityBound) {
    document.removeEventListener("visibilitychange", handleVisibility);
    visibilityBound = false;
  }
}

export function subscribeSharedNow(intervalMs: number, listener: (now: number) => void) {
  let clock = clocks.get(intervalMs);
  if (!clock) {
    clock = { listeners: new Set(), timer: null };
    clocks.set(intervalMs, clock);
  }
  clock.listeners.add(listener);
  syncVisibilityListener();
  startClock(intervalMs, clock);
  return () => {
    const active = clocks.get(intervalMs);
    if (!active) return;
    active.listeners.delete(listener);
    if (active.listeners.size === 0) {
      stopClock(active);
      clocks.delete(intervalMs);
      syncVisibilityListener();
    }
  };
}

export function activeSharedClockCount(): number {
  let active = 0;
  for (const clock of clocks.values()) {
    if (clock.timer !== null) active++;
  }
  return active;
}

export function useNow(intervalMs = 30_000, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    return subscribeSharedNow(intervalMs, setNow);
  }, [intervalMs, enabled]);
  return now;
}
