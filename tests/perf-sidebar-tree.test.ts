import { heapSize } from "bun:jsc";
import { expect, test } from "bun:test";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import { matchingColumnsWindow } from "../src/features/sidebar/app-sidebar-panel/use-sidebar-entity-filter";
import { buildColumnIndex, matchingColumnNames } from "../src/features/sidebar/column-index";
import { createSynonymResolver } from "../src/features/sidebar/synonym-resolver";
import type { SynonymInfo } from "../src/lib/db/catalog";
import { compileSearchPatterns, searchMatcher } from "../src/lib/regex-search";
import { resolveSynonym } from "../src/lib/synonyms";

const OBJECTS = 12_000;
const COLUMNS = 20;
const VISIBLE_ROWS = 80;
const environment = {
  os: `${platform()} ${release()}`,
  arch: arch(),
  cpu: cpus()[0]?.model,
  cores: cpus().length,
  ramGb: Math.round(totalmem() / 1024 ** 3),
  runtime: `bun ${Bun.version}`,
};

function heap() {
  Bun.gc(true);
  return heapSize();
}

function synonym(index: number, target: Partial<SynonymInfo>): SynonymInfo {
  return {
    owner: "PUBLIC",
    name: `SYNONYM_${index}`,
    target_owner: "SCOTT",
    target_name: `ORDERS_${index}`,
    target_type: "TABLE",
    db_link: null,
    status: "VALID",
    ...target,
  };
}

const synonyms = Array.from({ length: OBJECTS }, (_, index) => {
  if (index % 3) return synonym(index, {});
  const next = { target_owner: "PUBLIC", target_name: `SYNONYM_${(index + 3) % OBJECTS}` };
  if (index < 30) return synonym(index, next);
  if (index % 6) return synonym(index, { target_owner: "PUBLIC", target_name: "SYNONYM_1" });
  return synonym(index, { db_link: index % 12 ? null : "REMOTE", target_name: "" });
});

test("synonym rows resolve against one shared index of 12,000 synonyms", async () => {
  const cycle = [
    synonym(1, { name: "A", target_owner: "PUBLIC", target_name: "B" }),
    synonym(2, { name: "B", target_owner: "PUBLIC", target_name: "A" }),
  ];
  const deep = Array.from({ length: 30 }, (_, index) =>
    synonym(index, { target_owner: "PUBLIC", target_name: `SYNONYM_${index + 1}` }),
  );
  for (const list of [cycle, deep]) {
    const resolve = createSynonymResolver(list);
    for (const item of list) expect(resolve(item)).toEqual(resolveSynonym(item, list));
  }

  const before = heap();
  const resolve = createSynonymResolver(synonyms);
  const retainedBytes = heap() - before;
  for (let index = 0; index < OBJECTS; index += 97)
    expect(resolve(synonyms[index])).toEqual(resolveSynonym(synonyms[index], synonyms));

  const build = await measureScenario(() => {
    createSynonymResolver(synonyms);
  }, 40);
  const rows = await measureScenario(() => {
    for (let index = 0; index < VISIBLE_ROWS; index++) resolve(synonyms[index]);
  }, 200);
  await reportScenario("sidebar-synonym-rows", {
    ...environment,
    synonyms: OBJECTS,
    visibleRows: VISIBLE_ROWS,
    build,
    rows,
    retainedBytes,
    limits: { buildP95Ms: 60, rowsMedianMs: 1, rowsP95Ms: 4, retainedBytes: 4_194_304 },
  });
  expect(build.p95Ms).toBeLessThan(60);
  expect(rows.medianMs).toBeLessThan(1);
  expect(rows.p95Ms).toBeLessThan(4);
  expect(retainedBytes).toBeLessThan(4 * 1024 * 1024);
});

test("column search over 240,000 columns skips tables without a match", async () => {
  const tables = Array.from({ length: OBJECTS }, (_, index) => ({
    schema: "public",
    name: `Table_${index}`,
  }));
  const columns = tables.flatMap(({ schema, name }, table) =>
    Array.from({ length: COLUMNS }, (_, column) => ({
      schema,
      table: name,
      name: `Column_${column}_${table}`,
    })),
  );
  const before = heap();
  const index = buildColumnIndex(columns);
  const retainedBytes = heap() - before;

  const search = (raw: string, regex = false) => {
    const compiled = regex ? compileSearchPatterns(raw, { global: false }) : null;
    const matches = searchMatcher(raw, compiled);
    if (!matches) throw new Error(raw);
    return tables.flatMap((table) => matchingColumnNames(index, table, matches, compiled));
  };
  const naive = (test: (name: string) => boolean) =>
    columns.map(({ name }) => name).filter((name) => test(name));
  expect(search("UMN_7_99")).toEqual(naive((name) => name.includes("umn_7_99")));
  expect(search("_3_42; _4_42")).toEqual(naive((name) => /_[34]_42/.test(name)));
  expect(search("^column_1_4\\d$", true)).toEqual(naive((name) => /^Column_1_4\d$/.test(name)));
  expect(search("fehlt")).toEqual([]);
  expect(
    matchingColumnNames(index, { schema: "public", name: "unbekannt" }, () => true, null),
  ).toEqual([]);

  const build = await measureScenario(() => {
    buildColumnIndex(columns);
  }, 12);
  const rare = await measureScenario(() => {
    search("n_7_99");
  }, 40);
  const none = await measureScenario(() => {
    search("fehlt");
  }, 40);
  const broad = await measureScenario(() => {
    search("column_1");
  }, 25);
  await reportScenario("sidebar-column-search", {
    ...environment,
    tables: OBJECTS,
    columns: columns.length,
    build,
    rare,
    none,
    broad,
    retainedBytes,
    limits: { rareMedianMs: 40, rareP95Ms: 80, broadP95Ms: 200, retainedBytes: 33_554_432 },
  });
  expect(rare.medianMs).toBeLessThan(40);
  expect(rare.p95Ms).toBeLessThan(80);
  expect(none.p95Ms).toBeLessThan(80);
  expect(broad.p95Ms).toBeLessThan(200);
  expect(retainedBytes).toBeLessThan(32 * 1024 * 1024);
});

test("expanded tables keep the row window cheap with 12,000 tables", async () => {
  const items = Array.from({ length: OBJECTS }, (_, index) => ({
    schema: "SCOTT",
    name: `ORDERS_${index}`,
  }));
  const expanded = new Set(Array.from({ length: 50 }, (_, index) => `SCOTT.ORDERS_${index * 200}`));
  const isOpen = (item: { schema: string; name: string }) =>
    expanded.has(`${item.schema}.${item.name}`);
  expect(matchingColumnsWindow(items, () => false)).toBeUndefined();
  const measured = matchingColumnsWindow(items, isOpen);
  expect(measured?.estimateSize(0, 28)).toBeGreaterThan(measured?.estimateSize(1, 28) ?? 0);

  const collapsed = await measureScenario(() => {
    matchingColumnsWindow(items, (item) => item.name === "");
  }, 40);
  const sizes = await measureScenario(() => {
    const window = matchingColumnsWindow(items, isOpen);
    for (let index = 0; index < OBJECTS; index++) window?.estimateSize(index, 28);
  }, 40);
  await reportScenario("sidebar-expanded-tables", {
    ...environment,
    tables: OBJECTS,
    expanded: expanded.size,
    collapsed,
    sizes,
  });
  expect(collapsed.p95Ms).toBeLessThan(10);
  expect(sizes.p95Ms).toBeLessThan(20);
});
