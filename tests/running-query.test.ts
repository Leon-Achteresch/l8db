import { expect, mock, test } from "bun:test";

const calls: string[] = [];
let state: string | null = null;
mock.module("@tauri-apps/api/core", () => ({
  invoke: async (command: string) => {
    calls.push(command);
    return command === "cancel_state" ? state : null;
  },
}));

const { followCancellation } = await import("@/lib/db/core");
const { queryMoment } = await import("@/lib/dynamic-island");
const { formatElapsed } = await import("@/lib/format-elapsed");
const { cancelOutcome, lastDuration, runtimeSegments } = await import("@/lib/running-query");
const { cancelTask, finishTask, startTask, updateTask, useTasksStore } = await import(
  "@/lib/tasks"
);

const entry = (index: number, sql: string, durationMs: number | null, error: string | null) => ({
  id: String(index),
  connectionId: "c1",
  database: null,
  sql,
  ranAt: 10_000 - index,
  durationMs,
  rowCount: 1,
  error,
});
const task = (id: string) => useTasksStore.getState().tasks.find((item) => item.id === id);
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("Laufzeit wird wie eine Uhr angezeigt", () => {
  expect(formatElapsed(7_900)).toBe("0:07");
  expect(formatElapsed(500_000)).toBe("8:20");
  expect(formatElapsed(3_725_000)).toBe("1:02:05");
});

test("Letztes Mal nimmt den jüngsten erfolgreichen Lauf derselben Abfrage", () => {
  const entries = [
    entry(0, "SELECT 1", 90, "abgebrochen"),
    entry(1, "SELECT 2", 70, null),
    entry(2, "SELECT 1", 500_000, null),
    entry(3, "SELECT 1", 10, null),
  ];
  expect(lastDuration(entries, "c1", "SELECT 1")).toBe(500_000);
  expect(lastDuration(entries, "c2", "SELECT 1")).toBeNull();
  expect(lastDuration(entries, "c1", "")).toBeNull();
});

test("Balken hat einen Abschnitt je Minute und bleibt bei Stunden begrenzt", () => {
  const segments = runtimeSegments(90_000, 500_000);
  expect(segments).toHaveLength(9);
  expect(segments.slice(0, 3)).toEqual([1, 0.5, 0]);
  expect(runtimeSegments(0, 20 * 3_600_000).length).toBeLessThanOrEqual(30);
  expect(runtimeSegments(999_999_999, 500_000).every((filled) => filled === 1)).toBe(true);
});

test("Abbruch meldet Countdown und dann den hängenden Zustand", async () => {
  calls.length = 0;
  state = null;
  const id = startTask({ title: "SQL-Abfrage" }, async () => {
    followCancellation("job", id, false);
    return true;
  });
  await cancelTask(id);
  expect(task(id)?.status).toBe("cancelling");
  expect((task(id)?.forceAt ?? 0) - (task(id)?.cancelledAt ?? 0)).toBeGreaterThan(14_000);
  state = "privileges";
  await wait(1_150);
  expect(task(id)?.stuck).toBe("privileges");
  expect(task(id)?.forceAt).toBeUndefined();
  const polled = calls.length;
  await wait(1_150);
  expect(calls.length).toBe(polled);
  finishTask(id, undefined, "Abfrage vom Benutzer abgebrochen.");
  expect(cancelOutcome(task(id))).toBe("cancelled");
});

test("In einer Transaktion gibt es keinen Countdown und nach dem Ende keine Nachfragen", async () => {
  calls.length = 0;
  state = null;
  const id = startTask({ title: "SQL-Abfrage" }, async () => {
    followCancellation("job", id, true);
    return true;
  });
  await cancelTask(id);
  expect(task(id)?.forceAt).toBeUndefined();
  finishTask(
    id,
    undefined,
    "Die Abfrage reagierte nicht auf den Abbruch; ihre Sitzung wurde beendet.",
  );
  await wait(1_150);
  expect(calls).toEqual([]);
  expect(cancelOutcome(task(id))).toBe("killed");
});

test("Zeitgrenze zählt nicht als Abbruch durch den Benutzer", () => {
  const id = startTask({ title: "SQL-Abfrage" });
  finishTask(id, undefined, "Query-Timeout nach 30 Sekunden: Abfrage vom Server abgebrochen.");
  expect(cancelOutcome(task(id))).toBeNull();
});

test("Fertig-Meldung erscheint nur für lange Abfragen und öffnet den Tab", () => {
  let opened = 0;
  const id = startTask({ title: "SQL-Abfrage" });
  finishTask(id);
  const done = task(id);
  if (!done) throw new Error("Aufgabe fehlt");
  const show = () => {
    opened += 1;
  };
  expect(queryMoment({ ...done, startedAt: 0, finishedAt: 500 }, "Bericht", show)).toBeNull();
  const moment = queryMoment({ ...done, startedAt: 0, finishedAt: 84_000 }, "Bericht", show);
  expect(moment?.detail).toBe("fertig nach 1:24 min");
  moment?.action?.run();
  expect(opened).toBe(1);
});

test("Performance: Suche im vollen Verlauf und Aktualisierung vieler Aufgaben", () => {
  const entries = Array.from({ length: 5_000 }, (_, index) =>
    entry(index, `SELECT ${index} FROM orders WHERE note = '${"x".repeat(80)}'`, 10, null),
  );
  const target = entries[4_999].sql;
  for (let index = 0; index < 100; index++) finishTask(startTask({ title: "SQL-Abfrage" }));
  const id = startTask({ title: "SQL-Abfrage" });
  const samples = Array.from({ length: 200 }, (_, index) => {
    const started = performance.now();
    lastDuration(entries, "c1", target);
    updateTask(id, { progress: index });
    runtimeSegments(index * 1_000, 500_000);
    return performance.now() - started;
  }).sort((a, b) => a - b);
  finishTask(id);
  const median = samples[100];
  const p95 = samples[190];
  console.log("Laufzeitanzeige", { medianMs: median.toFixed(3), p95Ms: p95.toFixed(3) });
  expect(p95).toBeLessThan(5);
  expect(useTasksStore.getState().tasks.length).toBeLessThanOrEqual(101);
});
