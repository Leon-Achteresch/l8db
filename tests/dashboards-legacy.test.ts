import { expect, test } from "bun:test";
import type { Dashboard } from "../src/lib/dashboards";
import { FIRST_RELEASE_DASHBOARD, PREVIOUS_RELEASE_DASHBOARD } from "./fixtures/dashboards-legacy";
import expectedSql from "./fixtures/dashboards-legacy-sql.json";

const storage = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
};
Object.defineProperty(globalThis, "window", {
  value: Object.assign(new EventTarget(), { localStorage }),
  configurable: true,
});
Object.defineProperty(globalThis, "localStorage", { value: localStorage, configurable: true });

const { useDashboardsStore } = await import("../src/lib/dashboards/store.ts?legacy");
const { DEFAULT_OPTIONS, datasetShape, datasetSql, toLabel, widgetFits } = await import(
  "../src/lib/dashboards"
);
const { parseDashboard } = await import("../src/lib/dashboard-file");
const { summarize } = await import("../src/features/dashboard/charts/chart-summary");

const RANGE = { start: "2026-01-01", end: "2026-04-01" };
const releases = [
  { release: "v0.3.32", version: 0, dashboard: FIRST_RELEASE_DASHBOARD },
  { release: "v0.24.0", version: 2, dashboard: PREVIOUS_RELEASE_DASHBOARD },
];

function queries(dashboard: Dashboard): string[] {
  return dashboard.datasets.map((dataset) =>
    datasetSql(dataset, "postgres", "90d", undefined, RANGE),
  );
}

for (const { release, version, dashboard } of releases) {
  const saved = JSON.stringify(dashboard);

  test(`dashboards stored by ${release} load unchanged and keep their queries`, async () => {
    window.dispatchEvent(new Event("pagehide"));
    storage.set(
      "l8db-dashboards",
      JSON.stringify({ state: { dashboards: [dashboard], active: { c1: dashboard.id } }, version }),
    );
    await useDashboardsStore.persist.rehydrate();
    const [loaded] = useDashboardsStore.getState().dashboards;
    expect(JSON.stringify(loaded)).toBe(saved);
    expect(queries(loaded)).toEqual(expectedSql.slice(0, loaded.datasets.length));
    for (const widget of loaded.widgets) {
      const dataset = loaded.datasets.find((entry) => entry.id === widget.datasetId);
      if (dataset) expect(widgetFits(widget.chart, datasetShape(dataset))).toBeNull();
    }
  });

  test(`dashboard files written by ${release} still open`, () => {
    const opened = parseDashboard(saved);
    expect(opened.widgets).toEqual(JSON.parse(saved).widgets);
    expect(queries(opened as Dashboard)).toEqual(expectedSql.slice(0, opened.datasets.length));
  });
}

test("the automatic big number of saved KPIs keeps its meaning", () => {
  const [dataset] = structuredClone(FIRST_RELEASE_DASHBOARD.datasets) as unknown as [
    Dashboard["datasets"][number],
  ];
  const shape = datasetShape(dataset);
  const headline = (suffix: string, day = "01") =>
    summarize({
      kind: "kpi",
      shape,
      options: DEFAULT_OPTIONS,
      current: {
        rows: [10, 20, 40].map((value, index) => ({
          [shape.dimension as string]: `2026-0${index + 1}-${day}${suffix}`,
          [shape.metrics[0].key]: value,
        })),
      },
      previous: null,
      previousLabel: null,
      stepLabel: "ggü. Vormonat",
      aggOf: () => "sum",
    });
  for (const plain of ["", "T00:00:00", " 00:00:00", "T00:00:00Z", "T00:00:00+00:00"])
    expect(headline(plain)).toMatchObject({ value: 40, delta: 100 });
  for (const zoned of ["T00:00:00+01:00", " 00:00:00+01", " 00:00:00+00", " 00:00:00-05:30"]) {
    expect(headline(zoned)).toMatchObject({ value: 70, delta: null });
    expect(toLabel(`2026-01-01${zoned}`)).toBe("2026-01-01");
  }
});
