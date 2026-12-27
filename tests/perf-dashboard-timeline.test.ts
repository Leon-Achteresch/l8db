import { expect, test } from "bun:test";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import {
  DIM_KEY,
  datasetTrendSql,
  type Period,
  sanitizeTheme,
  THEME_PRESETS,
  TIMELINE_MONTHS,
  themeCss,
  timelineMonths,
  timelinePeriod,
  timelineSelection,
  timelineSource,
  timelineStep,
  timelineValues,
  toLabel,
} from "../src/lib/dashboards";
import { salesDashboard } from "./fixtures/dashboard-sales";

const months = timelineMonths(new Date(2026, 11, 27, 9));

test("timeline covers 24 calendar months with one label per quarter", () => {
  expect(months).toHaveLength(TIMELINE_MONTHS);
  expect(months[0]).toMatchObject({ start: "2025-01-01", end: "2025-01-31", label: "2025" });
  expect(months[13]).toMatchObject({ start: "2026-02-01", end: "2026-02-28", label: null });
  expect(months[23]).toMatchObject({ key: "2026-12", end: "2026-12-31" });
  expect(timelineMonths(new Date(2028, 2, 31))[22]).toMatchObject({ end: "2028-02-29" });
});

test("dragging in either direction selects whole months and maps back to the same bars", () => {
  const period = timelinePeriod(months, 17, 14);
  expect(period).toBe("2026-03-01..2026-06-30");
  expect(timelineSelection(months, period)).toEqual({ from: 14, to: 17 });
  expect(timelineSelection(months, null)).toBeNull();
  expect(timelineSelection(months, "all")).toBeNull();
  expect(timelineSelection(months, "2001-01-01..2001-02-01" as Period)).toBeNull();
});

test("keyboard starts at the last month, moves, extends and stops at the edges", () => {
  expect(timelineStep(null, -1, false)).toEqual({ from: 23, to: 23 });
  expect(timelineStep({ from: 4, to: 6 }, 1, false)).toEqual({ from: 5, to: 7 });
  expect(timelineStep({ from: 4, to: 6 }, 1, true)).toEqual({ from: 4, to: 7 });
  expect(timelineStep({ from: 4, to: 4 }, -1, true)).toEqual({ from: 4, to: 4 });
  expect(timelineStep({ from: 0, to: 2 }, -1, false)).toEqual({ from: 0, to: 2 });
  expect(timelineStep({ from: 20, to: 23 }, 1, false)).toEqual({ from: 20, to: 23 });
});

test("month starts keep their month in every server time zone and database format", () => {
  for (const value of [
    "2026-03-01",
    "2026-03",
    "2026-03-01 00:00:00",
    "2026-03-01 00:00:00+01",
    "2026-03-01T00:00:00+05:30",
    "2026-03-01T00:00:00-0800",
    "2026-03-01T00:00:00Z",
  ])
    expect(timelineValues(months, [{ [DIM_KEY]: value, m0: "12.5" }], "m0")[14]).toBe(12.5);
  expect(toLabel("2026-03-01 00:00:00+01")).toBe("2026-03-01");
  expect(toLabel("2026-03-01 08:30:00+01")).toBe("2026-03-01 08:30:00+01");
});

test("source is the first dated chart of the home database", () => {
  const board = salesDashboard("shop");
  expect(timelineSource(board, board.widgets)?.widget.id).toBe("w0");
  const other = [{ connectionId: "c2" }];
  const moved = {
    ...board,
    datasets: board.datasets.map((entry) =>
      entry.id === "dw0" ? { ...entry, sources: other } : entry,
    ),
  };
  expect(timelineSource(moved, board.widgets)?.widget.id).toBe("w1");
  expect(timelineSource({ ...board, compare: other }, board.widgets)).toBeNull();
  expect(timelineSource({ ...board, datasets: [] }, board.widgets)).toBeNull();
});

test("quiet template survives saving and rejects invalid flags", () => {
  const theme = THEME_PRESETS.find((preset) => preset.name === "Ruhig")?.theme;
  expect(sanitizeTheme(theme)).toEqual(theme ?? null);
  expect(() => sanitizeTheme({ timeline: "ja" })).toThrow("timeline");
  const css = themeCss(theme);
  expect(css).toContain("--primary-foreground: #111111");
  expect(css).toContain("dashboard-widget-versus");
  expect(themeCss({ primary: "#1d4ed8" })).toContain("--primary-foreground: #ffffff");
});

test("timeline stays cheap with 500 charts and 5,000 rows", async () => {
  const board = salesDashboard("shop");
  board.datasets = Array.from({ length: 500 }, (_, index) => ({
    ...board.datasets[index % board.datasets.length],
    id: `d${index}`,
  }));
  board.widgets = board.datasets.map((entry, index) => ({
    ...board.widgets[0],
    id: `w${index}`,
    datasetId: entry.id,
    y: 500 - index,
  }));
  const rows = Array.from({ length: 5000 }, (_, index) => ({
    [DIM_KEY]: `${2026 - Math.floor(index / 12)}-${String(12 - (index % 12)).padStart(2, "0")}-01 00:00:00+01`,
    m0: String(index),
  }));
  let sql = "";
  const timing = await measureScenario(() => {
    const source = timelineSource(board, board.widgets);
    if (!source) throw new Error("Quelle fehlt");
    sql = datasetTrendSql(source.dataset, "postgres", "all", undefined, {
      start: months[0].start,
      end: null,
    });
    expect(timelineValues(months, rows, "m0")).toHaveLength(TIMELINE_MONTHS);
  });
  await reportScenario("dashboard-timeline", {
    ...timing,
    widgets: board.widgets.length,
    sourceRows: rows.length,
    bars: TIMELINE_MONTHS,
    databaseRequests: 1,
  });
  expect(sql).toContain("date_trunc('month'");
  expect(sql).toContain("2025-01-01");
  expect(timing.p95Ms).toBeLessThan(25);
});
