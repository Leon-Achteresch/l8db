import type { DatabaseKind } from "@/lib/db";

interface TableToken {
  word: string | null;
  ident: string | null;
  mark: "(" | ")" | "," | "." | "[" | "]" | "number" | "literal" | null;
  start: number;
  end: number;
}

const ENDS_FROM = new Set([
  "where",
  "group",
  "order",
  "having",
  "limit",
  "offset",
  "fetch",
  "union",
  "intersect",
  "except",
  "returning",
  "window",
  "qualify",
  "select",
  "into",
  "set",
  "values",
]);

const WORD_START = /[\p{L}_]/u;
const WORD_PART = /[\p{L}\p{M}\p{N}_$]/u;

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function wordPart(c: string): boolean {
  const code = c.charCodeAt(0);
  return code < 128
    ? isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 95 || code === 36
    : WORD_PART.test(c);
}
const BACKSLASH_KINDS = new Set<DatabaseKind>(["mysql", "clickhouse", "bigquery", "snowflake"]);
const NESTED_COMMENT_KINDS = new Set<DatabaseKind>(["postgres", "mssql", "duckdb", "clickhouse"]);
const HASH_COMMENT_KINDS = new Set<DatabaseKind>(["mysql", "bigquery"]);
const STRING_DOUBLE_QUOTE_KINDS = new Set<DatabaseKind>(["mysql", "bigquery"]);
const BRACKET_KEYWORDS = new Set([
  "from",
  "join",
  "as",
  "on",
  "into",
  "update",
  "table",
  "select",
  "where",
  "and",
  "or",
  "by",
  "distinct",
  "top",
  "case",
  "when",
  "then",
  "else",
]);
const NAME_END = /[\p{L}\p{M}\p{N}_$\])"`]/u;
const SPACING = /\/\*[\s\S]*?\*\/|--[^\n]*(?:\n|$)|\s+/g;
const ESCAPED_IDENTIFIER_KINDS = new Set<DatabaseKind>(["clickhouse", "bigquery"]);
const BRACKET_KINDS = new Set<DatabaseKind>(["mssql", "sqlite", "sqlite_http", "odbc"]);
const CACHE_LIMIT = 64;
const CACHE_TEXT_LIMIT = 256 * 1024;
const CACHE_TOKEN_LIMIT = 32_000;
const cache = new Map<string, TableToken[]>();
let cachedText = 0;
let cachedTokens = 0;

const ODBC_DIALECTS: [RegExp, DatabaseKind][] = [
  [/postgres|psql|redshift/i, "postgres"],
  [/sql ?server|mssql|msodbcsql|sql native client|sqlncli|freetds|tdsodbc|azure sql/i, "mssql"],
  [/mysql|myodbc|maria/i, "mysql"],
  [/sqlite/i, "sqlite"],
  [/oracle|sqora/i, "oracle"],
  [/clickhouse/i, "clickhouse"],
  [/snowflake/i, "snowflake"],
  [/duckdb/i, "duckdb"],
  [/bigquery|simba google/i, "bigquery"],
];

const odbcDialectCache = new Map<string, DatabaseKind>();
const ODBC_DRIVER_RE = /(?:^|[;?&])\s*driver\s*=\s*\{?([^};&]+)/i;

export function tableDialect(
  kind: DatabaseKind | null | undefined,
  connectionString?: string | null,
): DatabaseKind | null {
  if (kind !== "odbc") return kind ?? null;
  const cs = connectionString ?? "";
  const cached = odbcDialectCache.get(cs);
  if (cached !== undefined) return cached;
  const raw = ODBC_DRIVER_RE.exec(cs)?.[1] ?? "";
  let driver = raw.indexOf("+") >= 0 ? raw.replace(/\+/g, " ") : raw;
  if (driver.indexOf("%") >= 0) {
    try {
      driver = decodeURIComponent(driver);
    } catch {}
  }
  let resolved: DatabaseKind = "odbc";
  for (let i = 0; i < ODBC_DIALECTS.length; i++) {
    if (ODBC_DIALECTS[i][0].test(driver)) {
      resolved = ODBC_DIALECTS[i][1];
      break;
    }
  }
  if (odbcDialectCache.size >= 128) odbcDialectCache.clear();
  odbcDialectCache.set(cs, resolved);
  return resolved;
}

function skipQuoted(sql: string, start: number, close: string, backslash: boolean): number {
  const len = sql.length;
  const closeCode = close.charCodeAt(0);
  let i = start + 1;
  if (!backslash) {
    while (i < len) {
      const next = sql.indexOf(close, i);
      if (next < 0) return len;
      if (sql.charCodeAt(next + 1) === closeCode) i = next + 2;
      else return next + 1;
    }
    return len;
  }
  while (i < len) {
    const ch = sql.charCodeAt(i);
    if (ch === closeCode) {
      if (sql.charCodeAt(i + 1) === closeCode) i += 2;
      else return i + 1;
    } else if (ch === 92) i += 2;
    else i++;
  }
  return len;
}

function nextQuotes(sql: string, quote: string): Int32Array {
  const next = new Int32Array(sql.length + 1).fill(-1);
  for (let i = sql.length - 1; i >= 0; i--) next[i] = sql[i] === quote ? i : next[i + 1];
  return next;
}

const WORD_CHAR = /[\p{L}\p{M}\p{N}_$]/u;

function bracketedIndexEnd(
  sql: string,
  start: number,
  quotes: { single: Int32Array; double: Int32Array },
): number {
  let depth = 1;
  let i = start + 1;
  while (i < sql.length) {
    const c = sql[i];
    if (c === "]" && --depth === 0) return i + 1;
    if (c === "[") depth++;
    if (c === "'" || c === '"') {
      if (WORD_CHAR.test(sql[i - 1] ?? "")) return -1;
      const next = c === "'" ? quotes.single : quotes.double;
      let close = next[i + 1];
      while (close >= 0 && sql[close + 1] === c) close = next[close + 2];
      if (close < 0 || WORD_CHAR.test(sql[close + 1] ?? "")) return -1;
      i = close + 1;
      continue;
    }
    i++;
  }
  return -1;
}

function unbalancedQuotes(text: string): boolean {
  let single = 0;
  let double = 0;
  for (const c of text) {
    if (c === "'") single++;
    else if (c === '"') double++;
  }
  return single % 2 === 1 || double % 2 === 1;
}

function scanNumberEnd(sql: string, start: number): number {
  const len = sql.length;
  let i = start;
  while (i < len) {
    const c = sql.charCodeAt(i);
    if (c < 48 || c > 57) break;
    i++;
  }
  if (i < len && sql.charCodeAt(i) === 46) {
    i++;
    while (i < len) {
      const c = sql.charCodeAt(i);
      if (c < 48 || c > 57) break;
      i++;
    }
  }
  if (i < len) {
    const e = sql.charCodeAt(i);
    if (e === 101 || e === 69) {
      let j = i + 1;
      if (j < len) {
        const s = sql.charCodeAt(j);
        if (s === 43 || s === 45) j++;
      }
      const d = j;
      while (j < len) {
        const c = sql.charCodeAt(j);
        if (c < 48 || c > 57) break;
        j++;
      }
      if (j > d) i = j;
    }
  }
  return i > start ? i : start + 1;
}

function scanDollarTagEnd(sql: string, start: number): number {
  const limit = Math.min(sql.length, start + 64);
  let j = start + 1;
  if (j < limit && sql.charCodeAt(j) === 36) return j + 1;
  if (j >= limit) return -1;
  const first = sql.charCodeAt(j);
  if (!isAsciiLetter(first) && first !== 95) return -1;
  j++;
  while (j < limit) {
    const ch = sql.charCodeAt(j);
    if (ch === 36) return j + 1;
    if (isAsciiLetter(ch) || (ch >= 48 && ch <= 57) || ch === 95) j++;
    else return -1;
  }
  return -1;
}

function isIdentOrDigitAscii(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 95 || code === 36;
}

function isSubscriptBracket(
  sql: string,
  tokens: TableToken[],
  at: number,
  quotesBox: { value: { single: Int32Array; double: Int32Array } | undefined },
): boolean {
  const last = tokens[tokens.length - 1];
  if (!last) return false;
  const field = tokens[tokens.length - 2]?.mark === ".";
  const indexable =
    last.mark === ")" ||
    last.mark === "]" ||
    (last.ident !== null && (field || last.word === null || !BRACKET_KEYWORDS.has(last.word)));
  if (!indexable) return false;
  if (NAME_END.test(sql[at - 1] ?? " ")) return true;
  const gap = sql.slice(last.end, at).replace(SPACING, "");
  if (gap !== "") return false;
  quotesBox.value ??= { single: nextQuotes(sql, "'"), double: nextQuotes(sql, '"') };
  if (bracketedIndexEnd(sql, at, quotesBox.value) < 0) return false;
  return unbalancedQuotes(sql.slice(at + 1, skipQuoted(sql, at, "]", false) - 1));
}

function tokenize(sql: string, kind: DatabaseKind | null): TableToken[] {
  const tokens: TableToken[] = [];
  const hash = kind !== null && HASH_COMMENT_KINDS.has(kind);
  const doubleQuoteStrings = kind !== null && STRING_DOUBLE_QUOTE_KINDS.has(kind);
  const backslash = kind !== null && BACKSLASH_KINDS.has(kind);
  const nested = kind === null || NESTED_COMMENT_KINDS.has(kind);
  const brackets = kind === null || BRACKET_KINDS.has(kind);
  const arrays = kind === null || kind === "odbc";
  const escapedIdentifiers = kind !== null && ESCAPED_IDENTIFIER_KINDS.has(kind);
  const isOracle = kind === "oracle";
  const quotesBox: { value: { single: Int32Array; double: Int32Array } | undefined } = {
    value: undefined,
  };
  const len = sql.length;
  let i = 0;
  while (i < len) {
    const code = sql.charCodeAt(i);
    if (code <= 32) {
      i++;
      continue;
    }
    if (code < 128 && (isAsciiLetter(code) || code === 95)) {
      if (isOracle && (code === 113 || code === 81) && sql.charCodeAt(i + 1) === 39) {
        const opening = sql[i + 2];
        const closing =
          opening === "["
            ? "]"
            : opening === "("
              ? ")"
              : opening === "{"
                ? "}"
                : opening === "<"
                  ? ">"
                  : opening;
        const end = sql.indexOf(`${closing}'`, i + 3);
        const start = i;
        i = end < 0 ? len : end + 2;
        tokens.push({ word: null, ident: null, mark: "literal", start, end: i });
        continue;
      }
      const start = i++;
      let hasUpper = code >= 65 && code <= 90;
      while (i < len) {
        const ch = sql.charCodeAt(i);
        if (ch < 128) {
          if (isIdentOrDigitAscii(ch)) {
            if (ch >= 65 && ch <= 90) hasUpper = true;
            i++;
          } else break;
        } else if (WORD_PART.test(sql[i])) {
          hasUpper = true;
          i++;
        } else break;
      }
      const raw = sql.slice(start, i);
      const text = hasUpper ? raw.toLowerCase() : raw;
      tokens.push({ word: text, ident: text, mark: null, start, end: i });
      continue;
    }
    if (code >= 48 && code <= 57) {
      const end = scanNumberEnd(sql, i);
      tokens.push({ word: null, ident: null, mark: "number", start: i, end });
      i = end;
      continue;
    }
    if ((code === 45 && sql.charCodeAt(i + 1) === 45) || (hash && code === 35)) {
      const end = sql.indexOf("\n", i);
      i = end < 0 ? len : end + 1;
    } else if (code === 47 && sql.charCodeAt(i + 1) === 42) {
      let nesting = 1;
      i += 2;
      while (i < len && nesting) {
        const ch = sql.charCodeAt(i);
        if (nested && ch === 47 && sql.charCodeAt(i + 1) === 42) {
          nesting++;
          i += 2;
        } else if (ch === 42 && sql.charCodeAt(i + 1) === 47) {
          nesting--;
          i += 2;
        } else i++;
      }
    } else if (code === 36) {
      const tagEnd = scanDollarTagEnd(sql, i);
      if (tagEnd > 0) {
        const tag = sql.slice(i, tagEnd);
        const end = sql.indexOf(tag, tagEnd);
        const start = i;
        i = end < 0 ? len : end + tag.length;
        tokens.push({ word: null, ident: null, mark: "literal", start, end: i });
      } else {
        i++;
      }
    } else if (code === 39) {
      let escapes = backslash;
      if (!escapes && i > 0) {
        const prev = sql.charCodeAt(i - 1);
        if (prev === 101 || prev === 69) {
          escapes = i < 2 || !isIdentOrDigitAscii(sql.charCodeAt(i - 2));
        }
      }
      const start = i;
      i = skipQuoted(sql, i, "'", escapes);
      tokens.push({ word: null, ident: null, mark: "literal", start, end: i });
    } else if (code === 34 && doubleQuoteStrings) {
      const start = i;
      i = skipQuoted(sql, i, '"', true);
      tokens.push({ word: null, ident: null, mark: "literal", start, end: i });
    } else if (code === 123 || code === 125) {
      tokens.push({ word: null, ident: null, mark: "literal", start: i, end: i + 1 });
      i++;
    } else if (
      code === 34 ||
      code === 96 ||
      (code === 91 && brackets && !(arrays && isSubscriptBracket(sql, tokens, i, quotesBox)))
    ) {
      const close = code === 91 ? "]" : code === 34 ? '"' : "`";
      const end = skipQuoted(sql, i, close, code !== 91 && escapedIdentifiers);
      const raw = sql.slice(i + 1, end - 1);
      const text = raw.indexOf(close) >= 0 ? raw.split(close + close).join(close) : raw;
      tokens.push({ word: null, ident: text.toLowerCase(), mark: null, start: i, end });
      i = end;
    } else if (
      code === 40 ||
      code === 41 ||
      code === 44 ||
      code === 46 ||
      code === 91 ||
      code === 93
    ) {
      const mark =
        code === 40
          ? "("
          : code === 41
            ? ")"
            : code === 44
              ? ","
              : code === 46
                ? "."
                : code === 91
                  ? "["
                  : "]";
      tokens.push({ word: null, ident: null, mark, start: i, end: i + 1 });
      i++;
    } else if (code >= 128 && WORD_START.test(sql[i])) {
      const start = i++;
      while (i < len && wordPart(sql[i])) i++;
      const text = sql.slice(start, i).toLowerCase();
      tokens.push({ word: text, ident: text, mark: null, start, end: i });
    } else i++;
  }
  return tokens;
}

function tokensOf(sql: string, kind: DatabaseKind | null): TableToken[] {
  const key = `${kind ?? ""}\u0000${sql}`;
  const cached = cache.get(key);
  if (cached) {
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }
  const tokens = tokenize(sql, kind);
  if (key.length > CACHE_TEXT_LIMIT || tokens.length > CACHE_TOKEN_LIMIT) return tokens;
  while (
    cache.size >= CACHE_LIMIT ||
    cachedText + key.length > CACHE_TEXT_LIMIT ||
    cachedTokens + tokens.length > CACHE_TOKEN_LIMIT
  ) {
    const oldest = cache.entries().next().value;
    if (!oldest) break;
    cache.delete(oldest[0]);
    cachedText -= oldest[0].length;
    cachedTokens -= oldest[1].length;
  }
  cache.set(key, tokens);
  cachedText += key.length;
  cachedTokens += tokens.length;
  return tokens;
}

export function tableTokenCacheKeys(): string[] {
  return [...cache.keys()];
}

export function tableTokenCacheUsage() {
  return { statements: cache.size, textChars: cachedText, tokens: cachedTokens };
}

export interface TableRef {
  schema: string | null;
  name: string;
}

function cteNames(tokens: TableToken[]): Set<string> {
  return cteList(tokens).names;
}

function skipParenGroup(tokens: TableToken[], start: number): number {
  let index = start;
  let depth = 0;
  const len = tokens.length;
  do {
    const mark = tokens[index]?.mark;
    if (mark === "(") depth++;
    else if (mark === ")") depth--;
    index++;
  } while (index < len && depth > 0);
  return index;
}

function cteList(tokens: TableToken[]): { names: Set<string>; body: number } {
  const names = new Set<string>();
  if (tokens[0]?.word !== "with") return { names, body: 0 };
  let index = tokens[1]?.word === "recursive" ? 2 : 1;
  while (index < tokens.length) {
    const name = tokens[index]?.ident;
    if (!name) break;
    names.add(name);
    index++;
    if (tokens[index]?.mark === "(") index = skipParenGroup(tokens, index);
    if (tokens[index]?.word !== "as") break;
    index++;
    while (tokens[index]?.word === "not" || tokens[index]?.word === "materialized") index++;
    if (tokens[index]?.mark !== "(") break;
    index = skipParenGroup(tokens, index);
    if (tokens[index]?.mark !== ",") return { names, body: index };
    index++;
  }
  return { names, body: -1 };
}

export interface ServerSqlParts {
  ctes: string;
  body: string;
}

export function serverSqlParts(sql: string): ServerSqlParts {
  const tokens = tokensOf(sql, "mssql");
  const { body } = cteList(tokens);
  const bodyToken = tokens[body];
  const ctes = body > 0 && bodyToken ? sql.slice(0, tokens[body - 1].end).trimEnd() : "";
  const offset = ctes ? bodyToken.start : 0;
  let text = ctes ? sql.slice(offset) : sql;
  let depth = 0;
  let ordered = false;
  let paged = false;
  let combined = false;
  let orderStart = -1;
  const branches: { start: number; end: number; top: boolean }[] = [];
  const close = (index: number, fallback: number) => {
    const open = branches[branches.length - 1];
    if (open && open.end < 0) open.end = tokens[index - 1]?.end ?? fallback;
  };
  for (let index = Math.max(body, 0); index < tokens.length; index++) {
    const token = tokens[index];
    if (token.mark === "(") depth++;
    else if (token.mark === ")") depth--;
    if (depth !== 0) continue;
    if (token.word === "select") {
      const skip =
        tokens[index + 1]?.word === "distinct" || tokens[index + 1]?.word === "all" ? 2 : 1;
      branches.push({ start: token.start, end: -1, top: tokens[index + skip]?.word === "top" });
    } else if (token.word === "union" || token.word === "except" || token.word === "intersect") {
      combined = true;
      close(index, token.start);
    } else if (token.word === "order" && tokens[index + 1]?.word === "by") {
      ordered = true;
      orderStart = token.start;
      close(index, token.start);
    } else if (
      ordered &&
      (token.word === "offset" || token.word === "fetch" || token.word === "for")
    )
      paged = true;
  }
  const top = branches[0]?.top ?? false;
  const last = tokens[tokens.length - 1];
  const isolated = combined && top;
  const qualifiedOrder = tokens.some((token) => token.start > orderStart && token.mark === ".");
  if (ordered && !paged && isolated && qualifiedOrder) {
    text = text.slice(0, orderStart - offset).trimEnd();
  } else if (ordered && !paged && !(top && !combined) && last) {
    const at = last.end - offset;
    text = `${text.slice(0, at)} OFFSET 0 ROWS${text.slice(at)}`;
    if (combined)
      for (const branch of [...branches].reverse()) {
        if (!branch.top || branch.end < 0 || branch.start > orderStart) continue;
        const from = branch.start - offset;
        const to = branch.end - offset;
        text = `${text.slice(0, from)}(${text.slice(from, to)})${text.slice(to)}`;
      }
  }
  return { ctes, body: text };
}

export function tablesRead(sql: string, kind: DatabaseKind | null = null): TableRef[] {
  const tokens = tokensOf(sql, kind);
  const ctes = cteNames(tokens);
  const found: TableRef[] = [];
  const stack = [{ from: false, expect: false }];
  let qualifier: string | null = null;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    const state = stack[stack.length - 1];
    if (token.mark === ".") continue;
    if (state.expect && (token.word === "only" || token.word === "lateral")) continue;
    if (token.mark === "(") {
      stack.push({ from: state.expect, expect: state.expect });
      state.expect = false;
      qualifier = null;
    } else if (token.mark === ")") {
      if (stack.length > 1) stack.pop();
    } else if (token.mark === ",") {
      if (state.from) state.expect = true;
    } else if (token.word === "from" || token.word === "join") {
      state.from = true;
      state.expect = true;
      qualifier = null;
    } else if (token.word !== null && ENDS_FROM.has(token.word)) {
      state.from = false;
      state.expect = false;
    } else if (token.word === "on" || token.word === "using") {
      state.expect = false;
    } else if (state.expect && token.ident !== null) {
      if (tokens[index + 1]?.mark === ".") {
        qualifier = token.ident;
        continue;
      }
      if (qualifier !== null || !ctes.has(token.ident))
        found.push({ schema: qualifier, name: token.ident });
      qualifier = null;
      state.expect = false;
    }
  }
  return found;
}

export function readsTable(sql: string, table: string, kind: DatabaseKind | null = null): boolean {
  const dot = table.lastIndexOf(".");
  const name = table.slice(dot + 1).toLowerCase();
  if (!name) return false;
  const schema = dot > 0 ? table.slice(0, dot).toLowerCase() : null;
  return tablesRead(sql, kind).some(
    (ref) => ref.name === name && (ref.schema === null || schema === null || ref.schema === schema),
  );
}
