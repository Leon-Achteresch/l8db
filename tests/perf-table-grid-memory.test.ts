import { heapStats } from "bun:jsc";
import { expect, test } from "bun:test";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import {
  cellSelectionToTsv,
  listSelectedCells,
  NO_EXTRA_CELLS,
  selectedColumnsByRow,
  selectionSize,
  shiftCellSelection,
  toggleCellSelection,
} from "../src/features/table/data-table/cell-selection";
import { startVisibleInterval } from "../src/features/table/data-table/visible-interval";
import {
  gridCellText,
  matchedColumnsByRow,
  releaseGridSearch,
  runGridSearch,
} from "../src/lib/grid-search";
import { cellsByRow, cellsToTsv } from "../src/lib/grid-selection";
import { filterResultRows } from "../src/lib/result-grid";

const MIB = 1024 * 1024;
const COLUMNS = Array.from({ length: 50 }, (_, index) => `col_${index}`);

function heapMib() {
  Bun.gc(true);
  Bun.gc(true);
  return heapStats().heapSize / MIB;
}

function wideRows(count: number) {
  return Array.from({ length: count }, (_, row) =>
    Object.fromEntries(
      COLUMNS.map((column, index) => {
        if (index % 25 === 7) return [column, { id: row, tags: ["Alpha"], text: `Eintrag ${row}` }];
        if (index % 5 === 0) return [column, row * index];
        if (index % 5 === 1) return [column, `Zeile ${row} Spalte ${index}`];
        if (index % 5 === 2) return [column, null];
        if (index % 5 === 3) return [column, row % 2 === 0];
        return [column, `wert-${row % 100}`];
      }),
    ),
  );
}

test("searching 50,000 × 50 cells keeps no copy of the cell texts and frees its hits on release", async () => {
  const rows = wideRows(50_000);
  const before = heapMib();
  const narrow = runGridSearch(rows, COLUMNS, "zeile 4999");
  expect(narrow.matches).toHaveLength(110);
  const afterNarrow = heapMib() - before;

  const openBroad = () => {
    const broad = runGridSearch(rows, COLUMNS, "e");
    const byRow = matchedColumnsByRow(broad.matches);
    const hitCount = broad.matches.length;
    expect(hitCount).toBeGreaterThan(1_000_000);
    for (let row = 25_000; row < 25_060; row++) expect(byRow.get(row)?.size).toBeGreaterThan(0);
    return { hitCount, whileOpenMib: heapMib() - before };
  };
  const { hitCount: hits, whileOpenMib: whileOpen } = openBroad();
  releaseGridSearch(rows);
  await Bun.sleep(0);
  const afterRelease = heapMib() - before;

  let run = 0;
  const cold = await measureScenario(() => {
    releaseGridSearch(rows);
    runGridSearch(rows, COLUMNS, `zzz${run++}`);
  });
  await reportScenario("table-grid-search-memory", {
    ...cold,
    rows: rows.length,
    columns: COLUMNS.length,
    hits,
    afterNarrowMib: afterNarrow,
    whileOpenMib: whileOpen,
    afterReleaseMib: afterRelease,
    databaseRequests: 0,
    limits: { p95Ms: 1500, whileOpenMib: 140, afterReleaseMib: 25 },
  });
  expect(afterNarrow).toBeLessThan(25);
  expect(whileOpen).toBeLessThan(140);
  expect(afterRelease).toBeLessThan(25);
  expect(cold.p95Ms).toBeLessThan(1500);
});

test("lazy match columns equal the materialized index and keep their identity", () => {
  const rows = wideRows(400);
  const { matches } = runGridSearch(rows, COLUMNS, "9");
  const expected = cellsByRow(matches);
  const lazy = matchedColumnsByRow(matches);
  for (let row = -1; row <= rows.length; row++) {
    expect(lazy.get(row)).toEqual(expected.get(row));
    expect(lazy.get(row)).toBe(lazy.get(row));
  }
  expect(matchedColumnsByRow([]).get(0)).toBeUndefined();
});

test("a second Ctrl range over 10,000 × 50 cells stays compact and copies without cell objects", async () => {
  const rows = wideRows(30_000);
  const range = (rowStart: number, rowEnd: number) => ({ rowStart, rowEnd, columnIds: COLUMNS });
  const first = toggleCellSelection(NO_EXTRA_CELLS, range(0, 9_999), {
    rowIndex: 5,
    columnId: COLUMNS[3],
  });
  const before = heapMib();
  let cells = first.cells;
  const commit = await measureScenario(() => {
    cells = toggleCellSelection(first.cells, range(15_000, 24_999), {
      rowIndex: 28_000,
      columnId: COLUMNS[1],
    }).cells;
  });
  const retained = heapMib() - before;
  expect(cells.size).toBe(1_000_000);
  expect(selectionSize(cells, range(5_000, 20_000))).toBe(1_250_000);
  let tsv = "";
  const copy = await measureScenario(() => {
    tsv = cellSelectionToTsv(rows, cells, null, COLUMNS);
  }, 5);
  expect(tsv.split("\n")).toHaveLength(20_001);
  await reportScenario("table-ctrl-range-selection", {
    commit,
    copy,
    selectedCells: cells.size,
    retainedMib: retained,
    databaseRequests: 0,
    limits: { commitP95Ms: 60, copyP95Ms: 1500, retainedMib: 6 },
  });
  expect(retained).toBeLessThan(6);
  expect(commit.p95Ms).toBeLessThan(60);
  expect(copy.p95Ms).toBeLessThan(1500);
});

test("copying a scattered selection matches the materialized reference", () => {
  const rows = wideRows(40);
  const columnIds = COLUMNS.slice(0, 9);
  let seed = 11;
  const random = (limit: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % limit;
  };
  let cells = NO_EXTRA_CELLS;
  for (let step = 0; step < 300; step++) {
    const rowStart = random(rows.length);
    const from = random(columnIds.length);
    const range =
      random(3) === 0
        ? {
            rowStart,
            rowEnd: Math.min(rows.length - 1, rowStart + random(6)),
            columnIds: columnIds.slice(from, from + 1 + random(4)),
          }
        : null;
    expect(cellSelectionToTsv(rows, cells, range, columnIds)).toBe(
      cellsToTsv(rows, listSelectedCells(cells, range), columnIds),
    );
    cells = toggleCellSelection(cells, range, {
      rowIndex: random(rows.length),
      columnId: columnIds[random(columnIds.length)],
    }).cells;
    if (step % 60 === 59) cells = NO_EXTRA_CELLS;
  }
  const shifted = shiftCellSelection(
    toggleCellSelection(
      toggleCellSelection(NO_EXTRA_CELLS, null, { rowIndex: 9, columnId: "col_1" }).cells,
      { rowStart: 12, rowEnd: 13, columnIds },
      { rowIndex: 20, columnId: "col_2" },
    ).cells,
    5,
  );
  expect([...(selectedColumnsByRow(shifted, null).get(7) ?? [])]).toEqual(columnIds);
  expect(selectedColumnsByRow(shifted, null).get(12)).toBeUndefined();
});

test("the contains filter scans 20,000 long texts without copying them", async () => {
  const words = ["İstanbul", "\u212Aelvin", "Straße", "ORDER", "Größe", "kiwi"];
  const mixed = Array.from({ length: 2_000 }, (_, row) => ({
    c:
      row % 7 === 0
        ? null
        : row % 7 === 1
          ? row * 1.5
          : row % 7 === 2
            ? { note: words[row % words.length] }
            : row % 7 === 3
              ? row % 2 === 0
              : `${words[row % words.length]} ${row}`,
  }));
  for (const value of ["i", "k", "kelvin", "istanbul", "ß", "Größe", "1.5", "tru", "e", '{"note']) {
    const needle = value.trim().toLowerCase();
    expect(filterResultRows(mixed, { c: { operator: "contains", value } })).toEqual(
      mixed.filter((row) => row.c !== null && gridCellText(row.c).toLowerCase().includes(needle)),
    );
  }
  const long = "Lorem Ipsum dolor sit amet ".repeat(75);
  const rows = Array.from({ length: 20_000 }, (_, row) => ({ c: `Kunde ${row} ${long}` }));
  const timing = await measureScenario(() => {
    expect(
      filterResultRows(rows, { c: { operator: "contains", value: "kunde 1999" } }),
    ).toHaveLength(11);
  });
  await reportScenario("table-contains-long-text", {
    ...timing,
    rows: rows.length,
    charactersPerCell: rows[0].c.length,
    limits: { p95Ms: 250 },
  });
  expect(timing.p95Ms).toBeLessThan(250);
});

test("auto refresh sleeps while the window is hidden and catches up once", async () => {
  const listeners = new Set<() => void>();
  const page = {
    visibilityState: "visible",
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { value: page, configurable: true });
  const show = (state: string) => {
    page.visibilityState = state;
    for (const listener of listeners) listener();
  };
  try {
    let runs = 0;
    const stop = startVisibleInterval(30, () => runs++);
    show("hidden");
    await Bun.sleep(120);
    expect(runs).toBe(0);
    show("visible");
    await Bun.sleep(5);
    expect(runs).toBe(1);
    show("hidden");
    show("visible");
    await Bun.sleep(5);
    expect(runs).toBe(1);
    await Bun.sleep(60);
    expect(runs).toBeGreaterThan(1);
    stop();
    expect(listeners.size).toBe(0);
    const stopped = runs;
    show("visible");
    await Bun.sleep(70);
    expect(runs).toBe(stopped);
  } finally {
    if (previous) Object.defineProperty(globalThis, "document", previous);
    else Reflect.deleteProperty(globalThis, "document");
  }
});
