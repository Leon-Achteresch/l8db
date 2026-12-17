import { describe, expect, test } from "bun:test";
import {
  type CellSelection,
  hasSelectedCell,
  listSelectedCells,
  NO_EXTRA_CELLS,
  selectedColumnsByRow,
  selectedRowIndexes,
  selectionSize,
  shiftCellSelection,
  summarizeCellSelection,
  toggleCellSelection,
} from "../src/features/table/data-table/cell-selection";
import { parseCsv } from "../src/lib/csv-import";
import {
  cellsByRow,
  cellsToTsv,
  classifyNumericCell,
  describeSelectionStats,
  type GridCellRef,
  isCellInSelection,
  mergeSelectionCells,
  rangeCells,
  selectionCellCount,
  selectionRange,
  selectionToTsv,
  serializeSelectionCell,
  summarizeCells,
  summarizeSelection,
} from "../src/lib/grid-selection";

const columns = ["id", "name", "amount", "note"];
const rows = [
  { id: 1, name: "Ada", amount: "10.5", note: "a\tb" },
  { id: 2, name: "Linus", amount: null, note: "zeile1\nzeile2" },
  { id: 3, name: "Grace", amount: "20", note: "text" },
];

describe("selectionRange", () => {
  test("normalisiert Anker und Fokus in sichtbarer Reihenfolge", () => {
    const range = selectionRange(
      { anchor: { rowIndex: 2, columnId: "note" }, focus: { rowIndex: 0, columnId: "name" } },
      columns,
    );
    expect(range).toEqual({ rowStart: 0, rowEnd: 2, columnIds: ["name", "amount", "note"] });
  });

  test("liefert null bei fehlender oder unbekannter Auswahl", () => {
    expect(selectionRange(null, columns)).toBeNull();
    expect(
      selectionRange(
        { anchor: { rowIndex: 0, columnId: "weg" }, focus: { rowIndex: 0, columnId: "id" } },
        columns,
      ),
    ).toBeNull();
  });

  test("zählt Zellen und prüft Zugehörigkeit", () => {
    const range = selectionRange(
      { anchor: { rowIndex: 0, columnId: "id" }, focus: { rowIndex: 1, columnId: "name" } },
      columns,
    );
    expect(selectionCellCount(range)).toBe(4);
    expect(selectionCellCount(null)).toBe(0);
    expect(isCellInSelection(range, 1, "name")).toBe(true);
    expect(isCellInSelection(range, 2, "name")).toBe(false);
    expect(isCellInSelection(range, 0, "amount")).toBe(false);
  });
});

describe("selectionToTsv", () => {
  test("serialisiert NULL als leeres Feld und quotet Tabs, Umbrüche und Anführungszeichen", () => {
    expect(serializeSelectionCell(null)).toBe("");
    expect(serializeSelectionCell(undefined)).toBe("");
    expect(serializeSelectionCell("a\tb")).toBe('"a\tb"');
    expect(serializeSelectionCell("a\r\nb")).toBe('"a\r\nb"');
    expect(serializeSelectionCell('sagt "hi"')).toBe('sagt "hi"');
    expect(serializeSelectionCell('"x" a\nb')).toBe('"""x"" a\nb"');
    expect(serializeSelectionCell('"x"')).toBe('"""x"""');
    const line = ["a\nb", '"q"', "x\ty"].map(serializeSelectionCell).join("\t");
    expect(parseCsv(line, { delimiter: "\t", hasHeader: false }).rows).toEqual([
      ["a\nb", '"q"', "x\ty"],
    ]);
    expect(serializeSelectionCell({ a: 1 })).toBe('{"a":1}');
  });

  test("folgt der sichtbaren Spalten- und Zeilenreihenfolge", () => {
    const range = selectionRange(
      { anchor: { rowIndex: 0, columnId: "name" }, focus: { rowIndex: 1, columnId: "note" } },
      columns,
    );
    expect(selectionToTsv(rows, range)).toBe('Ada\t10.5\t"a\tb"\nLinus\t\t"zeile1\nzeile2"');
  });

  test("kann Kopfzeile voranstellen und liefert ohne Auswahl leeren Text", () => {
    const range = selectionRange(
      { anchor: { rowIndex: 2, columnId: "id" }, focus: { rowIndex: 2, columnId: "name" } },
      columns,
    );
    expect(selectionToTsv(rows, range, { includeHeader: true })).toBe("id\tname\n3\tGrace");
    expect(selectionToTsv(rows, null)).toBe("");
  });
});

describe("classifyNumericCell", () => {
  test("erkennt Zahlen, Text und NULL", () => {
    expect(classifyNumericCell(null)).toEqual({ kind: "null" });
    expect(classifyNumericCell(undefined)).toEqual({ kind: "null" });
    expect(classifyNumericCell(4)).toEqual({ kind: "number", value: 4 });
    expect(classifyNumericCell("-2.5")).toEqual({ kind: "number", value: -2.5 });
    expect(classifyNumericCell("1e3")).toEqual({ kind: "number", value: 1000 });
    expect(classifyNumericCell("abc")).toEqual({ kind: "text" });
    expect(classifyNumericCell("")).toEqual({ kind: "text" });
    expect(classifyNumericCell(true)).toEqual({ kind: "text" });
  });

  test("weist präzisionskritische Werte als nicht unterstützt aus", () => {
    expect(classifyNumericCell("123456789012345678901")).toEqual({ kind: "unsupported" });
    expect(classifyNumericCell("0.12345678901234567")).toEqual({ kind: "unsupported" });
    expect(classifyNumericCell(Number.NaN)).toEqual({ kind: "unsupported" });
    expect(classifyNumericCell(10n ** 30n)).toEqual({ kind: "unsupported" });
    expect(classifyNumericCell(42n)).toEqual({ kind: "number", value: 42 });
  });
});

describe("summarizeSelection", () => {
  test("ignoriert NULL und Text bei den Kennzahlen", () => {
    const range = selectionRange(
      { anchor: { rowIndex: 0, columnId: "amount" }, focus: { rowIndex: 2, columnId: "note" } },
      columns,
    );
    const stats = summarizeSelection(rows, range);
    expect(stats).not.toBeNull();
    expect(stats?.cellCount).toBe(6);
    expect(stats?.nullCount).toBe(1);
    expect(stats?.textCount).toBe(3);
    expect(stats?.numericCount).toBe(2);
    expect(stats?.sum).toBe(30.5);
    expect(stats?.min).toBe(10.5);
    expect(stats?.max).toBe(20);
    expect(stats?.average).toBe(15.25);
  });

  test("liefert keine Zahlenkennzahlen ohne numerische Werte", () => {
    const range = selectionRange(
      { anchor: { rowIndex: 0, columnId: "name" }, focus: { rowIndex: 1, columnId: "name" } },
      columns,
    );
    const stats = summarizeSelection(rows, range);
    expect(stats?.numericCount).toBe(0);
    expect(stats?.sum).toBeNull();
    expect(stats?.average).toBeNull();
    expect(stats?.min).toBeNull();
    expect(stats?.max).toBeNull();
  });

  test("liefert null ohne Auswahl", () => {
    expect(summarizeSelection(rows, null)).toBeNull();
    expect(describeSelectionStats(null)).toBe("");
  });
});

describe("describeSelectionStats", () => {
  test("nennt Anzahl, Summe und Mittelwert", () => {
    const range = selectionRange(
      { anchor: { rowIndex: 0, columnId: "amount" }, focus: { rowIndex: 2, columnId: "amount" } },
      columns,
    );
    const text = describeSelectionStats(summarizeSelection(rows, range));
    expect(text).toContain("3 Zellen");
    expect(text).toContain("1 NULL");
    expect(text).toContain("Σ 30.5");
    expect(text).toContain("Ø 15.25");
    expect(text).toContain("Min 10.5");
    expect(text).toContain("Max 20");
  });

  test("weist nicht berechenbare Werte aus", () => {
    const oddRows = [{ v: "123456789012345678901" }];
    const range = selectionRange(
      { anchor: { rowIndex: 0, columnId: "v" }, focus: { rowIndex: 0, columnId: "v" } },
      ["v"],
    );
    expect(describeSelectionStats(summarizeSelection(oddRows, range))).toContain(
      "1 nicht berechenbar",
    );
  });
});

describe("mergeSelectionCells", () => {
  test("vereint Rechteck und Einzelzellen ohne Duplikate", () => {
    const range = selectionRange(
      { anchor: { rowIndex: 0, columnId: "name" }, focus: { rowIndex: 1, columnId: "name" } },
      columns,
    );
    const cells = mergeSelectionCells(range, [
      { rowIndex: 0, columnId: "name" },
      { rowIndex: 2, columnId: "amount" },
    ]);
    expect(cells).toHaveLength(3);
    expect(cells).toContainEqual({ rowIndex: 2, columnId: "amount" });
  });
});

describe("cellsToTsv", () => {
  test("kopiert Einzelspalte zeilenweise", () => {
    const tsv = cellsToTsv(
      rows,
      [
        { rowIndex: 2, columnId: "name" },
        { rowIndex: 0, columnId: "name" },
      ],
      columns,
    );
    expect(tsv).toBe("Ada\nGrace");
  });

  test("lässt nicht ausgewählte Zellen im Raster leer", () => {
    const tsv = cellsToTsv(
      rows,
      [
        { rowIndex: 0, columnId: "name" },
        { rowIndex: 1, columnId: "amount" },
      ],
      columns,
    );
    expect(tsv).toBe("Ada\t\n\t");
  });
});

describe("arithmetische Zellauswahl", () => {
  test("Zahlen mit geschütztem Leerzeichen oder BOM zählen wie bei trim() als Zahl", () => {
    const rows = [{ a: "\u00a05" }, { a: "\ufeff3" }, { a: "\u00a0x" }];
    const range = selectionRange(
      { anchor: { rowIndex: 0, columnId: "a" }, focus: { rowIndex: 2, columnId: "a" } },
      ["a"],
    );
    expect(summarizeCellSelection(rows, NO_EXTRA_CELLS, range)).toMatchObject({
      numericCount: 2,
      textCount: 1,
      sum: 8,
    });
  });

  type Cell = GridCellRef;
  const gridColumns = ["a", "b", "c", "d", "e"];
  const values: unknown[] = [
    0.1,
    "0.2",
    null,
    " 5",
    "x",
    7n,
    true,
    "",
    " 3",
    1e300,
    "12345678901234567",
  ];
  const grid = Array.from({ length: 12 }, (_, row) =>
    Object.fromEntries(
      gridColumns.map((column, index) => [column, values[(row * 5 + index) % values.length]]),
    ),
  );
  const key = (cell: Cell) => `${cell.rowIndex}:${cell.columnId}`;

  type Reference = { extras: Cell[]; active: Cell | null; anchor: Cell | null };
  type Arithmetic = { cells: CellSelection; active: Cell | null; anchor: Cell | null };

  function rangeOf(state: { active: Cell | null; anchor: Cell | null }) {
    return state.active && state.anchor
      ? selectionRange({ anchor: state.anchor, focus: state.active }, gridColumns)
      : null;
  }

  function referenceCells(state: Reference): Cell[] {
    const range = rangeOf(state);
    return state.extras.length === 0 ? rangeCells(range) : mergeSelectionCells(range, state.extras);
  }

  function referenceToggle(state: Reference, cell: Cell): Reference {
    const committed = mergeSelectionCells(rangeOf(state), state.extras);
    const wasSelected = committed.some((entry) => key(entry) === key(cell));
    const next = wasSelected
      ? committed.filter((entry) => key(entry) !== key(cell))
      : [...committed, cell];
    const active = wasSelected ? (next[0] ?? null) : cell;
    return { extras: next, active, anchor: active };
  }

  function expectSame(reference: Reference, actual: Arithmetic) {
    expect(actual.active).toEqual(reference.active);
    expect(actual.anchor).toEqual(reference.anchor);
    const range = rangeOf(actual);
    const expected = referenceCells(reference);
    expect(selectionSize(actual.cells, range)).toBe(expected.length);
    if (actual.cells.size === 0) {
      expect(reference.extras).toHaveLength(0);
      return;
    }
    expect(listSelectedCells(actual.cells, range).map(key)).toEqual(expected.map(key));
    for (let rowIndex = 0; rowIndex < grid.length; rowIndex++) {
      for (const columnId of gridColumns) {
        expect(
          hasSelectedCell(actual.cells, rowIndex, columnId) ||
            isCellInSelection(range, rowIndex, columnId),
        ).toBe(expected.some((cell) => cell.rowIndex === rowIndex && cell.columnId === columnId));
      }
    }
    const byRow = selectedColumnsByRow(actual.cells, range);
    const referenceByRow = cellsByRow(expected);
    expect(byRow.size).toBe(referenceByRow.size);
    for (let rowIndex = -1; rowIndex <= grid.length; rowIndex++) {
      expect(byRow.get(rowIndex)).toEqual(referenceByRow.get(rowIndex));
    }
    expect(selectedRowIndexes(actual.cells, range)).toEqual(
      [...referenceByRow.keys()].sort((a, b) => a - b),
    );
    expect(summarizeCellSelection(grid, actual.cells, range)).toEqual(
      summarizeCells(grid, expected),
    );
  }

  test("Bereich, Strg-Klick, Abwählen und Strg+A verhalten sich wie die materialisierte Auswahl", () => {
    let reference: Reference = {
      extras: [],
      active: { rowIndex: 3, columnId: "c" },
      anchor: { rowIndex: 1, columnId: "a" },
    };
    let actual: Arithmetic = { cells: NO_EXTRA_CELLS, ...reference };
    const toggle = (cell: Cell) => {
      reference = referenceToggle(reference, cell);
      const next = toggleCellSelection(actual.cells, rangeOf(actual), cell);
      actual = { cells: next.cells, active: next.active, anchor: next.active };
      expectSame(reference, actual);
    };
    expectSame(reference, actual);
    toggle({ rowIndex: 2, columnId: "b" });
    toggle({ rowIndex: 5, columnId: "d" });
    toggle({ rowIndex: 2, columnId: "b" });
    toggle({ rowIndex: 1, columnId: "a" });
    toggle({ rowIndex: 1, columnId: "b" });
    toggle({ rowIndex: 5, columnId: "d" });
    const all = { rowIndex: grid.length - 1, columnId: "e" };
    reference = { extras: [], active: { rowIndex: 0, columnId: "a" }, anchor: all };
    actual = { cells: NO_EXTRA_CELLS, active: reference.active, anchor: all };
    expectSame(reference, actual);
    toggle({ rowIndex: 0, columnId: "a" });
    toggle({ rowIndex: 4, columnId: "c" });
    expect(listSelectedCells(actual.cells, rangeOf(actual))).toHaveLength(grid.length * 5 - 2);
  });

  test("zufällige Klickfolgen entsprechen der bisherigen Auswahllogik", () => {
    let seed = 7;
    const random = (limit: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % limit;
    };
    const randomCell = () => ({
      rowIndex: random(grid.length),
      columnId: gridColumns[random(gridColumns.length)],
    });
    let reference: Reference = { extras: [], active: null, anchor: null };
    let actual: Arithmetic = { cells: NO_EXTRA_CELLS, active: null, anchor: null };
    for (let step = 0; step < 400; step++) {
      const op = random(10);
      const cell = randomCell();
      if (op < 2) {
        reference = { extras: [], active: cell, anchor: cell };
        actual = { cells: NO_EXTRA_CELLS, active: cell, anchor: cell };
      } else if (op < 4) {
        reference = { ...reference, extras: [], active: cell };
        actual = { ...actual, cells: NO_EXTRA_CELLS, active: cell };
      } else if (op < 5) {
        reference = { ...reference, active: cell };
        actual = { ...actual, active: cell };
      } else if (op < 6) {
        const delta = random(3) - 1;
        const shift = (entry: Cell | null) =>
          entry && { ...entry, rowIndex: entry.rowIndex - delta };
        reference = {
          extras: reference.extras.map((entry) => ({ ...entry, rowIndex: entry.rowIndex - delta })),
          active: shift(reference.active),
          anchor: shift(reference.anchor),
        };
        actual = {
          cells: shiftCellSelection(actual.cells, delta),
          active: shift(actual.active),
          anchor: shift(actual.anchor),
        };
      } else {
        reference = referenceToggle(reference, cell);
        const next = toggleCellSelection(actual.cells, rangeOf(actual), cell);
        actual = { cells: next.cells, active: next.active, anchor: next.active };
      }
      expectSame(reference, actual);
    }
  });

  test("Strg-Klick nach Strg+A über 10.000 × 40 bleibt unter 5 ms ohne Zellmaterialisierung", () => {
    const wide = Array.from({ length: 40 }, (_, index) => `col_${index}`);
    const range = selectionRange(
      {
        anchor: { rowIndex: 9_999, columnId: wide[39] },
        focus: { rowIndex: 0, columnId: wide[0] },
      },
      wide,
    );
    const timings: number[] = [];
    let cells = NO_EXTRA_CELLS;
    let active: Cell | null = { rowIndex: 0, columnId: wide[0] };
    for (let run = 0; run < 20; run++) {
      const start = performance.now();
      const first = toggleCellSelection(NO_EXTRA_CELLS, range, {
        rowIndex: 5_000,
        columnId: wide[7],
      });
      const second = toggleCellSelection(
        first.cells,
        selectionRange({ anchor: first.active as Cell, focus: first.active as Cell }, wide),
        { rowIndex: 12_000, columnId: wide[3] },
      );
      const visible = selectedColumnsByRow(second.cells, null);
      for (let row = 4_990; row < 5_030; row++) visible.get(row);
      selectionSize(second.cells, null);
      timings.push(performance.now() - start);
      cells = second.cells;
      active = second.active;
    }
    timings.sort((a, b) => a - b);
    expect(timings[Math.ceil(timings.length * 0.95) - 1]).toBeLessThan(5);
    expect(cells.added).toHaveLength(1);
    expect(cells.removed.size).toBe(1);
    expect(cells.size).toBe(400_000);
    expect(active).toEqual({ rowIndex: 12_000, columnId: wide[3] });
    expect(selectedColumnsByRow(cells, null).get(5_000)?.has(wide[7])).toBe(false);
    expect(selectedColumnsByRow(cells, null).get(5_000)?.size).toBe(39);
  });
});
