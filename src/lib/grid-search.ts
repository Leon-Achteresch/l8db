import { compileRegexSearch, escapeRegexLiteral, type RegexCompileError } from "@/lib/regex-search";

export type GridMatch = {
  rowIndex: number;
  columnId: string;
};

type SearchRow = Record<string, unknown>;
type CellPredicate = (value: unknown) => boolean;
type LastGridSearch = {
  columns: readonly string[];
  needle: string;
  caseSensitive: boolean;
  matches: GridMatch[];
};
type LastTextFilter = { columns: readonly string[]; term: string; result: SearchRow[] };

const NON_ASCII = /[\u0080-\uFFFF]/;
const UPPER_ASCII = /[A-Z]/;
const NUMBER_TEXT = /^[\d.+\-einfaty]*$/;

const lastGridSearches = new WeakMap<readonly SearchRow[], LastGridSearch>();
const lastTextFilters = new WeakMap<readonly SearchRow[], LastTextFilter>();

export function gridCellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function foldedPredicate(needle: string, nullText = ""): CellPredicate {
  const nullHit = nullText.includes(needle);
  if (NON_ASCII.test(needle) || UPPER_ASCII.test(needle)) {
    return (value) =>
      value === null || value === undefined
        ? nullHit
        : gridCellText(value).toLowerCase().includes(needle);
  }
  const pattern = new RegExp(
    escapeRegexLiteral(needle).replace(/k/g, "[k\u212A]").replace(/i$/, "[i\u0130]"),
    "i",
  );
  const numberHit = NUMBER_TEXT.test(needle);
  const trueHit = "true".includes(needle);
  const falseHit = "false".includes(needle);
  return (value) => {
    if (typeof value === "string") return pattern.test(value);
    if (value === null || value === undefined) return nullHit;
    if (typeof value === "number") return numberHit && pattern.test(String(value));
    if (typeof value === "boolean") return value ? trueHit : falseHit;
    return pattern.test(gridCellText(value));
  };
}

function containsPredicate(needle: string): CellPredicate {
  return (value) => gridCellText(value).includes(needle);
}

function scanCells(
  rows: SearchRow[],
  columns: readonly string[],
  predicate: CellPredicate,
): GridMatch[] {
  const matches: GridMatch[] = [];
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex];
    for (const columnId of columns) {
      if (predicate(row[columnId])) matches.push({ rowIndex, columnId });
    }
  }
  return matches;
}

export function rowsContainingText<Row extends Record<string, unknown>>(
  rows: Row[],
  columns: string[],
  term: string,
): Row[] {
  const previous = lastTextFilters.get(rows);
  const reusable = previous && previous.columns === columns && term.includes(previous.term);
  if (reusable && previous.term === term) return previous.result as Row[];
  const predicate = foldedPredicate(term, "null");
  const source = reusable ? (previous.result as Row[]) : rows;
  const result = source.filter((row) => columns.some((column) => predicate(row[column])));
  lastTextFilters.set(rows, { columns, term, result });
  return result;
}

export function gridMatchKey(rowIndex: number, columnId: string): string {
  return `${rowIndex}:${columnId}`;
}

export type GridSearchOptions = {
  regex?: boolean;
  caseSensitive?: boolean;
};

export type GridSearchResult = {
  matches: GridMatch[];
  error: RegexCompileError | null;
};

export function runGridSearch(
  rows: Record<string, unknown>[],
  columns: string[],
  query: string,
  options: GridSearchOptions = {},
): GridSearchResult {
  const trimmed = query.trim();
  if (trimmed === "") return { matches: [], error: null };

  if (options.regex) {
    const compiled = compileRegexSearch(trimmed, {
      caseSensitive: options.caseSensitive,
      global: false,
    });
    if (!compiled.ok) return { matches: [], error: compiled.error };
    const matches = scanCells(rows, columns, (value) => compiled.regex.test(gridCellText(value)));
    return { matches, error: null };
  }

  const caseSensitive = Boolean(options.caseSensitive);
  const needle = caseSensitive ? trimmed : trimmed.toLowerCase();
  const previous = lastGridSearches.get(rows);
  const reusable =
    previous &&
    previous.columns === columns &&
    previous.caseSensitive === caseSensitive &&
    needle.includes(previous.needle);
  if (reusable && previous.needle === needle) return { matches: previous.matches, error: null };
  const predicate = caseSensitive ? containsPredicate(needle) : foldedPredicate(needle);
  const matches = reusable
    ? previous.matches.filter((match) => predicate(rows[match.rowIndex][match.columnId]))
    : scanCells(rows, columns, predicate);
  lastGridSearches.set(rows, { columns, needle, caseSensitive, matches });
  return { matches, error: null };
}

export function releaseGridSearch(rows: readonly SearchRow[]) {
  lastGridSearches.delete(rows);
}

export interface MatchedColumnsByRow {
  get(rowIndex: number): Set<string> | undefined;
}

const MATCHED_ROW_CACHE = 512;

export function matchedColumnsByRow(matches: readonly GridMatch[]): MatchedColumnsByRow {
  const cache = new Map<number, Set<string>>();
  return {
    get(rowIndex) {
      const cached = cache.get(rowIndex);
      if (cached) return cached;
      let low = 0;
      let high = matches.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (matches[middle].rowIndex < rowIndex) low = middle + 1;
        else high = middle;
      }
      if (matches[low]?.rowIndex !== rowIndex) return undefined;
      const columns = new Set<string>();
      for (; matches[low]?.rowIndex === rowIndex; low++) columns.add(matches[low].columnId);
      if (cache.size >= MATCHED_ROW_CACHE) cache.clear();
      cache.set(rowIndex, columns);
      return columns;
    },
  };
}

export function findGridMatches(
  rows: Record<string, unknown>[],
  columns: string[],
  query: string,
  options: GridSearchOptions = {},
): GridMatch[] {
  return runGridSearch(rows, columns, query, options).matches;
}

export function stepMatchIndex(current: number, total: number, step: number): number {
  if (total <= 0) return 0;
  const safeCurrent = current < 0 || current >= total ? 0 : current;
  return (((safeCurrent + step) % total) + total) % total;
}

export function describeGridSearch(matchCount: number, activeIndex: number): string {
  if (matchCount === 0) return "0 Treffer";
  return `${Math.min(activeIndex + 1, matchCount)} von ${matchCount}`;
}
