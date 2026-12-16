import { compileRegexSearch, escapeRegexLiteral, type RegexCompileError } from "@/lib/regex-search";

export type GridMatch = {
  rowIndex: number;
  columnId: string;
};

type SearchRow = Record<string, unknown>;
type CellTexts = {
  raw: (string | null)[];
  lower: (string | null)[] | null;
  folds: boolean[] | null;
};
type CellPredicate = (texts: CellTexts, index: number) => boolean;
type LastGridSearch = {
  columns: readonly string[];
  needle: string;
  caseSensitive: boolean;
  matches: GridMatch[];
};
type LastTextFilter = { columns: readonly string[]; term: string; result: SearchRow[] };

const NON_ASCII = /[\u0080-￿]/;
const UPPER_ASCII = /[A-Z]/;
const LOWERS_TO_ASCII = /[İK]/;

const textCaches = new WeakMap<readonly string[], WeakMap<SearchRow, CellTexts>>();
const lastGridSearches = new WeakMap<readonly SearchRow[], LastGridSearch>();
const lastTextFilters = new WeakMap<readonly SearchRow[], LastTextFilter>();

export function gridCellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function textCache(columns: readonly string[]): WeakMap<SearchRow, CellTexts> {
  let cache = textCaches.get(columns);
  if (!cache) {
    cache = new WeakMap();
    textCaches.set(columns, cache);
  }
  return cache;
}

function cellTexts(
  cache: WeakMap<SearchRow, CellTexts>,
  row: SearchRow,
  columns: readonly string[],
): CellTexts {
  const cached = cache.get(row);
  if (cached) return cached;
  const raw = new Array<string | null>(columns.length);
  for (let index = 0; index < columns.length; index++) {
    const value = row[columns[index]];
    raw[index] = value === null || value === undefined ? null : gridCellText(value);
  }
  const texts: CellTexts = { raw, lower: null, folds: null };
  cache.set(row, texts);
  return texts;
}

function lowerTexts(texts: CellTexts): (string | null)[] {
  texts.lower ??= texts.raw.map((text) => (text === null ? null : text.toLowerCase()));
  return texts.lower;
}

function foldsToAscii(texts: CellTexts, index: number): boolean {
  texts.folds ??= texts.raw.map((text) => text !== null && LOWERS_TO_ASCII.test(text));
  return texts.folds[index];
}

function foldedPredicate(needle: string, nullText: string): CellPredicate {
  const nullHit = nullText.includes(needle);
  if (NON_ASCII.test(needle) || UPPER_ASCII.test(needle)) {
    return (texts, index) => {
      const text = lowerTexts(texts)[index];
      return text === null ? nullHit : text.includes(needle);
    };
  }
  const pattern = new RegExp(escapeRegexLiteral(needle), "i");
  return (texts, index) => {
    const text = texts.raw[index];
    if (text === null) return nullHit;
    if (pattern.test(text)) return true;
    return foldsToAscii(texts, index) && text.toLowerCase().includes(needle);
  };
}

function containsPredicate(needle: string): CellPredicate {
  return (texts, index) => {
    const text = texts.raw[index];
    return text?.includes(needle) ?? false;
  };
}

function scanCells(
  rows: SearchRow[],
  columns: readonly string[],
  predicate: CellPredicate,
): GridMatch[] {
  const cache = textCache(columns);
  const matches: GridMatch[] = [];
  rows.forEach((row, rowIndex) => {
    const texts = cellTexts(cache, row, columns);
    for (let index = 0; index < columns.length; index++) {
      if (predicate(texts, index)) matches.push({ rowIndex, columnId: columns[index] });
    }
  });
  return matches;
}

function narrowCells(
  rows: SearchRow[],
  columns: readonly string[],
  previous: GridMatch[],
  predicate: CellPredicate,
): GridMatch[] {
  const cache = textCache(columns);
  const positions = new Map(columns.map((column, index) => [column, index]));
  return previous.filter((match) =>
    predicate(cellTexts(cache, rows[match.rowIndex], columns), positions.get(match.columnId) ?? -1),
  );
}

function rowMatches(texts: CellTexts, columnCount: number, predicate: CellPredicate): boolean {
  for (let index = 0; index < columnCount; index++) {
    if (predicate(texts, index)) return true;
  }
  return false;
}

export function rowsContainingText<Row extends Record<string, unknown>>(
  rows: Row[],
  columns: string[],
  term: string,
): Row[] {
  const previous = lastTextFilters.get(rows);
  const reusable = previous && previous.columns === columns && term.includes(previous.term);
  if (reusable && previous.term === term) return previous.result as Row[];
  const cache = textCache(columns);
  const predicate = foldedPredicate(term, "null");
  const source = reusable ? (previous.result as Row[]) : rows;
  const result = source.filter((row) =>
    rowMatches(cellTexts(cache, row, columns), columns.length, predicate),
  );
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
    const matches = scanCells(rows, columns, (texts, index) =>
      compiled.regex.test(texts.raw[index] ?? ""),
    );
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
  const predicate = caseSensitive ? containsPredicate(needle) : foldedPredicate(needle, "");
  const matches = reusable
    ? narrowCells(rows, columns, previous.matches, predicate)
    : scanCells(rows, columns, predicate);
  lastGridSearches.set(rows, { columns, needle, caseSensitive, matches });
  return { matches, error: null };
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
