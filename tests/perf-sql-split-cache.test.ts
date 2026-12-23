import { heapStats } from "bun:jsc";
import { expect, test } from "bun:test";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import { statementBounds } from "../src/lib/sql-intellisense";
import {
  type SqlSplitOptions,
  splitSqlStatements,
  statementAtOffset,
} from "../src/lib/sql-statements";

const STATEMENTS = 10_000;
const NOTE = "Lorem ipsum dolor sit amet; ".repeat(12);
const dump = Array.from(
  { length: STATEMENTS },
  (_, index) =>
    `INSERT INTO app.orders (id, customer, note) VALUES (${index}, 'Kunde O''Neil ${index}', '${NOTE}');`,
).join("\n");
const filler = "SELECT 'fuellung' FROM t;\n".repeat(500);
let unrelated = 0;

function forgetEditBase(dialect: string, options?: SqlSplitOptions) {
  splitSqlStatements(`-- ${unrelated++}\n${"x ".repeat(10_000)}`, dialect, options);
}

function splitFresh(sql: string, dialect: string, options?: SqlSplitOptions) {
  forgetEditBase(dialect, options);
  return splitSqlStatements(`${sql} `, dialect, options);
}

function splitAfterEdit(before: string, after: string, dialect: string, options?: SqlSplitOptions) {
  splitSqlStatements(before, dialect, options);
  return splitSqlStatements(after, dialect, options);
}

test("editing a 5 MB dump reuses all untouched statements", async () => {
  expect(dump.length).toBeGreaterThan(4_000_000);
  let edits = 0;
  let text = dump;
  const type = () => {
    const at = Math.floor(dump.length * 0.6) + edits++;
    text = `${text.slice(0, at)}x${text.slice(at)}`;
    return text;
  };
  const fresh = await measureScenario(() => {
    expect(splitFresh(type(), "postgres").statements).toHaveLength(STATEMENTS);
  }, 15);
  splitSqlStatements(text, "postgres");
  const edited = await measureScenario(() => {
    expect(splitSqlStatements(type(), "postgres").statements).toHaveLength(STATEMENTS);
  }, 15);
  const repeated = await measureScenario(() => {
    splitSqlStatements(text, "postgres");
    statementAtOffset(text, text.length >> 1, "postgres");
    statementBounds(text, text.length >> 1, "postgres");
  }, 15);
  const incremental = splitSqlStatements(type(), "postgres");
  expect(incremental).toEqual(splitFresh(text, "postgres"));
  const budgets = { editedP95Ms: 40, repeatedP95Ms: 5 };
  await reportScenario("sql-split-incremental", {
    statements: STATEMENTS,
    sqlCharacters: dump.length,
    fresh,
    edited,
    repeated,
    budgets,
  });
  expect(edited.medianMs).toBeLessThan(fresh.medianMs);
  expect(edited.p95Ms).toBeLessThan(budgets.editedP95Ms);
  expect(repeated.p95Ms).toBeLessThan(budgets.repeatedP95Ms);
});

test("statement bounds near the start do not scan the rest of the script", async () => {
  const early = await measureScenario(() => {
    statementBounds(`${dump}-- ${unrelated++}`, 100, "postgres");
  }, 15);
  await reportScenario("sql-statement-bounds-early-exit", { early, budgets: { p95Ms: 15 } });
  expect(early.p95Ms).toBeLessThan(15);
  expect(statementBounds("SELECT 1;", 40, "postgres")).toEqual({ start: 9, end: 9 });
});

test("incremental splits match full splits when an edit changes how later text is read", () => {
  const cases: [string, string, string, SqlSplitOptions?][] = [
    ["oracle", "BEGIN x; END;\nSELECT 1;\n/\n", "BEGIN x; END;\n\n/\n", { slashRuns: true }],
    ["oracle", "SELECT 1;\nEXEC p(1)\nSELECT 5;\n", "SELECT 1;EXEC p(1)\nSELECT 5;\n"],
    [
      "mysql",
      "DELIMITER ;;\nSELECT 0;;\nSELECT 1; SELECT 2;;\nDELIMITER ;\n",
      "SELECT 0;;\nSELECT 1; SELECT 2;;\nDELIMITER ;\n",
    ],
    [
      "mysql",
      "/*!40101 SELECT 1;\nSELECT 2 */* 3; SELECT 4 */;\n",
      "SELECT 1;\nSELECT 2 */* 3; SELECT 4 */;\n",
    ],
    [
      "oracle",
      "BEGIN x; END;\n/\n/\nSELECT 2;\n",
      "SELECT 1;\n/\nSELECT 2;\n",
      { slashRuns: true },
    ],
    ["postgres", "SELECT 1;\nSELECT 2;\n", "SELECT '1;\nSELECT 2;\n"],
    ["postgres", "SELECT $$ a; $$;\nSELECT 2;\n", "SELECT $$ a; ;\nSELECT 2;\n"],
    ["postgres", "SELECT 1\n\nSELECT 2;\n", "SELECT 1\nSELECT 2;\n", { blankLines: true }],
  ];
  for (const [dialect, one, two, options] of cases)
    for (const [before, after] of [
      [one, two],
      [two, one],
    ]) {
      const next = filler + after + filler;
      const incremental = splitAfterEdit(filler + before + filler, next, dialect, options);
      expect(incremental).toEqual(splitFresh(next, dialect, options));
    }
});

test("random edits never diverge from a full split", () => {
  let seed = 4711;
  const random = (limit: number) => {
    seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
    return Math.floor((seed / 0x7fffffff) * limit);
  };
  const units = [
    "SELECT a, 'x;y' FROM t;\n",
    "BEGIN x; END;\n/\n",
    "EXEC p(1)\n",
    "PROMPT hallo\n",
    "DELIMITER ;;\n",
    "SELECT 1; SELECT 2;;\n",
    "DELIMITER ;\n",
    "/*!40101 SET a=1 */;\n",
    "-- kommentar; x\n",
    "CREATE FUNCTION f() RETURNS int AS $x$ select 1; $x$ LANGUAGE sql;\n",
    "SELECT 2\n\n",
  ];
  const inserts = ["", "x", ";", "'", "--", "/*", "*/", "\n", "\n/\n", "$x$", ";;"];
  for (const dialect of ["postgres", "oracle", "mysql", "sqlite"]) {
    let sql = "";
    while (sql.length < 11_000) sql += units[random(units.length)];
    splitSqlStatements(sql, dialect);
    for (let step = 0; step < 60; step++) {
      const at = random(sql.length);
      const cut = random(3) === 0 ? sql.indexOf("\n", at) - at + 1 : random(4);
      const next = sql.slice(0, at) + inserts[random(inserts.length)] + sql.slice(at + cut);
      if (next.length < 10_100) break;
      const incremental = splitAfterEdit(sql, next, dialect);
      expect(incremental).toEqual(splitFresh(next, dialect));
      sql = next;
    }
  }
});

async function splitSixScripts(round: number) {
  for (let index = 0; index < 6; index++) {
    splitSqlStatements(`${dump}\n-- ${round}.${index}`, `sqlite${index}`);
    await Bun.sleep(0);
  }
}

test("the split cache keeps only the latest script and lets go of it when idle", async () => {
  const usedMb = () => {
    Bun.gc(true);
    const stats = heapStats();
    return (stats.heapSize + stats.extraMemorySize) / 1_048_576;
  };
  const realSetTimeout = globalThis.setTimeout;
  let release: (() => void) | undefined;
  globalThis.setTimeout = ((run: () => void, delay: number) => {
    if (delay !== 10_000) return realSetTimeout(run, delay);
    release = run;
    return realSetTimeout(() => undefined, 0);
  }) as typeof setTimeout;
  try {
    splitSqlStatements(filler, "postgres");
    await Bun.sleep(0);
    const before = usedMb();
    let busyMb = 0;
    let idleMb = Number.POSITIVE_INFINITY;
    let rounds = 0;
    while (rounds < 12 && idleMb >= 1) {
      await splitSixScripts(rounds++);
      busyMb = Math.max(busyMb, usedMb() - before);
      release?.();
      await Bun.sleep(1);
      idleMb = usedMb() - before;
    }
    await reportScenario("sql-split-cache-memory", {
      scripts: 6,
      scriptMb: dump.length / 1_048_576,
      rounds,
      busyMb,
      idleMb,
      budgets: { busyMb: 16, idleMb: 1 },
    });
    expect(release).toBeDefined();
    expect(busyMb).toBeLessThan(16);
    expect(idleMb).toBeLessThan(1);
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});

test("edits in many different statements do not keep old script versions alive", async () => {
  const usedMb = () => {
    Bun.gc(true);
    const stats = heapStats();
    return (stats.heapSize + stats.extraMemorySize) / 1_048_576;
  };
  splitSqlStatements(filler, "postgres");
  await Bun.sleep(0);
  const before = usedMb();
  let text = dump;
  let latest = splitSqlStatements(text, "postgres");
  for (let edit = 1; edit <= 40; edit++) {
    const at = text.indexOf("Kunde", Math.floor((text.length * edit) / 42));
    text = Buffer.from(`${text.slice(0, at)}x${text.slice(at)}`).toString("latin1");
    latest = splitSqlStatements(text, "postgres");
    await Bun.sleep(0);
  }
  const retainedMb = usedMb() - before;
  await reportScenario("sql-split-edit-memory", {
    edits: 40,
    scriptMb: dump.length / 1_048_576,
    retainedMb,
    budgets: { retainedMb: 24 },
  });
  expect(latest.statements).toHaveLength(STATEMENTS);
  expect(retainedMb).toBeLessThan(24);
});
