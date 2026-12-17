import { expect, test } from "bun:test";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { reportScenario } from "../scripts/performance-report";
import { createSafeJsonStorage } from "../src/lib/buffered-storage";

const storage = new Map<string, string>();
const writes = new Map<string, number>();
const localStorageMock = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    writes.set(key, (writes.get(key) ?? 0) + 1);
    storage.set(key, value);
  },
  removeItem: (key: string) => void storage.delete(key),
};
const windowMock = Object.assign(new EventTarget(), { localStorage: localStorageMock });
Object.defineProperty(globalThis, "window", { value: windowMock, configurable: true });
Object.defineProperty(globalThis, "localStorage", { value: localStorageMock, configurable: true });

const { OBJECT_DRAFTS_WRITE_DELAY_MS, useObjectDrafts } = await import(
  "../src/lib/object-drafts.ts?perf-object-drafts"
);

const KEY = "l8db.object-drafts";
const MEGABYTE = 1_000_000;
const body = (index: number) =>
  `CREATE OR REPLACE PACKAGE BODY SCOTT.PKG_${index} AS\n${"  PROCEDURE p IS BEGIN NULL; END;\n".repeat(
    Math.ceil(MEGABYTE / 34),
  )}END;`;
const bodies = [0, 1, 2].map(body);

function draft(index: number, revision: number) {
  return {
    key: `k${index}`,
    connectionId: "c1",
    database: "ORDERS",
    title: `PKG_${index}`,
    objectKey: `SCOTT.PKG_${index}`,
    sql: `${bodies[index]}\n-- ${revision}`,
    base: bodies[index],
  };
}

function percentile(values: number[], share: number) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * share) - 1];
}

function storedKeys(): string[] {
  const raw = storage.get(KEY);
  return raw ? Object.keys((JSON.parse(raw) as { state: { drafts: object } }).state.drafts) : [];
}

test("typing into three 1 MB object drafts stays off the storage path", async () => {
  const baselineStore = create<{ drafts: Record<string, unknown> }>()(
    persist(() => ({ drafts: {} }), {
      name: "l8db.object-drafts-baseline",
      storage: createSafeJsonStorage(),
    }),
  );
  const baseline: number[] = [];
  for (let revision = 0; revision < 60; revision++) {
    const next = draft(revision % 3, revision);
    const start = performance.now();
    baselineStore.setState((state) => ({
      drafts: { ...state.drafts, [next.key]: { ...next, updatedAt: revision } },
    }));
    baseline.push(performance.now() - start);
  }

  writes.clear();
  const latencies: number[] = [];
  const started = performance.now();
  for (let revision = 0; revision < 200; revision++) {
    const start = performance.now();
    useObjectDrafts.getState().put(draft(revision % 3, revision));
    latencies.push(performance.now() - start);
    if (revision % 20 === 19) await Bun.sleep(25);
  }
  await Bun.sleep(OBJECT_DRAFTS_WRITE_DELAY_MS + 50);
  const duration = performance.now() - started;
  const draftWrites = writes.get(KEY) ?? 0;
  const bytes = storage.get(KEY)?.length ?? 0;

  expect(storedKeys().sort()).toEqual(["k0", "k1", "k2"]);
  expect(
    (JSON.parse(storage.get(KEY) ?? "{}") as { state: { drafts: Record<string, { sql: string }> } })
      .state.drafts.k1.sql,
  ).toBe(draft(1, 199).sql);

  const p95Ms = percentile(latencies, 0.95);
  const baselineP95Ms = percentile(baseline, 0.95);
  const maxWrites = Math.ceil(duration / OBJECT_DRAFTS_WRITE_DELAY_MS) + 1;
  await reportScenario("object-drafts-buffered", {
    drafts: 3,
    draftBytes: bodies[0].length,
    puts: 200,
    medianMs: percentile(latencies, 0.5),
    p95Ms,
    baselineMedianMs: percentile(baseline, 0.5),
    baselineP95Ms,
    durationMs: duration,
    storageWrites: draftWrites,
    baselineStorageWrites: 200,
    storedBytes: bytes,
    limits: { p95Ms: 1, storageWrites: maxWrites },
  });
  expect(p95Ms).toBeLessThan(1);
  expect(draftWrites).toBeGreaterThan(0);
  expect(draftWrites).toBeLessThanOrEqual(maxWrites);
});

test("pagehide and remove write object drafts immediately", () => {
  useObjectDrafts.getState().put(draft(0, 1000));
  const before = writes.get(KEY) ?? 0;
  window.dispatchEvent(new Event("pagehide"));
  expect(writes.get(KEY)).toBe(before + 1);
  expect(
    (JSON.parse(storage.get(KEY) ?? "{}") as { state: { drafts: Record<string, { sql: string }> } })
      .state.drafts.k0.sql,
  ).toBe(draft(0, 1000).sql);

  useObjectDrafts.getState().put(draft(2, 1001));
  useObjectDrafts.getState().remove("k1");
  expect(writes.get(KEY)).toBe(before + 2);
  expect(storedKeys().sort()).toEqual(["k0", "k2"]);
  expect(
    (JSON.parse(storage.get(KEY) ?? "{}") as { state: { drafts: Record<string, { sql: string }> } })
      .state.drafts.k2.sql,
  ).toBe(draft(2, 1001).sql);
});
