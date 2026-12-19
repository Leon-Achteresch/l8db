import { describe, expect, test } from "bun:test";
import {
  type ColumnDragLayout,
  columnDragBounds,
  columnDragTarget,
  columnDropLeft,
  columnEdgeScroll,
  columnPinnedWidth,
  columnRestLeft,
} from "../src/features/table/data-table/column-drag-target";

const widths = [48, 100, 300, 120, 80, 200];
const free = (from: number, scrollLeft = 0): ColumnDragLayout => ({
  widths,
  pinnedCount: 1,
  from,
  scrollLeft,
});
const pinned = (from: number, scrollLeft = 0): ColumnDragLayout => ({
  widths,
  pinnedCount: 3,
  from,
  scrollLeft,
});

describe("columnDragTarget", () => {
  test("tauscht, sobald die gezogene Spalte den Nachbarn zur Hälfte überdeckt", () => {
    expect(columnDragTarget(free(1), 48 + 149)).toBe(1);
    expect(columnDragTarget(free(1), 48 + 151)).toBe(2);
    expect(columnDragTarget(free(2), 148 - 49)).toBe(2);
    expect(columnDragTarget(free(2), 148 - 51)).toBe(1);
    expect(columnDragTarget(free(2), 148 + 61)).toBe(3);
    expect(columnDragTarget(free(2), 148 + 161)).toBe(4);
  });

  test("bleibt am Rand der Tabelle stehen", () => {
    expect(columnDragTarget(free(1), -500)).toBe(1);
    expect(columnDragTarget(free(4), -500)).toBe(1);
    expect(columnDragTarget(free(1), 5000)).toBe(5);
  });

  test("hält den Tausch, bis die Spalte deutlich zurückgezogen wird", () => {
    expect(columnDragTarget(free(1), 48 + 147, 2)).toBe(2);
    expect(columnDragTarget(free(1), 48 + 143, 2)).toBe(1);
    expect(columnDragTarget(free(2), 148 - 47, 1)).toBe(1);
    expect(columnDragTarget(free(2), 148 - 43, 1)).toBe(2);
  });

  test("rechnet die Scrollposition nur bei freien Spalten ein", () => {
    expect(columnDragTarget(free(3, 0), 448 + 39)).toBe(3);
    expect(columnDragTarget(free(3, 60), 388 + 39)).toBe(3);
    expect(columnDragTarget(free(3, 60), 388 + 41)).toBe(4);
    expect(columnDragTarget(pinned(1, 60), 48 + 149)).toBe(1);
    expect(columnDragTarget(pinned(1, 60), 48 + 151)).toBe(2);
  });

  test("fixiert erst, wenn die letzte fixierte Spalte zur Hälfte überdeckt ist", () => {
    expect(columnDragTarget(pinned(4), 448)).toBe(3);
    expect(columnDragTarget(pinned(4), 299)).toBe(3);
    expect(columnDragTarget(pinned(4), 297)).toBe(2);
    expect(columnDragTarget(pinned(4), 97)).toBe(1);
  });

  test("löst die Fixierung erst nach deutlichem Herausziehen", () => {
    expect(columnDragTarget(pinned(2), 148 + 10)).toBe(2);
    expect(columnDragTarget(pinned(2), 148 + 59)).toBe(2);
    expect(columnDragTarget(pinned(2), 148 + 61)).toBe(3);
    expect(columnDragTarget(pinned(2, 150), 148 + 15)).toBe(2);
    expect(columnDragTarget(pinned(2, 150), 148 + 17)).toBe(4);
    expect(columnDragTarget(pinned(2, 150), 148 + 151)).toBe(5);
  });

  test("überspringt beim Lösen verborgene Spalten und landet sichtbar", () => {
    const layout: ColumnDragLayout = {
      widths: [48, 136, 163, 192, 192],
      pinnedCount: 2,
      from: 1,
      scrollLeft: 240,
    };
    expect(columnDragTarget(layout, 48 + 18)).toBe(1);
    expect(columnDragTarget(layout, 48 + 20)).toBe(3);
    expect(columnDropLeft(layout, 3)).toBe(163);
  });

  test("überspringt unter dem fixierten Bereich verborgene Spalten", () => {
    expect(columnDragTarget(pinned(5, 150), 460)).toBe(5);
    expect(columnDragTarget(pinned(5, 150), 457)).toBe(4);
    expect(columnDragTarget(pinned(5, 150), 300)).toBe(4);
    expect(columnDragTarget(pinned(5, 150), 297)).toBe(2);
  });
});

describe("Spaltengeometrie", () => {
  test("begrenzt die gezogene Spalte auf die Tabelle", () => {
    expect(columnDragBounds(free(1))).toEqual([48, 748]);
    expect(columnDragBounds(free(1, 200))).toEqual([48, 548]);
    expect(columnDragBounds({ widths, pinnedCount: 6, from: 1, scrollLeft: 0 })).toEqual([48, 748]);
  });

  test("berechnet Ruhe- und Ablageposition am Bildschirm", () => {
    expect(columnRestLeft(pinned(2, 400), 2)).toBe(148);
    expect(columnRestLeft(pinned(4, 400), 4)).toBe(168);
    expect(columnDropLeft(free(1), 3)).toBe(468);
    expect(columnDropLeft(free(4), 1)).toBe(48);
    expect(columnDropLeft(pinned(4, 400), 1)).toBe(48);
    expect(columnDropLeft(pinned(2, 400), 4)).toBe(-52);
  });

  test("passt die Breite des fixierten Bereichs an die Vorschau an", () => {
    expect(columnPinnedWidth(pinned(2), 2)).toBe(448);
    expect(columnPinnedWidth(pinned(2), 4)).toBe(148);
    expect(columnPinnedWidth(pinned(4), 1)).toBe(528);
    expect(columnPinnedWidth(pinned(4), 5)).toBe(448);
  });

  test("scrollt nur in den Randzonen und dort zunehmend schneller", () => {
    expect(columnEdgeScroll(500, 48, 1000)).toBe(0);
    expect(columnEdgeScroll(104, 48, 1000)).toBe(0);
    expect(columnEdgeScroll(76, 48, 1000)).toBeCloseTo(-0.3);
    expect(columnEdgeScroll(20, 48, 1000)).toBeCloseTo(-1.2);
    expect(columnEdgeScroll(972, 48, 1000)).toBeCloseTo(0.3);
    expect(columnEdgeScroll(1200, 48, 1000)).toBeCloseTo(1.2);
  });
});
