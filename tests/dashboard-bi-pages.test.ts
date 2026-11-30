import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CardChart } from "../src/features/dashboard/charts/card-chart";
import { DataTable } from "../src/features/dashboard/charts/data-table";
import { ShareBar } from "../src/features/dashboard/charts/share-bar";
import { Stat } from "../src/features/dashboard/charts/stat";
import { DEFAULT_OPTIONS, fillTemplate, fmtCell } from "../src/lib/dashboards";
import { parseMarkdown } from "../src/lib/markdown";

const none = { dimension: null, dimension2: null, metrics: [], hasDate: false };

describe("BI-Seiten", () => {
  test("stat zeigt Zahl, Zusatzwert und Zeile ohne Sparkline", () => {
    const html = renderToStaticMarkup(
      createElement(Stat, {
        rows: [{ fraud: 9669, anteil: "19.7", quellen: 8 }],
        shape: {
          ...none,
          metrics: [
            { key: "fraud", label: "fraud" },
            { key: "anteil", label: "anteil" },
          ],
        },
        options: {
          ...DEFAULT_OPTIONS,
          template: "{{quellen}} Quellen, {{unbekannt}}",
          thresholds: [{ value: 1000, color: "#e11d48" }],
          columns: { anteil: { unit: "%", decimals: 1 } },
        },
      }),
    );
    expect(html).toContain("9.669");
    expect(html).toContain("color:#e11d48");
    expect(html).toContain("19,7 %");
    expect(html).toContain("8 Quellen, {{unbekannt}}");
    expect(html).not.toContain("<svg");
  });

  test("Tabelle formatiert Spalten, Badges, Punkte, zweite Zeile und Zeilenfarbe", () => {
    const html = renderToStaticMarkup(
      createElement(DataTable, {
        rows: [
          {
            haus: "Villa",
            ort: "Pafos",
            status: "Pending",
            preis: 1650000,
            aktion: "Turn off",
            geheim: 1,
          },
          {
            haus: "Studio",
            ort: "Larnaka",
            status: "Available",
            preis: 198000,
            aktion: "Keep",
            geheim: 2,
          },
        ],
        shape: none,
        options: {
          ...DEFAULT_OPTIONS,
          columns: {
            haus: { label: "Home", sub: "ort" },
            status: { style: "dot", badges: { Pending: "#d97706", Available: "#16a34a" } },
            preis: { label: "Price", prefix: "€", decimals: 0 },
            aktion: { style: "badge", badges: { "Turn off": "#e11d48" }, row: true },
            geheim: { hidden: true },
          },
        },
      }),
    );
    expect(html).toContain(">Home<");
    expect(html).toContain(">Price<");
    expect(html).not.toContain(">ort<");
    expect(html).not.toContain(">geheim<");
    expect(html).toContain("Pafos");
    expect(html).toContain("€1.650.000");
    expect(html).toContain("background:#d97706");
    expect(html).toContain("box-shadow:inset 2px 0 0 #e11d48");
    expect(html.match(/inset 2px/g)?.length).toBe(1);
  });

  test("card füllt Markdown mit Werten und maskiert sie", () => {
    const html = renderToStaticMarkup(
      createElement(CardChart, {
        rows: [{ quelle: "push_*network*", klicks: 4517, cr: 0.01 }],
        shape: none,
        options: {
          ...DEFAULT_OPTIONS,
          template: "## {{quelle}} abschalten\n| Fraud | {{klicks}} |\n|---|---:|\n| CR | {{cr}} |",
          columns: { cr: { unit: "%", decimals: 2 } },
        },
      }),
    );
    expect(html).toContain("<span>network</span>");
    expect(html).not.toContain("<em>");
    expect(html).toContain("<table");
    expect(html).toContain("4.517");
    expect(html).toContain("0,01 %");
    expect(fillTemplate("{{a}}", { a: "x|y[z]" }, null, true)).toBe("x\\|y\\[z\\]");
    expect(fmtCell(null, undefined)).toBe("–");
  });

  test("Markdown-Tabellen haben Kopf, Ausrichtung und maskierte Trennstriche", () => {
    const [table] = parseMarkdown("| A | B |\n|:--|--:|\n| 1 | a\\|b |");
    expect(table).toMatchObject({ t: "table", align: ["left", "right"] });
    expect(table.t === "table" && table.rows[0][1]).toEqual([{ t: "text", v: "a|b" }]);
  });

  test("share zeigt Anteile als Balken und Liste", () => {
    const html = renderToStaticMarkup(
      createElement(ShareBar, {
        rows: [
          { dim: "Good", m0: 26050 },
          { dim: "Fraud", m0: 5149 },
          { dim: "Leer", m0: 0 },
        ],
        shape: { ...none, dimension: "dim", metrics: [{ key: "m0", label: "Spend" }] },
        options: { ...DEFAULT_OPTIONS, prefix: "$", colors: { Fraud: "#e11d48" } },
      }),
    );
    expect(html).toContain("flex-grow:5149");
    expect(html).toContain("background:#e11d48");
    expect(html).toContain("$26.050");
    expect(html).toContain("83 %");
    expect(html).not.toContain("Leer");
  });
});

describe("Review-Korrekturen BI-Seiten", () => {
  test("Metriken behalten Einheit, Spalten erscheinen nur mit Format, NULL bleibt leer", () => {
    const html = renderToStaticMarkup(
      createElement(DataTable, {
        rows: [{ region: "Nord", umsatz: "1234.5000", id: 7, aktion: "Keep" }],
        shape: {
          dimension: "region",
          dimension2: null,
          metrics: [{ key: "umsatz", label: "umsatz" }],
          hasDate: false,
        },
        options: {
          ...DEFAULT_OPTIONS,
          unit: "€",
          decimals: 2,
          totals: false,
          columns: { umsatz: { label: "Umsatz" }, aktion: { style: "badge" } },
        },
      }),
    );
    expect(html).toContain("1.234,50 €");
    expect(html).toContain(">Keep<");
    expect(html).not.toContain(">id<");
    const stat = renderToStaticMarkup(
      createElement(Stat, {
        rows: [{ v: null }],
        shape: { ...none, metrics: [{ key: "v", label: "v" }] },
        options: { ...DEFAULT_OPTIONS, thresholds: [{ value: 0, color: "#e11d48" }] },
      }),
    );
    expect(stat).toContain(">–<");
    expect(stat).not.toContain("#e11d48");
  });

  test("Werte am Zeilenanfang werden kein Markdown, | außerhalb von Tabellen bleibt sichtbar", () => {
    const text = fillTemplate("{{a}}\n## {{b}}", { a: "# Titel", b: "A|B" }, null, true);
    const blocks = parseMarkdown(text);
    expect(blocks[0]?.t).toBe("p");
    expect(JSON.stringify(blocks)).toContain('"v":"#"');
    expect(JSON.stringify(blocks)).toContain('"v":"|"');
    expect(parseMarkdown("| Hinweis\n---")[0]?.t).toBe("p");
  });
});
