import { expect, test } from "bun:test";
import { formatOptions, formatProblem } from "../src/lib/oracle-format";

const iso = { kind: "oracle", dateFormat: null } as const;
const german = { kind: "oracle", dateFormat: "de" } as const;

test("only a German Oracle connection sends the German format", () => {
  const sql = "SELECT * FROM ORDERS WHERE CREATED > '24.12.2026'";
  expect(formatOptions(german, sql)).toEqual({ germanFormat: true });
  expect(formatOptions(iso, sql)).toEqual({});
  expect(formatOptions({ kind: "postgres", dateFormat: "de" }, sql)).toEqual({});
  expect(formatOptions(null, sql)).toEqual({});
});

test("a bare ISO literal keeps the ISO format, a typed one does not", () => {
  expect(formatOptions(german, "WHERE d > '2010-11-05'")).toEqual({});
  expect(formatOptions(german, "WHERE d > '2010-11-05 10:00:00'")).toEqual({});
  expect(formatOptions(german, "WHERE d > DATE '2010-11-05'")).toEqual({ germanFormat: true });
  expect(formatOptions(german, "WHERE d > TO_DATE('2010-11-05', 'YYYY-MM-DD')")).toEqual({
    germanFormat: true,
  });
});

test("comments, quoted text and binds are told apart from date literals", () => {
  const on = { germanFormat: true } as const;
  expect(
    formatOptions(german, "-- seit '2020-01-01'\nDELETE FROM T WHERE d > '01.01.2020'"),
  ).toEqual(on);
  expect(formatOptions(german, "/* '2020-01-01' */ SELECT q'['2020-01-01']' FROM dual")).toEqual(
    on,
  );
  expect(formatOptions(german, "WHERE label = 'Due Date' AND d > '2010-11-05'")).toEqual({});
  for (const iso of ["2010/11/05", "20101105", "20101105103000", "2010.11.05"])
    expect(formatOptions(german, `WHERE d > '${iso}'`)).toEqual({});
  expect(formatOptions(german, "WHERE d > :1", ["2010-11-05", null])).toEqual({});
  expect(formatOptions(german, "WHERE d > :1", ["05.11.2010"])).toEqual(on);
});

test("both formats in one statement are refused instead of misread", () => {
  expect(() =>
    formatOptions(german, "DELETE FROM T WHERE d > '01.01.2020' AND e < '2010-11-05'"),
  ).toThrow("Nicht ausgeführt");
  expect(() =>
    formatOptions(german, "WHERE d > '01.01.2020' AND e < :1", ["2010-11-05"]),
  ).toThrow();
  expect(formatOptions(iso, "WHERE d > '01.01.2020' AND e < '2010-11-05'")).toEqual({});
});

test("a rewrite only runs by itself when it is unambiguous and reads", () => {
  const problem = (sql: string, error = "ORA-01843: x") => formatProblem(iso, sql, error);
  const two = problem("INSERT INTO T (note, d) VALUES ('24.12.2026', '24.12.2026')");
  expect(two?.run).toBe(false);
  expect(problem("DELETE FROM T WHERE d < '24.12.2026'")?.run).toBe(false);
  const negative = problem("SELECT * FROM T WHERE n = n -'-1,5'", "ORA-01722: x");
  expect(negative?.fixed).toBe("SELECT * FROM T WHERE n = n -(-1.5)");
});

test("the user's own session settings are left alone", () => {
  expect(formatOptions(german, " alter session set nls_date_format = 'DD.MM.YY'")).toEqual({});
  expect(formatOptions(german, "-- x\nALTER SESSION SET NLS_DATE_FORMAT = 'DD.MM.YY'")).toEqual({});
  expect(formatOptions(german, "BEGIN DBMS_SESSION.SET_NLS('A', 'B'); END;")).toEqual({});
  expect(formatOptions(german, "-- alter session\nSELECT 1 FROM dual")).toEqual({
    germanFormat: true,
  });
});

test("a German date is explained and rewritten as a real date", () => {
  expect(
    formatProblem(
      iso,
      "SELECT * FROM T WHERE d > '24.12.2026'",
      "ORA-01861: literal does not match",
    ),
  ).toEqual({
    literal: "24.12.2026",
    expected: "2026-12-24",
    canSwitch: true,
    fixed: "SELECT * FROM T WHERE d > DATE '2026-12-24'",
    run: true,
  });
  expect(formatProblem(iso, "d > '1.2.26 9:05'", "ORA-01830: x")?.fixed).toBe(
    "d > TIMESTAMP '2026-02-01 09:05:00'",
  );
});

test("typed literals, impossible days and other errors are not touched", () => {
  expect(formatProblem(iso, "d > TO_DATE('24.12.2026', 'DD.MM.YYYY')", "ORA-01843: x")).toBeNull();
  expect(formatProblem(iso, "d > '31.02.2026'", "ORA-01843: x")).toBeNull();
  expect(formatProblem(iso, "d > '24.12.2026'", "ORA-00942: x")).toBeNull();
  expect(formatProblem({ kind: "mysql" }, "d > '24.12.2026'", "ORA-01861: x")).toBeNull();
});

test("a German number is explained and rewritten", () => {
  expect(
    formatProblem(iso, "SELECT * FROM T WHERE n = '1,5'", "ORA-01722: invalid number"),
  ).toEqual({
    literal: "1,5",
    expected: "1.5",
    canSwitch: true,
    fixed: "SELECT * FROM T WHERE n = 1.5",
    run: true,
  });
});

test("a 1 MB statement is checked without a noticeable pause", () => {
  const sql = "SELECT 'a''b', DATE '2026-12-24' FROM ORDERS WHERE d > '24.12.2026' -- '\n".repeat(
    14_000,
  );
  const samples = Array.from({ length: 20 }, () => {
    const started = performance.now();
    formatOptions(german, sql);
    formatProblem(iso, sql, "ORA-01861: x");
    return performance.now() - started;
  }).sort((a, b) => a - b);
  console.log(
    `oracle-format 1 MB: median ${samples[10].toFixed(1)} ms, p95 ${samples[18].toFixed(1)} ms`,
  );
  expect(samples[10]).toBeLessThan(100);
  expect(samples[18]).toBeLessThan(250);
});
