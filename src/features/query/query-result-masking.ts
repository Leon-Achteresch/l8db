import { useMemo } from "react";
import type { QueryResult } from "@/lib/db";
import { applyMasks, type ColumnMask, maskValue, shuffleColumnValues } from "@/lib/masking";
import { useActiveMasks } from "@/lib/masking-display";

const JSON_BATCH_ROWS = 512;

export function maskQueryResult(
  result: QueryResult | null,
  masks: ColumnMask[],
): QueryResult | null {
  if (!result || masks.length === 0) return result;
  return { ...result, rows: applyMasks(result.columns, result.rows, masks) };
}

export function resultJsonRows(
  result: QueryResult | null,
  masks: ColumnMask[],
): Record<string, unknown>[] {
  const source = maskQueryResult(result, masks);
  if (!source) return [];
  return source.rows.map((row) => {
    const obj: Record<string, unknown> = {};
    for (const column of source.columns) obj[column] = row[column] ?? null;
    return obj;
  });
}

function buildMaskPlan(columns: string[], rows: Record<string, unknown>[], masks: ColumnMask[]) {
  if (masks.length === 0) return null;
  const colCount = columns.length;
  const maskByCol: (ColumnMask | null)[] = new Array(colCount);
  const shuffledByCol: (unknown[] | null)[] = new Array(colCount);
  let active = 0;
  for (let c = 0; c < colCount; c++) {
    const col = columns[c];
    let found: ColumnMask | null = null;
    for (let m = 0; m < masks.length; m++) {
      if (masks[m].column === col) {
        found = masks[m];
        break;
      }
    }
    maskByCol[c] = found;
    if (found) {
      active++;
      shuffledByCol[c] = found.mode === "shuffle" ? shuffleColumnValues(rows, col, 0) : null;
    } else {
      shuffledByCol[c] = null;
    }
  }
  return active > 0 ? { maskByCol, shuffledByCol } : null;
}

function forEachJsonBatch(
  result: QueryResult,
  masks: ColumnMask[],
  emit: (chunk: string, index: number) => void,
): void {
  const columns = result.columns;
  const rows = result.rows;
  const colCount = columns.length;
  const rowCount = rows.length;
  const plan = buildMaskPlan(columns, rows, masks);
  const batchSize = Math.min(JSON_BATCH_ROWS, rowCount);
  const pool = new Array<Record<string, unknown>>(batchSize);
  for (let i = 0; i < batchSize; i++) {
    const obj: Record<string, unknown> = {};
    for (let c = 0; c < colCount; c++) obj[columns[c]] = null;
    pool[i] = obj;
  }
  let batchIndex = 0;
  for (let start = 0; start < rowCount; start += batchSize) {
    const count = Math.min(batchSize, rowCount - start);
    const slice = count === batchSize ? pool : pool.slice(0, count);
    if (plan) {
      const { maskByCol, shuffledByCol } = plan;
      for (let i = 0; i < count; i++) {
        const rowIndex = start + i;
        const src = rows[rowIndex];
        const dst = slice[i];
        for (let c = 0; c < colCount; c++) {
          const col = columns[c];
          let val = src[col];
          const mask = maskByCol[c];
          if (mask) {
            const shuf = shuffledByCol[c];
            val = shuf ? shuf[rowIndex] : maskValue(col, val, mask);
          }
          dst[col] = val ?? null;
        }
      }
    } else {
      for (let i = 0; i < count; i++) {
        const src = rows[start + i];
        const dst = slice[i];
        for (let c = 0; c < colCount; c++) {
          const col = columns[c];
          dst[col] = src[col] ?? null;
        }
      }
    }
    const encoded = JSON.stringify(slice, null, 2);
    emit(encoded.slice(2, -2), batchIndex++);
  }
}

export function serializeResultJson(result: QueryResult | null, masks: ColumnMask[]): string {
  if (!result || result.rows.length === 0) return "[]";
  const parts: string[] = [];
  forEachJsonBatch(result, masks, (chunk) => {
    parts.push(chunk);
  });
  return `[\n${parts.join(",\n")}\n]`;
}

export function useMaskedQueryResult(result: QueryResult | null) {
  const { active } = useActiveMasks(result?.columns ?? []);
  const masked = useMemo(() => maskQueryResult(result, active), [result, active]);
  return { masked, masks: active };
}
