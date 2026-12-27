import { expect, test } from "bun:test";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import { isAppCheck } from "../src/lib/dashboard-app/check";
import { classCandidates, compileApp, isComponent } from "../src/lib/dashboard-app/compile";
import { parseDashboard, serializeDashboard } from "../src/lib/dashboard-file";
import {
  APP_STARTER,
  appRows,
  dashboardPages,
  emptyDataset,
  fillsPage,
  handlesFilters,
  MAX_APP_CODE,
  MAX_APP_ROWS,
  removePage,
  usedDatasetIds,
  validAppBlock,
} from "../src/lib/dashboards";
import { appDashboard, COCKPIT } from "./fixtures/dashboard-app";

test("React code compiles, HTML is told apart and mistakes name the line", () => {
  const program = compileApp(APP_STARTER);
  expect(program).toMatchObject({ kind: "react", icons: true, warnings: [] });
  expect(program.code).toContain('require("motion/react")'.replaceAll('"', "'"));
  expect(isComponent("const a = 1; export { a as default }")).toBe(true);
  expect(isComponent("<script>export default 1</script>")).toBe(false);
  expect(() => compileApp("export default function App() {\n  return <p>;\n}")).toThrow(
    /Zeile \d+/,
  );
  expect(() => compileApp("const a = 1")).toThrow("export default");
  expect(() => compileApp("  ")).toThrow("noch keinen Code");
});

test("Tailwind candidates include arbitrary values and variants", () => {
  const found = classCandidates(
    '<p className={`w-[42%] ${a ? "dark:hover:bg-primary/20" : "-mt-2"}`}>',
  );
  expect(classCandidates("<i style={{ color: 'var(--color-rose-500)' }}>")).toContain(
    "--color-rose-500",
  );
  for (const name of ["w-[42%]", "dark:hover:bg-primary/20", "-mt-2"])
    expect(found).toContain(name);
});

test("rows arrive as plain numbers, dates and nulls under readable names", () => {
  const dataset = { ...emptyDataset("Umsatz"), mode: "expert" as const, sql: "select 1" };
  const result = appRows(dataset, {
    columns: ["monat", "umsatz", "plz", "leer"],
    rows: [
      { monat: "2026-03-01 00:00:00+01", umsatz: "12.50", plz: "04109", leer: null },
      { monat: "2026-04-01 00:00:00+01", umsatz: null, plz: "10115" },
    ],
  });
  expect(result.rows).toEqual([
    { monat: "2026-03-01", umsatz: 12.5, plz: "04109", leer: null },
    { monat: "2026-04-01", umsatz: null, plz: "10115", leer: null },
  ]);
  const text = new Set<string>();
  const zip = (value: string) =>
    appRows(dataset, { columns: ["plz"], rows: [{ plz: value }] }, text).rows[0].plz;
  expect([zip("04109"), zip("10115")]).toEqual(["04109", "10115"]);
  const many = Array.from({ length: MAX_APP_ROWS + 5 }, (_, id) => ({ id }));
  expect(appRows(dataset, { columns: ["id"], rows: many }).rows).toHaveLength(MAX_APP_ROWS);
});

test("app datasets survive saving, page removal keeps only what is still used", () => {
  const board = appDashboard("shop");
  const parsed = parseDashboard(serializeDashboard(board));
  expect(parsed.widgets[0].block).toEqual(board.widgets[0].block);
  expect(usedDatasetIds(board.widgets)).toEqual(new Set(board.datasets.map((entry) => entry.id)));
  const [first] = dashboardPages(board);
  const kept = removePage(board, first.id);
  expect(kept.datasets.map((entry) => entry.id)).not.toContain("d-kunden");
  expect(kept.datasets.length).toBeGreaterThan(0);
});

test("invalid app blocks are rejected when a file is opened", () => {
  const block = { type: "app" as const, code: "<p></p>", data: { a: "d1" } };
  expect(validAppBlock(block)).toBe(true);
  expect(validAppBlock({ ...block, code: "x".repeat(MAX_APP_CODE + 1) })).toBe(false);
  expect(validAppBlock({ ...block, data: { "a b": "d1" } })).toBe(false);
  expect(validAppBlock({ ...block, data: { a: 1 } as unknown as Record<string, string> })).toBe(
    false,
  );
  const board = appDashboard("shop");
  board.widgets[0].block = { ...block, data: { "a b": "d1" } };
  expect(() => parseDashboard(serializeDashboard(board))).toThrow();
});

test("only a lone full-width app fills the page and may replace the filter bar", () => {
  const [app] = appDashboard("shop").widgets;
  expect(fillsPage([app])).toBe(app);
  expect(fillsPage([{ ...app, w: 6 }])).toBeNull();
  expect(fillsPage([app, { ...app, id: "b" }])).toBeNull();
  const code = 'const [a] = useFilter("region"); l8db.setFilter(\'jahr\', "")';
  expect(handlesFilters(code, [{ name: "jahr" }])).toBe(true);
  expect(handlesFilters(code, [{ name: "region" }, { name: "jahr" }])).toBe(false);
  expect(
    handlesFilters('const [a, setA, { label }] = useFilter("region")', [{ name: "region" }]),
  ).toBe(true);
  expect(handlesFilters(code, [{ name: "region" }, { name: "team" }])).toBe(false);
});

test("only complete check requests from the MCP queue are rendered", () => {
  const request = { kind: "check_app", id: "1-a", code: "<p></p>", data: {}, variables: [] };
  expect(isAppCheck(request)).toBe(true);
  expect(isAppCheck({ ...request, code: undefined })).toBe(false);
  expect(isAppCheck({ connectionId: "c1", table: "orders" })).toBe(false);
  expect(isAppCheck(null)).toBe(false);
});

test("compiling an app and converting 5,000 rows stays cheap", async () => {
  const dataset = { ...emptyDataset("Umsatz"), mode: "expert" as const, sql: "select 1" };
  const columns = ["id", "monat", "umsatz", "region", "kunde", "menge"];
  const rows = Array.from({ length: 5000 }, (_, id) => ({
    id,
    monat: "2026-03-01 00:00:00+01",
    umsatz: `${id}.25`,
    region: `Region ${id % 9}`,
    kunde: `Kunde ${id}`,
    menge: id % 40,
  }));
  const timing = await measureScenario(() => {
    expect(compileApp(COCKPIT).kind).toBe("react");
    expect(classCandidates(COCKPIT).length).toBeGreaterThan(50);
    expect(appRows(dataset, { columns, rows }).rows).toHaveLength(5000);
  });
  await reportScenario("dashboard-app-prepare", {
    ...timing,
    codeBytes: COCKPIT.length,
    sourceRows: rows.length,
    databaseRequests: 0,
  });
  expect(timing.p95Ms).toBeLessThan(60);
});
