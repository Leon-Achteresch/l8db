import { canonicalValue, compareTableData, DataCompareError } from "@/lib/data-compare";
import type { QueryResult } from "@/lib/db";
import { type ColumnMask, DEFAULT_MASK_TEXT, maskValue } from "@/lib/masking";
import { DEFAULT_SELECT_ROW_LIMIT } from "@/lib/select-row-limit";

export const RESULT_COMPARE_MAX_CHARS = 4_000_000;

export interface ResultRun {
  result: QueryResult;
  sql: string;
  at: number;
  connectionId: string;
  database: string | null;
}

export interface ResultRuns {
  baseline: ResultRun | null;
  latest: ResultRun | null;
  pinned: boolean;
}

export const EMPTY_RESULT_RUNS: ResultRuns = { baseline: null, latest: null, pinned: false };

export type ResultChangeKind = "added" | "removed" | "changed";

export interface ResultChange {
  id: string;
  kind: ResultChangeKind;
  key: Record<string, unknown> | null;
  row: number;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  changed: string[];
  position: number;
}

export interface ResultComparison {
  changes: ResultChange[];
  counts: Record<ResultChangeKind | "equal", number>;
  keyColumns: string[];
  columns: { shared: string[]; added: string[]; removed: string[] };
  error: string | null;
}

function approximateChars(result: QueryResult): number {
  let total = 0;
  for (const row of result.rows) {
    for (const column of result.columns) {
      const value = row[column];
      total += typeof value === "string" ? value.length : typeof value === "object" ? 64 : 8;
    }
    if (total > RESULT_COMPARE_MAX_CHARS) break;
  }
  return total;
}

export function resultCompareLimit(result: QueryResult): string | null {
  if (result.columns.length === 0) return "Das Ergebnis hat keine Spalten.";
  if (result.truncated || result.rows.length >= DEFAULT_SELECT_ROW_LIMIT)
    return `Verglichen werden nur vollständige Ergebnisse unter ${DEFAULT_SELECT_ROW_LIMIT.toLocaleString("de-DE")} Zeilen. Grenze die Abfrage mit WHERE ein.`;
  if (approximateChars(result) > RESULT_COMPARE_MAX_CHARS)
    return "Das Ergebnis ist zu groß, um einen zweiten Lauf im Speicher zu halten.";
  return null;
}

export function nextResultRuns(runs: ResultRuns, run: ResultRun): ResultRuns {
  const latest = resultCompareLimit(run.result) === null ? run : null;
  const sameTarget = (other: ResultRun | null) =>
    other && other.connectionId === run.connectionId && other.database === run.database
      ? other
      : null;
  const pinned = runs.pinned ? sameTarget(runs.baseline) : null;
  if (pinned) return { baseline: pinned, latest, pinned: true };
  return { baseline: sameTarget(runs.latest), latest, pinned: false };
}

function sharedColumns(before: QueryResult, after: QueryResult): string[] {
  const names = new Set(before.columns);
  return after.columns.filter((column) => names.has(column));
}

function uniqueAndPresent(rows: Record<string, unknown>[], column: string): boolean {
  const seenText = new Set<string>();
  let seenOther: Set<string> | null = null;
  let boolMask = 0;
  for (let i = 0; i < rows.length; i++) {
    const value = rows[i][column];
    if (value === null || value === undefined) return false;
    const t = typeof value;
    if (t === "string") {
      if (seenText.has(value as string)) return false;
      seenText.add(value as string);
    } else if (t === "number") {
      const text = Number.isNaN(value) ? "NaN" : String(value);
      if (seenText.has(text)) return false;
      seenText.add(text);
    } else if (t === "boolean") {
      const bit = value ? 1 : 2;
      if ((boolMask & bit) !== 0) return false;
      boolMask |= bit;
    } else if (t === "bigint") {
      const text = (value as bigint).toString();
      if (seenText.has(text)) return false;
      seenText.add(text);
    } else {
      const text = canonicalValue(value);
      if (text.startsWith("s:")) {
        const inner = text.slice(2);
        if (seenText.has(inner)) return false;
        seenText.add(inner);
      } else {
        if (!seenOther) seenOther = new Set();
        if (seenOther.has(text)) return false;
        seenOther.add(text);
      }
    }
  }
  return true;
}

export function detectKeyColumns(before: QueryResult, after: QueryResult): string[] {
  const key = sharedColumns(before, after).find(
    (column) => uniqueAndPresent(before.rows, column) && uniqueAndPresent(after.rows, column),
  );
  return key ? [key] : [];
}

function indexByRef(rows: Record<string, unknown>[]): Map<Record<string, unknown>, number> {
  const index = new Map<Record<string, unknown>, number>();
  for (let i = 0; i < rows.length; i++) index.set(rows[i], i);
  return index;
}

function wholeRowKey(row: Record<string, unknown>, columns: string[]): string {
  const len = columns.length;
  let out = "";
  for (let i = 0; i < len; i++) {
    const value = row[columns[i]];
    if (value === null || value === undefined) {
      out += "n;";
    } else {
      const t = typeof value;
      if (t === "string") {
        const s = value as string;
        out += `s${s.length}:${s};`;
      } else if (t === "number") {
        const s = Number.isNaN(value) ? "NaN" : String(value);
        out += `s${s.length}:${s};`;
      } else if (t === "boolean") {
        out += value ? "b1;" : "b0;";
      } else if (t === "bigint") {
        const s = (value as bigint).toString();
        out += `s${s.length}:${s};`;
      } else {
        const c = canonicalValue(value);
        if (c.startsWith("s:")) {
          const inner = c.slice(2);
          out += `s${inner.length}:${inner};`;
        } else {
          out += `c${c.length}:${c};`;
        }
      }
    }
  }
  return out;
}

function position(row: number, total: number): number {
  return total <= 1 ? 0 : row / (total - 1);
}

function byKey(
  before: QueryResult,
  after: QueryResult,
  keyColumns: string[],
  compareColumns: string[],
): Pick<ResultComparison, "changes" | "counts"> {
  const compared = compareTableData({
    keyColumns,
    compareColumns,
    left: before.rows,
    right: after.rows,
  });
  const changes: ResultChange[] = [];
  if (compared.counts.only_left + compared.counts.only_right + compared.counts.changed > 0) {
    const beforeIndex = compared.counts.only_left > 0 ? indexByRef(before.rows) : null;
    const afterIndex =
      compared.counts.only_right + compared.counts.changed > 0 ? indexByRef(after.rows) : null;
    for (let i = 0; i < compared.rows.length; i++) {
      const entry = compared.rows[i];
      if (entry.category === "equal") continue;
      const kind: ResultChangeKind =
        entry.category === "only_left"
          ? "removed"
          : entry.category === "only_right"
            ? "added"
            : "changed";
      const removed = kind === "removed";
      const row = removed
        ? (beforeIndex?.get(entry.left as Record<string, unknown>) ?? 0)
        : (afterIndex?.get(entry.right as Record<string, unknown>) ?? 0);
      changes.push({
        id: `${kind}:${entry.keyText}`,
        kind,
        key: entry.keyValues,
        row,
        before: entry.left,
        after: entry.right,
        changed: entry.differences.map((difference) => difference.column),
        position: position(row, (removed ? before : after).rows.length),
      });
    }
  }
  return {
    changes,
    counts: {
      added: compared.counts.only_right,
      removed: compared.counts.only_left,
      changed: compared.counts.changed,
      equal: compared.counts.equal,
    },
  };
}

function byWholeRow(
  before: QueryResult,
  after: QueryResult,
  columns: string[],
): Pick<ResultComparison, "changes" | "counts"> {
  const available = new Map<string, number[]>();
  const afterRows = after.rows;
  for (let index = afterRows.length - 1; index >= 0; index--) {
    const key = wholeRowKey(afterRows[index], columns);
    const positions = available.get(key);
    if (positions) positions.push(index);
    else available.set(key, [index]);
  }
  const removed: number[] = [];
  const beforeRows = before.rows;
  for (let index = 0; index < beforeRows.length; index++) {
    const key = wholeRowKey(beforeRows[index], columns);
    const positions = available.get(key);
    if (!positions) {
      removed.push(index);
      continue;
    }
    positions.pop();
    if (positions.length === 0) available.delete(key);
  }
  const added: number[] = [];
  for (const positions of available.values()) {
    for (let i = 0; i < positions.length; i++) added.push(positions[i]);
  }
  const changes: ResultChange[] = new Array(removed.length + added.length);
  let outIdx = 0;
  for (let i = 0; i < removed.length; i++) {
    const row = removed[i];
    changes[outIdx++] = {
      id: `removed:${row}`,
      kind: "removed",
      key: null,
      row,
      before: beforeRows[row],
      after: null,
      changed: [],
      position: position(row, beforeRows.length),
    };
  }
  for (let i = 0; i < added.length; i++) {
    const row = added[i];
    changes[outIdx++] = {
      id: `added:${row}`,
      kind: "added",
      key: null,
      row,
      before: null,
      after: afterRows[row],
      changed: [],
      position: position(row, afterRows.length),
    };
  }
  return {
    changes,
    counts: {
      added: added.length,
      removed: removed.length,
      changed: 0,
      equal: afterRows.length - added.length,
    },
  };
}

export function compareResults(
  before: QueryResult,
  after: QueryResult,
  keyColumns: string[],
): ResultComparison {
  const beforeSet = new Set(before.columns);
  const afterSet = new Set(after.columns);
  const shared = after.columns.filter((column) => beforeSet.has(column));
  const sharedSet = new Set(shared);
  const columns = {
    shared,
    added: after.columns.filter((column) => !beforeSet.has(column)),
    removed: before.columns.filter((column) => !afterSet.has(column)),
  };
  const keys = keyColumns.filter((column) => sharedSet.has(column));
  const empty = { changes: [], counts: { added: 0, removed: 0, changed: 0, equal: 0 } };
  if (shared.length === 0)
    return {
      ...empty,
      keyColumns: [],
      columns,
      error: "Die beiden Läufe haben keine gemeinsame Spalte.",
    };
  try {
    const keySet = new Set(keys);
    const compared =
      keys.length > 0
        ? byKey(
            before,
            after,
            keys,
            shared.filter((column) => !keySet.has(column)),
          )
        : byWholeRow(before, after, shared);
    compared.changes.sort((left, right) => left.position - right.position);
    return { ...compared, keyColumns: keys, columns, error: null };
  } catch (error) {
    if (!(error instanceof DataCompareError)) throw error;
    return {
      ...empty,
      keyColumns: keys,
      columns,
      error: `Der Schlüssel ${keys.join(", ")} ist nicht in beiden Läufen eindeutig oder enthält NULL.`,
    };
  }
}

export function compareCellText(column: string, value: unknown, masks: ColumnMask[]): string {
  const mask = masks.find((entry) => entry.column === column);
  const shown = !mask
    ? value
    : mask.mode === "shuffle"
      ? DEFAULT_MASK_TEXT
      : maskValue(column, value, mask);
  if (shown === null || shown === undefined) return "NULL";
  return typeof shown === "object" ? JSON.stringify(shown) : String(shown);
}

export function changeKeyLabel(
  change: ResultChange,
  keyColumns: string[],
  masks: ColumnMask[],
): string {
  if (!change.key || keyColumns.length === 0) return `Zeile ${change.row + 1}`;
  return keyColumns
    .map((column) => `${column} ${compareCellText(column, change.key?.[column], masks)}`)
    .join(" · ");
}
