import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CardChart } from "../src/features/dashboard/charts/card-chart";
import { DataTable } from "../src/features/dashboard/charts/data-table";
import { ShareBar } from "../src/features/dashboard/charts/share-bar";
import { Stat } from "../src/features/dashboard/charts/stat";
import {
  columnTotal,
  DEFAULT_OPTIONS,
  fillTemplate,
  fmtCell,
  stageProgress,
  type TemplateMark,
} from "../src/lib/dashboards";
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

  test("Pipeline-Stufen, aufklappbare Details und Summen in Roh-Tabellen", () => {
    const stages = ["Lead", "Besichtigung", "Angebot", "Abschluss"];
    expect(stageProgress("Angebot", { stages })).toEqual({ step: 3, count: 4 });
    expect(stageProgress(7, { max: 5 })).toEqual({ step: 5, count: 5 });
    expect(stageProgress("unbekannt", { stages })).toEqual({ step: 0, count: 4 });
    expect(columnTotal([1, "2", null, 3], "sum")).toBe(6);
    expect(columnTotal([1, null, 3], "avg")).toBe(2);
    expect(columnTotal([null, "x"], "sum")).toBeNull();
    expect(columnTotal([1, null, "x"], "count")).toBe(2);
    const html = renderToStaticMarkup(
      createElement(DataTable, {
        rows: [
          {
            objekt: "Lindenweg 4",
            stufe: "Angebot",
            preis: 420000,
            notiz: "Käufer will bis Freitag",
          },
          { objekt: "Hafenstraße 9", stufe: "Lead", preis: 310000, notiz: null },
        ],
        shape: none,
        options: {
          ...DEFAULT_OPTIONS,
          columns: {
            stufe: { style: "steps", stages, badges: { Angebot: "#16a34a" } },
            preis: { prefix: "€", decimals: 0, total: "sum" },
            notiz: { label: "Notiz", detail: true },
          },
        },
      }),
    );
    expect(html).toContain("Details zeigen");
    expect(html).not.toContain("Käufer will bis Freitag");
    expect(html).not.toContain(">Notiz<");
    expect(html.match(/background:#16a34a/g)).toHaveLength(3);
    expect(html).toContain("€730.000");
    expect(html).toContain(">Gesamt<");
  });

  test("hidden und sub gelten auch für zugeordnete Spalten", () => {
    const html = renderToStaticMarkup(
      createElement(DataTable, {
        rows: [{ dim: "Nord", m0: 5, m1: 9 }],
        shape: {
          dimension: "dim",
          dimension2: null,
          metrics: [
            { key: "m0", label: "Umsatz" },
            { key: "m1", label: "Kosten" },
          ],
          hasDate: false,
        },
        options: { ...DEFAULT_OPTIONS, columns: { Kosten: { hidden: true } } },
      }),
    );
    expect(html).toContain("Umsatz");
    expect(html).not.toContain("Kosten");
  });

  test("Kartenwerte mit Schwellwert oder Badge erscheinen farbig", () => {
    const marks: TemplateMark[] = [];
    const text = fillTemplate(
      "Status \uE0009\uE001 {{status}}, CR {{cr}}, Quelle {{quelle}}",
      { status: "Turn off", cr: 0.01, quelle: "a*b" },
      {
        status: { badges: { "Turn off": "#e11d48" } },
        cr: { unit: "%", thresholds: [{ value: 0, color: "#71717a" }] },
      },
      true,
      () => undefined,
      marks,
    );
    expect(marks).toEqual([
      { text: "Turn off", color: "#e11d48" },
      { text: "0,01 %", color: "#71717a" },
    ]);
    expect(text).toBe("Status 9 \uE0000\uE001, CR \uE0001\uE001, Quelle a\\*b");
    const html = renderToStaticMarkup(
      createElement(CardChart, {
        rows: [{ status: "Turn off" }],
        shape: none,
        options: {
          ...DEFAULT_OPTIONS,
          template: "**{{status}}**",
          columns: { status: { badges: { "Turn off": "#e11d48" } } },
        },
      }),
    );
    expect(html).toContain('style="color:#e11d48">Turn off</span>');
  });

  test("Zahl und Textkarte lassen sich ausrichten", () => {
    const stat = (align: "left" | "center" | "right") =>
      renderToStaticMarkup(
        createElement(Stat, {
          rows: [{ n: 5 }],
          shape: { ...none, metrics: [{ key: "n", label: "n" }] },
          options: { ...DEFAULT_OPTIONS, align },
        }),
      );
    expect(stat("left")).not.toContain("text-center");
    expect(stat("center")).toContain("items-center justify-center text-center");
    expect(stat("right")).toContain("items-end text-right");
    const card = renderToStaticMarkup(
      createElement(CardChart, {
        rows: [{}],
        shape: none,
        options: { ...DEFAULT_OPTIONS, template: "## Titel", align: "right" },
      }),
    );
    expect(card).toContain("text-align:right");
  });
});
