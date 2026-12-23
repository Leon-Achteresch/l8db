import { foldedPredicate, gridCellText } from "@/lib/grid-search";
import {
  type FilterOperatorKey,
  filterOperatorLabel,
  operatorNeedsList,
  operatorNeedsValue,
  parseFilterList,
} from "@/lib/sql-filter";

export type ResultRow = Record<string, unknown>;

export type ResultSortDirection = "asc" | "desc";

export interface ResultSort {
  column: string;
  direction: ResultSortDirection;
}

export type ResultFilterOperator = FilterOperatorKey | "equals" | "is_null" | "not_null";

export function normalizeResultFilterOperator(operator: ResultFilterOperator): FilterOperatorKey {
  if (operator === "equals") return "eq";
  if (operator === "is_null") return "isNull";
  if (operator === "not_null") return "isNotNull";
  return operator;
}

export interface ResultFilter {
  operator: ResultFilterOperator;
  value: string;
}

export type ResultFilters = Record<string, ResultFilter>;

export type ResultValueKind = "number" | "date" | "text";

const textCollator = new Intl.Collator("de", { sensitivity: "base" });

const NUMBER_PATTERN = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}([ T][\d:.]+([+-][\d:]+|Z)?)?$/;

export function resultCellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  return gridCellText(value);
}

export function isNullValue(value: unknown): boolean {
  return value === null || value === undefined;
}

export function detectColumnKind(
  rows: ResultRow[],
  column: string,
  sampleSize = 200,
): ResultValueKind {
  let seen = 0;
  let numeric = true;
  let dateLike = true;
  for (const row of rows) {
    const value = row[column];
    if (isNullValue(value)) continue;
    const text = resultCellText(value).trim();
    if (text === "") continue;
    seen += 1;
    if (numeric && !NUMBER_PATTERN.test(text)) numeric = false;
    if (dateLike && (!DATE_PATTERN.test(text) || Number.isNaN(Date.parse(text)))) dateLike = false;
    if (!numeric && !dateLike) return "text";
    if (seen >= sampleSize) break;
  }
  if (seen === 0) return "text";
  if (numeric) return "number";
  if (dateLike) return "date";
  return "text";
}

export function detectColumnKinds(
  rows: ResultRow[],
  columns: string[],
): Record<string, ResultValueKind> {
  const kinds: Record<string, ResultValueKind> = {};
  for (const column of columns) {
    kinds[column] = detectColumnKind(rows, column);
  }
  return kinds;
}

export function compareResultValues(a: unknown, b: unknown, kind: ResultValueKind): number {
  const aNull = isNullValue(a);
  const bNull = isNullValue(b);
  if (aNull && bNull) return 0;
  if (aNull) return 1;
  if (bNull) return -1;
  const left = resultCellText(a);
  const right = resultCellText(b);
  if (kind === "number") {
    const leftNum = Number(left);
    const rightNum = Number(right);
    const leftValid = Number.isFinite(leftNum);
    const rightValid = Number.isFinite(rightNum);
    if (leftValid && rightValid) {
      if (leftNum < rightNum) return -1;
      if (leftNum > rightNum) return 1;
      return 0;
    }
    if (leftValid) return -1;
    if (rightValid) return 1;
  }
  if (kind === "date") {
    const leftTime = Date.parse(left);
    const rightTime = Date.parse(right);
    const leftValid = !Number.isNaN(leftTime);
    const rightValid = !Number.isNaN(rightTime);
    if (leftValid && rightValid) {
      if (leftTime < rightTime) return -1;
      if (leftTime > rightTime) return 1;
      return 0;
    }
    if (leftValid) return -1;
    if (rightValid) return 1;
  }
  return textCollator.compare(left, right);
}

export function toggleResultSort(
  sorts: ResultSort[],
  column: string,
  additive = false,
): ResultSort[] {
  const existing = sorts.find((sort) => sort.column === column);
  if (!additive) {
    if (!existing || sorts.length !== 1) return [{ column, direction: "asc" }];
    if (existing.direction === "asc") return [{ column, direction: "desc" }];
    return [];
  }
  if (!existing) return [...sorts, { column, direction: "asc" }];
  if (existing.direction === "asc") {
    return sorts.map((sort) =>
      sort.column === column ? { column, direction: "desc" as const } : sort,
    );
  }
  return sorts.filter((sort) => sort.column !== column);
}

export function sortDirectionFor(sorts: ResultSort[], column: string): ResultSortDirection | null {
  return sorts.find((sort) => sort.column === column)?.direction ?? null;
}

export function sortRankFor(sorts: ResultSort[], column: string): number | null {
  const index = sorts.findIndex((sort) => sort.column === column);
  return index < 0 ? null : index + 1;
}

export function compareForSort(
  a: unknown,
  b: unknown,
  kind: ResultValueKind,
  direction: ResultSortDirection,
): number {
  const aNull = isNullValue(a);
  const bNull = isNullValue(b);
  if (aNull && bNull) return 0;
  if (aNull) return 1;
  if (bNull) return -1;
  const result = compareResultValues(a, b, kind);
  return direction === "asc" ? result : -result;
}

type SortColumn = {
  kind: ResultValueKind;
  empty: Uint8Array;
  hasEmpty: boolean;
  texts: string[] | null;
  ranks: Int32Array | null;
  maxRank: number;
  values: Float64Array | null;
  allValidValues: boolean;
  sign: number;
};

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function parseIsoUtcFast(text: string): number {
  const len = text.length;
  if (
    len === 24 &&
    text.charCodeAt(4) === 45 &&
    text.charCodeAt(7) === 45 &&
    text.charCodeAt(10) === 84 &&
    text.charCodeAt(13) === 58 &&
    text.charCodeAt(16) === 58 &&
    text.charCodeAt(19) === 46 &&
    text.charCodeAt(23) === 90
  ) {
    const y0 = text.charCodeAt(0) - 48;
    const y1 = text.charCodeAt(1) - 48;
    const y2 = text.charCodeAt(2) - 48;
    const y3 = text.charCodeAt(3) - 48;
    const m0 = text.charCodeAt(5) - 48;
    const m1 = text.charCodeAt(6) - 48;
    const d0 = text.charCodeAt(8) - 48;
    const d1 = text.charCodeAt(9) - 48;
    const h0 = text.charCodeAt(11) - 48;
    const h1 = text.charCodeAt(12) - 48;
    const n0 = text.charCodeAt(14) - 48;
    const n1 = text.charCodeAt(15) - 48;
    const s0 = text.charCodeAt(17) - 48;
    const s1 = text.charCodeAt(18) - 48;
    const f0 = text.charCodeAt(20) - 48;
    const f1 = text.charCodeAt(21) - 48;
    const f2 = text.charCodeAt(22) - 48;
    if (
      (y0 | y1 | y2 | y3 | m0 | m1 | d0 | d1 | h0 | h1 | n0 | n1 | s0 | s1 | f0 | f1 | f2) >= 0 &&
      y0 <= 9 &&
      y1 <= 9 &&
      y2 <= 9 &&
      y3 <= 9 &&
      m0 <= 9 &&
      m1 <= 9 &&
      d0 <= 9 &&
      d1 <= 9 &&
      h0 <= 9 &&
      h1 <= 9 &&
      n0 <= 9 &&
      n1 <= 9 &&
      s0 <= 9 &&
      s1 <= 9 &&
      f0 <= 9 &&
      f1 <= 9 &&
      f2 <= 9
    ) {
      const year = y0 * 1000 + y1 * 100 + y2 * 10 + y3;
      const month = m0 * 10 + m1;
      const day = d0 * 10 + d1;
      const hour = h0 * 10 + h1;
      const min = n0 * 10 + n1;
      const sec = s0 * 10 + s1;
      const ms = f0 * 100 + f1 * 10 + f2;
      if (
        month >= 1 &&
        month <= 12 &&
        day >= 1 &&
        day <= 31 &&
        hour <= 23 &&
        min <= 59 &&
        sec <= 59
      ) {
        return Date.UTC(year, month - 1, day, hour, min, sec, ms);
      }
    }
  }
  return Date.parse(text);
}

function radixSortFloat64Indices(
  indices: Int32Array<ArrayBuffer>,
  count: number,
  vals: Float64Array,
  desc: boolean,
): Int32Array<ArrayBuffer> {
  const rawU32 = new Uint32Array(vals.buffer, vals.byteOffset, vals.length * 2);
  const loArr = new Uint32Array(count);
  const hiArr = new Uint32Array(count);
  const hists = new Uint32Array(8 * 256);
  for (let i = 0; i < count; i++) {
    const idx = indices[i];
    const base = idx << 1;
    let lo = rawU32[base];
    let hi = rawU32[base + 1];
    if ((hi & 0x80000000) !== 0) {
      lo = ~lo >>> 0;
      hi = ~hi >>> 0;
    } else {
      hi = (hi ^ 0x80000000) >>> 0;
    }
    if (desc) {
      lo = ~lo >>> 0;
      hi = ~hi >>> 0;
    }
    loArr[i] = lo;
    hiArr[i] = hi;
    hists[lo & 0xff]++;
    hists[256 + ((lo >>> 8) & 0xff)]++;
    hists[512 + ((lo >>> 16) & 0xff)]++;
    hists[768 + (lo >>> 24)]++;
    hists[1024 + (hi & 0xff)]++;
    hists[1280 + ((hi >>> 8) & 0xff)]++;
    hists[1536 + ((hi >>> 16) & 0xff)]++;
    hists[1792 + (hi >>> 24)]++;
  }
  let srcIdx = indices;
  let dstIdx = new Int32Array(count);
  let srcLo = loArr;
  let dstLo = new Uint32Array(count);
  let srcHi = hiArr;
  let dstHi = new Uint32Array(count);
  for (let pass = 0; pass < 8; pass++) {
    const offset = pass * 256;
    const shift = (pass & 3) * 8;
    const firstKey = pass < 4 ? (srcLo[0] >>> shift) & 0xff : (srcHi[0] >>> shift) & 0xff;
    if (hists[offset + firstKey] === count) continue;
    let sum = 0;
    for (let b = 0; b < 256; b++) {
      const c = hists[offset + b];
      hists[offset + b] = sum;
      sum += c;
    }
    if (pass < 4) {
      for (let i = 0; i < count; i++) {
        const lo = srcLo[i];
        const bucket = offset + ((lo >>> shift) & 0xff);
        const pos = hists[bucket]++;
        dstIdx[pos] = srcIdx[i];
        dstLo[pos] = lo;
        dstHi[pos] = srcHi[i];
      }
    } else {
      for (let i = 0; i < count; i++) {
        const hi = srcHi[i];
        const bucket = offset + ((hi >>> shift) & 0xff);
        const pos = hists[bucket]++;
        dstIdx[pos] = srcIdx[i];
        dstLo[pos] = srcLo[i];
        dstHi[pos] = hi;
      }
    }
    const tmpIdx = srcIdx;
    srcIdx = dstIdx;
    dstIdx = tmpIdx;
    const tmpLo = srcLo;
    srcLo = dstLo;
    dstLo = tmpLo;
    const tmpHi = srcHi;
    srcHi = dstHi;
    dstHi = tmpHi;
  }
  return srcIdx;
}

function countingSortRankIndices(
  indices: Int32Array<ArrayBuffer>,
  count: number,
  ranks: Int32Array,
  maxRank: number,
  desc: boolean,
): Int32Array<ArrayBuffer> {
  const buckets = maxRank + 1;
  const counts = new Uint32Array(buckets);
  for (let i = 0; i < count; i++) counts[ranks[indices[i]]]++;
  let sum = 0;
  if (!desc) {
    for (let r = 0; r < buckets; r++) {
      const c = counts[r];
      counts[r] = sum;
      sum += c;
    }
  } else {
    for (let r = buckets - 1; r >= 0; r--) {
      const c = counts[r];
      counts[r] = sum;
      sum += c;
    }
  }
  const out = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const idx = indices[i];
    out[counts[ranks[idx]]++] = idx;
  }
  return out;
}

function sortColumn(rows: ResultRow[], sort: ResultSort, kind: ResultValueKind): SortColumn {
  const len = rows.length;
  const colName = sort.column;
  const sign = sort.direction === "asc" ? 1 : -1;
  const empty = new Uint8Array(len);
  let hasEmpty = false;

  if (kind === "number") {
    const values = new Float64Array(len);
    let texts: string[] | null = null;
    let allValidValues = true;
    for (let index = 0; index < len; index++) {
      const value = rows[index][colName];
      if (value === null || value === undefined) {
        empty[index] = 1;
        hasEmpty = true;
        values[index] = Number.NaN;
        continue;
      }
      if (typeof value === "number") {
        if (Number.isFinite(value)) {
          values[index] = value === 0 ? 0 : value;
        } else {
          values[index] = Number.NaN;
          allValidValues = false;
          texts ??= new Array<string>(len);
          texts[index] = String(value);
        }
        continue;
      }
      const text = typeof value === "string" ? value : resultCellText(value);
      const parsed = Number(text);
      if (Number.isFinite(parsed)) {
        values[index] = parsed === 0 ? 0 : parsed;
      } else {
        values[index] = Number.NaN;
        allValidValues = false;
        texts ??= new Array<string>(len);
        texts[index] = text;
      }
    }
    return { kind, empty, hasEmpty, texts, ranks: null, maxRank: 0, values, allValidValues, sign };
  }

  if (kind === "date") {
    const values = new Float64Array(len);
    let texts: string[] | null = null;
    let allValidValues = true;
    for (let index = 0; index < len; index++) {
      const value = rows[index][colName];
      if (value === null || value === undefined) {
        empty[index] = 1;
        hasEmpty = true;
        values[index] = Number.NaN;
        continue;
      }
      const text = typeof value === "string" ? value : resultCellText(value);
      const parsed = parseIsoUtcFast(text);
      values[index] = parsed === 0 ? 0 : parsed;
      if (Number.isNaN(parsed)) {
        allValidValues = false;
        texts ??= new Array<string>(len);
        texts[index] = text;
      }
    }
    return { kind, empty, hasEmpty, texts, ranks: null, maxRank: 0, values, allValidValues, sign };
  }

  const texts = new Array<string>(len);
  const distinctLimit = len >= 1024 ? Math.floor(len * 0.65) : 0;
  let uniqueMap: Map<string, number> | null = distinctLimit > 0 ? new Map() : null;
  let uniqueList: string[] | null = distinctLimit > 0 ? [] : null;
  let rowUniqueId: Int32Array | null = distinctLimit > 0 ? new Int32Array(len) : null;
  for (let index = 0; index < len; index++) {
    const value = rows[index][colName];
    if (value === null || value === undefined) {
      empty[index] = 1;
      hasEmpty = true;
      texts[index] = "";
      continue;
    }
    const text = typeof value === "string" ? value : resultCellText(value);
    texts[index] = text;
    if (uniqueMap !== null && uniqueList !== null && rowUniqueId !== null) {
      let uid = uniqueMap.get(text);
      if (uid === undefined) {
        if (uniqueList.length >= distinctLimit) {
          uniqueMap = null;
          uniqueList = null;
          rowUniqueId = null;
        } else {
          uid = uniqueList.length;
          uniqueMap.set(text, uid);
          uniqueList.push(text);
          rowUniqueId[index] = uid;
        }
      } else {
        rowUniqueId[index] = uid;
      }
    }
  }
  let ranks: Int32Array | null = null;
  let maxRank = 0;
  if (uniqueMap !== null && uniqueList !== null && rowUniqueId !== null && uniqueList.length > 0) {
    const uniqueCount = uniqueList.length;
    const order = new Int32Array(uniqueCount);
    for (let i = 0; i < uniqueCount; i++) order[i] = i;
    const compare = textCollator.compare;
    const list = uniqueList;
    order.sort((a, b) => compare(list[a], list[b]));
    const rankByUid = new Int32Array(uniqueCount);
    let rank = 0;
    rankByUid[order[0]] = 0;
    for (let i = 1; i < uniqueCount; i++) {
      if (compare(list[order[i - 1]], list[order[i]]) !== 0) rank++;
      rankByUid[order[i]] = rank;
    }
    maxRank = rank;
    ranks = new Int32Array(len);
    for (let index = 0; index < len; index++) {
      if (!empty[index]) ranks[index] = rankByUid[rowUniqueId[index]];
    }
  }
  return {
    kind,
    empty,
    hasEmpty,
    texts,
    ranks,
    maxRank,
    values: null,
    allValidValues: false,
    sign,
  };
}

function compareAt(column: SortColumn, left: number, right: number): number {
  if (column.hasEmpty) {
    const leftEmpty = column.empty[left];
    const rightEmpty = column.empty[right];
    if (leftEmpty || rightEmpty) return leftEmpty === rightEmpty ? 0 : leftEmpty ? 1 : -1;
  }
  if (column.values !== null) {
    const leftValue = column.values[left];
    const rightValue = column.values[right];
    if (column.allValidValues) {
      const result = leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
      return result * column.sign;
    }
    const leftValid = !Number.isNaN(leftValue);
    const rightValid = !Number.isNaN(rightValue);
    let result: number;
    if (leftValid && rightValid)
      result = leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
    else if (leftValid || rightValid) result = leftValid ? -1 : 1;
    else result = textCollator.compare(column.texts?.[left] ?? "", column.texts?.[right] ?? "");
    return result * column.sign;
  }
  if (column.ranks !== null) {
    const diff = column.ranks[left] - column.ranks[right];
    return diff === 0 ? 0 : diff < 0 ? -column.sign : column.sign;
  }
  const leftText = column.texts?.[left] ?? "";
  const rightText = column.texts?.[right] ?? "";
  if (leftText === rightText) return 0;
  return textCollator.compare(leftText, rightText) * column.sign;
}

export function sortResultRows(
  rows: ResultRow[],
  sorts: ResultSort[],
  kinds: Record<string, ResultValueKind> = {},
): ResultRow[] {
  if (sorts.length === 0 || rows.length <= 1) return rows;
  const len = rows.length;
  let indices = new Int32Array(len);

  if (sorts.length === 1) {
    const col = sortColumn(rows, sorts[0], kinds[sorts[0].column] ?? "text");
    const desc = col.sign === -1;
    if (col.values !== null && col.allValidValues && IS_LITTLE_ENDIAN && len >= 256) {
      if (!col.hasEmpty) {
        for (let i = 0; i < len; i++) indices[i] = i;
        indices = radixSortFloat64Indices(indices, len, col.values, desc);
      } else {
        let nonNull = 0;
        const empty = col.empty;
        for (let i = 0; i < len; i++) {
          if (!empty[i]) indices[nonNull++] = i;
        }
        const sortedNonNull =
          nonNull > 1 ? radixSortFloat64Indices(indices, nonNull, col.values, desc) : indices;
        const out = new Array<ResultRow>(len);
        for (let i = 0; i < nonNull; i++) out[i] = rows[sortedNonNull[i]];
        let pos = nonNull;
        for (let i = 0; i < len; i++) {
          if (empty[i]) out[pos++] = rows[i];
        }
        return out;
      }
    } else if (col.ranks !== null) {
      if (!col.hasEmpty) {
        for (let i = 0; i < len; i++) indices[i] = i;
        indices = countingSortRankIndices(indices, len, col.ranks, col.maxRank, desc);
      } else {
        let nonNull = 0;
        const empty = col.empty;
        for (let i = 0; i < len; i++) {
          if (!empty[i]) indices[nonNull++] = i;
        }
        const sortedNonNull =
          nonNull > 1
            ? countingSortRankIndices(indices, nonNull, col.ranks, col.maxRank, desc)
            : indices;
        const out = new Array<ResultRow>(len);
        for (let i = 0; i < nonNull; i++) out[i] = rows[sortedNonNull[i]];
        let pos = nonNull;
        for (let i = 0; i < len; i++) {
          if (empty[i]) out[pos++] = rows[i];
        }
        return out;
      }
    } else if (col.values !== null && col.allValidValues && !col.hasEmpty) {
      for (let i = 0; i < len; i++) indices[i] = i;
      const vals = col.values;
      if (!desc) {
        indices.sort((a, b) => {
          const av = vals[a];
          const bv = vals[b];
          return av < bv ? -1 : av > bv ? 1 : a - b;
        });
      } else {
        indices.sort((a, b) => {
          const av = vals[a];
          const bv = vals[b];
          return av > bv ? -1 : av < bv ? 1 : a - b;
        });
      }
    } else {
      for (let i = 0; i < len; i++) indices[i] = i;
      indices.sort((left, right) => compareAt(col, left, right) || left - right);
    }
  } else {
    for (let i = 0; i < len; i++) indices[i] = i;
    const columns = sorts.map((sort) => sortColumn(rows, sort, kinds[sort.column] ?? "text"));
    indices.sort((left, right) => {
      for (let i = 0; i < columns.length; i++) {
        const result = compareAt(columns[i], left, right);
        if (result !== 0) return result;
      }
      return left - right;
    });
  }
  const out = new Array<ResultRow>(len);
  for (let i = 0; i < len; i++) out[i] = rows[indices[i]];
  return out;
}

export function isFilterActive(filter: ResultFilter | undefined): boolean {
  if (!filter) return false;
  const operator = normalizeResultFilterOperator(filter.operator);
  if (!operatorNeedsValue(operator)) return true;
  if (operatorNeedsList(operator)) return parseFilterList(filter.value).length > 0;
  return filter.value.trim() !== "";
}

export function activeFilterCount(filters: ResultFilters): number {
  return Object.values(filters).filter((filter) => isFilterActive(filter)).length;
}

export function matchesResultFilter(value: unknown, filter: ResultFilter): boolean {
  const operator = normalizeResultFilterOperator(filter.operator);
  if (operator === "isNull") return isNullValue(value);
  if (operator === "isNotNull") return !isNullValue(value);
  if (!isFilterActive(filter)) return true;
  if (isNullValue(value)) return false;
  const needle = filter.value.trim().toLowerCase();
  const haystack = resultCellText(value).toLowerCase();
  if (operatorNeedsList(operator)) {
    const includes = parseFilterList(filter.value).some(
      (entry) => haystack.trim() === entry.trim().toLowerCase(),
    );
    return operator === "in" ? includes : !includes;
  }
  switch (operator) {
    case "eq":
      return haystack.trim() === needle;
    case "neq":
      return haystack.trim() !== needle;
    case "contains":
      return haystack.includes(needle);
    case "startsWith":
      return haystack.startsWith(needle);
    case "endsWith":
      return haystack.endsWith(needle);
    default: {
      const kind = detectColumnKind([{ value }, { value: filter.value }], "value");
      const comparison = compareResultValues(value, filter.value, kind);
      if (operator === "gt") return comparison > 0;
      if (operator === "gte") return comparison >= 0;
      if (operator === "lt") return comparison < 0;
      if (operator === "lte") return comparison <= 0;
      return false;
    }
  }
}

export function filterResultRows(rows: ResultRow[], filters: ResultFilters): ResultRow[] {
  const entries = Object.entries(filters).filter(([, filter]) => isFilterActive(filter));
  if (entries.length === 0) return rows;
  const compiled = entries.map(([column, filter]) => {
    const operator = normalizeResultFilterOperator(filter.operator);
    const needle = filter.value.trim().toLowerCase();
    const listSet = operatorNeedsList(operator)
      ? new Set(parseFilterList(filter.value).map((entry) => entry.trim().toLowerCase()))
      : null;
    const contains = operator === "contains" ? foldedPredicate(needle) : null;
    return { column, filter, operator, needle, listSet, contains };
  });
  return rows.filter((row) => {
    for (let i = 0; i < compiled.length; i++) {
      const { column, filter, operator, needle, listSet, contains } = compiled[i];
      const value = row[column];
      if (operator === "isNull") {
        if (!isNullValue(value)) return false;
        continue;
      }
      if (operator === "isNotNull") {
        if (isNullValue(value)) return false;
        continue;
      }
      if (isNullValue(value)) return false;
      if (contains !== null) {
        if (!contains(value)) return false;
        continue;
      }
      const haystack = (typeof value === "string" ? value : resultCellText(value)).toLowerCase();
      if (listSet !== null) {
        const includes = listSet.has(haystack.trim());
        if (operator === "in" ? !includes : includes) return false;
        continue;
      }
      if (operator === "eq") {
        if (haystack.trim() !== needle) return false;
      } else if (operator === "neq") {
        if (haystack.trim() === needle) return false;
      } else if (operator === "startsWith") {
        if (!haystack.startsWith(needle)) return false;
      } else if (operator === "endsWith") {
        if (!haystack.endsWith(needle)) return false;
      } else if (!matchesResultFilter(value, filter)) {
        return false;
      }
    }
    return true;
  });
}

export function applyResultView(
  rows: ResultRow[],
  columns: string[],
  sorts: ResultSort[],
  filters: ResultFilters,
): ResultRow[] {
  const filtered = filterResultRows(rows, filters);
  if (sorts.length === 0) return filtered;
  return sortResultRows(
    filtered,
    sorts,
    detectColumnKinds(
      rows,
      sorts.map((sort) => sort.column).filter((column) => columns.includes(column)),
    ),
  );
}

export function describeResultCount(visible: number, total: number): string {
  const unit = total === 1 ? "Zeile" : "Zeilen";
  if (visible === total) return `${total} ${unit}`;
  return `${visible} von ${total} ${unit}`;
}

export function resultFilterOperatorLabel(
  operator: ResultFilterOperator,
  translated = true,
): string {
  return filterOperatorLabel(normalizeResultFilterOperator(operator), translated);
}
