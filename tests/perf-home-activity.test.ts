import { expect, test } from "bun:test";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import {
  ACTIVITY_DAYS,
  DAY_SLOTS,
  RECENT_LIMIT,
  selectActivity,
} from "../src/features/home/activity";
import type { QueryHistoryEntry } from "../src/lib/query-history";

const NOW = Date.UTC(2026, 9, 25, 12);

function entry(index: number, overrides: Partial<QueryHistoryEntry> = {}): QueryHistoryEntry {
  return {
    id: `e${index}`,
    connectionId: index % 3 === 0 ? "other" : "conn",
    database: "db",
    sql: `SELECT ${index} ${"x".repeat(4000)}`,
    ranAt: NOW - index * 60_000,
    durationMs: 5 + (index % 900),
    rowCount: index,
    error: index % 17 === 0 ? "boom" : null,
    ...overrides,
  };
}

test("Aktivität filtert nach Verbindung und Datenbank und zählt je Tag und Abschnitt", () => {
  const midnight = new Date(NOW).setHours(0, 0, 0, 0);
  const history = [
    entry(1, { ranAt: NOW }),
    entry(2, { database: "other" }),
    entry(4, { ranAt: NOW, error: "fail" }),
    entry(5, { ranAt: midnight }),
    entry(7, { ranAt: midnight - 1 }),
    entry(8, { ranAt: NOW + 60_000 }),
    entry(10, { ranAt: NOW - 8 * 24 * 60 * 60 * 1000 }),
  ];
  const activity = selectActivity(history, "conn", "db", NOW);
  expect(activity.recent.map((item) => item.id)).toEqual(["e1", "e4", "e5", "e7", "e8", "e10"]);
  expect(activity.total).toBe(4);
  expect(activity.peak).toBe(2);
  expect(activity.days).toHaveLength(ACTIVITY_DAYS);
  const today = activity.days[ACTIVITY_DAYS - 1];
  const yesterday = activity.days[ACTIVITY_DAYS - 2];
  expect(today.start).toBe(midnight);
  expect(today.slots[0]).toMatchObject({ count: 1, errors: 0 });
  expect(today.slots.reduce((sum, slot) => sum + slot.count, 0)).toBe(3);
  expect(today.slots.reduce((sum, slot) => sum + slot.errors, 0)).toBe(1);
  expect(yesterday.slots[DAY_SLOTS - 1].count).toBe(1);
  expect(selectActivity([], "conn", "db", NOW)).toMatchObject({ recent: [], total: 0, peak: 0 });
});

test("eine volle Historie bleibt bei Einträgen und Laufzeit begrenzt", async () => {
  const history = Array.from({ length: 5000 }, (_, index) =>
    entry(index, { ranAt: NOW - index * 20_000 }),
  );
  let result = selectActivity(history, "conn", "db", NOW);
  const timing = await measureScenario(() => {
    for (let run = 0; run < 20; run++) result = selectActivity(history, "conn", "db", NOW);
  });
  expect(result.recent).toHaveLength(RECENT_LIMIT);
  expect(result.total).toBe(history.filter((item) => item.connectionId === "conn").length);
  expect(result.days.flatMap((day) => day.slots)).toHaveLength(ACTIVITY_DAYS * DAY_SLOTS);
  expect(timing.p95Ms).toBeLessThan(40);
  await reportScenario("home-activity-week", {
    ...timing,
    historyEntries: history.length,
    runsPerSample: 20,
    counted: result.total,
    recent: result.recent.length,
  });
});
