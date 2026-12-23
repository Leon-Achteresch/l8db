import { expect, test } from "bun:test";
import type { TableSnapshotDiff, TableSnapshotMeta } from "../src/lib/db";
import { FALLBACK_PROVIDERS } from "../src/lib/providers";
import { availableTableDetailTabs } from "../src/lib/table-detail-tabs";
import {
  connectionServer,
  diffColumnOrder,
  diffRowMask,
  orderSnapshots,
} from "../src/lib/table-history";

const diff: TableSnapshotDiff = {
  columns: ["note", "id", "email"].map((name) => ({ name, dataType: "text", key: name === "id" })),
  counts: { added: 0, removed: 0, changed: 1, equal: 0 },
  rows: [
    { kind: "changed", cells: ["a", "1", "neu@example.com"], before: [[2, "alt@example.com"]] },
  ],
  truncated: false,
  notes: [],
};

test("Schlüssel und geänderte Spalten stehen vorn", () => {
  expect(diffColumnOrder(diff)).toEqual([1, 2, 0]);
});

test("Maskierung verdeckt alten und neuen Wert", () => {
  const row = diffRowMask(diff, [{ column: "email", mode: "shuffle" }])(diff.rows[0]);
  expect(row.cells).toEqual(["a", "1", "***"]);
  expect(row.before).toEqual([[2, "***"]]);
  expect(diffRowMask(diff, [])(diff.rows[0])).toBe(diff.rows[0]);
});

test("der ältere Stand ist immer das Ziel des Zurückdrehens", () => {
  const at = (createdAt: string) => ({ createdAt }) as TableSnapshotMeta;
  const [early, late] = [at("2026-01-01T00:00:00.000Z"), at("2026-01-01T00:00:00.001Z")];
  expect(orderSnapshots(late, early)).toEqual([early, late]);
  expect(orderSnapshots(early, late)).toEqual([early, late]);
});

test("Serverkennung enthält Ziel und Tunnel, aber keine Zugangsdaten", () => {
  const url = "postgresql://user:geheim@db.example.com:5433/shop";
  expect(connectionServer({ connectionString: url })).toBe("db.example.com:5433||");
  expect(connectionServer({ connectionString: "kaputt" })).toBe("||");
});

test("Zeitreise gibt es nur für PostgreSQL-Tabellen", () => {
  const visible = (id: string, isView = false) => {
    const provider = FALLBACK_PROVIDERS.find((entry) => entry.id === id);
    if (!provider) throw new Error(id);
    return availableTableDetailTabs(isView, provider.capabilities).some(
      (tab) => tab.id === "history",
    );
  };
  expect(visible("postgres")).toBe(true);
  expect(visible("postgres", true)).toBe(false);
  for (const id of ["mysql", "mariadb", "sqlite", "mongodb"]) expect(visible(id)).toBe(false);
});
