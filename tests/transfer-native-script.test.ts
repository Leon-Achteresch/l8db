import { describe, expect, test } from "bun:test";

import type { CatalogObject } from "../src/lib/db";
import { compareCatalogs } from "../src/lib/schema-compare/diff";
import { DEFAULT_COMPARE_OPTIONS } from "../src/lib/schema-compare/types";
import {
  nativeScript,
  objectKey,
  pickableObjects,
  selectTables,
} from "../src/lib/transfer/native-script";

function object(
  object_type: CatalogObject["object_type"],
  name: string,
  ddl: string,
  parent: string | null = null,
  attributes: Record<string, string> = {},
): CatalogObject {
  return { object_type, name, parent, ddl, attributes };
}

describe("nativeScript", () => {
  test("orders oracle objects by what they call and qualifies trigger tables", () => {
    const script = nativeScript("oracle", "APP", "ZIEL", [
      object(
        "table",
        "RECHNUNG",
        'CREATE TABLE "APP"."RECHNUNG" (\n  "NETTO" NUMBER,\n  "STEUER" NUMBER GENERATED ALWAYS AS ("APP"."MWST"("NETTO")) VIRTUAL\n)',
      ),
      object("table", "AUFTRAG", 'CREATE TABLE "APP"."AUFTRAG" (\n  "BETRAG" NUMBER\n)'),
      object(
        "index",
        "AUFTRAG_MWST_IX",
        'CREATE INDEX "APP"."AUFTRAG_MWST_IX" ON "APP"."AUFTRAG" ("APP"."RECHNE"."DOPPELT"("BETRAG"))',
        "AUFTRAG",
      ),
      object(
        "index",
        "AUFTRAG_BETRAG_IX",
        'CREATE INDEX "APP"."AUFTRAG_BETRAG_IX" ON "APP"."AUFTRAG" ("BETRAG")',
        "AUFTRAG",
      ),
      object(
        "materialized_view",
        "MV_STEUER",
        'CREATE MATERIALIZED VIEW "APP"."MV_STEUER" AS SELECT SUM(RECHNE.DOPPELT(BETRAG)) AS S FROM AUFTRAG',
      ),
      {
        ...object(
          "materialized_view",
          "MV_OBEN",
          'CREATE MATERIALIZED VIEW "APP"."MV_OBEN" AS SELECT S FROM MV_STEUER',
        ),
        depends_on: ["materialized_view:MV_STEUER"],
      },
      object(
        "materialized_view",
        "MV_FREI",
        'CREATE MATERIALIZED VIEW "APP"."MV_FREI" AS SELECT COUNT(*) AS N FROM AUFTRAG',
      ),
      object(
        "index",
        "MV_STEUER_IX",
        'CREATE INDEX "APP"."MV_STEUER_IX" ON "APP"."MV_STEUER" ("S")',
        "MV_STEUER",
      ),
      object(
        "function",
        "MWST",
        'CREATE OR REPLACE FUNCTION "APP"."MWST"(P NUMBER) RETURN NUMBER DETERMINISTIC IS BEGIN RETURN P; END;',
      ),
      object(
        "package",
        "RECHNE",
        'CREATE OR REPLACE PACKAGE "APP"."RECHNE" AS FUNCTION DOPPELT(P NUMBER) RETURN NUMBER DETERMINISTIC; END;',
      ),
      object(
        "package_body",
        "RECHNE",
        'CREATE OR REPLACE PACKAGE BODY "APP"."RECHNE" AS FUNCTION DOPPELT(P NUMBER) RETURN NUMBER DETERMINISTIC IS BEGIN RETURN P * 2; END; END;',
      ),
      object(
        "trigger",
        "AUFTRAG_BI",
        'CREATE OR REPLACE TRIGGER "APP"."AUFTRAG_BI" BEFORE INSERT ON AUFTRAG FOR EACH ROW BEGIN NULL; END;',
        "AUFTRAG",
      ),
      object(
        "trigger",
        "AUFTRAG_BU",
        'CREATE OR REPLACE TRIGGER "APP"."AUFTRAG_BU" BEFORE UPDATE ON APP.AUFTRAG FOR EACH ROW BEGIN NULL; END;',
        "AUFTRAG",
      ),
    ]);
    const pre = script.preData.map((statement) => statement.sql);
    const post = script.postData.map((statement) => statement.sql);
    const at = (list: string[], text: string) => list.findIndex((sql) => sql.includes(text));
    expect(at(pre, 'FUNCTION "ZIEL"."MWST"')).toBeGreaterThanOrEqual(0);
    expect(at(pre, 'FUNCTION "ZIEL"."MWST"')).toBeLessThan(at(pre, 'TABLE "ZIEL"."RECHNUNG"'));
    const body = at(post, "PACKAGE BODY");
    expect(at(post, '"AUFTRAG_BETRAG_IX"')).toBeLessThan(body);
    expect(at(post, '"MV_FREI"')).toBeLessThan(body);
    expect(at(post, '"AUFTRAG_MWST_IX"')).toBeGreaterThan(body);
    expect(at(post, 'VIEW "ZIEL"."MV_STEUER"')).toBeGreaterThan(body);
    expect(at(post, 'VIEW "ZIEL"."MV_OBEN"')).toBeGreaterThan(at(post, 'VIEW "ZIEL"."MV_STEUER"'));
    expect(at(post, '"MV_STEUER_IX"')).toBeGreaterThan(at(post, 'VIEW "ZIEL"."MV_OBEN"'));
    expect(post).toContain(
      'CREATE OR REPLACE TRIGGER "ZIEL"."AUFTRAG_BI" BEFORE INSERT ON "ZIEL".AUFTRAG FOR EACH ROW BEGIN NULL; END;',
    );
    expect(at(post, "BEFORE UPDATE ON ZIEL.AUFTRAG FOR EACH ROW")).toBeGreaterThanOrEqual(0);
    const trigger = object(
      "trigger",
      "AUFTRAG_BI",
      'CREATE OR REPLACE TRIGGER "APP"."AUFTRAG_BI" BEFORE INSERT ON AUFTRAG FOR EACH ROW BEGIN NULL; END;',
      "AUFTRAG",
    );
    const compared = compareCatalogs(
      [trigger],
      [{ ...trigger, ddl: post[at(post, '"AUFTRAG_BI"')] }],
      {
        kind: "oracle",
        sourceSchema: "APP",
        targetSchema: "ZIEL",
        options: DEFAULT_COMPARE_OPTIONS,
      },
    );
    expect(compared.map((item) => item.status)).toEqual(["identical"]);
  });

  test("leaves trigger tables alone when a comment mentions them or they are qualified", () => {
    const ddl = (header: string) =>
      `CREATE OR REPLACE TRIGGER "APP"."T_BI" ${header} FOR EACH ROW BEGIN NULL; END;`;
    const created = (header: string) =>
      nativeScript("oracle", "APP", "ZIEL", [
        object("table", "T", 'CREATE TABLE "APP"."T" (\n  "ID" NUMBER\n)'),
        object("trigger", "T_BI", ddl(header), "T"),
      ]).postData.map((statement) => statement.sql)[0];
    expect(created("/* fires on T */ BEFORE INSERT ON t")).toContain(
      '/* fires on T */ BEFORE INSERT ON "ZIEL".t FOR EACH ROW',
    );
    expect(created("BEFORE INSERT ON OTHER.T")).toContain("BEFORE INSERT ON OTHER.T FOR EACH ROW");
    expect(created('BEFORE INSERT ON "T"')).toContain('BEFORE INSERT ON "ZIEL"."T" FOR EACH ROW');
  });

  test("splits postgres structure into pre-data and post-data around the load", () => {
    const script = nativeScript("postgres", "app", "copy", [
      object("sequence", "kunde_seq", "CREATE SEQUENCE app.kunde_seq START WITH 1"),
      object("table", "kunde", `CREATE TABLE app.kunde (\n  id integer NOT NULL\n)`),
      object("column", "id", "id integer NOT NULL", "kunde", { type: "integer", nullable: "NO" }),
      object("table", "auftrag", `CREATE TABLE app.auftrag (\n  id integer, kunde_id integer\n)`),
      object(
        "constraint",
        "kunde_pkey",
        "ALTER TABLE app.kunde ADD CONSTRAINT kunde_pkey PRIMARY KEY (id)",
        "kunde",
        { definition: "PRIMARY KEY (id)" },
      ),
      object(
        "constraint",
        "auftrag_kunde_fk",
        "ALTER TABLE app.auftrag ADD CONSTRAINT auftrag_kunde_fk FOREIGN KEY (kunde_id) REFERENCES app.kunde(id)",
        "auftrag",
        { definition: "FOREIGN KEY (kunde_id) REFERENCES app.kunde(id)", references: "kunde" },
      ),
      object(
        "index",
        "auftrag_kunde_ix",
        "CREATE INDEX auftrag_kunde_ix ON app.auftrag (kunde_id)",
        "auftrag",
      ),
      object("view", "offen", "CREATE OR REPLACE VIEW app.offen AS\nSELECT * FROM app.auftrag"),
    ]);
    const pre = script.preData.map((statement) => statement.sql);
    const post = script.postData.map((statement) => statement.sql);
    expect(pre.some((sql) => sql.startsWith("CREATE SEQUENCE copy.kunde_seq"))).toBe(true);
    expect(pre.some((sql) => sql.startsWith("CREATE TABLE copy.kunde"))).toBe(true);
    expect(pre.some((sql) => /PRIMARY KEY|FOREIGN KEY|CREATE INDEX|VIEW/.test(sql))).toBe(false);
    expect(post.some((sql) => sql.includes("PRIMARY KEY"))).toBe(true);
    expect(post.some((sql) => sql.includes("FOREIGN KEY") && sql.includes("copy.kunde"))).toBe(
      true,
    );
    expect(post.some((sql) => sql.startsWith("CREATE INDEX"))).toBe(true);
    expect(post.some((sql) => sql.includes("VIEW copy.offen"))).toBe(true);
    const table = script.preData.find((statement) =>
      statement.sql.startsWith("CREATE TABLE copy.kunde"),
    );
    expect(table).toMatchObject({ objectType: "table", schema: "copy", name: "kunde" });
    const primary = script.postData.find((statement) => statement.sql.includes("PRIMARY KEY"));
    expect(primary?.objectType).toBeUndefined();
  });

  test("keeps oracle packages after tables and marks spec for compensation only", () => {
    const script = nativeScript("oracle", "APP", "APP2", [
      object("table", "T", `CREATE TABLE "APP"."T"\n(\n  "ID" NUMBER\n)`),
      object("package", "PKG", `CREATE OR REPLACE PACKAGE "APP"."PKG" AS\n  PROCEDURE p;\nEND;`),
      object(
        "package_body",
        "PKG",
        `CREATE OR REPLACE PACKAGE BODY "APP"."PKG" AS\n  PROCEDURE p IS BEGIN NULL; END;\nEND;`,
      ),
    ]);
    const post = script.postData;
    const spec = post.findIndex((statement) => /PACKAGE "APP2"\."PKG"/.test(statement.sql));
    const body = post.findIndex((statement) => /PACKAGE BODY "APP2"\."PKG"/.test(statement.sql));
    expect(spec).toBeGreaterThanOrEqual(0);
    expect(body).toBeGreaterThan(spec);
    expect(post[spec]).toMatchObject({ objectType: "package", name: "PKG", schema: "APP2" });
    expect(post[body].objectType).toBeUndefined();
    expect(script.preData[0]).toMatchObject({ objectType: "table", name: "T" });
  });

  test("keeps only chosen tables with their parts and drops foreign keys to the rest", () => {
    const catalog = [
      object("table", "KUNDE", `CREATE TABLE "APP"."KUNDE" ("ID" NUMBER)`),
      object("table", "AUFTRAG", `CREATE TABLE "APP"."AUFTRAG" ("ID" NUMBER, "KUNDE_ID" NUMBER)`),
      object("table", "LOG", `CREATE TABLE "APP"."LOG" ("ID" NUMBER)`),
      object("column", "ID", "", "KUNDE"),
      object(
        "index",
        "AUFTRAG_IX",
        `CREATE INDEX "APP"."AUFTRAG_IX" ON "APP"."AUFTRAG" ("ID")`,
        "AUFTRAG",
      ),
      object("constraint", "AUFTRAG_FK", "ALTER TABLE ...", "AUFTRAG", { references: "KUNDE" }),
      object("constraint", "LOG_FK", "ALTER TABLE ...", "AUFTRAG", { references: "LOG" }),
      object("constraint", "EXT_FK", "ALTER TABLE ...", "AUFTRAG"),
      object("trigger", "AUFTRAG_TRG", "CREATE TRIGGER ...", "AUFTRAG"),
      object("comment", "LOG", "COMMENT ON TABLE ...", "LOG"),
      object("grant", "SELECT TO X", "GRANT SELECT ...", "KUNDE"),
      object("grant", "SELECT TO Y", "GRANT SELECT ...", "OFFEN"),
      object("view", "OFFEN", "CREATE VIEW ..."),
      object("sequence", "SEQ", "CREATE SEQUENCE ..."),
    ];
    expect(selectTables(catalog, undefined).objects).toBe(catalog);
    const { objects, warnings } = selectTables(catalog, ["AUFTRAG", "KUNDE"]);
    expect(objects.map((entry) => `${entry.object_type}:${entry.name}`)).toEqual([
      "table:KUNDE",
      "table:AUFTRAG",
      "column:ID",
      "index:AUFTRAG_IX",
      "constraint:AUFTRAG_FK",
      "constraint:EXT_FK",
      "trigger:AUFTRAG_TRG",
      "grant:SELECT TO X",
    ]);
    expect(warnings).toEqual([
      "Fremdschlüssel AUFTRAG.LOG_FK entfällt, weil LOG nicht ausgewählt ist.",
    ]);
  });

  test("keeps sequences and object types the chosen tables use", () => {
    const catalog = [
      object("type", "T_ADRESSE", "CREATE TYPE ...", null),
      object("type_body", "T_ADRESSE", "CREATE TYPE BODY ..."),
      object("type", "T_ORT", "CREATE TYPE ..."),
      object("type", "T_UNGENUTZT", "CREATE TYPE ..."),
      object("sequence", "BELEG_SEQ", "CREATE SEQUENCE ..."),
      object("sequence", "LOG_SEQ", "CREATE SEQUENCE ..."),
      object("sequence", "kunde_id_seq", "CREATE SEQUENCE ..."),
      object(
        "table",
        "AUFTRAG",
        `CREATE TABLE "APP"."AUFTRAG" ("ID" NUMBER DEFAULT tr_src.beleg_seq.NEXTVAL)`,
      ),
      object("column", "ADRESSE", `"ADRESSE" "APP"."T_ADRESSE"`, "AUFTRAG", {
        type: `"APP"."T_ADRESSE"`,
      }),
      object(
        "table",
        "kunde",
        "CREATE TABLE app.kunde (id integer DEFAULT nextval('app.kunde_id_seq'::regclass))",
      ),
      object(
        "table",
        "LOG",
        `CREATE TABLE "APP"."LOG" ("ID" NUMBER DEFAULT "APP"."LOG_SEQ"."NEXTVAL")`,
      ),
    ];
    catalog[0].depends_on = ["type:T_ORT"];
    const names = selectTables(catalog, ["AUFTRAG", "kunde"]).objects.map(
      (entry) => `${entry.object_type}:${entry.name}`,
    );
    expect(names).toEqual([
      "type:T_ADRESSE",
      "type_body:T_ADRESSE",
      "type:T_ORT",
      "sequence:BELEG_SEQ",
      "sequence:kunde_id_seq",
      "table:AUFTRAG",
      "column:ADRESSE",
      "table:kunde",
    ]);
  });

  test("keeps routines, packages and sequences the chosen tables call, transitively", () => {
    const catalog = [
      object(
        "function",
        "stempel",
        "CREATE FUNCTION app.stempel() RETURNS trigger AS $$ BEGIN NEW.zeit := app.jetzt(); RETURN NEW; END $$",
      ),
      object(
        "function",
        "jetzt",
        "CREATE FUNCTION app.jetzt() RETURNS timestamptz AS $$ SELECT now() $$",
      ),
      object("function", "fremd", "CREATE FUNCTION app.fremd() RETURNS int AS $$ SELECT 1 $$"),
      object("sequence", "BelegNr", "CREATE SEQUENCE [dbo].[BelegNr]"),
      object("package", "PROTOKOLL", "CREATE PACKAGE PROTOKOLL AS ..."),
      object("package_body", "PROTOKOLL", "CREATE PACKAGE BODY PROTOKOLL AS ..."),
      object("view", "offen", "CREATE VIEW app.offen AS SELECT * FROM app.kunde"),
      object("table", "kunde", "CREATE TABLE app.kunde (id int, zeit timestamptz)"),
      object(
        "trigger",
        "kunde_stempel",
        "CREATE TRIGGER kunde_stempel BEFORE INSERT ON app.kunde FOR EACH ROW EXECUTE FUNCTION stempel()",
        "kunde",
      ),
      object(
        "table",
        "beleg",
        "CREATE TABLE [dbo].[beleg] ([nr] int DEFAULT (NEXT VALUE FOR [dbo].[BelegNr]))",
      ),
      object(
        "trigger",
        "BELEG_LOG",
        "CREATE TRIGGER BELEG_LOG AFTER INSERT ON BELEG BEGIN PROTOKOLL.SCHREIBE; END;",
        "beleg",
      ),
    ];
    const names = selectTables(catalog, ["kunde", "beleg"]).objects.map(
      (entry) => `${entry.object_type}:${entry.name}`,
    );
    expect(names).toEqual([
      "function:stempel",
      "function:jetzt",
      "sequence:BelegNr",
      "package:PROTOKOLL",
      "package_body:PROTOKOLL",
      "table:kunde",
      "trigger:kunde_stempel",
      "table:beleg",
      "trigger:BELEG_LOG",
    ]);
  });

  test("transfers only the picked code objects and what they need", () => {
    const catalog = [
      object("table", "KUNDE", "CREATE TABLE ..."),
      object("table", "LOG", "CREATE TABLE ..."),
      object("trigger", "KUNDE_TRG", "CREATE TRIGGER ... BEGIN NULL; END;", "KUNDE"),
      object("trigger", "LOG_TRG", "CREATE TRIGGER ...", "LOG"),
      object("index", "KUNDE_IX", "CREATE INDEX ...", "KUNDE"),
      object("package", "PKG_API", "CREATE PACKAGE PKG_API AS END;"),
      object("package_body", "PKG_API", "CREATE PACKAGE BODY PKG_API AS x T_ID; END;"),
      object("package", "PKG_ALT", "CREATE PACKAGE PKG_ALT AS END;"),
      object("type", "T_ID", "CREATE TYPE T_ID AS OBJECT (v NUMBER)"),
      object("function", "F_ALT", "CREATE FUNCTION F_ALT ..."),
      object("view", "V_KUNDE", "CREATE VIEW V_KUNDE AS SELECT * FROM KUNDE"),
    ];
    const picked = ["package:PKG_API", "trigger:KUNDE.KUNDE_TRG", "trigger:LOG.LOG_TRG"];
    const names = selectTables(catalog, ["KUNDE"], picked).objects.map(objectKey);
    expect(names.sort()).toEqual([
      "index:KUNDE_IX",
      "package:PKG_API",
      "package:PKG_API",
      "table:KUNDE",
      "trigger:KUNDE.KUNDE_TRG",
      "type:T_ID",
    ]);
    const commented = selectTables(
      [
        ...catalog,
        object("comment", "KUNDE", "COMMENT ON TABLE KUNDE IS 'Kunden''s Tabelle'", "KUNDE"),
        object("synonym", "KUNDEN", "CREATE SYNONYM KUNDEN FOR KUNDE"),
      ],
      ["KUNDE"],
      [],
    ).objects.map(objectKey);
    expect(commented).toContain("comment:KUNDE");
    expect(commented).not.toContain("synonym:KUNDEN");
    const allTables = selectTables(catalog, undefined, ["view:V_KUNDE"]).objects.map(objectKey);
    expect(allTables.sort()).toEqual([
      "index:KUNDE_IX",
      "table:KUNDE",
      "table:LOG",
      "view:V_KUNDE",
    ]);
    const views = selectTables(
      [
        ...catalog,
        object("view", "V_BASIS", "CREATE VIEW V_BASIS AS SELECT * FROM KUNDE"),
        object("view", "V_REPORT", "CREATE VIEW V_REPORT AS SELECT * FROM V_BASIS"),
        object("trigger", "V_REPORT_IO", "CREATE TRIGGER ... INSTEAD OF", "V_REPORT"),
      ],
      ["KUNDE"],
      ["view:V_REPORT", "trigger:V_REPORT.V_REPORT_IO"],
    ).objects.map(objectKey);
    expect(views).toContain("view:V_BASIS");
    expect(views).toContain("trigger:V_REPORT.V_REPORT_IO");
    expect(pickableObjects(catalog).map(objectKey)).toEqual([
      "trigger:KUNDE.KUNDE_TRG",
      "trigger:LOG.LOG_TRG",
      "package:PKG_API",
      "package:PKG_ALT",
      "type:T_ID",
      "function:F_ALT",
      "view:V_KUNDE",
    ]);
  });
});
