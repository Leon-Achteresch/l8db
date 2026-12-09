import { heapSize } from "bun:jsc";
import { expect, test } from "bun:test";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import type { CatalogObject } from "../src/lib/db";
import {
  compareCatalogs,
  defaultSelection,
  limitDifferences,
} from "../src/lib/schema-compare/diff";
import { loadCompareResult } from "../src/lib/schema-compare/persistence";
import { buildSyncScript } from "../src/lib/schema-compare/script";
import { schemaCompareStore } from "../src/lib/schema-compare/store";
import { type CompareResult, DEFAULT_COMPARE_OPTIONS } from "../src/lib/schema-compare/types";
import {
  buildCatalogSnapshot,
  parseCatalogSnapshot,
  serializeSnapshot,
} from "../src/lib/schema-snapshot";
import { useTableTabs } from "../src/lib/table-tabs";
import { nativeScript } from "../src/lib/transfer/native-script";

const TABLES = 1_000;
const VIEWS = 1_000;

function catalog(schema: string, withDependencies: boolean, drift: number): CatalogObject[] {
  const objects: CatalogObject[] = [];
  for (let index = 0; index < TABLES; index++) {
    const name = `T_${index}`;
    const type = `VARCHAR2(${index % drift === 0 ? 120 : 80} BYTE)`;
    const columns = ["ID", "NAME", "CREATED_AT"].map((column) => ({
      object_type: "column" as const,
      name: column,
      parent: name,
      ddl: `"${column}" ${type}`,
      attributes: { type, nullable: column === "ID" ? "NO" : "YES" },
    }));
    objects.push(
      {
        object_type: "table",
        name,
        parent: null,
        ddl: `CREATE TABLE "${schema}"."${name}"\n(\n  ${columns.map((column) => column.ddl).join(",\n  ")}\n)`,
        attributes: {},
      },
      ...columns,
    );
  }
  for (let index = 0; index < VIEWS; index++) {
    const base = index % 10 === 9 ? `T_${index}` : `V_${index + 1}`;
    objects.push({
      object_type: "view",
      name: `V_${index}`,
      parent: null,
      ddl: `CREATE OR REPLACE VIEW "${schema}"."V_${index}" AS SELECT * FROM "${schema}"."${base}"`,
      attributes: {},
      ...(withDependencies
        ? { depends_on: [`${base.startsWith("T_") ? "table" : "view"}:${base}`] }
        : {}),
    });
  }
  return objects;
}

function result(
  source: CatalogObject[],
  target: CatalogObject[],
  kind: "oracle" | "sqlite" = "oracle",
  options = DEFAULT_COMPARE_OPTIONS,
): CompareResult {
  const context = {
    kind,
    sourceSchema: "DEV",
    targetSchema: "PROD",
    options,
  };
  return {
    ...context,
    source: { connectionId: null, database: null, schema: "DEV" },
    target: { connectionId: null, database: null, schema: "PROD" },
    sourceLabel: "DEV",
    targetLabel: "PROD",
    types: ["table", "view"],
    items: compareCatalogs(source, target, context),
    comparedAt: "",
  };
}

function viewsInOrder(compare: CompareResult): boolean {
  const created = new Set<string>();
  for (const statement of buildSyncScript(compare, defaultSelection(compare.items)).statements) {
    const match = /VIEW "PROD"\."(V_\d+)" AS SELECT \* FROM "PROD"\."(\w+)"/.exec(statement.sql);
    if (!match) continue;
    if (match[2].startsWith("V_") && !created.has(match[2])) return false;
    created.add(match[1]);
  }
  return created.size === VIEWS;
}

test("5k-object catalogs compare, order and round-trip within budget", async () => {
  const source = catalog("DEV", true, 7);
  const target = catalog("PROD", true, 11);
  for (let pass = 0; pass < 3; pass++) Bun.gc(true);
  const before = heapSize();
  const kept = result(source, target);
  for (let pass = 0; pass < 3; pass++) Bun.gc(true);
  const retainedBytes = heapSize() - before;
  const compare = await measureScenario(() => {
    result(source, target);
  });
  const create = result(source, []);
  const createSelection = defaultSelection(create.items);
  const graph = await measureScenario(() => {
    buildSyncScript(create, createSelection);
  });
  const fallback = result(catalog("DEV", false, 7), []);
  const fallbackSelection = defaultSelection(fallback.items);
  const regex = await measureScenario(() => {
    buildSyncScript(fallback, fallbackSelection);
  }, 5);
  const snapshot = buildCatalogSnapshot(
    {
      kind: "oracle",
      connection_name: "DEV",
      database: null,
      schema: "DEV",
      types: ["table", "view"],
    },
    source,
  );
  const text = serializeSnapshot(snapshot);
  const roundTrip = await measureScenario(() => {
    parseCatalogSnapshot(serializeSnapshot(snapshot));
  });
  const script = buildSyncScript(create, createSelection);
  await reportScenario("schema-compare-catalog", {
    objectsPerSide: source.length,
    viewsWithDependencies: VIEWS,
    differences: kept.items.filter((item) => item.status !== "identical").length,
    snapshotBytes: text.length,
    compare,
    graphOrder: graph,
    regexFallbackOrder: regex,
    snapshotRoundTrip: roundTrip,
    retainedCompareBytes: retainedBytes,
    statements: script.statements.length,
  });
  expect(viewsInOrder(create)).toBe(true);
  expect(viewsInOrder(fallback)).toBe(true);
  expect(script.warnings).toEqual([]);
  expect(compare.p95Ms).toBeLessThan(400);
  expect(graph.p95Ms).toBeLessThan(250);
  expect(regex.p95Ms).toBeLessThan(1_500);
  expect(roundTrip.p95Ms).toBeLessThan(400);
  expect(retainedBytes).toBeLessThan(64 * 1024 * 1024);
});

test("5k-object sync script rebuild per checkbox click stays bounded for every path", async () => {
  const source = catalog("DEV", true, 7);
  const target = catalog("PROD", true, 11);
  const all = (compare: CompareResult) =>
    Object.fromEntries(compare.items.map((item) => [item.key, item.status !== "identical"]));
  const dropped = result([], target);
  const dropSelection = all(dropped);
  const drop = await measureScenario(() => {
    buildSyncScript(dropped, dropSelection);
  });
  const altered = result(source, target);
  const alterSelection = defaultSelection(altered.items);
  const alter = await measureScenario(() => {
    buildSyncScript(altered, alterSelection);
  });
  const renameColumn = (list: CatalogObject[], name: string) =>
    list.map((object) =>
      object.object_type === "column" && object.name === "NAME" ? { ...object, name } : object,
    );
  const renaming = result(renameColumn(source, "FULL_NAME"), renameColumn(target, "OLD_NAME"));
  const renameSelection = all(renaming);
  const renames = Object.fromEntries(
    renaming.items
      .filter((item) => item.name === "FULL_NAME")
      .map((item) => [item.key, item.key.replace("FULL_NAME", "OLD_NAME")]),
  );
  const rename = await measureScenario(() => {
    buildSyncScript(renaming, renameSelection, renames);
  });
  const tables = (list: CatalogObject[], type: string) =>
    list
      .filter((object) => object.object_type === "table" || object.object_type === "column")
      .map((object) =>
        object.object_type === "column" && object.name === "ID"
          ? { ...object, attributes: { ...object.attributes, type } }
          : object,
      );
  const rebuilt = result(tables(source, "INTEGER"), tables(target, "TEXT"), "sqlite");
  const rebuildSelection = defaultSelection(rebuilt.items);
  const rebuild = await measureScenario(() => {
    buildSyncScript(rebuilt, rebuildSelection);
  });
  const limited = limitDifferences(altered.items, 100);
  const capped = { ...altered, items: limited.items, omitted: limited.omitted };
  const limit = await measureScenario(() => {
    buildSyncScript(capped, alterSelection);
  });
  const exclude = await measureScenario(() => {
    result(source, target, "oracle", {
      ...DEFAULT_COMPARE_OPTIONS,
      excludePatterns: "T\\_1%, V\\_2%",
    });
  });
  const sizes = {
    drop: buildSyncScript(dropped, dropSelection).statements.length,
    alter: buildSyncScript(altered, alterSelection).statements.length,
    rename: buildSyncScript(renaming, renameSelection, renames).statements.filter((statement) =>
      statement.sql.includes("RENAME COLUMN"),
    ).length,
    rebuild: buildSyncScript(rebuilt, rebuildSelection).statements.length,
    limit: buildSyncScript(capped, alterSelection).statements.length,
  };
  await reportScenario("schema-compare-script-paths", {
    objectsPerSide: source.length,
    note: "buildSyncScript runs again on every selection click",
    drop,
    alter,
    rename,
    sqliteRebuild: rebuild,
    limit,
    excludeCompare: exclude,
    statements: sizes,
  });
  expect(sizes.rename).toBe(TABLES);
  expect(sizes.limit).toBe(0);
  expect(sizes.rebuild).toBeGreaterThan(TABLES * 4);
  for (const scenario of [drop, alter, rename, rebuild, limit])
    expect(scenario.p95Ms).toBeLessThan(150);
  expect(exclude.p95Ms).toBeLessThan(400);
});

test("12 open schema-compare tabs persist, restore and release 5k-object results within budget", async () => {
  const TABS = 12;
  const base = result(catalog("DEV", true, 7), catalog("PROD", true, 11));
  const bytes = JSON.stringify(base).length;
  const put = IDBObjectStore.prototype.put;
  let puts = 0;
  IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
    puts++;
    return put.apply(this, args);
  };
  const ids = Array.from({ length: TABS }, (_, index) => `perf-${index}`);
  try {
    useTableTabs.setState({ tabs: [], tabsByConnection: {}, recentlyClosed: [] });
    for (let pass = 0; pass < 3; pass++) Bun.gc(true);
    const before = heapSize();
    for (const id of ids) {
      useTableTabs.getState().openToolTab("schema-compare", id);
      const copy = structuredClone(base);
      schemaCompareStore(id).setState({ result: copy, selection: defaultSelection(copy.items) });
    }
    const saved = async () => {
      for (const id of ids)
        while (!(await loadCompareResult(`l8db.schema-compare:${id}`))) await Bun.sleep(5);
    };
    await saved();
    const resultPuts = puts;
    const store = schemaCompareStore(ids[0]);
    const keys = store.getState().result?.items.map((item) => item.key) ?? [];
    let click = 0;
    const toggle = await measureScenario(() => {
      const key = keys[click++ % keys.length];
      store.setState((state) => ({
        selection: { ...state.selection, [key]: !state.selection[key] },
      }));
    }, 50);
    await Bun.sleep(20);
    const togglePuts = puts - resultPuts;
    const stored = window.localStorage.getItem(`l8db.schema-compare:${ids[0]}`) ?? "";
    const restore = await measureScenario(async () => {
      await loadCompareResult(`l8db.schema-compare:${ids[1]}`);
    }, 5);
    for (const id of ids) useTableTabs.getState().closeTab(`tool:schema-compare:${id}`);
    for (const entry of [...useTableTabs.getState().recentlyClosed])
      useTableTabs.getState().forgetClosedTab(entry.recoveryId);
    for (const id of ids)
      while (await loadCompareResult(`l8db.schema-compare:${id}`)) await Bun.sleep(5);
    for (let pass = 0; pass < 3; pass++) Bun.gc(true);
    const retainedBytes = heapSize() - before;
    await reportScenario("schema-compare-tabs", {
      tabs: TABS,
      itemsPerResult: base.items.length,
      resultJsonBytes: bytes,
      localStorageBytesPerTab: stored.length,
      resultWrites: resultPuts,
      writesPerSelectionClicks: togglePuts,
      selectionClick: toggle,
      restoreFromIndexedDb: restore,
      retainedAfterCloseBytes: retainedBytes,
      note: "IndexedDB is fake-indexeddb under Bun; WebKit timings are not measured here",
    });
    expect(resultPuts).toBe(TABS);
    expect(togglePuts).toBe(0);
    expect(stored).not.toContain("CREATE TABLE");
    expect(stored.length).toBeLessThan(bytes / 20);
    expect(toggle.p95Ms).toBeLessThan(20);
    expect(restore.p95Ms).toBeLessThan(1_500);
    expect(retainedBytes).toBeLessThan(16 * 1024 * 1024);
  } finally {
    IDBObjectStore.prototype.put = put;
  }
});

test("6k-table Oracle schemas with 26 MB of package bodies and 1% drift compare within budget", async () => {
  const body = (schema: string, index: number) =>
    `CREATE OR REPLACE PACKAGE BODY "${schema}"."PKG_${index}" AS\n${Array.from(
      { length: 600 },
      (_, line) =>
        `  PROCEDURE P_${line} IS BEGIN UPDATE "${schema}"."T_${line}" SET NAME = 'x' WHERE ID = ${line}; END;`,
    ).join("\n")}\nEND;`;
  const side = (schema: string, drift: boolean): CatalogObject[] => {
    const objects: CatalogObject[] = [];
    for (let index = 0; index < 6_000; index++) {
      const name = `T_${index}`;
      const type = drift && index % 100 === 3 ? "VARCHAR2(99 BYTE)" : "VARCHAR2(80 BYTE)";
      objects.push(
        {
          object_type: "table",
          name,
          parent: null,
          ddl: `CREATE TABLE "${schema}"."${name}"\n(\n  "ID" NUMBER,\n  "NAME" ${type}\n)`,
          attributes: { tablespace: "USERS" },
        },
        {
          object_type: "column",
          name: "ID",
          parent: name,
          ddl: '"ID" NUMBER',
          attributes: { type: "NUMBER", nullable: "NO" },
        },
        {
          object_type: "column",
          name: "NAME",
          parent: name,
          ddl: `"NAME" ${type}`,
          attributes: { type, nullable: "YES" },
        },
        {
          object_type: "constraint",
          name: `SYS_C${index}`,
          parent: name,
          ddl: `ALTER TABLE "${schema}"."${name}" ADD PRIMARY KEY ("ID")`,
          attributes: { kind: "P", definition: 'PRIMARY KEY ("ID")', generated: "YES" },
        },
      );
    }
    for (let index = 0; index < 500; index++)
      objects.push({
        object_type: "package_body",
        name: `PKG_${index}`,
        parent: null,
        ddl: drift && index % 100 === 5 ? `${body(schema, index)}\n-- drift` : body(schema, index),
        attributes: {},
      });
    return objects;
  };
  const source = side("DEV", false);
  const target = side("PROD", true);
  const bodyBytes = source
    .filter((object) => object.object_type === "package_body")
    .reduce((sum, object) => sum + object.ddl.length, 0);
  const context = {
    kind: "oracle" as const,
    sourceSchema: "DEV",
    targetSchema: "PROD",
    options: DEFAULT_COMPARE_OPTIONS,
  };
  const items = compareCatalogs(source, target, context);
  const compare = await measureScenario(() => {
    compareCatalogs(source, target, context);
  }, 5);
  const differing = items.filter((item) => item.status !== "identical");
  await reportScenario("schema-compare-oracle-6k", {
    objectsPerSide: source.length,
    packageBodyBytes: bodyBytes,
    differences: differing.length,
    compare,
  });
  expect(bodyBytes).toBeGreaterThan(25_000_000);
  expect(differing.map((item) => item.type).sort()).toEqual([
    ...Array(60).fill("column"),
    ...Array(5).fill("package_body"),
  ]);
  expect(compare.p95Ms).toBeLessThan(600);
});

test("6k-table Oracle transfer script with function indexes, views and materialized views builds within budget", async () => {
  const objects: CatalogObject[] = [];
  const add = (
    object_type: CatalogObject["object_type"],
    name: string,
    ddl: string,
    parent: string | null = null,
  ) => objects.push({ object_type, name, parent, ddl, attributes: {} });
  for (let index = 0; index < 6_000; index++) {
    const name = `T_${index}`;
    add(
      "table",
      name,
      `CREATE TABLE "APP"."${name}"\n(\n  "ID" NUMBER,\n  "NAME" VARCHAR2(80 BYTE)\n)`,
    );
    add(
      "index",
      `${name}_IX`,
      index % 10 === 0
        ? `CREATE INDEX "APP"."${name}_IX" ON "APP"."${name}" ("APP"."F_${index % 300}"("ID"))`
        : `CREATE INDEX "APP"."${name}_IX" ON "APP"."${name}" ("NAME")`,
      name,
    );
    if (index % 10 === 0)
      add(
        "trigger",
        `${name}_BI`,
        `CREATE OR REPLACE TRIGGER "APP"."${name}_BI" BEFORE INSERT ON ${name} FOR EACH ROW\nBEGIN\n  :NEW.NAME := UPPER(:NEW.NAME);\nEND;`,
        name,
      );
  }
  const columns = Array.from({ length: 40 }, (_, column) => `T.COLUMN_${column}`).join(", ");
  for (let index = 0; index < 1_000; index++)
    add(
      "view",
      `V_${index}`,
      `CREATE OR REPLACE FORCE VIEW "APP"."V_${index}" AS\nSELECT ${columns}, ${index % 10 === 0 ? `F_${index % 300}(T.ID)` : "T.ID"} AS X FROM T_${index} T`,
    );
  for (let index = 0; index < 200; index++)
    add(
      "materialized_view",
      `MV_${index}`,
      `CREATE MATERIALIZED VIEW "APP"."MV_${index}" AS\nSELECT ${columns} FROM ${index % 2 === 0 ? `V_${index * 5}` : `T_${index}`} T`,
    );
  for (let index = 0; index < 300; index++)
    add(
      "function",
      `F_${index}`,
      `CREATE OR REPLACE FUNCTION "APP"."F_${index}"(P NUMBER) RETURN NUMBER DETERMINISTIC IS\nBEGIN\n  RETURN P + ${index};\nEND;`,
    );
  const script = nativeScript("oracle", "APP", "ZIEL", objects);
  const build = await measureScenario(() => {
    nativeScript("oracle", "APP", "ZIEL", objects);
  }, 5);
  const post = script.postData.map((statement) => statement.sql);
  const first = (text: string) => post.findIndex((sql) => sql.includes(text));
  await reportScenario("transfer-oracle-script-6k", {
    objects: objects.length,
    statements: script.preData.length + post.length,
    build,
  });
  expect(first('INDEX "ZIEL"."T_0_IX"')).toBeGreaterThan(first('FUNCTION "ZIEL"."F_0"'));
  expect(first('INDEX "ZIEL"."T_1_IX"')).toBeLessThan(first('FUNCTION "ZIEL"."F_0"'));
  expect(first('VIEW "ZIEL"."MV_0"')).toBeGreaterThan(first('FUNCTION "ZIEL"."F_0"'));
  expect(first('VIEW "ZIEL"."MV_1"')).toBeLessThan(first('FUNCTION "ZIEL"."F_0"'));
  expect(first('ON "ZIEL".T_0 FOR EACH ROW')).toBeGreaterThanOrEqual(0);
  expect(build.p95Ms).toBeLessThan(300);
});
