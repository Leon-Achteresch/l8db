import { expect, test } from "bun:test";
import { nextComparedAgoDelayMs } from "../src/features/schema-compare/compared-ago";
import { activeSharedClockCount, subscribeSharedNow } from "../src/lib/automation/use-now";
import { extractCategoriesFromRows, jsonEntries } from "../src/lib/grid-cell-format";
import { cn } from "../src/lib/utils";

test("shared automation clock collapses many subscribers into one timer and pauses when hidden", () => {
  const listeners = new Map<string, Set<() => void>>();
  let hidden = false;
  const previousDocument = globalThis.document;
  (globalThis as unknown as { document: unknown }).document = {
    get hidden() {
      return hidden;
    },
    addEventListener(type: string, fn: () => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      listeners.get(type)?.delete(fn);
    },
  };
  try {
    const start = performance.now();
    const unsubs: Array<() => void> = [];
    let calls = 0;
    for (let i = 0; i < 200; i++) {
      unsubs.push(
        subscribeSharedNow(30_000, () => {
          calls++;
        }),
      );
    }
    const subscribeMs = performance.now() - start;
    expect(activeSharedClockCount()).toBe(1);
    expect(subscribeMs).toBeLessThan(20);

    hidden = true;
    for (const fn of listeners.get("visibilitychange") ?? []) fn();
    expect(activeSharedClockCount()).toBe(0);

    hidden = false;
    for (const fn of listeners.get("visibilitychange") ?? []) fn();
    expect(activeSharedClockCount()).toBe(1);
    expect(calls).toBe(200);

    for (const unsub of unsubs) unsub();
    expect(activeSharedClockCount()).toBe(0);
    expect(listeners.get("visibilitychange")?.size ?? 0).toBe(0);
  } finally {
    (globalThis as unknown as { document: unknown }).document = previousDocument;
  }
});

test("compared-ago scheduling aligns to minute boundaries and stops after one hour", () => {
  const base = Date.parse("2026-12-23T12:00:00.000Z");
  expect(nextComparedAgoDelayMs(base, base + 15_000)).toBe(45_000);
  expect(nextComparedAgoDelayMs(base, base + 59_500)).toBe(1000);
  expect(nextComparedAgoDelayMs(base, base + 59 * 60_000 + 30_000)).toBe(30_000);
  expect(nextComparedAgoDelayMs(base, base + 60 * 60_000)).toBeNull();
  expect(nextComparedAgoDelayMs(base, base + 5 * 60 * 60_000)).toBeNull();
  expect(nextComparedAgoDelayMs(Number.NaN, base)).toBeNull();
});

test("category extraction and jsonEntries preview stay O(1)-fast on large inputs", () => {
  const states = ["pending", "processing", "shipped", "delivered", "cancelled"];
  const rows = Array.from({ length: 50_000 }, (_, i) => ({ status: states[i % states.length] }));
  const t0 = performance.now();
  const categories = extractCategoriesFromRows(rows, "status");
  const extractMs = performance.now() - t0;
  expect(categories?.size).toBe(5);
  expect(extractMs).toBeLessThan(25);

  const bigJson: Record<string, number> = {};
  for (let i = 0; i < 5_000; i++) bigJson[`field_${i}`] = i;
  const t1 = performance.now();
  for (let i = 0; i < 200; i++) {
    const entries = jsonEntries(bigJson, 3);
    expect(entries?.length).toBe(3);
  }
  const previewMs = performance.now() - t1;
  expect(previewMs).toBeLessThan(65);
});

test("cn merges conflicting classes accurately and stays fast under repeated high-cardinality renders", () => {
  expect(cn("px-2 py-1", "px-4", false && "hidden", { "font-bold": true })).toBe(
    "py-1 px-4 font-bold",
  );
  const samples = Array.from({ length: 1200 }, (_, i) => [
    "inline-flex items-center justify-center rounded-md text-xs font-medium",
    i % 2 === 0 ? "px-2 py-1" : "px-3 py-1.5",
    i % 3 === 0 ? `w-[${100 + (i % 60)}px]` : undefined,
  ]);
  for (const sample of samples) cn(...sample);
  const start = performance.now();
  let total = 0;
  for (let round = 0; round < 10; round++) {
    for (const sample of samples) total += cn(...sample).length;
  }
  const elapsed = performance.now() - start;
  expect(total).toBeGreaterThan(0);
  expect(elapsed).toBeLessThan(60);
});
