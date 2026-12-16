import { describe, expect, test } from "bun:test";
import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ColumnRows } from "../src/features/table/table-columns-list/column-rows";
import type { DetailedColumnInfo } from "../src/lib/db";

function columns(count: number): DetailedColumnInfo[] {
  return Array.from({ length: count }, (_, index) => ({
    name: `ORDER_COL_${index}`,
    data_type: index % 3 === 0 ? "integer" : index % 3 === 1 ? "varchar" : "timestamp",
    is_nullable: index % 2 === 0,
    column_default: index % 5 === 0 ? "0" : null,
    is_primary_key: index === 0,
    ordinal_position: index + 1,
    character_maximum_length: index % 3 === 1 ? 255 : null,
  }));
}

function render(list: DetailedColumnInfo[]) {
  return renderToStaticMarkup(
    createElement(ColumnRows, {
      columns: list,
      scrollRef: createRef<HTMLDivElement>(),
      updateFeature: { ref: () => undefined, isNew: false },
      updateFeatureColumn: undefined,
      textLimitFeature: { ref: () => undefined, isNew: false },
      textLimitFeatureColumn: undefined,
      copiedColumn: null,
      setCopiedColumn: () => undefined,
      editable: true,
      editingColumn: null,
      editForm: { old_name: "", drop_default: false },
      setEditForm: () => undefined,
      kind: "postgres",
      saving: false,
      onStartEdit: () => undefined,
      onCancelEdit: () => undefined,
      onSaveEdit: () => undefined,
    }),
  );
}

const rowCount = (html: string) => html.split(" kopieren</span>").length - 1;

describe("Performancebudget: Spaltenliste", () => {
  test("rendert bei 1.000 Spalten nur ein begrenztes Fenster", () => {
    const list = columns(1_000);
    render(list);
    const timings: number[] = [];
    let html = "";
    for (let run = 0; run < 5; run++) {
      const start = performance.now();
      html = render(list);
      timings.push(performance.now() - start);
    }
    timings.sort((a, b) => a - b);
    const rows = rowCount(html);
    console.info(
      `Spaltenliste 1.000 Spalten: ${rows} Zeilen im DOM, median ${timings[2].toFixed(1)} ms`,
    );
    expect(rows).toBeGreaterThan(10);
    expect(rows).toBeLessThanOrEqual(120);
    expect(html).toContain("ORDER_COL_0 kopieren");
    expect(html).not.toContain("ORDER_COL_999 kopieren");
    expect(timings[2]).toBeLessThan(100);
  });

  test("kleine Listen bleiben vollständig und ohne Fenster", () => {
    expect(rowCount(render(columns(150)))).toBe(150);
    expect(rowCount(render(columns(12)))).toBe(12);
  });
});
