import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Bars } from "../src/features/dashboard/charts/bars";
import {
  axisTicks,
  categories,
  clamped,
  seriesColor,
  thresholdColor,
} from "../src/features/dashboard/charts/chart-utils";
import { DataTable } from "../src/features/dashboard/charts/data-table";
import { CHARTS, DEFAULT_OPTIONS, DIM_KEY, fmtValue, fmtValueCompact } from "../src/lib/dashboards";

const shape = {
  dimension: DIM_KEY,
  dimension2: null,
  metrics: [{ key: "m0", label: "Umsatz", agg: "sum" as const }],
  hasDate: false,
};
const steps = [
  { value: 100, color: "#16a34a" },
  { value: 0, color: "#e11d48" },
  { value: 50, color: "#f59e0b" },
];

describe("Darstellung", () => {
  test("Schwellwerte nehmen die höchste erreichte Stufe, unabhängig von der Reihenfolge", () => {
    const options = { ...DEFAULT_OPTIONS, thresholds: steps };
    expect(thresholdColor(options, -1)).toBeUndefined();
    expect(thresholdColor(options, 0)).toBe("#e11d48");
    expect(thresholdColor(options, 99.9)).toBe("#f59e0b");
    expect(thresholdColor(options, 100)).toBe("#16a34a");
    expect(thresholdColor(options, null)).toBeUndefined();
    expect(thresholdColor({ ...DEFAULT_OPTIONS, thresholds: "x" as never }, 5)).toBeUndefined();
  });

  test("Farben je Reihe und Kategorie überschreiben die Palette", () => {
    const options = { ...DEFAULT_OPTIONS, colors: { Umsatz: "#123456", Nord: "#abcdef" } };
    expect(seriesColor(0, shape, options)).toBe("#123456");
    expect(seriesColor(0, shape, DEFAULT_OPTIONS)).toBe("var(--dash-accent)");
    expect(
      categories([{ dim: "constructor", m0: 1 }], shape, { colorOffset: 0, colors: {} })[0].color,
    ).toBe("var(--dash-color-1)");
    expect(thresholdColor({ ...DEFAULT_OPTIONS, thresholds: [null as never] }, 5)).toBeUndefined();
    const items = categories(
      [
        { dim: "Nord", m0: 1 },
        { dim: "Süd", m0: 2 },
      ],
      shape,
      options,
    );
    expect(items.map((item) => item.color)).toEqual(["#abcdef", "var(--dash-color-2)"]);
  });

  test("Achsengrenzen gelten nur, wenn sie eine gültige Spanne ergeben", () => {
    const exact = axisTicks(0, 99, 4, { yMin: 7, yMax: 95 });
    expect([exact[0], exact.at(-1)]).toEqual([7, 95]);
    expect(exact.every((tick) => tick >= 7 && tick <= 95)).toBe(true);
    expect(axisTicks(0, 80, 4, { yMin: null, yMax: 50 }).at(-1)).toBe(50);
    expect(axisTicks(0, 80, 4, { yMin: 90, yMax: 10 })).toEqual([0, 20, 40, 60, 80]);
    const y = clamped((value) => 200 - value, 200, 10);
    expect(y(500)).toBe(10);
    expect(y(-50)).toBe(200);
    expect(y(50)).toBe(150);
    expect(CHARTS.line.options).toContain("yMin");
    expect(CHARTS.bars.options).not.toContain("yMin");
  });

  test("Präfix steht vor dem Wert", () => {
    expect(fmtValue(1234.5, { unit: "", decimals: 2, prefix: "$" })).toBe("$1.234,50");
    expect(fmtValue(-1200, { unit: "", decimals: 0, prefix: "$" })).toBe("-$1.200");
    expect(fmtValueCompact(25_000, { unit: "k", decimals: null, prefix: "~" })).toBe("~25 Tsd. k");
  });

  test("Tabelle und Balken färben Werte nach Schwellwerten und Namen", () => {
    const rows = [
      { dim: "Nord", m0: 120 },
      { dim: "Süd", m0: 20 },
    ];
    const options = { ...DEFAULT_OPTIONS, thresholds: steps };
    const table = renderToStaticMarkup(createElement(DataTable, { rows, shape, options }));
    expect(table).toContain("color:#16a34a");
    expect(table).toContain("color:#e11d48");
    const bars = renderToStaticMarkup(
      createElement(Bars, {
        rows,
        shape,
        options: { ...DEFAULT_OPTIONS, colors: { Süd: "#0000ff" } },
      }),
    );
    expect(bars).toContain("background:#0000ff");
    expect(bars).toContain("background:var(--dash-accent)");
  });
});
