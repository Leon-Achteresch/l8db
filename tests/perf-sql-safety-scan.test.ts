import { expect, test } from "bun:test";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import { deriveDmlPreview, needsDmlPreview } from "../src/lib/dml-preview/derive";
import { analyzedSql, scriptPolicyIssue, writesData } from "../src/lib/sql-safety";
import {
  isTransactionalStatement,
  opensManagedTransaction,
  summarizeStatement,
} from "../src/lib/sql-statements";
import { bindNames } from "../src/lib/sql-statements/sqlplus";

const STATEMENTS = 10_000;
const reads = Array.from(
  { length: STATEMENTS },
  (_, index) =>
    `SELECT o.id, c.name FROM app.orders o JOIN app.customers c ON c.id = o.customer_id WHERE o.id = ${index} AND o.status IN ('open', 'done');`,
).join("\n");
const inserts = Array.from(
  { length: STATEMENTS },
  (_, index) =>
    `INSERT INTO app.orders (id, name, note) VALUES (${index}, 'Kunde', '${"Lorem ipsum; ".repeat(20)}');`,
).join("\n");

let revision = 0;
const fresh = (sql: string) => `${sql}\n-- ${revision++}`;

test("safety checks before a run read only the words they need on 10,000 statements", async () => {
  const checks = {
    analyzedSql: await measureScenario(() => {
      analyzedSql(fresh(reads), "postgres");
    }),
    writesDataReads: await measureScenario(() => {
      expect(writesData(fresh(reads), "postgres")).toBe(false);
    }),
    scriptPolicy: await measureScenario(() => {
      expect(scriptPolicyIssue(fresh(reads), "postgres", true)).toBeNull();
    }),
    needsDmlPreview: await measureScenario(() => {
      expect(needsDmlPreview(fresh(inserts), "postgres")).toBe(false);
    }),
    deriveDmlPreview: await measureScenario(() => {
      expect(deriveDmlPreview(fresh(inserts), "postgres")).toBeNull();
    }),
  };
  const budgets = { analyzedSqlP95Ms: 10, scanP95Ms: 90 };
  await reportScenario("sql-safety-preflight", {
    statements: STATEMENTS,
    readCharacters: reads.length,
    insertCharacters: inserts.length,
    checks,
    budgets,
  });
  expect(checks.analyzedSql.p95Ms).toBeLessThan(budgets.analyzedSqlP95Ms);
  expect(checks.writesDataReads.p95Ms).toBeLessThan(budgets.scanP95Ms);
  expect(checks.scriptPolicy.p95Ms).toBeLessThan(budgets.scanP95Ms);
  expect(checks.needsDmlPreview.p95Ms).toBeLessThan(budgets.scanP95Ms);
  expect(checks.deriveDmlPreview.p95Ms).toBeLessThan(budgets.scanP95Ms);
});

test("fast paths still find the one relevant statement at the end", () => {
  expect(writesData(`${reads}\nWITH x AS (DELETE FROM t RETURNING *) SELECT 1`, "postgres")).toBe(
    true,
  );
  expect(writesData(`${reads}\nSELECT * INTO copy FROM t`, "mssql")).toBe(true);
  expect(writesData("SELECT 'insert into', \"update\" FROM t", "postgres")).toBe(false);
  expect(writesData("SELECT 1INSERT INTO t VALUES (1)", "postgres")).toBe(true);
  expect(analyzedSql("EXPLAIN ANALYZE DELETE FROM t", "postgres")).toContain("DELETE FROM t");
  expect(scriptPolicyIssue(`${reads}\nCOMMIT;`, "postgres", true)).not.toBeNull();
  expect(scriptPolicyIssue("SET x = 1, autocommit = 0", "mysql", true)).not.toBeNull();
  expect(scriptPolicyIssue("SELECT 1; IF 1 = 1 ROLLBACK", "mssql", true)).not.toBeNull();
  expect(needsDmlPreview(`${inserts}\nINSERT INTO t SELECT * FROM u`, "postgres")).toBe(true);
  expect(needsDmlPreview("INSERT INTO t WITH x AS (SELECT 1) SELECT * FROM x", "postgres")).toBe(
    true,
  );
});

test("comments, parentheses and doubled quotes are classified in linear time", async () => {
  const comments = "/* SELECT 1; */ ".repeat(5000);
  const parentheses = `${"(  ".repeat(5000)}1`;
  const quotes = `BEGIN DBMS_OUTPUT.PUT_LINE('${"a''".repeat(5000)}b'); x := 1; END;`;
  const scan = await measureScenario(() => {
    summarizeStatement(comments);
    isTransactionalStatement(comments, "postgres");
    isTransactionalStatement(parentheses, "postgres");
    opensManagedTransaction(quotes, "oracle");
  }, 5);
  await reportScenario("sql-classification-linear", { scan, budgets: { p95Ms: 200 } });
  expect(scan.p95Ms).toBeLessThan(200);
  expect(summarizeStatement("/* a */ -- b\n (select 1)").kind).toBe("SELECT");
  expect(summarizeStatement('/* a */ "x"').kind).toBe("SQL");
  expect(opensManagedTransaction("BEGIN DBMS_OUTPUT.PUT_LINE('it''s'); END;", "oracle")).toBe(
    false,
  );
  expect(opensManagedTransaction(quotes, "oracle")).toBe(true);
});

test("bind variables in a 1 MB block are collected without per-character allocations", async () => {
  const line = "  IF v_name IS NULL THEN q := 'a:b'; END IF; -- :kommentar\n";
  const block = `BEGIN\n${line.repeat(17_000)}:p_out := :p_in || q'[:nein]' || ":auch_nicht"; END;`;
  const scan = await measureScenario(() => {
    expect(bindNames(block)).toEqual(["P_OUT", "P_IN"]);
  });
  await reportScenario("sqlplus-bind-names", {
    characters: block.length,
    scan,
    budgets: { p95Ms: 40 },
  });
  expect(block.length).toBeGreaterThan(1_000_000);
  expect(scan.p95Ms).toBeLessThan(40);
});
