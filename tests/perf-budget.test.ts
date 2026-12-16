import { describe, expect, test } from "bun:test";
import { Virtualizer } from "@tanstack/react-virtual";
import {
  type GridMatch,
  gridCellText,
  rowsContainingText,
  runGridSearch,
} from "../src/lib/grid-search";
import { compileRegexSearch } from "../src/lib/regex-search";
import { applyResultView } from "../src/lib/result-grid";

const VIEWPORT_HEIGHT = 600;
const ROW_HEIGHT = 33;

function virtualizer(count: number, scrollOffset = 0) {
  const instance = new Virtualizer<Element, Element>({
    count,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
    getScrollElement: () => ({}) as Element,
    scrollToFn: () => undefined,
    observeElementRect: (_instance, cb) => {
      cb({ width: 800, height: VIEWPORT_HEIGHT });
      return () => undefined;
    },
    observeElementOffset: (_instance, cb) => {
      cb(scrollOffset, false);
      return () => undefined;
    },
  });
  instance._didMount();
  instance._willUpdate();
  return instance;
}

function rows(count: number, columns: string[]) {
  return Array.from({ length: count }, (_, row) => {
    const record: Record<string, unknown> = {};
    for (const [index, column] of columns.entries()) {
      const n = row * 7 + index;
      record[column] =
        n % 4 === 0 ? null : n % 4 === 1 ? n : n % 4 === 2 ? { nested: n } : `text ${n}`;
    }
    return record;
  });
}

describe("Ressourcenbudget: virtualisierte Tabellen", () => {
  test("rendert bei 100.000 Zeilen nur den sichtbaren Ausschnitt plus Overscan", () => {
    const items = virtualizer(100_000).getVirtualItems();
    const visible = Math.ceil(VIEWPORT_HEIGHT / ROW_HEIGHT);
    expect(items.length).toBeGreaterThanOrEqual(visible);
    expect(items.length).toBeLessThanOrEqual(visible + 2 * 10 + 1);
  });

  test("bleibt beim Scrollen ans Ende beim gleichen Fenster", () => {
    const total = 100_000 * ROW_HEIGHT;
    const items = virtualizer(100_000, total - VIEWPORT_HEIGHT).getVirtualItems();
    expect(items.length).toBeLessThanOrEqual(Math.ceil(VIEWPORT_HEIGHT / ROW_HEIGHT) + 2 * 10 + 1);
    expect(items.at(-1)?.index).toBe(99_999);
  });

  test("Gesamthöhe deckt alle Zeilen ab", () => {
    expect(virtualizer(100_000).getTotalSize()).toBe(100_000 * ROW_HEIGHT);
  });
});

describe("Performancebudget: Grid-Suche", () => {
  const columns = Array.from({ length: 20 }, (_, i) => `col_${i}`);
  const data = rows(5000, columns);

  test("Textsuche über 5.000 × 20 Zellen bleibt unter 250 ms", () => {
    const start = performance.now();
    const result = runGridSearch(data, columns, "text 7");
    const elapsed = performance.now() - start;
    expect(result.error).toBeNull();
    expect(result.matches.length).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(250);
  });

  test("Regex-Suche über 5.000 × 20 Zellen bleibt unter 400 ms", () => {
    const start = performance.now();
    const result = runGridSearch(data, columns, "^text \\d+1$", { regex: true });
    const elapsed = performance.now() - start;
    expect(result.error).toBeNull();
    expect(result.matches.length).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(400);
  });
});

const MIXED_WORDS = [
  "ORDER_ITEMS",
  "customer",
  "status open",
  "Bestellung",
  "SCOTT",
  "invoice",
  "Größe",
  "İstanbul",
  "\u212Aelvin",
  "Straße",
];

function mixedRows(count: number, columns: string[]) {
  return Array.from({ length: count }, (_, row) => {
    const record: Record<string, unknown> = {};
    for (const [index, column] of columns.entries()) {
      const n = row * 31 + index * 7;
      const kind = n % 10;
      const word = MIXED_WORDS[(row + index) % (row % 50 === 0 ? 10 : 6)];
      record[column] =
        kind === 0
          ? { note: word, id: n }
          : kind === 1
            ? null
            : kind < 5
              ? n
              : kind === 5
                ? `order ${n}`
                : `${word} ${n}`;
    }
    return record;
  });
}

function referenceSearch(
  rows: Record<string, unknown>[],
  columns: string[],
  query: string,
  options: { regex?: boolean; caseSensitive?: boolean } = {},
): GridMatch[] {
  const trimmed = query.trim();
  if (trimmed === "") return [];
  const matches: GridMatch[] = [];
  if (options.regex) {
    const compiled = compileRegexSearch(trimmed, {
      caseSensitive: options.caseSensitive,
      global: false,
    });
    if (!compiled.ok) return [];
    rows.forEach((row, rowIndex) => {
      for (const columnId of columns) {
        if (compiled.regex.test(gridCellText(row[columnId]))) matches.push({ rowIndex, columnId });
      }
    });
    return matches;
  }
  const needle = options.caseSensitive ? trimmed : trimmed.toLowerCase();
  rows.forEach((row, rowIndex) => {
    for (const columnId of columns) {
      const text = gridCellText(row[columnId]);
      if ((options.caseSensitive ? text : text.toLowerCase()).includes(needle)) {
        matches.push({ rowIndex, columnId });
      }
    }
  });
  return matches;
}

function sameMatches(actual: GridMatch[], expected: GridMatch[]) {
  expect(actual.length).toBe(expected.length);
  const mismatch = actual.findIndex(
    (match, index) =>
      match.rowIndex !== expected[index].rowIndex || match.columnId !== expected[index].columnId,
  );
  expect(mismatch).toBe(-1);
}

describe("Performancebudget: Grid-Suche über 50.000 × 20 gemischte Zellen", () => {
  const columns = Array.from({ length: 20 }, (_, i) => `col_${i}`);

  test("liefert exakt dieselben Treffer wie die Referenzsuche", () => {
    const data = mixedRows(50_000, columns);
    const cases: [string, { regex?: boolean; caseSensitive?: boolean }][] = [
      ["o", {}],
      ["or", {}],
      ["order", {}],
      ["k", {}],
      ["kelvin", {}],
      ["i", {}],
      ["istanbul", {}],
      ["größe", {}],
      ["İstanbul", {}],
      ["STRASSE", {}],
      ["straße", {}],
      ["null", {}],
      ["Order", { caseSensitive: true }],
      ["ORDER", { caseSensitive: true }],
      ["Größe", { caseSensitive: true }],
      ["^order \\d+5$", { regex: true }],
      ["^ORDER", { regex: true, caseSensitive: true }],
      ['\\{"note', { regex: true }],
      ["", {}],
    ];
    for (const [query, options] of cases) {
      sameMatches(
        runGridSearch(data, columns, query, options).matches,
        referenceSearch(data, columns, query, options),
      );
    }
    for (const query of ["k", "ke", "kel", "kelv", "kelvi", "kelvin", "elvin", "i", "is", "ist"]) {
      sameMatches(
        runGridSearch(data, columns, query).matches,
        referenceSearch(data, columns, query),
      );
    }
    for (const term of ["null", "k", "kelvin", "größe", "i\u0307stanbul", "order 1", "order 12"]) {
      const expected = data.filter((row) =>
        columns.some((column) =>
          gridCellText(row[column] ?? "NULL")
            .toLowerCase()
            .includes(term),
        ),
      );
      const actual = rowsContainingText(data, columns, term);
      expect(actual.length).toBe(expected.length);
      expect(actual.every((row, index) => row === expected[index])).toBe(true);
    }
  });

  test("erster Tastendruck kalt und Weitertippen bleiben im Budget", () => {
    const typed = ["o", "or", "ord", "orde", "order"];
    const data = mixedRows(50_000, columns);
    const coldStart = performance.now();
    const cold = runGridSearch(data, columns, "o");
    const coldElapsed = performance.now() - coldStart;
    expect(cold.matches.length).toBeGreaterThan(100_000);
    expect(coldElapsed).toBeLessThan(300);

    const incremental: number[] = [];
    for (let run = 0; run < 5; run++) {
      let previous = runGridSearch(data, columns, typed[0]).matches;
      for (const query of typed.slice(1)) {
        const start = performance.now();
        const { matches } = runGridSearch(data, columns, query);
        incremental.push(performance.now() - start);
        expect(matches.length).toBeLessThanOrEqual(previous.length);
        expect(previous.includes(matches[0])).toBe(true);
        previous = matches;
      }
      expect(runGridSearch(data, columns, "order").matches).toBe(previous);
    }
    incremental.sort((a, b) => a - b);
    const p95 = incremental[Math.ceil(incremental.length * 0.95) - 1];
    console.info(
      `Grid-Suche 50.000 × 20: kalt ${coldElapsed.toFixed(1)} ms, Weitertippen median ${incremental[incremental.length >> 1].toFixed(1)} ms, p95 ${p95.toFixed(1)} ms`,
    );
    expect(p95).toBeLessThan(40);
  });
});

test("lokale Textsortierung über 20.000 Zeilen bleibt unter 250 ms", () => {
  const rows = Array.from({ length: 20_000 }, (_, i) => ({
    name: `Eintrag ${((i * 7919) % 20000).toString(36)}`,
  }));
  const start = performance.now();
  const sorted = applyResultView(rows, ["name"], [{ column: "name", direction: "asc" }], {});
  expect(performance.now() - start).toBeLessThan(250);
  expect(sorted).toHaveLength(rows.length);
  expect(sorted).not.toBe(rows);
  expect(sorted[0].name).toBe("Eintrag 0");
});
