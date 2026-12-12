import { expect, test } from "bun:test";
import { applyResultView, type ResultValueKind } from "../src/lib/result-grid";
import { measureScenario, reportScenario } from "./fixtures/usage-performance";

const ROWS = 100_000;
const rows = Array.from({ length: ROWS }, (_, i) => {
  const shuffled = (i * 7919) % ROWS;
  return {
    id: shuffled,
    amount: i % 97 === 0 ? null : String(((i * 104729) % 1_000_000) / 100),
    name: `Kunde ${(shuffled % 50_000).toString(36)} Müller`,
    created: new Date(1_600_000_000_000 + shuffled * 60_000).toISOString(),
  };
});
const columns = ["id", "amount", "name", "created"];

const cases: [string, ResultValueKind][] = [
  ["id", "number"],
  ["amount", "number"],
  ["name", "text"],
  ["created", "date"],
];

for (const [column, kind] of cases)
  test(`lokale ${kind}-Sortierung über ${ROWS} Zeilen (${column}) bleibt schnell und stabil`, async () => {
    let sorted = rows;
    const timing = await measureScenario(() => {
      sorted = applyResultView(rows, columns, [{ column, direction: "desc" }], {});
    }, 7);
    await reportScenario(`result-sort-${column}`, { rows: ROWS, kind, ...timing });
    console.log(
      `perf result-sort ${column}: median ${timing.medianMs.toFixed(1)} ms, p95 ${timing.p95Ms.toFixed(1)} ms`,
    );
    expect(sorted).toHaveLength(ROWS);
    const values = sorted.map((row) => row[column as keyof (typeof rows)[number]]);
    const firstNull = values.indexOf(null);
    if (firstNull >= 0) expect(values.slice(firstNull).every((value) => value === null)).toBe(true);
    expect(timing.medianMs).toBeLessThan(kind === "text" ? 700 : 150);
  });
