import { describe, expect, test } from "bun:test";
import { stableMarkerKey } from "../src/lib/row-markers";
import { destructiveStatements, scriptPolicyIssue, writesData } from "../src/lib/sql-safety";

describe("destructive SQL confirmation", () => {
  test("finds destructive commands throughout scripts", () => {
    expect(
      destructiveStatements(
        "SELECT 1; DROP TABLE public.old; TRUNCATE public.logs; DELETE FROM users;",
        "postgres",
      ).map((entry) => entry.reason),
    ).toEqual(["Tabelle löschen", "Tabelle leeren", "DELETE ohne WHERE"]);
  });

  test("ignores keywords in literals, identifiers and comments", () => {
    expect(
      destructiveStatements(
        "SELECT 'DROP TABLE x; DELETE FROM y', \"TRUNCATE\"; /* DELETE; /* DROP TABLE x; */ */ -- TRUNCATE x;",
        "postgres",
      ),
    ).toEqual([]);
    expect(
      destructiveStatements(
        "CREATE FUNCTION f() RETURNS text AS $$ BEGIN RETURN 'DELETE FROM x'; END; $$ LANGUAGE plpgsql;",
        "postgres",
      ),
    ).toEqual([]);
    expect(destructiveStatements("SELECT q'[DELETE FROM x;]' FROM dual", "oracle")).toEqual([]);
  });

  test("a WHERE in a subquery does not protect an outer DELETE", () => {
    expect(
      destructiveStatements(
        "DELETE FROM t USING (SELECT * FROM x WHERE id = 2) s RETURNING t.*",
        "postgres",
      ),
    ).toHaveLength(1);
    expect(
      destructiveStatements("DELETE FROM t WHERE id IN (SELECT id FROM x)", "postgres"),
    ).toEqual([]);
  });

  test("detects unfiltered deletion inside a data-modifying CTE", () => {
    expect(
      destructiveStatements(
        "WITH deleted AS (DELETE FROM t RETURNING *) SELECT * FROM deleted WHERE id = 1",
        "postgres",
      ),
    ).toHaveLength(1);
  });

  test("does not interpret non-SQL query languages as SQL", () => {
    expect(destructiveStatements('{"find":"DROP TABLE"}', "mongodb")).toEqual([]);
    expect(destructiveStatements('GET "DELETE FROM t"', "redis")).toEqual([]);
  });
});

test("does not confuse grants and escaped literals with destructive commands", () => {
  expect(destructiveStatements("GRANT DELETE, TRUNCATE ON TABLE t TO user1", "postgres")).toEqual(
    [],
  );
  expect(destructiveStatements(String.raw`SELECT '\'; DELETE FROM t`, "postgres")).toHaveLength(1);
  expect(
    destructiveStatements(String.raw`SELECT 'a\'; DELETE FROM t; b'; SELECT 2`, "mysql"),
  ).toEqual([]);
});

test("managed scripts reject implicit commits and SQL transaction control", () => {
  expect(scriptPolicyIssue("CREATE TABLE t(id int)", "mysql", true)).toContain("implizitem Commit");
  expect(scriptPolicyIssue("CREATE TABLE t(id int)", "oracle", true)).toBeNull();
  expect(scriptPolicyIssue("CREATE TABLE t(id int)", "postgres", true)).toBeNull();
  expect(scriptPolicyIssue("COMMIT", "postgres", false)).toContain("Transaktionsbefehle");
  expect(scriptPolicyIssue("BEGIN NULL; END;\n/", "oracle", true)).toBeNull();
});

describe("stable row markers", () => {
  test("retains identity when row objects or values change", () => {
    expect(stableMarkerKey({ id: 7, name: "before" }, ["id"])).toBe(
      stableMarkerKey({ id: 7, name: "after" }, ["id"]),
    );
    expect(stableMarkerKey({ id: 7, tenant: "a" }, ["tenant", "id"])).not.toBe(
      stableMarkerKey({ id: 7, tenant: "b" }, ["tenant", "id"]),
    );
  });

  test("does not invent primary keys for arbitrary query results", () => {
    expect(stableMarkerKey({ id: 1 })).toBeUndefined();
    expect(stableMarkerKey({ __ctid__: "(0,2)" })).toBe("row:(0,2)");
  });
});

test("erkennt das Löschen von Datenbanken, Schemas, Spalten und NoSQL-Daten", () => {
  const reasons = (sql: string, dialect: string, strict = false) =>
    destructiveStatements(sql, dialect, { strict }).map((entry) => entry.reason);
  expect(reasons("DROP SCHEMA s CASCADE; DROP DATABASE prod", "postgres")).toEqual([
    "Schema löschen",
    "Datenbank löschen",
  ]);
  expect(reasons("ALTER TABLE t DROP COLUMN a", "postgres")).toEqual(["Spalte löschen"]);
  expect(reasons("ALTER TABLE t DROP a", "mysql")).toEqual(["Spalte oder Bestandteil löschen"]);
  expect(reasons("ALTER TABLE t ALTER COLUMN a DROP NOT NULL", "postgres")).toEqual([]);
  expect(reasons("db.users.deleteMany({})", "mongodb")).toEqual(["Dokumente löschen"]);
  expect(reasons("db.users.find({})", "mongodb")).toEqual([]);
  expect(reasons("GET a\nFLUSHALL", "redis")).toEqual(["Alle Schlüssel löschen"]);
  expect(reasons("DEL a", "redis")).toEqual([]);
  expect(reasons("DEL a", "redis", true)).toEqual(["Schlüssel löschen"]);
});

describe("UPDATE und DELETE ohne WHERE auf jeder Verbindung", () => {
  const reasons = (sql: string, dialect: string) =>
    destructiveStatements(sql, dialect).map((entry) => entry.reason);

  test.each([
    ["postgres", "update accounts set balance = 0"],
    ["postgres", "WITH s AS (SELECT id FROM src WHERE ok) UPDATE t SET a = 1"],
    ["postgres", "UPDATE t SET a = u.a FROM u"],
    ["postgres", "UPDATE t SET a = (SELECT max(b) FROM u WHERE u.id = 1)"],
    ["postgres", "UPDATE t SET note = 'WHERE id = 1' -- WHERE id = 1\n"],
    ["postgres", "UPDATE t SET a = 1 /* WHERE id = 1 */"],
    ["postgres", "UPDATE t SET a = 1 RETURNING (SELECT 1 WHERE true)"],
    ["postgres", "WITH d AS (UPDATE t SET a = 1 RETURNING id) SELECT * FROM d"],
    ["mysql", "UPDATE a JOIN b ON a.id = b.id SET a.x = b.x"],
    ["mysql", "UPDATE t SET a = 1 # WHERE id = 1"],
    ["mssql", "UPDATE TOP (10) dbo.t SET a = 1"],
    ["mssql", "WITH c AS (SELECT * FROM t) UPDATE c SET a = 1"],
    ["oracle", "UPDATE t SET note = q'[WHERE x]'"],
    ["oracle", "BEGIN\n  IF x THEN UPDATE t SET a = 1; END IF;\nEND;"],
    ["sqlite", "UPDATE OR REPLACE t SET a = 1"],
  ])("%s: %s", (dialect, sql) => {
    expect(reasons(sql, dialect)).toEqual(["UPDATE ohne WHERE"]);
  });

  test.each([
    ["postgres", "DELETE FROM t USING u"],
    ["postgres", "WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d"],
    ["mysql", "DELETE a, b FROM a JOIN b ON a.id = b.id"],
    ["mssql", "DELETE TOP (5) FROM t"],
    ["oracle", "DELETE t"],
  ])("%s: %s", (dialect, sql) => {
    expect(reasons(sql, dialect)).toEqual(["DELETE ohne WHERE"]);
  });

  test.each([
    ["postgres", "UPDATE t SET a = 1 WHERE id = 1"],
    ["postgres", "UPDATE t SET a = u.a FROM u WHERE t.id = u.id"],
    ["postgres", "UPDATE t SET a = 1 WHERE CURRENT OF c"],
    ["postgres", "WITH d AS (DELETE FROM t WHERE id = 1 RETURNING *) SELECT * FROM d"],
    ["postgres", "SELECT 'update t set a = 1' AS x"],
    ["postgres", 'SELECT update_count, "update" FROM t -- UPDATE t SET a = 1'],
    ["postgres", "SELECT * FROM t WHERE id = 1 FOR UPDATE SKIP LOCKED"],
    ["postgres", "SELECT * FROM t FOR NO KEY UPDATE"],
    ["postgres", "INSERT INTO t VALUES (1) ON CONFLICT (id) DO UPDATE SET a = excluded.a"],
    [
      "postgres",
      "ALTER TABLE t ADD FOREIGN KEY (u) REFERENCES u ON DELETE CASCADE ON UPDATE SET NULL",
    ],
    ["postgres", "CREATE POLICY p ON t FOR UPDATE USING (true)"],
    ["postgres", "CREATE TRIGGER g BEFORE INSERT OR UPDATE ON t FOR EACH ROW EXECUTE FUNCTION f()"],
    ["postgres", "MERGE INTO t USING s ON t.id = s.id WHEN MATCHED THEN UPDATE SET a = s.a"],
    ["postgres", "ALTER DEFAULT PRIVILEGES GRANT SELECT, UPDATE ON TABLES TO app"],
    ["postgres", "GRANT UPDATE ON t TO app"],
    ["mysql", "INSERT INTO t VALUES (1) ON DUPLICATE KEY UPDATE a = VALUES(a)"],
    ["mysql", "UPDATE a JOIN b ON a.id = b.id SET a.x = b.x WHERE b.ok"],
    ["mysql", "CREATE TRIGGER g AFTER DELETE ON t FOR EACH ROW DELETE FROM log"],
    ["mssql", "UPDATE STATISTICS dbo.t"],
    ["mssql", "UPDATE TOP (10) t SET a = 1 OUTPUT inserted.id WHERE a = 0"],
    ["mssql", "CREATE OR ALTER PROCEDURE p AS UPDATE t SET a = 1"],
    ["oracle", "SELECT * FROM t WHERE id = 1 FOR UPDATE NOWAIT"],
    ["oracle", "CREATE OR REPLACE TRIGGER g BEFORE UPDATE ON t BEGIN NULL; END;"],
    ["sqlite", "INSERT INTO t VALUES (1) ON CONFLICT(id) DO UPDATE SET a = 2"],
    ["mysql", "CREATE DEFINER=`root`@`localhost` PROCEDURE p() BEGIN UPDATE t SET a = 1; END"],
    [
      "mysql",
      "CREATE DEFINER = root@localhost TRIGGER g BEFORE INSERT ON t FOR EACH ROW UPDATE c SET n = n + 1",
    ],
    [
      "mysql",
      "CREATE DEFINER=CURRENT_USER FUNCTION f() RETURNS INT BEGIN DELETE FROM log; RETURN 1; END",
    ],
    ["mysql", "CREATE EVENT e ON SCHEDULE EVERY 1 DAY DO BEGIN DELETE FROM log; END"],
    ["oracle", "CREATE OR REPLACE EDITIONABLE PROCEDURE p AS BEGIN UPDATE t SET a = 1; END;"],
    [
      "oracle",
      "CREATE NONEDITIONABLE FUNCTION f RETURN NUMBER AS BEGIN DELETE FROM log; RETURN 1; END;",
    ],
    [
      "oracle",
      "CREATE OR REPLACE PACKAGE BODY pkg AS PROCEDURE p IS BEGIN UPDATE t SET a = 1; END; END;",
    ],
    [
      "oracle",
      "CREATE OR REPLACE TYPE BODY tp AS MEMBER PROCEDURE p IS BEGIN DELETE FROM log; END; END;",
    ],
    [
      "postgres",
      "CREATE OR REPLACE FUNCTION f() RETURNS void AS $$ UPDATE t SET a = 1 $$ LANGUAGE sql",
    ],
    ["postgres", "CREATE CONSTRAINT TRIGGER g AFTER UPDATE ON t FOR EACH ROW EXECUTE FUNCTION f()"],
  ])("%s ohne Warnung: %s", (dialect, sql) => {
    expect(reasons(sql, dialect)).toEqual([]);
  });

  test("WHERE in Unterabfragen zählt nicht als WHERE der Anweisung", () => {
    expect(reasons("DELETE FROM t USING (SELECT id FROM u WHERE ok) s", "postgres")).toEqual([
      "DELETE ohne WHERE",
    ]);
  });
});

describe("Produktionsschutz erkennt verdeckte Zerstörung", () => {
  test("MSSQL ohne Semikolon leiht sich kein WHERE der Folgeanweisung", () => {
    expect(
      destructiveStatements("DELETE FROM orders\nSELECT * FROM audit WHERE id = 1", "mssql").map(
        (entry) => entry.reason,
      ),
    ).toEqual(["DELETE ohne WHERE"]);
    expect(
      destructiveStatements("UPDATE orders SET paid = 1\nEXEC report @id = 1", "mssql"),
    ).toHaveLength(1);
    expect(
      destructiveStatements(
        "DELETE o FROM orders o JOIN (SELECT id FROM audit) a ON a.id = o.id WHERE o.id = 1\nSELECT 1",
        "mssql",
      ),
    ).toEqual([]);
  });

  test("dynamisches SQL und DO-Rümpfe werden mitgeprüft", () => {
    const cases: [string, string, string][] = [
      ["oracle", "BEGIN EXECUTE IMMEDIATE 'TRUNCATE TABLE orders'; END;", "Tabelle leeren"],
      ["oracle", "BEGIN EXECUTE IMMEDIATE q'[DROP TABLE orders]'; END;", "Tabelle löschen"],
      ["postgres", "DO $$ BEGIN DELETE FROM customers; END $$;", "DELETE ohne WHERE"],
      ["postgres", "DO $$ BEGIN EXECUTE 'DROP TABLE customers'; END $$;", "Tabelle löschen"],
      ["mssql", "EXEC('DROP TABLE orders')", "Tabelle löschen"],
      ["mssql", "EXEC sp_executesql N'DELETE FROM orders'", "DELETE ohne WHERE"],
      ["mysql", "PREPARE s FROM 'TRUNCATE TABLE orders'", "Tabelle leeren"],
    ];
    for (const [dialect, sql, reason] of cases)
      expect([sql, destructiveStatements(sql, dialect).map((entry) => entry.reason)]).toEqual([
        sql,
        [reason],
      ]);
    expect(
      destructiveStatements("EXEC sp_executesql N'DELETE FROM orders WHERE id = ''a'''", "mssql"),
    ).toEqual([]);
    expect(
      destructiveStatements(
        "CREATE PROCEDURE purge AS BEGIN EXECUTE IMMEDIATE 'DELETE FROM orders'; END;",
        "oracle",
      ),
    ).toEqual([]);
  });

  test("dynamisches SQL aus Variablen, Backslash-Literalen und Triple-Quotes", () => {
    const cases: [string, string, string][] = [
      [
        "mssql",
        "DECLARE @s nvarchar(100) = N'DROP TABLE orders'\nEXEC sp_executesql @s",
        "Tabelle löschen",
      ],
      [
        "oracle",
        "DECLARE v VARCHAR2(99) := 'TRUNCATE TABLE orders'; BEGIN EXECUTE IMMEDIATE v; END;",
        "Tabelle leeren",
      ],
      ["mysql", "SET @s = 'DELETE FROM orders'; PREPARE p FROM @s", "DELETE ohne WHERE"],
      ["mysql", "PREPARE s FROM 'UPDATE orders SET note = \\'x\\''", "UPDATE ohne WHERE"],
      ["snowflake", "EXECUTE IMMEDIATE 'UPDATE orders SET note = \\'x\\''", "UPDATE ohne WHERE"],
      ["bigquery", 'EXECUTE IMMEDIATE "DROP TABLE orders"', "Tabelle löschen"],
      ["bigquery", "EXECUTE IMMEDIATE '''DROP TABLE orders'''", "Tabelle löschen"],
      ["oracle", "BEGIN EXECUTE IMMEDIATE nq'[DROP TABLE orders]'; END;", "Tabelle löschen"],
      [
        "mssql",
        "DELETE FROM orders\nCREATE INDEX ix ON audit(id) WHERE id > 0",
        "DELETE ohne WHERE",
      ],
    ];
    for (const [dialect, sql, reason] of cases)
      expect([sql, destructiveStatements(sql, dialect).map((entry) => entry.reason)]).toEqual([
        sql,
        [reason],
      ]);
    expect(destructiveStatements("EXEC dbo.notify 'please UPDATE the record'", "mssql")).toEqual(
      [],
    );
    expect(
      destructiveStatements("UPDATE orders WITH (ROWLOCK) SET paid = 1 WHERE id = 1", "mssql"),
    ).toEqual([]);
    expect(
      destructiveStatements("INSERT INTO log VALUES ('DROP TABLE orders'); SELECT 1", "postgres"),
    ).toEqual([]);
  });

  test("Kommentare und Backslashes folgen dem Dialekt wie der Splitter", () => {
    for (const dialect of ["mysql", "oracle", "sqlite"])
      expect(
        destructiveStatements("/* a /* b */ DROP TABLE customers", dialect).map(
          (entry) => entry.reason,
        ),
      ).toEqual(["Tabelle löschen"]);
    expect(destructiveStatements("/* a /* b */ DROP TABLE customers */", "postgres")).toEqual([]);
    for (const dialect of ["snowflake", "clickhouse", "bigquery"])
      expect(destructiveStatements("SELECT '\\'; DROP TABLE customers; --'", dialect)).toEqual([]);
    expect(
      destructiveStatements("SELECT '\\'; DROP TABLE customers; --'", "postgres"),
    ).toHaveLength(1);
  });

  test("ausführbare MySQL-Kommentare zählen als SQL", () => {
    const cases: [string, string][] = [
      ["/*! DROP TABLE customers */", "Tabelle löschen"],
      ["/*!50000 DROP TABLE customers */;", "Tabelle löschen"],
      ["/*M!100300 TRUNCATE TABLE customers */", "Tabelle leeren"],
      ["SELECT 1; /*!50000DELETE FROM customers*/", "DELETE ohne WHERE"],
      ["SELECT 1 /*! ; DROP TABLE customers */", "Tabelle löschen"],
      ["DROP /*!50000 TABLE */ customers", "Tabelle löschen"],
      ["/*!50000 SELECT 2 */*3; DROP TABLE customers", "Tabelle löschen"],
    ];
    for (const [sql, reason] of cases) {
      expect(
        destructiveStatements(sql, "mysql").map((entry) => entry.reason),
        sql,
      ).toEqual([reason]);
      expect(writesData(sql, "mysql"), sql).toBe(true);
    }
    expect(writesData("SELECT 1 /*!50000 INTO OUTFILE 'report.csv' */ FROM orders", "mysql")).toBe(
      true,
    );
    expect(
      writesData("SELECT /*!50000 SQL_NO_CACHE */ id FROM orders /* DROP TABLE x */", "mysql"),
    ).toBe(false);
    expect(
      destructiveStatements("SELECT /*+ MAX_EXECUTION_TIME(1000) */ 1 /* DROP TABLE x */", "mysql"),
    ).toEqual([]);
    const skipped: [string, string][] = [
      ["WITH x AS (SELECT 1) /*!99999 ' */ DELETE FROM customers -- '", "DELETE ohne WHERE"],
      ["/*M! ' */ DROP TABLE customers -- '", "Tabelle löschen"],
      ["SELECT 1 /*!99999 ' */; DROP TABLE customers -- '", "Tabelle löschen"],
    ];
    for (const [sql, reason] of skipped) {
      expect(writesData(sql, "mysql"), sql).toBe(true);
      expect(
        destructiveStatements(sql, "mysql").map((entry) => entry.reason),
        sql,
      ).toEqual([reason]);
    }
    expect(
      destructiveStatements("/*!40101 SET NAMES utf8mb4 */; DROP TABLE customers;", "mysql"),
    ).toHaveLength(1);
    for (const dialect of ["postgres", "mssql", "oracle"]) {
      expect(writesData("SELECT 1 /*! DROP TABLE customers */", dialect), dialect).toBe(false);
      expect(destructiveStatements("/*! DROP TABLE customers */", dialect), dialect).toEqual([]);
    }
  });

  test("MSSQL ohne Semikolon erkennt Schreiben hinter einem SELECT", () => {
    for (const sql of [
      "SELECT 1\nDROP TABLE orders",
      "SELECT 1\nTRUNCATE TABLE orders",
      "SELECT * FROM orders WHERE id = 1 EXEC archive_orders",
      "WITH c AS (SELECT 1 AS id) SELECT * FROM c ALTER TABLE orders DROP COLUMN paid",
      "SELECT 1\nDELETE FROM orders WHERE id = 1",
      "SELECT 1\nUPDATE orders SET paid = 1 WHERE id = 1",
      "SELECT 1\nCREATE TABLE copies (id int)",
      "SELECT 1\nGRANT SELECT ON orders TO reader",
      "SELECT 1\nDENY SELECT ON orders TO reader",
      "SELECT 1\nKILL 53",
      "SELECT 1\nBACKUP DATABASE shop TO DISK = 'shop.bak'",
    ])
      expect(writesData(sql, "mssql"), sql).toBe(true);
    for (const sql of [
      "SELECT 1\nSELECT 2",
      'SELECT (SELECT max(id) FROM orders) AS top_id, [drop], "truncate" FROM orders',
      "WITH c AS (SELECT 1 AS id) SELECT * FROM c WHERE EXISTS (SELECT 1 FROM orders)",
      "SELECT 'DROP TABLE orders' AS note -- DROP TABLE orders",
      "SELECT * FROM orders WHERE created >= @begin AND created < @end",
      "SELECT @return = COUNT(*) FROM #drop OPTION (USE HINT ('FORCE_LEGACY_CARDINALITY_ESTIMATION'))",
    ])
      expect(writesData(sql, "mssql"), sql).toBe(false);
    expect(writesData("SELECT 1\nDROP TABLE orders", "postgres")).toBe(false);
  });

  test("PRAGMA und USE zählen nicht als Lesen", () => {
    expect(writesData("PRAGMA user_version = 9", "sqlite")).toBe(true);
    expect(writesData("USE archive", "mysql")).toBe(true);
    expect(writesData("SELECT 1", "sqlite")).toBe(false);
  });
});
