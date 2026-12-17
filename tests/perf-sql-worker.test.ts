import { afterAll, expect, test } from "bun:test";
import { reportScenario } from "../scripts/performance-report";
import type { TableInfo } from "../src/lib/db";
import {
  analyzeSql,
  foldSqlModel,
  lintPlsqlModel,
  SQL_WORKER_MIN_CHARS,
} from "../src/lib/monaco/sql-analysis-runner";
import { lintPlsql } from "../src/lib/sql-diagnostics";
import { sqlFoldingRanges } from "../src/lib/sql-folding";
import { lintUnknownTables } from "../src/lib/sql-lint";

const originalWorker = globalThis.Worker;

afterAll(() => {
  globalThis.Worker = originalWorker;
});

function unit(index: number) {
  return [
    `  PROCEDURE p_${index}(p_id IN NUMBER) IS`,
    "    v_total NUMBER := 0;",
    "  BEGIN",
    "    FOR r IN (SELECT id, amount FROM orders WHERE customer_id = p_id) LOOP",
    `      IF r.amount > ${index} THEN`,
    "        v_total := v_total + r.amount;",
    "      ELSIF r.amount < 0 THEN",
    "        RAISE_APPLICATION_ERROR(-20001, 'negative');",
    "      END IF;",
    "    END LOOP;",
    index % 500 === 0
      ? "    IF v_total > 0 THEN NULL;"
      : "    UPDATE orders SET total = v_total WHERE id = p_id;",
    `  END p_${index};`,
    `  -- region ${index}`,
    "",
  ];
}

const lines = ["CREATE OR REPLACE PACKAGE BODY scott.orders_pkg AS"];
for (let index = 0; lines.length < 48_000; index++) lines.push(...unit(index));
lines.push("END orders_pkg;");
const plsql = lines.join("\n");

function model(text: string) {
  let version = 1;
  return {
    getValue: () => text,
    getVersionId: () => version,
    isDisposed: () => false,
    edit: () => {
      version++;
    },
  };
}

function percentile(values: number[], share: number) {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.ceil(sorted.length * share) - 1];
}

test("48k-line PL/SQL lint and folding run in a worker with identical results", async () => {
  expect(plsql.length).toBeGreaterThan(SQL_WORKER_MIN_CHARS);
  const directLint = lintPlsql(plsql);
  const directFold = sqlFoldingRanges(plsql);
  expect(directLint.length).toBeGreaterThan(0);

  const lint = analyzeSql("lint", plsql);
  const fold = analyzeSql("fold", plsql);
  expect(lint).toBeInstanceOf(Promise);
  expect(fold).toBeInstanceOf(Promise);
  expect(await lint).toEqual(directLint);
  expect(await fold).toEqual(directFold);

  const directMs: number[] = [];
  const blockingMs: number[] = [];
  const roundTripMs: number[] = [];
  for (let run = 0; run < 7; run++) {
    let start = performance.now();
    lintPlsql(plsql);
    sqlFoldingRanges(plsql);
    directMs.push(performance.now() - start);
    start = performance.now();
    const lintReply = analyzeSql("lint", plsql);
    const foldReply = analyzeSql("fold", plsql);
    blockingMs.push(performance.now() - start);
    await Promise.all([lintReply, foldReply]);
    roundTripMs.push(performance.now() - start);
  }

  const small = plsql.slice(0, 10_000);
  const smallLint = analyzeSql("lint", small);
  expect(Array.isArray(smallLint)).toBe(true);
  expect(smallLint).toEqual(lintPlsql(small));

  await reportScenario("sql-analysis-worker", {
    lines: lines.length,
    chars: plsql.length,
    markers: directLint.length,
    foldingRanges: directFold.length,
    directMedianMs: percentile(directMs, 0.5),
    directP95Ms: percentile(directMs, 0.95),
    mainThreadMedianMs: percentile(blockingMs, 0.5),
    mainThreadP95Ms: percentile(blockingMs, 0.95),
    roundTripMedianMs: percentile(roundTripMs, 0.5),
    roundTripP95Ms: percentile(roundTripMs, 0.95),
    thresholdChars: SQL_WORKER_MIN_CHARS,
  });
  expect(percentile(blockingMs, 0.95)).toBeLessThan(percentile(directMs, 0.5) / 2);
});

test("a lint reply for an edited model is dropped and a cancelled fold is ignored", async () => {
  const edited = model(plsql);
  const stale = lintPlsqlModel(edited);
  edited.edit();
  expect(await stale).toBeNull();

  const fresh = model(plsql);
  expect(await lintPlsqlModel(fresh)).toEqual(lintPlsql(plsql));

  expect(foldSqlModel(fresh, { isCancellationRequested: true })).toBeNull();
  const token = { isCancellationRequested: false };
  const cancelled = foldSqlModel(fresh, token);
  token.isCancellationRequested = true;
  expect(await cancelled).toBeNull();
  expect(await foldSqlModel(fresh, { isCancellationRequested: false })).toEqual(
    sqlFoldingRanges(plsql),
  );
});

test("without Worker support large scripts are analysed on the main thread", () => {
  globalThis.Worker = undefined as unknown as typeof Worker;
  try {
    const result = analyzeSql("fold", plsql);
    expect(Array.isArray(result)).toBe(true);
    expect(result).toEqual(sqlFoldingRanges(plsql));
  } finally {
    globalThis.Worker = originalWorker;
  }
});

test("unknown-table lint reuses the catalog index of 50,000 tables", async () => {
  const tables: TableInfo[] = Array.from({ length: 50_000 }, (_, index) => ({
    schema: `SCHEMA_${index % 40}`,
    name: `ORDERS_${index}`,
  })) as TableInfo[];
  const sql = Array.from(
    { length: 40 },
    (_, index) =>
      `SELECT * FROM schema_${(index * 97) % 40}.orders_${index * 97} o JOIN missing_${index} m ON m.id = o.id;`,
  ).join("\n");
  const coldStart = performance.now();
  const first = lintUnknownTables(sql, tables);
  const coldMs = performance.now() - coldStart;
  const uncached = lintUnknownTables(sql, [...tables]);
  expect(first).toEqual(uncached);
  expect(first.length).toBe(40);

  const durations: number[] = [];
  for (let run = 0; run < 20; run++) {
    const start = performance.now();
    const findings = lintUnknownTables(sql, tables);
    durations.push(performance.now() - start);
    expect(findings).toEqual(first);
  }
  expect(lintUnknownTables(sql, [])).toEqual([]);
  expect(lintUnknownTables(sql, undefined as unknown as TableInfo[])).toEqual([]);

  const p95Ms = percentile(durations, 0.95);
  await reportScenario("sql-lint-catalog-cache", {
    tables: tables.length,
    references: 80,
    runs: durations.length,
    coldMs,
    medianMs: percentile(durations, 0.5),
    p95Ms,
    limits: { p95Ms: 1 },
  });
  expect(p95Ms).toBeLessThan(1);
});
