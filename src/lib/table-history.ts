import type { SavedConnection } from "@/lib/connections";
import type { TableDiffRow, TableSnapshotDiff, TableSnapshotMeta } from "@/lib/db";
import { type ColumnMask, DEFAULT_MASK_TEXT, maskValue } from "@/lib/masking";

export const CURRENT_STATE = "current";

export function connectionServer(
  connection: Pick<SavedConnection, "connectionString" | "ssh" | "proxy">,
): string {
  const host = URL.parse(connection.connectionString)?.host ?? "";
  return [host, connection.ssh?.host ?? "", connection.proxy?.host ?? ""].join("|");
}

export function orderSnapshots(
  a: TableSnapshotMeta,
  b: TableSnapshotMeta,
): [TableSnapshotMeta, TableSnapshotMeta] {
  return a.createdAt <= b.createdAt ? [a, b] : [b, a];
}

export function diffColumnOrder(diff: TableSnapshotDiff): number[] {
  const changed = new Set<number>();
  for (const row of diff.rows) for (const [index] of row.before) changed.add(index);
  const rank = (index: number) => (diff.columns[index].key ? 0 : changed.has(index) ? 1 : 2);
  return diff.columns.map((_, index) => index).sort((a, b) => rank(a) - rank(b) || a - b);
}

export type DiffRowMask = (row: TableDiffRow) => TableDiffRow;

export function diffRowMask(diff: TableSnapshotDiff, masks: ColumnMask[]): DiffRowMask {
  if (masks.length === 0) return (row) => row;
  const byColumn = diff.columns.map((column) => masks.find((mask) => mask.column === column.name));
  const masked = (index: number, value: string | null) => {
    const mask = byColumn[index];
    if (!mask) return value;
    if (mask.mode === "shuffle") return DEFAULT_MASK_TEXT;
    const result = maskValue(mask.column, value, mask);
    return result === null || result === undefined ? null : String(result);
  };
  return (row) => ({
    ...row,
    cells: row.cells.map((value, index) => masked(index, value)),
    before: row.before.map(([index, value]) => [index, masked(index, value)]),
  });
}

export function snapshotTime(createdAt: string): string {
  return new Date(createdAt).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" });
}
