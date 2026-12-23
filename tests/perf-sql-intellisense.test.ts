import { heapSize } from "bun:jsc";
import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import type { ColumnInfo, ForeignKeyInfo, TableInfo } from "../src/lib/db";
import { loadForeignKeys } from "../src/lib/monaco-intellisense/foreign-keys";
import {
  hoverMarkdown,
  joinSuggestions,
  joinTables,
  limitMatches,
  prepareCompletions,
  resolveSymbol,
  type SqlObjectRegistry,
  scopeAt,
  statementBounds,
  suggestCompletions,
} from "../src/lib/sql-intellisense";

const TABLES = 3000;
const FOREIGN_KEYS = 20_000;
const table = (index: number) => `table_${String(index % TABLES).padStart(4, "0")}`;

function fixture() {
  const tables: TableInfo[] = Array.from({ length: TABLES }, (_, index) => ({
    schema: "public",
    name: table(index),
  }));
  const columns: ColumnInfo[] = tables.flatMap((info) =>
    ["id", "parent_id", "name", "status", "created_at", "amount", "owner_id"].map((name) => ({
      schema: "public",
      table: info.name,
      name,
      data_type: "integer",
    })),
  );
  const keys: ForeignKeyInfo[] = Array.from({ length: FOREIGN_KEYS }, (_, index) => ({
    constraint_name: `fk_${index}`,
    from_schema: "public",
    from_table: table(index),
    from_column: index % 2 ? "parent_id" : "owner_id",
    to_schema: "public",
    to_table: table(index * 7 + 1),
    to_column: "id",
  }));
  const byTable = new Map<string, ForeignKeyInfo[]>();
  for (const key of keys) {
    for (const name of new Set([key.from_table, key.to_table])) {
      const list = byTable.get(name);
      if (list) list.push(key);
      else byTable.set(name, [key]);
    }
  }
  const registry: SqlObjectRegistry = {
    schemas: ["public"],
    tables,
    views: [],
    columns,
    functions: [],
    procedures: [],
    dialect: "postgres",
  };
  return { registry, byTable };
}

function script(cursorStatement: string) {
  const block = (index: number) =>
    [
      `WITH recent_${index} AS (`,
      `  SELECT o.id, o.parent_id AS parent, count(*) cnt`,
      `  FROM ${table(index)} o`,
      `  WHERE o.id IN (SELECT t.id FROM ${table(index + 1)} t WHERE t.parent_id = o.id)`,
      `  GROUP BY o.id, o.parent_id`,
      `)`,
      `SELECT r.parent, x.name`,
      `FROM recent_${index} r`,
      `JOIN (SELECT id, name FROM ${table(index + 2)} WHERE id > 10) x ON x.id = r.parent`,
      `WHERE EXISTS (SELECT 1 FROM ${table(index + 3)} z WHERE z.id = r.id);`,
    ].join("\n");
  const blocks = Array.from({ length: 500 }, (_, index) => block(index));
  blocks.splice(250, 0, cursorStatement);
  const marked = blocks.join("\n");
  return { sql: marked.replace("|", ""), offset: marked.indexOf("|") };
}

function complete(registry: SqlObjectRegistry, sql: string, offset: number) {
  const bounds = statementBounds(sql, offset, registry.dialect);
  const statement = sql.slice(bounds.start, bounds.end);
  const local = offset - bounds.start;
  const before = statement.slice(0, local);
  const scope = scopeAt(statement, local, registry.dialect);
  const items = suggestCompletions(
    registry,
    before,
    before.slice(before.lastIndexOf("\n") + 1),
    [],
    scope,
  );
  return { scope, items };
}

const NESTED_JOIN = [
  "WITH deep AS (",
  "  SELECT s.* FROM (",
  `    SELECT a.id FROM ${table(10)} a JOIN ${table(71)} b ON b.id = a.id JOIN ${table(498)} c ON |`,
  "  ) s",
  ")",
  "SELECT * FROM deep;",
].join("\n");

test("completion stays fast on a 5,000-line script with nested CTEs and 20,000 foreign keys", async () => {
  const { registry, byTable } = fixture();
  const { sql, offset } = script(NESTED_JOIN);
  const lines = sql.split("\n").length;
  const keys = (tables: TableInfo[]) => tables.flatMap((info) => byTable.get(info.name) ?? []);
  let joinCount = 0;
  let suggestionCount = 0;
  const joinCompletion = await measureScenario(() => {
    const { scope, items } = complete(registry, sql, offset);
    const join = scope.join;
    if (!join) throw new Error("join context expected");
    const conditions = joinSuggestions(registry, join, keys(joinTables(registry, join)));
    joinCount = conditions.length;
    suggestionCount = limitMatches(conditions.concat(items), "", 300).items.length;
  }, 15);
  const dotSql = script("SELECT t.| FROM table_0001 t WHERE t.id IN (SELECT id FROM table_0002);");
  let dotColumns: string[] = [];
  const columnCompletion = await measureScenario(() => {
    dotColumns = complete(registry, dotSql.sql, dotSql.offset).items.map((item) => item.label);
  }, 15);
  const cteSql = script(
    "WITH a AS (SELECT id AS ident, name FROM table_0002), b AS (SELECT * FROM a) SELECT q.| FROM a q;",
  );
  const cteColumns = complete(registry, cteSql.sql, cteSql.offset).items.map((item) => item.label);

  Bun.gc(true);
  const heapBefore = heapSize();
  for (let index = 0; index < 200; index++) complete(registry, sql, offset);
  Bun.gc(true);
  const retainedBytes = heapSize() - heapBefore;

  await reportScenario("sql-intellisense-completion", {
    lines,
    sqlCharacters: sql.length,
    tables: TABLES,
    columns: registry.columns.length,
    foreignKeys: FOREIGN_KEYS,
    joinConditions: joinCount,
    suggestions: suggestionCount,
    retainedBytes,
    joinCompletion,
    columnCompletion,
  });
  expect(lines).toBeGreaterThanOrEqual(5000);
  expect(joinCount).toBeGreaterThan(0);
  expect(suggestionCount).toBe(300);
  expect(cteColumns).toEqual(["ident", "name"]);
  expect(dotColumns).toHaveLength(7);
  expect(joinCompletion.p95Ms).toBeLessThan(60);
  expect(columnCompletion.p95Ms).toBeLessThan(40);
  expect(retainedBytes).toBeLessThan(8 * 1024 * 1024);
}, 120_000);

test("typing a statement keeps every keystroke's completion cheap after the index is prepared", async () => {
  const { registry: base } = fixture();
  const typed = "select id, owner_id from table_0001 where status = 1";
  const keystroke = (registry: SqlObjectRegistry, length: number) => {
    const before = typed.slice(0, length);
    const word = /[\w$#]*$/.exec(before)?.[0] ?? "";
    const scope = scopeAt(before, before.length, registry.dialect);
    const items = suggestCompletions(registry, before, before, [], scope);
    return limitMatches(items, word, 300).items.length;
  };
  let prepared = base;
  const prepareTimes: number[] = [];
  const firstTimes: number[] = [];
  for (let round = 0; round < 5; round++) {
    prepared = { ...base };
    const prepareStart = performance.now();
    prepareCompletions(prepared);
    prepareTimes.push(performance.now() - prepareStart);
    const firstStart = performance.now();
    keystroke(prepared, 1);
    firstTimes.push(performance.now() - firstStart);
  }
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];
  const prepareMs = median(prepareTimes);
  const firstKeystrokeMs = median(firstTimes);

  const durations: number[] = [];
  let shown = 0;
  for (let round = 0; round < 6; round++) {
    for (let length = 1; length <= typed.length; length++) {
      const start = performance.now();
      shown = keystroke(prepared, length);
      if (round > 0) durations.push(performance.now() - start);
    }
  }
  durations.sort((left, right) => left - right);
  const keystrokes = {
    runs: durations.length,
    medianMs: durations[Math.floor(durations.length / 2)],
    p95Ms: durations[Math.ceil(durations.length * 0.95) - 1],
    maxMs: durations.at(-1),
  };

  Bun.gc(true);
  const heapBefore = heapSize();
  for (let round = 0; round < 20; round++)
    for (let length = 1; length <= typed.length; length++) keystroke(prepared, length);
  Bun.gc(true);
  const retainedBytes = heapSize() - heapBefore;

  await reportScenario("sql-intellisense-typing", {
    tables: TABLES,
    columns: base.columns.length,
    characters: typed.length,
    prepareMs,
    firstKeystrokeMs,
    keystrokes,
    retainedBytes,
  });
  expect(shown).toBeGreaterThan(0);
  expect(firstKeystrokeMs).toBeLessThan(4);
  expect(keystrokes.p95Ms).toBeLessThan(1.5);
  expect(retainedBytes).toBeLessThan(2 * 1024 * 1024);
});

test("foreign keys load once per table per cache period with bounded concurrency", async () => {
  const { registry, byTable } = fixture();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const requests: string[] = [];
  let active = 0;
  let maxConcurrency = 0;
  const fetch = async (_schema: string, name: string) => {
    requests.push(name);
    active++;
    maxConcurrency = Math.max(maxConcurrency, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
    return byTable.get(name) ?? [];
  };
  const tables = Array.from({ length: 8 }, (_, index) => registry.tables[index * 11]);
  const first = performance.now();
  const loaded = await loadForeignKeys(
    client,
    "perf",
    null,
    tables,
    new AbortController().signal,
    fetch,
    () => undefined,
  );
  const coldMs = performance.now() - first;
  const coldRequests = requests.length;
  const cached = await measureScenario(async () => {
    const signal = new AbortController().signal;
    await loadForeignKeys(client, "perf", null, tables, signal, fetch, () => undefined);
  }, 15);
  await reportScenario("sql-intellisense-foreign-keys", {
    tables: tables.length,
    foreignKeys: loaded.length,
    coldRequests,
    cachedRequests: requests.length - coldRequests,
    maxConcurrency,
    coldMs,
    cached,
  });
  expect(coldRequests).toBe(tables.length);
  expect(requests.length).toBe(coldRequests);
  expect(maxConcurrency).toBeLessThanOrEqual(2);
  expect(cached.p95Ms).toBeLessThan(5);
  client.clear();
});

test("closing the completion popup cancels foreign key requests and frees the queue", async () => {
  const { registry, byTable } = fixture();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const requests: string[] = [];
  const cancelled: string[] = [];
  const pending = new Map<string, () => void>();
  let active = 0;
  let maxConcurrency = 0;
  const fetch = (_schema: string, name: string, jobId: string) => {
    requests.push(name);
    active++;
    maxConcurrency = Math.max(maxConcurrency, active);
    return new Promise<ForeignKeyInfo[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        active--;
        resolve(byTable.get(name) ?? []);
      }, 5_000);
      pending.set(jobId, () => {
        clearTimeout(timer);
        active--;
        reject(new Error("Abfrage abgebrochen"));
      });
    });
  };
  const cancel = (jobId: string) => {
    cancelled.push(jobId);
    pending.get(jobId)?.();
  };
  const controller = new AbortController();
  const aborted = loadForeignKeys(
    client,
    "perf",
    null,
    registry.tables.slice(0, 8),
    controller.signal,
    fetch,
    cancel,
  );
  await new Promise((resolve) => setTimeout(resolve, 1));
  controller.abort();
  await expect(aborted).rejects.toThrow();
  const dispatched = requests.length;
  const fastFetch = async (_schema: string, name: string) => {
    requests.push(name);
    return byTable.get(name) ?? [];
  };
  const next = performance.now();
  const loaded = await loadForeignKeys(
    client,
    "perf",
    null,
    registry.tables.slice(20, 22),
    new AbortController().signal,
    fastFetch,
    cancel,
  );
  const nextMs = performance.now() - next;
  await reportScenario("sql-intellisense-foreign-keys-cancel", {
    dispatchedBeforeAbort: dispatched,
    cancelled: cancelled.length,
    maxConcurrency,
    nextRequestMs: nextMs,
  });
  expect(dispatched).toBeLessThanOrEqual(2);
  expect(cancelled).toHaveLength(dispatched);
  expect(active).toBe(0);
  expect(loaded.length).toBeGreaterThan(0);
  expect(nextMs).toBeLessThan(1_000);
  expect(requests.length).toBe(dispatched + 2);
  expect(client.isFetching()).toBe(0);
  client.clear();
});

test("qualified column hover stays within 3 ms across a 400,000-column catalog", async () => {
  const tables = Array.from({ length: 20_000 }, (_, index) => ({
    schema: index < 10_000 ? "sales" : "archive",
    name: `ledger_${index % 10_000}`,
  }));
  const columns = tables.flatMap(({ schema, name: table }) =>
    Array.from({ length: 20 }, (_, i) => ({
      schema,
      table,
      name: `field_${i}`,
      data_type: schema === "sales" ? "text" : "integer",
    })),
  );
  const registry: SqlObjectRegistry = {
    schemas: ["sales", "archive"],
    tables,
    columns,
    views: [],
    functions: [],
    procedures: [],
  };
  const start = performance.now();
  prepareCompletions(registry);
  const prepareMs = performance.now() - start;
  const token = { qualifier: "e", word: "FIELD_19", startColumn: 10, endColumn: 18 };
  let sequence = 0;
  const inspect = () => {
    const name = `ledger_${9999 - (sequence++ % 1000)}`;
    const sql = `SELECT e.FIELD_19 FROM archive.${name} e`;
    const target = resolveSymbol(registry, token, sql, scopeAt(sql, 12));
    if (!target) throw new Error("missing column");
    expect(hoverMarkdown(registry, target)).toBe(`**archive.${name}.field_19** · integer`);
  };
  const hover = await measureScenario(inspect, 51);
  Bun.gc(true);
  const before = heapSize();
  for (let n = 0; n < 100; n++) inspect();
  Bun.gc(true);
  const retainedBytes = heapSize() - before;
  await reportScenario("sql-large-catalog-column-hover", {
    tables: tables.length,
    columns: columns.length,
    prepareMs,
    hover,
    retainedBytes,
  });
  expect(hover.p95Ms).toBeLessThan(3);
  expect(retainedBytes).toBeLessThan(2 * 1024 * 1024);
});

test("common prefixes stop reading a 100,000-item completion list once the result is settled", async () => {
  const items = Array.from({ length: 100_000 }, (_, i) => ({
    label: `${i < 100 ? "sales_" : ""}table_${i}`,
  }));
  const run = () => {
    const result = limitMatches(items, "tab", 300);
    expect(result.truncated).toBe(true);
    expect(result.items).toHaveLength(300);
    expect(result.items[0]).toBe(items[100]);
    expect(result.items[299]).toBe(items[399]);
  };
  const timing = await measureScenario(run, 31);
  let visited = 0;
  const counted = new Proxy(items, {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) visited++;
      return Reflect.get(target, key, receiver);
    },
  });
  limitMatches(counted, "tab", 300);
  await reportScenario("sql-common-prefix-limit", { ...timing, candidates: items.length, visited });
  expect(visited).toBe(400);
  expect(timing.p95Ms).toBeLessThan(3);
});

test("large PostgreSQL and Oracle catalogs build in interruptible slices and reuse metadata arrays", async () => {
  const { prepareCompletionSlice, cancelCompletionPreparation } = await import(
    "../src/lib/sql-intellisense"
  );
  for (const dialect of ["postgres", "oracle"] as const) {
    const tables = Array.from({ length: 20000 }, (_, i) => ({
      schema: i < 10000 ? "SALES" : "ARCHIVE",
      name: `LEDGER_${i % 10000}`,
    }));
    const columns = tables.flatMap(({ schema, name: table }) =>
      Array.from({ length: 20 }, (_, i) => ({
        schema,
        table,
        name: `FIELD_${i}`,
        data_type: schema === "SALES" ? "INTEGER" : "TEXT",
      })),
    );
    const registry: SqlObjectRegistry = {
      schemas: ["SALES", "ARCHIVE"],
      tables,
      columns,
      views: [],
      functions: [],
      procedures: [],
      dialect,
    };
    expect(prepareCompletionSlice(registry)).toBe(false);
    cancelCompletionPreparation(registry);
    const times: number[] = [];
    let ready = false;
    do {
      const start = performance.now();
      ready = prepareCompletionSlice(registry);
      times.push(performance.now() - start);
      if (!ready) await new Promise((resolve) => setTimeout(resolve, 0));
    } while (!ready);
    times.sort((a, b) => a - b);
    const sliceP95 = times[Math.ceil(times.length * 0.95) - 1];
    expect(
      suggestCompletions(registry, "SELECT ", "SELECT ").find((s) => s.label === "FIELD_19")
        ?.detail,
    ).toBe("INTEGER | TEXT · 20000 Tabellen");
    const cold: number[] = [];
    for (let n = 0; n < 23; n++) {
      const fresh = { ...registry, tables: [...tables], columns: [...columns] };
      Bun.gc(true);
      const start = performance.now();
      prepareCompletions(fresh);
      if (n >= 2) cold.push(performance.now() - start);
    }
    cold.sort((a, b) => a - b);
    const reuse = await measureScenario(() => prepareCompletions({ ...registry }), 21);
    Bun.gc(true);
    const before = heapSize();
    for (let i = 0; i < 20; i++) prepareCompletions({ ...registry });
    Bun.gc(true);
    const retained = heapSize() - before;
    await reportScenario(`catalog-sliced-${dialect}`, {
      tables: 20000,
      columns: 400000,
      coldMedian: cold[10],
      coldP95: cold[19],
      slices: times.length,
      sliceMedian: times[times.length >> 1],
      sliceP95,
      reuse,
      retained,
    });
    expect(cold[19]).toBeLessThan(80);
    expect(times.length).toBeGreaterThan(1);
    expect(sliceP95).toBeLessThan(15);
    expect(reuse.p95Ms).toBeLessThan(6);
    expect(retained).toBeLessThan(4 * 1024 * 1024);
  }
}, 30000);

test("keystrokes stay below one frame with 5,000 tables and 250,000 columns", async () => {
  const usedMb = () => {
    Bun.gc(true);
    return heapSize() / 1_048_576;
  };
  const tables: TableInfo[] = Array.from({ length: 5000 }, (_, index) => ({
    schema: `schema_${index % 20}`,
    name: `table_${index}_${["orders", "customers", "items"][index % 3]}`,
  }));
  const columns: ColumnInfo[] = tables.flatMap((info, index) =>
    Array.from({ length: 50 }, (_, column) => ({
      schema: info.schema,
      table: info.name,
      name: column < 3 ? ["id", "created_at", "status"][column] : `col_${index}_${column}`,
      data_type: "text",
    })),
  );
  const registry: SqlObjectRegistry = {
    schemas: [],
    tables,
    views: [],
    columns,
    functions: [],
    procedures: [],
    dialect: "postgres",
  };
  const snippets = [{ shortcut: "sel", name: "Select", body: "SELECT 1" }];
  const query = "SELECT o.id FROM schema_1.table_1_customers o WHERE ";
  const before = usedMb();
  prepareCompletions(registry);
  const words = ["c", "cu", "cus", "cust", "customer", "xyzq", "t1o", "created"];
  const runs: Record<string, number> = {};
  for (const word of words) {
    const typed = await measureScenario(() => {
      const items = suggestCompletions(registry, query + word, query + word, snippets);
      expect(limitMatches(items, word, 300).items.length).toBeLessThanOrEqual(300);
    }, 15);
    runs[word] = typed.p95Ms;
  }
  const retainedMb = usedMb() - before;
  const slowestP95Ms = Math.max(...Object.values(runs));
  await reportScenario("completion-250k-columns", {
    tables: tables.length,
    columns: columns.length,
    keystrokeP95Ms: runs,
    retainedMb,
    budgets: { slowestP95Ms: 16, retainedMb: 45 },
  });
  expect(slowestP95Ms).toBeLessThan(16);
  expect(retainedMb).toBeLessThan(45);
  const items = suggestCompletions(registry, query, query, snippets);
  expect(suggestCompletions(registry, query, query, snippets)).toBe(items);
  expect(items.findLast((item) => item.label === "created_at")).toMatchObject({
    kind: "column",
    detail: "text · 4999 Tabellen",
    insertText: "created_at",
  });
});

test("identifiers whose lower case is longer than the original do not break completion", () => {
  const items = [{ label: "xİ" }, { label: "İstanbul" }, { label: "\u212Aelvin" }];
  expect(limitMatches(items, "i", 10).items).toEqual([{ label: "xİ" }, { label: "İstanbul" }]);
  expect(limitMatches([{ label: "İx" }, ...items], "x", 10).items).toEqual([{ label: "xİ" }]);
  expect(limitMatches(items, "k", 10).items).toEqual([{ label: "\u212Aelvin" }]);
});
