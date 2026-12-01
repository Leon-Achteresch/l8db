import { expect, test } from "bun:test";
import { parseDashboard, serializeDashboard } from "../src/lib/dashboard-file";
import {
  actionKey,
  actionProblem,
  actionSql,
  boundedApprovals,
  type Dashboard,
  type DashboardAction,
  type DashboardVariable,
  fixedParams,
  formProblems,
  initialValues,
  MAX_ACTIONS,
  paramsFromSql,
  rowActionsOf,
  sanitizeActions,
  templateProblem,
} from "../src/lib/dashboards";

const NO_SCOPE = { variables: [], values: {} };

const status: DashboardAction = {
  id: "status",
  name: "Status setzen",
  sql: "UPDATE tickets SET status = {{status}}, note = {{note}} WHERE id = {{id}}",
  params: [
    { name: "id", type: "number" },
    { name: "status", type: "select", options: ["offen", "erledigt"] },
    { name: "note", type: "text", optional: true },
  ],
};

const entry: DashboardAction = {
  id: "neu",
  name: "Neues Ticket",
  sql: "INSERT INTO tickets (title, due, priority) VALUES ({{title}}, {{due}}, {{priority}});",
  params: [
    { name: "title" },
    { name: "due", type: "date" },
    { name: "priority", type: "number", default: "2" },
  ],
};

test("ticket board: row values fill matching params and literals are quoted per dialect", () => {
  const row = { ID: 42, Status: "offen", title: "Drucker" };
  expect([...fixedParams(status, row, "postgres")]).toEqual(["id"]);
  expect([
    ...fixedParams(
      { ...status, sql: "DELETE FROM tickets WHERE id = {{id}} AND status = {{status}}" },
      row,
    ),
  ]).toEqual(["id", "status"]);
  expect([
    ...fixedParams(
      {
        ...status,
        sql: "UPDATE tickets SET status = {{status}} WHERE id = {{id}} AND status <> {{status}}",
      },
      row,
    ),
  ]).toEqual(["id", "status"]);
  expect([
    ...fixedParams(
      { ...status, sql: "INSERT INTO log (ticket, status) VALUES ({{id}}, {{status}})" },
      row,
    ),
  ]).toEqual(["id", "status"]);
  const values = { ...initialValues(status, row), status: "erledigt", note: "O'Brien \\ ok" };
  expect(values.id).toBe("42");
  expect(actionSql(status, values, NO_SCOPE, "postgres")).toBe(
    "UPDATE tickets SET status = 'erledigt', note = E'O''Brien \\\\ ok' WHERE id = 42",
  );
  expect(actionSql(status, values, NO_SCOPE, "mysql")).toContain(
    "note = CONCAT('O''Brien ', CHAR(92 USING utf8mb4), ' ok')",
  );
  expect(actionSql(status, { ...values, note: "" }, NO_SCOPE, "postgres")).toContain("note = NULL");
});

test("entry form: dates, numbers and defaults become typed literals", () => {
  const values = initialValues(entry, null);
  expect(values).toEqual({ title: "", due: "", priority: "2" });
  expect(formProblems(entry, values)).toEqual({ title: "Pflichtfeld", due: "Pflichtfeld" });
  const filled = { title: "Neu", due: "2026-12-24", priority: "3" };
  expect(formProblems(entry, filled)).toEqual({});
  expect(actionSql(entry, filled, NO_SCOPE, "postgres")).toBe(
    "INSERT INTO tickets (title, due, priority) VALUES ('Neu', '2026-12-24', 3)",
  );
  expect(actionSql(entry, filled, NO_SCOPE, "oracle")).toContain("DATE '2026-12-24'");
  expect(formProblems(entry, { ...filled, due: "24.12.2026", priority: "drei" })).toEqual({
    due: "Datum JJJJ-MM-TT erwartet",
    priority: "Zahl erwartet",
  });
  expect(formProblems(status, { id: "1", status: "weg", note: "" })).toEqual({
    status: "Wert aus der Liste wählen",
  });
});

test("injection through a value stays inside one quoted literal", () => {
  const values = { id: "1", status: "offen", note: "x'); DROP TABLE tickets; --" };
  const sql = actionSql(status, values, NO_SCOPE, "postgres");
  expect(sql).toContain("'x''); DROP TABLE tickets; --'");
  expect(actionProblem(sql, "postgres")).toBeNull();
  expect(actionSql(status, { ...values, id: "1 OR 1=1" }, NO_SCOPE, "postgres")).toContain(
    "WHERE id = NULL",
  );
});

test("dashboard filters fill placeholders and params shadow filters with the same name", () => {
  const filters: DashboardVariable[] = [
    { id: "m", name: "mandant", label: "Mandant", type: "text", defaultValue: "A" },
    { id: "s", name: "status", label: "Status", type: "text", defaultValue: "alt" },
  ];
  const cleanup: DashboardAction = {
    id: "c",
    name: "Aufräumen",
    sql: "DELETE FROM sessions WHERE mandant = {{mandant}} AND status = {{status}}",
    params: [{ name: "status" }],
  };
  expect(templateProblem(cleanup, filters, "postgres")).toBeNull();
  expect(
    actionSql(
      cleanup,
      { status: "tot" },
      { variables: filters, values: { mandant: "B" } },
      "postgres",
    ),
  ).toBe("DELETE FROM sessions WHERE mandant = 'B' AND status = 'tot'");
  expect(
    templateProblem({ ...cleanup, sql: `${cleanup.sql} AND x = {{fehlt}}` }, filters, "postgres"),
  ).toBe("Unbekannter Platzhalter {{fehlt}}");
  expect(paramsFromSql(cleanup.sql, filters)).toEqual([]);
  expect(
    paramsFromSql("UPDATE t SET a = {{a}} WHERE id = {{id}}", filters, [
      { name: "id", type: "number" },
    ]),
  ).toEqual([
    { name: "a", type: "text" },
    { name: "id", type: "number" },
  ]);
});

test("only one guarded write statement is accepted", () => {
  const cases: [string, string | null][] = [
    ["UPDATE t SET a = 1 WHERE id = 2", null],
    ["DELETE FROM t WHERE id = 2", null],
    ["INSERT INTO t (a) VALUES (1)", null],
    ["INSERT INTO t (a) SELECT a FROM s", null],
    ["MERGE INTO t USING s ON (t.id = s.id) WHEN MATCHED THEN UPDATE SET a = s.a", null],
    ["SELECT * FROM t", "Aktionen führen nur INSERT, UPDATE, DELETE oder MERGE aus."],
    ["DROP TABLE t", "Aktionen führen nur INSERT, UPDATE, DELETE oder MERGE aus."],
    ["TRUNCATE t", "Aktionen führen nur INSERT, UPDATE, DELETE oder MERGE aus."],
    ["UPDATE t SET a = 1", "UPDATE braucht eine WHERE-Bedingung."],
    ["DELETE FROM t", "DELETE braucht eine WHERE-Bedingung."],
    ["UPDATE t SET a = (SELECT b FROM s WHERE s.id = 1)", "UPDATE braucht eine WHERE-Bedingung."],
    ["DELETE FROM t WHERE id = 1; DROP TABLE t", "Eine Aktion führt genau eine Anweisung aus."],
    ["", "Eine Aktion führt genau eine Anweisung aus."],
  ];
  for (const [sql, problem] of cases) expect(actionProblem(sql, "postgres")).toBe(problem);
  const tsql: [string, string | null][] = [
    [
      "UPDATE t SET a = 1 WHERE id = 1 DELETE FROM t",
      "Eine Aktion führt genau eine Anweisung aus.",
    ],
    [
      "UPDATE t SET a = 1 WHERE id = 1 EXEC('DROP TABLE t')",
      "Eine Aktion führt genau eine Anweisung aus.",
    ],
    [
      "UPDATE t SET a = 'x\\' WHERE id = 1 DELETE FROM t --'",
      "Eine Aktion führt genau eine Anweisung aus.",
    ],
    ["INSERT INTO t (a) SELECT a FROM s", null],
    [
      "MERGE t USING s ON t.id = s.id WHEN MATCHED THEN UPDATE SET a = s.a WHEN NOT MATCHED THEN INSERT (a) VALUES (s.a)",
      null,
    ],
  ];
  for (const [sql, problem] of tsql) expect(actionProblem(sql, "mssql")).toBe(problem);
  expect(
    actionProblem("INSERT INTO t (a) VALUES (1) ON CONFLICT (a) DO UPDATE SET a = 2", "postgres"),
  ).toBeNull();
});

test("approval keys bind connection, database and the exact SQL text", () => {
  const key = actionKey("c1", "app", status);
  expect(actionKey("c1", "app", { sql: ` ${status.sql}\n` })).toBe(key);
  expect(actionKey("c2", "app", status)).not.toBe(key);
  expect(actionKey("c1", null, status)).not.toBe(key);
  expect(actionKey("c1", "app", { sql: status.sql.replace("{{id}}", "{{id}} OR 1=1") })).not.toBe(
    key,
  );
  const approvals = Object.fromEntries(Array.from({ length: 700 }, (_, i) => [`k${i}`, i]));
  const bounded = boundedApprovals(approvals);
  expect(Object.keys(bounded)).toHaveLength(500);
  expect(bounded.k699).toBe(699);
  expect(bounded.k199).toBeUndefined();
});

test("untrusted action lists are sanitized and capped", () => {
  const raw = [
    status,
    { ...status, name: "Doppelte id" },
    { id: "x", name: "", sql: "DELETE FROM t WHERE id = 1" },
    { id: "y", name: "Ohne SQL" },
    "text",
    {
      id: "z",
      name: "Params",
      sql: "DELETE FROM t WHERE id = {{id}}",
      params: [{ name: "id", type: "json" }, { name: "bad-name" }, null],
      danger: "ja",
    },
    ...Array.from({ length: 40 }, (_, i) => ({
      id: `a${i}`,
      name: `A${i}`,
      sql: "DELETE FROM t WHERE id = 1",
    })),
  ];
  const clean = sanitizeActions(raw);
  expect(clean).toHaveLength(MAX_ACTIONS);
  expect(clean[0]).toEqual(status);
  expect(clean[1]).toEqual({
    id: "z",
    name: "Params",
    sql: "DELETE FROM t WHERE id = {{id}}",
    params: [{ name: "id", type: "text" }],
  });
  expect(sanitizeActions({})).toEqual([]);
});

test("row action refs resolve by id or name and dashboard files keep actions", () => {
  const dashboard: Dashboard = {
    id: "d",
    connectionId: "c1",
    database: null,
    name: "Tickets",
    datasets: [],
    widgets: [],
    actions: [status, entry],
    refreshSec: 0,
    locked: true,
    createdAt: 1,
  };
  expect(rowActionsOf(dashboard, ["neu", "status setzen", "fehlt"]).map((a) => a.id)).toEqual([
    "neu",
    "status",
  ]);
  expect(rowActionsOf(dashboard, "neu")).toEqual([]);
  expect(rowActionsOf(dashboard, [1, "neu"]).map((a) => a.id)).toEqual(["neu"]);
  expect(rowActionsOf(dashboard, Array(10).fill("neu"))).toHaveLength(6);
  const file = parseDashboard(serializeDashboard(dashboard));
  expect(file.actions).toEqual([
    status,
    { ...entry, params: entry.params?.map((param) => ({ type: "text", ...param })) },
  ]);
  const tampered = JSON.parse(serializeDashboard(dashboard));
  tampered.actions.push({ id: "", name: "x", sql: "DELETE FROM t WHERE id = 1" });
  expect(parseDashboard(JSON.stringify(tampered)).actions).toHaveLength(2);
  expect(parseDashboard(serializeDashboard({ ...dashboard, actions: [] })).actions).toBeUndefined();
});
