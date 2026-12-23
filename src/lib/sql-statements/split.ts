export interface SqlStatement {
  text: string;
  start: number;
  end: number;
}

export interface SqlSplitResult {
  statements: SqlStatement[];
  commands: SqlStatement[];
  unterminated: boolean;
}

const DOLLAR_TAG_ASCII = /\$([A-Za-z_][A-Za-z0-9_]*)?\$/y;
const DOLLAR_TAG_START = /[A-Za-z_$]/;

function isWordStartCode(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

function isWordCode(code: number): boolean {
  return isWordStartCode(code) || (code >= 48 && code <= 57);
}

const ROUTINE_OBJECTS = ["TRIGGER", "PROCEDURE", "FUNCTION", "EVENT"];
const MSSQL_BATCH_OBJECTS = ["PROCEDURE", "PROC", "FUNCTION", "TRIGGER"];
const END_SUFFIXES = ["IF", "LOOP", "WHILE", "REPEAT"];
const ORACLE_CREATE_MODIFIERS = [
  "OR",
  "REPLACE",
  "EDITIONABLE",
  "NONEDITIONABLE",
  "AND",
  "RESOLVE",
  "COMPILE",
  "NOFORCE",
];
const ORACLE_PLSQL_OBJECTS = ["PACKAGE", "PROCEDURE", "FUNCTION", "TRIGGER"];
const SQLPLUS_COMMAND_FORMS: [string, number][] = [
  ["ACCEPT", 3],
  ["APPEND", 6],
  ["ARCHIVE", 7],
  ["ATTRIBUTE", 4],
  ["BREAK", 3],
  ["BTITLE", 3],
  ["CHANGE", 6],
  ["CLEAR", 2],
  ["COLUMN", 3],
  ["COMPUTE", 4],
  ["CONNECT", 4],
  ["COPY", 4],
  ["DEFINE", 3],
  ["DEL", 3],
  ["DESCRIBE", 4],
  ["DISCONNECT", 4],
  ["EDIT", 2],
  ["EXIT", 4],
  ["GET", 3],
  ["HELP", 4],
  ["HISTORY", 4],
  ["HOST", 2],
  ["INPUT", 5],
  ["LIST", 4],
  ["PASSWORD", 5],
  ["PAUSE", 3],
  ["PRINT", 3],
  ["PROMPT", 3],
  ["QUIT", 4],
  ["RECOVER", 7],
  ["REMARK", 3],
  ["REPFOOTER", 4],
  ["REPHEADER", 4],
  ["RUN", 1],
  ["SAVE", 3],
  ["SET", 3],
  ["SHOW", 3],
  ["SHUTDOWN", 8],
  ["SPOOL", 3],
  ["START", 3],
  ["STARTUP", 7],
  ["STORE", 5],
  ["TIMING", 4],
  ["TTITLE", 3],
  ["UNDEFINE", 5],
  ["VARIABLE", 3],
  ["WHENEVER", 8],
  ["XQUERY", 6],
];

function isSqlPlusCommand(word: string): boolean {
  return SQLPLUS_COMMAND_FORMS.some(
    ([full, min]) => word.length >= min && word.length <= full.length && full.startsWith(word),
  );
}

const SQL_SET_TARGETS = ["TRANSACTION", "ROLE", "CONSTRAINT", "CONSTRAINTS"];
const SLASH_LINE = /^[ \t]*\/[ \t\r]*$/gm;
const WRAPPED_HEADER =
  /^\s+(?:BODY\s+)?(?:"[^"]+"|[A-Za-z][\w$#]*)(?:\s*\.\s*(?:"[^"]+"|[A-Za-z][\w$#]*))?\s+$/i;

export const BACKSLASH_DIALECTS = ["mysql", "clickhouse", "bigquery", "snowflake"];
const MAX_GO_REPEAT = 10_000;
export const FLAT_COMMENT_DIALECTS = ["mysql", "oracle", "sqlite", "sqlite_http"];

export function executableCommentStart(sql: string, index: number, dialect?: string): number {
  if (dialect !== "mysql") return 0;
  return /^\/\*M?!\d*/i.exec(sql.slice(index, index + 16))?.[0].length ?? 0;
}

function isSpaceCode(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13);
}

function isOracleWordCode(code: number): boolean {
  return isWordCode(code) || code === 36 || code === 35;
}

function equalsAsciiUpper(sql: string, start: number, end: number, upper: string): boolean {
  const len = upper.length;
  if (end - start !== len) return false;
  for (let i = 0; i < len; i++) {
    let c = sql.charCodeAt(start + i);
    if (c >= 97 && c <= 122) c -= 32;
    if (c !== upper.charCodeAt(i)) return false;
  }
  return true;
}

function slashLineEnd(sql: string, index: number, length: number): number {
  for (let i = index - 1; i >= 0; i--) {
    const c = sql.charCodeAt(i);
    if (c === 10) break;
    if (!isSpaceCode(c)) return -1;
  }
  for (let i = index + 1; i < length; i++) {
    const c = sql.charCodeAt(i);
    if (c === 10) return i;
    if (!isSpaceCode(c)) return -1;
  }
  return length;
}

function isBlankBefore(sql: string, at: number): boolean {
  for (let i = at - 1; i >= 0; i--) {
    const c = sql.charCodeAt(i);
    if (c === 10) return true;
    if (!isSpaceCode(c)) return false;
  }
  return true;
}

function blankLineStart(sql: string, newlineIndex: number): number {
  for (let i = newlineIndex - 1; i >= 0; i--) {
    const c = sql.charCodeAt(i);
    if (c === 10) return i + 1;
    if (!isSpaceCode(c)) return -1;
  }
  return 0;
}

function skipSingleQuoted(sql: string, from: number, length: number, backslash: boolean): number {
  let index = from;
  if (!backslash) {
    while (index < length) {
      const next = sql.indexOf("'", index);
      if (next < 0) return -1;
      if (sql.charCodeAt(next + 1) === 39) {
        index = next + 2;
        continue;
      }
      return next + 1;
    }
    return -1;
  }
  while (index < length) {
    const cur = sql.charCodeAt(index);
    if (cur === 92) {
      index += 2;
      continue;
    }
    if (cur === 39) {
      if (sql.charCodeAt(index + 1) === 39) {
        index += 2;
        continue;
      }
      return index + 1;
    }
    index += 1;
  }
  return -1;
}

function skipDelimitedIdent(
  sql: string,
  from: number,
  length: number,
  closeCode: number,
  closeChar: string,
  backslash: boolean,
): number {
  let index = from;
  if (!backslash) {
    while (index < length) {
      const next = sql.indexOf(closeChar, index);
      if (next < 0) return -1;
      if (sql.charCodeAt(next + 1) === closeCode) {
        index = next + 2;
        continue;
      }
      return next + 1;
    }
    return -1;
  }
  while (index < length) {
    const cur = sql.charCodeAt(index);
    if (cur === 92) {
      index += 2;
      continue;
    }
    if (cur === closeCode) {
      if (sql.charCodeAt(index + 1) === closeCode) {
        index += 2;
        continue;
      }
      return index + 1;
    }
    index += 1;
  }
  return -1;
}

function skipBlockComment(sql: string, from: number, length: number, nested: boolean): number {
  if (!nested) {
    const closeAt = sql.indexOf("*/", from);
    return closeAt < 0 ? -1 : closeAt + 2;
  }
  let index = from;
  let depth = 1;
  while (index < length && depth > 0) {
    const c0 = sql.charCodeAt(index);
    if (c0 === 47 && sql.charCodeAt(index + 1) === 42) {
      depth += 1;
      index += 2;
    } else if (c0 === 42 && sql.charCodeAt(index + 1) === 47) {
      depth -= 1;
      index += 2;
    } else {
      index += 1;
    }
  }
  return depth === 0 ? index : -1;
}

function readWordFrom(sql: string, from: number, length: number): number {
  let end = from;
  while (end < length && isWordCode(sql.charCodeAt(end))) end += 1;
  return end;
}

function classifyPlsqlWord(sql: string, start: number, end: number): number {
  const len = end - start;
  if (len === 2) {
    if (equalsAsciiUpper(sql, start, end, "IS") || equalsAsciiUpper(sql, start, end, "AS"))
      return 1;
    return 0;
  }
  if (len === 3) return equalsAsciiUpper(sql, start, end, "END") ? 2 : 0;
  if (len === 4) return equalsAsciiUpper(sql, start, end, "CASE") ? 3 : 0;
  if (len === 5) return equalsAsciiUpper(sql, start, end, "BEGIN") ? 4 : 0;
  if (len === 7) return equalsAsciiUpper(sql, start, end, "WRAPPED") ? 5 : 0;
  if (len === 8) {
    if (equalsAsciiUpper(sql, start, end, "FUNCTION")) return 6;
    if (equalsAsciiUpper(sql, start, end, "COMPOUND")) return 7;
    return 0;
  }
  if (len === 9) return equalsAsciiUpper(sql, start, end, "PROCEDURE") ? 6 : 0;
  return 0;
}

function isSpace(ch: string): boolean {
  return ch.length === 1 && isSpaceCode(ch.charCodeAt(0));
}

const CONSOLE_METHODS = new Set(["GET", "POST", "PUT", "DELETE", "HEAD", "PATCH"]);

function isConsoleRequestLine(line: string): boolean {
  const match = /^(\S+)\s+(\S.*)$/.exec(line.trim());
  return Boolean(match && CONSOLE_METHODS.has(match[1].toUpperCase()) && !match[2].startsWith("{"));
}

function splitConsoleRequests(sql: string): SqlStatement[] | null {
  const statements: SqlStatement[] = [];
  let start = -1;
  let offset = 0;
  const push = (end: number) => {
    if (start < 0) return;
    let stop = end;
    while (stop > start && (isSpace(sql[stop - 1]) || sql[stop - 1] === ";")) stop -= 1;
    statements.push({ text: sql.slice(start, stop), start, end: stop });
  };
  for (const line of sql.split("\n")) {
    const trimmed = line.trim();
    if (isConsoleRequestLine(line)) {
      push(offset);
      start = offset + line.indexOf(trimmed);
    } else if (start < 0 && trimmed && !trimmed.startsWith("#") && !trimmed.startsWith("//")) {
      return null;
    }
    offset += line.length + 1;
  }
  push(sql.length);
  return statements.length > 0 ? statements : null;
}

export interface SqlSplitOptions {
  blankLines?: boolean;
  slashRuns?: boolean;
}

interface CachedSplit {
  sql: string;
  dialect: string | undefined;
  mode: number;
  result: SqlSplitResult;
  restartable: boolean[];
}

interface SplitRange {
  from: number;
  resumeFrom: number;
  resumeAt: (index: number) => boolean;
  restartable: boolean[];
}

const SPLIT_CACHE_MIN_CHARS = 10_000;
const SPLIT_CACHE_ENTRIES = 4;
const SPLIT_CACHE_IDLE_MS = 10_000;
const WHOLE_SCRIPT_DIALECTS = new Set(["mssql", "redis", "mongodb", "convex", "elasticsearch"]);
const splitCache: WeakRef<CachedSplit>[] = [];
let latestSplit: CachedSplit | null = null;
let releaseTimer: ReturnType<typeof setTimeout> | undefined;

function keepWhileTyping(entry: CachedSplit) {
  latestSplit = entry;
  clearTimeout(releaseTimer);
  releaseTimer = setTimeout(() => {
    latestSplit = null;
  }, SPLIT_CACHE_IDLE_MS);
}

function splitMode(dialect: string | undefined, options: SqlSplitOptions): number {
  return (options.blankLines ? 1 : 0) | (options.slashRuns && dialect === "oracle" ? 2 : 0);
}

function* cachedEntries(
  dialect: string | undefined,
  mode: number,
): Generator<CachedSplit, undefined> {
  if (latestSplit?.dialect === dialect && latestSplit?.mode === mode) yield latestSplit;
  for (const ref of splitCache) {
    const entry = ref.deref();
    if (entry && entry !== latestSplit && entry.dialect === dialect && entry.mode === mode)
      yield entry;
  }
  return undefined;
}

function cachedSplit(
  sql: string,
  dialect: string | undefined,
  options: SqlSplitOptions,
): SqlSplitResult | null {
  if (sql.length < SPLIT_CACHE_MIN_CHARS) return null;
  const mode = splitMode(dialect, options);
  for (const entry of cachedEntries(dialect, mode)) if (entry.sql === sql) return entry.result;
  return null;
}

export function splitSqlStatements(
  sql: string,
  dialect?: string,
  options: SqlSplitOptions = {},
): SqlSplitResult {
  if (sql.length < SPLIT_CACHE_MIN_CHARS) return splitSqlInternal(sql, dialect, options, -1);
  const cached = cachedSplit(sql, dialect, options);
  if (cached) return cached;
  const mode = splitMode(dialect, options);
  const entry = splitEdited(sql, dialect, options, mode) ?? splitFresh(sql, dialect, options, mode);
  keepWhileTyping(entry);
  splitCache.unshift(new WeakRef(entry));
  if (splitCache.length > SPLIT_CACHE_ENTRIES) splitCache.length = SPLIT_CACHE_ENTRIES;
  return entry.result;
}

function splitFresh(
  sql: string,
  dialect: string | undefined,
  options: SqlSplitOptions,
  mode: number,
): CachedSplit {
  const restartable: boolean[] = [];
  const range: SplitRange | undefined = WHOLE_SCRIPT_DIALECTS.has(dialect ?? "")
    ? undefined
    : {
        from: 0,
        resumeFrom: Number.POSITIVE_INFINITY,
        resumeAt: () => false,
        restartable,
      };
  const result = splitSqlInternal(sql, dialect, options, -1, range);
  return { sql, dialect, mode, result, restartable };
}

function commonPrefix(a: string, b: string): number {
  let low = 0;
  let high = Math.min(a.length, b.length);
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (a.slice(low, mid) === b.slice(low, mid)) low = mid;
    else high = mid - 1;
  }
  return low;
}

function commonSuffix(a: string, b: string, max: number): number {
  let low = 0;
  let high = max;
  while (low < high) {
    const mid = (low + high + 1) >>> 1;
    if (a.slice(a.length - mid, a.length - low) === b.slice(b.length - mid, b.length - low))
      low = mid;
    else high = mid - 1;
  }
  return low;
}

function firstFrom(list: SqlStatement[], position: number): number {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (list[mid].start < position) low = mid + 1;
    else high = mid;
  }
  return low;
}

function appendMoved(
  out: SqlStatement[],
  sql: string,
  list: SqlStatement[],
  from: number,
  to: number,
  delta: number,
): void {
  for (let i = from; i < to; i++) {
    const start = list[i].start + delta;
    const end = list[i].end + delta;
    out.push({ text: sql.slice(start, end), start, end });
  }
}

function splitEdited(
  sql: string,
  dialect: string | undefined,
  options: SqlSplitOptions,
  mode: number,
): CachedSplit | null {
  if (WHOLE_SCRIPT_DIALECTS.has(dialect ?? "")) return null;
  const previous = cachedEntries(dialect, mode).next().value;
  if (!previous) return null;
  const prefix = commonPrefix(previous.sql, sql);
  const shorter = Math.min(previous.sql.length, sql.length);
  const suffix = commonSuffix(previous.sql, sql, shorter - prefix);
  if (prefix + suffix < sql.length / 2) return null;
  const { statements, commands, unterminated } = previous.result;
  const delta = sql.length - previous.sql.length;
  let first = firstFrom(statements, prefix + 1) - 1;
  while (first >= 0 && !previous.restartable[first]) first -= 1;
  const from = first < 0 ? 0 : statements[first].start;
  const kept = Math.max(0, first);
  const resumeFrom = sql.length - suffix;
  let resumed = -1;
  const range: SplitRange = {
    from,
    resumeFrom,
    resumeAt: (index) => {
      const at = firstFrom(statements, index - delta);
      if (statements[at]?.start !== index - delta || !previous.restartable[at]) return false;
      if (sql.lastIndexOf("\n", index - 1) < resumeFrom) return false;
      resumed = at;
      return true;
    },
    restartable: previous.restartable.slice(0, kept),
  };
  const middle = splitSqlInternal(sql, dialect, options, -1, range);
  const result: SqlSplitResult = {
    statements: [],
    commands: [],
    unterminated: resumed < 0 ? middle.unterminated : unterminated,
  };
  appendMoved(result.statements, sql, statements, 0, kept, 0);
  for (const statement of middle.statements) result.statements.push(statement);
  appendMoved(result.commands, sql, commands, 0, firstFrom(commands, from), 0);
  for (const command of middle.commands) result.commands.push(command);
  let { restartable } = range;
  if (resumed >= 0) {
    const rest = firstFrom(commands, statements[resumed].start);
    appendMoved(result.statements, sql, statements, resumed, statements.length, delta);
    appendMoved(result.commands, sql, commands, rest, commands.length, delta);
    restartable = restartable.concat(previous.restartable.slice(resumed));
  }
  return { sql, dialect, mode, result, restartable };
}

export function splitSqlUntil(
  sql: string,
  offset: number,
  dialect?: string,
  options: SqlSplitOptions = {},
): SqlSplitResult {
  if (dialect === "mssql") return splitSqlStatements(sql, dialect, options);
  return (
    cachedSplit(sql, dialect, options) ??
    splitSqlInternal(sql, dialect, options, Math.max(0, offset))
  );
}

function splitSqlInternal(
  sql: string,
  dialect: string | undefined,
  options: SqlSplitOptions,
  stopAfter: number,
  range?: SplitRange,
): SqlSplitResult {
  const blankLines = options.blankLines === true;
  if (dialect === "redis") {
    let offset = 0;
    const statements: SqlStatement[] = [];
    for (const line of sql.split("\n")) {
      const text = line.trim();
      if (text && !text.startsWith("#")) {
        const start = offset + line.indexOf(text);
        statements.push({ text, start, end: start + text.length });
      }
      offset += line.length + 1;
    }
    return { statements, commands: [], unterminated: false };
  }
  if (dialect === "elasticsearch") {
    const requests = splitConsoleRequests(sql);
    if (requests) return { statements: requests, commands: [], unterminated: false };
  }
  if (dialect === "mongodb" || dialect === "convex") {
    const text = sql.trim();
    const start = sql.indexOf(text);
    return {
      statements: text ? [{ text, start, end: start + text.length }] : [],
      commands: [],
      unterminated: false,
    };
  }
  const canStopEarly = stopAfter >= 0 && dialect !== "mssql";
  const statements: SqlStatement[] = [];
  const commands: SqlStatement[] = [];
  const length = sql.length;
  let index = range?.from ?? 0;
  let segmentStart = -1;
  let segmentRestartable = false;
  let hasCode = false;
  let unterminated = false;
  let plsql = false;
  let plsqlDepth = 0;
  let plsqlPending = 0;
  let plsqlHeader = false;
  let plsqlClosed = false;
  let awaitingSlash = false;
  let slashEnded = false;
  let plsqlBody = false;
  let plsqlHead = 0;
  let batch = false;
  let blockDepth = 0;
  let delimiter = ";";
  let goFrom = 0;
  const batches: { from: number; to: number; times: number }[] = [];
  const leadingWords: string[] = [];
  let routine = false;
  let skipWords = false;

  const flush = (endExclusive: number): boolean => {
    if (segmentStart < 0 || !hasCode) {
      segmentStart = -1;
      hasCode = false;
      return false;
    }
    let end = endExclusive;
    while (end > segmentStart && isSpaceCode(sql.charCodeAt(end - 1))) end -= 1;
    let done = false;
    if (end > segmentStart) {
      statements.push({ text: sql.slice(segmentStart, end), start: segmentStart, end });
      range?.restartable.push(segmentRestartable);
      if (canStopEarly && end >= stopAfter) done = true;
    }
    segmentStart = -1;
    hasCode = false;
    plsql = false;
    plsqlDepth = 0;
    plsqlPending = 0;
    plsqlHeader = false;
    plsqlClosed = false;
    plsqlBody = false;
    slashEnded = false;
    batch = false;
    blockDepth = 0;
    leadingWords.length = 0;
    routine = false;
    skipWords = false;
    return done;
  };

  const lineEndFrom = (from: number) => {
    const newline = sql.indexOf("\n", from);
    return newline < 0 ? length : newline;
  };

  const hasSqlPlusContinuation = (from: number, end: number): boolean => {
    let cursor = end - 1;
    while (cursor >= from) {
      const c = sql.charCodeAt(cursor);
      if (c === 32 || c === 9 || c === 13) cursor -= 1;
      else break;
    }
    if (cursor <= from || sql.charCodeAt(cursor) !== 45) return false;
    const prev = sql.charCodeAt(cursor - 1);
    return prev === 32 || prev === 9;
  };

  const pushCommand = (from: number): number => {
    let next = lineEndFrom(from);
    while (next < length && hasSqlPlusContinuation(from, next)) next = lineEndFrom(next + 1);
    let end = next;
    while (end > from && isSpaceCode(sql.charCodeAt(end - 1))) end -= 1;
    commands.push({ text: sql.slice(from, end), start: from, end });
    segmentStart = -1;
    return canStopEarly && end >= stopAfter ? -1 : next;
  };

  const skipToSlash = (from: number): number => {
    SLASH_LINE.lastIndex = from;
    const match = SLASH_LINE.exec(sql);
    if (!match) return length;
    if (flush(match.index + match[0].indexOf("/"))) return -1;
    return lineEndFrom(match.index);
  };

  const isOracle = dialect === "oracle";
  const isMysql = dialect === "mysql";
  const isMssql = dialect === "mssql";
  const backslashStrings = BACKSLASH_DIALECTS.includes(dialect ?? "");
  const nestedComments = !FLAT_COMMENT_DIALECTS.includes(dialect ?? "");
  let executable = false;
  let stoppedEarly = false;
  while (index < length) {
    const code = sql.charCodeAt(index);

    if (segmentStart < 0) {
      if (isSpaceCode(code)) {
        index += 1;
        continue;
      }
      if (canStopEarly && index > stopAfter) {
        stoppedEarly = true;
        break;
      }
      if (range) {
        segmentRestartable = delimiter === ";" && !executable && !awaitingSlash;
        if (segmentRestartable && index >= range.resumeFrom && range.resumeAt(index)) {
          stoppedEarly = true;
          break;
        }
      }
      segmentStart = index;
    }

    if (delimiter !== ";" && sql.startsWith(delimiter, index)) {
      if (flush(index)) {
        stoppedEarly = true;
        break;
      }
      index += delimiter.length;
      continue;
    }

    if ((code === 45 && sql.charCodeAt(index + 1) === 45) || (isMysql && code === 35)) {
      const newline = sql.indexOf("\n", index);
      index = newline < 0 ? length : newline + 1;
      continue;
    }

    if (executable && code === 42 && sql.charCodeAt(index + 1) === 47) {
      executable = false;
      index += 2;
      continue;
    }

    if (code === 47) {
      if (isMysql) {
        const opener = executableCommentStart(sql, index, dialect);
        if (opener) {
          executable = true;
          index += opener;
          continue;
        }
      }
      if (sql.charCodeAt(index + 1) === 42) {
        const next = skipBlockComment(sql, index + 2, length, nestedComments);
        if (next < 0) {
          unterminated = true;
          break;
        }
        index = next;
        continue;
      }
      if (isOracle) {
        const end = slashLineEnd(sql, index, length);
        if (end >= 0) {
          if (options.slashRuns && !hasCode && !awaitingSlash) {
            commands.push({ text: "/", start: index, end: index + 1 });
            if (canStopEarly && index + 1 >= stopAfter) {
              stoppedEarly = true;
              break;
            }
          }
          awaitingSlash = false;
          if (flush(index)) {
            stoppedEarly = true;
            break;
          }
          index = end;
          continue;
        }
      }
    }

    if (isOracle) {
      if (code === 64 && !hasCode && isBlankBefore(sql, index)) {
        const next = pushCommand(index);
        if (next < 0) {
          stoppedEarly = true;
          break;
        }
        index = next;
        continue;
      }
      if (code === 113 || code === 81 || code === 110 || code === 78) {
        const quoteStart = code === 110 || code === 78 ? index + 1 : index;
        const qc = sql.charCodeAt(quoteStart);
        if (
          (qc === 113 || qc === 81) &&
          sql.charCodeAt(quoteStart + 1) === 39 &&
          (index === 0 || !isWordCode(sql.charCodeAt(index - 1)))
        ) {
          const openingCode = sql.charCodeAt(quoteStart + 2);
          if (quoteStart + 2 < length && !isSpaceCode(openingCode)) {
            const closing =
              openingCode === 91
                ? "]"
                : openingCode === 123
                  ? "}"
                  : openingCode === 40
                    ? ")"
                    : openingCode === 60
                      ? ">"
                      : sql[quoteStart + 2];
            const end = sql.indexOf(`${closing}'`, quoteStart + 3);
            hasCode = true;
            if (end < 0) {
              unterminated = true;
              break;
            }
            index = end + 2;
            continue;
          }
        }
      }
      if (isWordStartCode(code)) {
        const start = index;
        index += 1;
        while (index < length && isOracleWordCode(sql.charCodeAt(index))) index += 1;
        if (start > 0 && sql.charCodeAt(start - 1) === 36) {
          hasCode = true;
          continue;
        }
        if (hasCode) {
          if (!plsql) {
            if (skipWords || leadingWords.length >= 8) continue;
          } else {
            const kind = classifyPlsqlWord(sql, start, index);
            if (kind === 1) {
              if (plsqlHeader) {
                plsqlHeader = false;
                plsqlPending += 1;
              }
            } else if (kind === 2) {
              let next = index;
              while (next < length && isSpaceCode(sql.charCodeAt(next))) next += 1;
              const nextEnd = readWordFrom(sql, next, length);
              const sufLen = nextEnd - next;
              if (
                (sufLen === 2 && equalsAsciiUpper(sql, next, nextEnd, "IF")) ||
                (sufLen === 4 && equalsAsciiUpper(sql, next, nextEnd, "LOOP"))
              ) {
                index = nextEnd;
                continue;
              }
              if (sufLen === 4 && equalsAsciiUpper(sql, next, nextEnd, "CASE")) index = nextEnd;
              plsqlDepth = Math.max(0, plsqlDepth - 1);
              if (plsqlDepth === 0) plsqlClosed = true;
            } else if (kind === 3) {
              plsqlDepth += 1;
            } else if (kind === 4) {
              if (plsqlDepth > 1) plsqlDepth += 1;
              else if (plsqlPending > 0) {
                plsqlDepth += 1;
                plsqlPending -= 1;
              } else if (plsqlBody) plsqlDepth += 1;
              else plsqlBody = true;
            } else if (kind === 5) {
              if (
                plsqlDepth === 1 &&
                !plsqlBody &&
                !plsqlHeader &&
                plsqlPending === 0 &&
                WRAPPED_HEADER.test(sql.slice(plsqlHead, start))
              ) {
                const next = skipToSlash(index);
                if (next < 0) {
                  stoppedEarly = true;
                  break;
                }
                index = next;
              }
            } else if (kind === 6) {
              if (plsqlDepth === 1) plsqlHeader = true;
            } else if (kind === 7) {
              if (/^\s+TRIGGER\b/i.test(sql.slice(index, index + 20))) plsqlBody = true;
            }
            continue;
          }
        }
        if (!hasCode) {
          const wordLen = index - start;
          if (
            wordLen === 6 &&
            (equalsAsciiUpper(sql, start, index, "SELECT") ||
              equalsAsciiUpper(sql, start, index, "INSERT") ||
              equalsAsciiUpper(sql, start, index, "UPDATE") ||
              equalsAsciiUpper(sql, start, index, "DELETE"))
          ) {
            hasCode = true;
            skipWords = true;
            continue;
          }
        }
        const word = sql.slice(start, index).toUpperCase();
        if (!hasCode && isSqlPlusCommand(word)) {
          let next = index;
          while (next < length && isSpaceCode(sql.charCodeAt(next))) next += 1;
          const target = sql.slice(next, readWordFrom(sql, next, length)).toUpperCase();
          if (isBlankBefore(sql, start) && !(word === "SET" && SQL_SET_TARGETS.includes(target))) {
            const cmdNext = pushCommand(start);
            if (cmdNext < 0) {
              stoppedEarly = true;
              break;
            }
            index = cmdNext;
            continue;
          }
        }
        if (!hasCode && (word === "EXEC" || word === "EXECUTE") && isBlankBefore(sql, start)) {
          let end = lineEndFrom(index);
          while (end < length && sql.slice(start, end).trimEnd().endsWith("-"))
            end = lineEndFrom(end + 1);
          hasCode = true;
          if (flush(end)) {
            stoppedEarly = true;
            break;
          }
          index = end;
          continue;
        }
        hasCode = true;
        if (leadingWords.length >= 8) continue;
        leadingWords.push(word);
        const first = leadingWords[0];
        if (first !== "CREATE" && first !== "WITH" && first !== "BEGIN" && first !== "DECLARE") {
          skipWords = true;
          continue;
        }
        const objectIndex =
          first === "CREATE"
            ? leadingWords.findIndex((w, i) => i > 0 && !ORACLE_CREATE_MODIFIERS.includes(w))
            : -1;
        const object = objectIndex > 0 ? leadingWords[objectIndex] : undefined;
        const inline =
          first === "WITH" && (leadingWords[1] === "FUNCTION" || leadingWords[1] === "PROCEDURE");
        slashEnded = object === "TYPE" || object === "LIBRARY";
        plsql =
          first === "BEGIN" ||
          first === "DECLARE" ||
          inline ||
          (first === "CREATE" &&
            object !== undefined &&
            (ORACLE_PLSQL_OBJECTS.includes(object) ||
              object === "JAVA" ||
              (object === "TYPE" && leadingWords[objectIndex + 1] === "BODY")));
        if (plsql) {
          plsqlDepth = 1;
          plsqlBody = first === "BEGIN";
          plsqlHeader = inline;
          plsqlHead = index;
          if (object === "JAVA") {
            const next = skipToSlash(index);
            if (next < 0) {
              stoppedEarly = true;
              break;
            }
            index = next;
          }
        }
        continue;
      }
    }

    if (
      !isOracle &&
      isWordStartCode(code) &&
      (index === 0 || !isWordCode(sql.charCodeAt(index - 1)))
    ) {
      const start = index;
      index = readWordFrom(sql, start + 1, length);
      const wordLen = index - start;
      if (isMssql && wordLen === 2 && equalsAsciiUpper(sql, start, index, "GO")) {
        if (isBlankBefore(sql, start)) {
          const lineEnd = lineEndFrom(index);
          let times = 1;
          let isGo = index === lineEnd;
          if (!isGo) {
            const rest = sql.slice(index, lineEnd).trim();
            if (rest.length === 0) {
              isGo = true;
            } else {
              const repeat = /^(\d*)\s*(--.*)?$/.exec(rest);
              if (repeat) {
                isGo = true;
                times = Math.max(1, Math.min(Number(repeat[1]) || 1, MAX_GO_REPEAT));
              }
            }
          }
          if (isGo) {
            flush(start);
            batches.push({ from: goFrom, to: statements.length, times });
            goFrom = statements.length;
            index = lineEnd;
            continue;
          }
        }
      }
      if ((skipWords || leadingWords.length >= 8) && !routine && !batch) {
        hasCode = true;
        continue;
      }
      if (!hasCode && leadingWords.length === 0) {
        if (
          wordLen === 6 &&
          (equalsAsciiUpper(sql, start, index, "SELECT") ||
            equalsAsciiUpper(sql, start, index, "INSERT") ||
            equalsAsciiUpper(sql, start, index, "UPDATE") ||
            equalsAsciiUpper(sql, start, index, "DELETE"))
        ) {
          hasCode = true;
          skipWords = true;
          continue;
        }
      }
      const word = sql.slice(start, index).toUpperCase();
      if (isMysql && word === "DELIMITER" && !hasCode && leadingWords.length === 0) {
        const lineEnd = lineEndFrom(index);
        const next = sql.slice(index, lineEnd).trim().split(/\s+/)[0];
        if (next && index < length && isSpaceCode(sql.charCodeAt(index))) {
          delimiter = next;
          segmentStart = -1;
          index = lineEnd;
          continue;
        }
      }
      hasCode = true;
      if (leadingWords.length < 8) {
        leadingWords.push(word);
        if (
          leadingWords.length === 1 &&
          word !== "CREATE" &&
          word !== "ALTER" &&
          word !== "BEGIN"
        ) {
          skipWords = true;
          continue;
        }
        routine =
          leadingWords[0] === "CREATE" &&
          leadingWords.slice(1).some((w) => ROUTINE_OBJECTS.includes(w));
      }
      const first = leadingWords[0];
      if (dialect === "cassandra") {
        if (word === "BATCH" && first === "BEGIN" && leadingWords.length <= 3) batch = true;
        else if (batch && word === "APPLY" && /^\s+BATCH\b/i.test(sql.slice(index, index + 16)))
          batch = false;
        continue;
      }
      if (isMssql) {
        if (!batch && (first === "CREATE" || first === "ALTER")) {
          const object = leadingWords.slice(1).find((w) => w !== "OR" && w !== "ALTER");
          batch = object !== undefined && MSSQL_BATCH_OBJECTS.includes(object);
        }
        continue;
      }
      const prevCode = start > 0 ? sql.charCodeAt(start - 1) : 0;
      if (!routine || prevCode === 46 || prevCode === 64) continue;
      if (word === "BEGIN" || word === "CASE") blockDepth += 1;
      else if (word === "END") {
        let next = index;
        while (next < length && isSpaceCode(sql.charCodeAt(next))) next += 1;
        const nextEnd = readWordFrom(sql, next, length);
        const suffix = sql.slice(next, nextEnd).toUpperCase();
        if (END_SUFFIXES.includes(suffix)) {
          index = nextEnd;
          continue;
        }
        if (suffix === "CASE") index = nextEnd;
        blockDepth = Math.max(0, blockDepth - 1);
      }
      continue;
    }

    if (code === 39) {
      hasCode = true;
      const prevCode = index > 0 ? sql.charCodeAt(index - 1) : 0;
      const prev2Code = index > 1 ? sql.charCodeAt(index - 2) : 0;
      const backslashEscapes =
        backslashStrings ||
        (!isOracle &&
          (prevCode === 69 || prevCode === 101) &&
          (index < 2 || (!isWordCode(prev2Code) && prev2Code !== 46)));
      const next = skipSingleQuoted(sql, index + 1, length, backslashEscapes);
      if (next < 0) {
        unterminated = true;
        break;
      }
      index = next;
      continue;
    }

    if (code === 34 || code === 96 || code === 91) {
      const closeCode = code === 91 ? 93 : code;
      const closeChar = code === 91 ? "]" : code === 34 ? '"' : "`";
      hasCode = true;
      const next = skipDelimitedIdent(
        sql,
        index + 1,
        length,
        closeCode,
        closeChar,
        backslashStrings,
      );
      if (next < 0) {
        unterminated = true;
        break;
      }
      index = next;
      continue;
    }

    if (
      !isOracle &&
      code === 36 &&
      DOLLAR_TAG_START.test(sql[index + 1] ?? "") &&
      (index === 0 || !isWordCode(sql.charCodeAt(index - 1)))
    ) {
      DOLLAR_TAG_ASCII.lastIndex = index;
      const match = DOLLAR_TAG_ASCII.exec(sql);
      if (match) {
        hasCode = true;
        const tag = match[0];
        const closing = sql.indexOf(tag, index + tag.length);
        if (closing < 0) {
          unterminated = true;
          break;
        }
        index = closing + tag.length;
        continue;
      }
    }

    if (code === 59) {
      index += 1;
      plsqlHeader = false;
      if ((!plsql || plsqlClosed) && !batch && blockDepth === 0 && delimiter === ";") {
        awaitingSlash = plsql || slashEnded;
        if (flush(index)) {
          stoppedEarly = true;
          break;
        }
      }
      continue;
    }

    if (
      code === 10 &&
      blankLines &&
      hasCode &&
      !plsql &&
      !batch &&
      blockDepth === 0 &&
      delimiter === ";"
    ) {
      const startOfBlank = blankLineStart(sql, index);
      if (startOfBlank >= 0 && flush(startOfBlank)) {
        stoppedEarly = true;
        break;
      }
    }
    if (!isSpaceCode(code)) hasCode = true;
    index += 1;
  }

  if (unterminated) {
    return { statements, commands, unterminated: true };
  }

  if (!stoppedEarly) flush(length);
  if (isMssql) {
    batches.push({ from: goFrom, to: statements.length, times: 1 });
    return { statements: mssqlBatches(sql, statements, batches), commands, unterminated: false };
  }
  return { statements, commands, unterminated: false };
}

const MSSQL_BATCH_START =
  /^(?:CREATE\s+(?:OR\s+ALTER\s+)?|ALTER\s+)(?:PROC|PROCEDURE|FUNCTION|TRIGGER|VIEW|SCHEMA)\b/i;
const MSSQL_SINGLE_QUOTES = /'[^']*'/g;
const MSSQL_BRACKETS = /\[[^\]]*\]/g;
const MSSQL_LINE_COMMENTS = /--.*$/gm;
const MSSQL_BLOCK_COMMENTS = /\/\*[\s\S]*?\*\//g;
const MSSQL_VAR_REF = /(^|[^@\w])@\w/;
const MSSQL_FLOW_WORDS = /\b(?:DECLARE|WHILE|GOTO|RETURN|BREAK|CONTINUE|TRY|CATCH)\b/i;
const MSSQL_IF_WORD = /\bIF\b/i;
const MSSQL_DROP_START = /^DROP\b/i;
const MSSQL_BEGIN_BLOCK = /\bBEGIN\b(?!\s+(?:TRAN|TRANSACTION|DISTRIBUTED|DIALOG|CONVERSATION)\b)/i;

const MSSQL_BATCH_WORD = /\b(?:DECLARE|WHILE|GOTO|RETURN|BREAK|CONTINUE|TRY|CATCH|IF|BEGIN)\b/i;

function mssqlCode(text: string): string {
  let s = text;
  if (s.indexOf("'") >= 0) s = s.replace(MSSQL_SINGLE_QUOTES, "''");
  if (s.indexOf("[") >= 0) s = s.replace(MSSQL_BRACKETS, "[]");
  if (s.indexOf("--") >= 0) s = s.replace(MSSQL_LINE_COMMENTS, " ");
  if (s.indexOf("/*") >= 0) s = s.replace(MSSQL_BLOCK_COMMENTS, " ");
  return s.trim();
}

function isMssqlBatchStart(code: string): boolean {
  const c = code.charCodeAt(0);
  if (c !== 67 && c !== 99 && c !== 65 && c !== 97) return false;
  return MSSQL_BATCH_START.test(code);
}

function mayStartMssqlBatch(text: string): boolean {
  const len = text.length;
  let i = 0;
  while (i < len && isSpaceCode(text.charCodeAt(i))) i += 1;
  if (i >= len) return false;
  const c = text.charCodeAt(i);
  return c === 67 || c === 99 || c === 65 || c === 97 || c === 45 || c === 47;
}

function needsMssqlBatchCode(code: string): boolean {
  if (code.indexOf("@") >= 0 && MSSQL_VAR_REF.test(code)) return true;
  if (!MSSQL_BATCH_WORD.test(code)) return false;
  if (MSSQL_FLOW_WORDS.test(code)) return true;
  if (MSSQL_IF_WORD.test(code) && !MSSQL_DROP_START.test(code)) return true;
  return MSSQL_BEGIN_BLOCK.test(code);
}

function mssqlBatches(
  sql: string,
  statements: SqlStatement[],
  batches: { from: number; to: number; times: number }[],
): SqlStatement[] {
  const out: SqlStatement[] = [];
  for (let b = 0; b < batches.length; b++) {
    const { from, to, times } = batches[b];
    const segments: SqlStatement[] = [];
    let runStart = from;
    let runCount = 0;
    let runNeeds = false;
    const close = () => {
      if (runCount > 1 && runNeeds) {
        const start = statements[runStart].start;
        const end = statements[runStart + runCount - 1].end;
        segments.push({ text: sql.slice(start, end), start, end });
      } else {
        for (let k = 0; k < runCount; k++) segments.push(statements[runStart + k]);
      }
      runCount = 0;
      runNeeds = false;
    };
    for (let i = from; i < to; i++) {
      const statement = statements[i];
      if (runNeeds && !mayStartMssqlBatch(statement.text)) {
        runCount++;
        continue;
      }
      const code = mssqlCode(statement.text);
      if (isMssqlBatchStart(code)) {
        close();
        segments.push(statement);
      } else {
        if (runCount === 0) runStart = i;
        runCount++;
        if (!runNeeds && needsMssqlBatchCode(code)) runNeeds = true;
      }
    }
    close();
    for (let time = 0; time < times; time += 1) {
      for (let s = 0; s < segments.length; s++) out.push(segments[s]);
    }
  }
  return out;
}

export interface OffsetMatch {
  statement: SqlStatement;
  isCommand: boolean;
}

function findInSorted(
  list: SqlStatement[],
  position: number,
): {
  exact: SqlStatement | null;
  previous: SqlStatement | null;
} {
  let lo = 0;
  let hi = list.length - 1;
  let prevIndex = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const item = list[mid];
    if (position < item.start) {
      hi = mid - 1;
    } else if (position <= item.end) {
      let first = mid;
      while (first > 0 && position >= list[first - 1].start && position <= list[first - 1].end) {
        first -= 1;
      }
      return { exact: list[first], previous: null };
    } else {
      prevIndex = mid;
      lo = mid + 1;
    }
  }
  return { exact: null, previous: prevIndex >= 0 ? list[prevIndex] : null };
}

export function statementAtOffsetDetailed(
  sql: string,
  offset: number,
  dialect?: string,
  options: SqlSplitOptions = {},
): OffsetMatch | null {
  const position = Math.max(0, Math.min(offset, sql.length));
  const split = splitSqlUntil(sql, position, dialect, options);
  const stmtHit = findInSorted(split.statements, position);
  const cmdHit = split.commands.length
    ? findInSorted(split.commands, position)
    : { exact: null, previous: null };
  if (stmtHit.exact && cmdHit.exact) {
    return stmtHit.exact.start <= cmdHit.exact.start
      ? { statement: stmtHit.exact, isCommand: false }
      : { statement: cmdHit.exact, isCommand: true };
  }
  if (stmtHit.exact) return { statement: stmtHit.exact, isCommand: false };
  if (cmdHit.exact) return { statement: cmdHit.exact, isCommand: true };
  let previous: SqlStatement | null = stmtHit.previous;
  let isCommand = false;
  if (cmdHit.previous && (!previous || cmdHit.previous.start > previous.start)) {
    previous = cmdHit.previous;
    isCommand = true;
  }
  if (previous && onlyGap(sql, previous.end, position, dialect === "oracle")) {
    return { statement: previous, isCommand };
  }
  return null;
}

export function statementAtOffset(
  sql: string,
  offset: number,
  dialect?: string,
  options?: SqlSplitOptions,
): SqlStatement | null {
  return statementAtOffsetDetailed(sql, offset, dialect, options)?.statement ?? null;
}

function onlyGap(sql: string, from: number, to: number, slashes: boolean): boolean {
  const length = sql.length;
  let index = from;
  while (index < to) {
    const c = sql.charCodeAt(index);
    if (isSpaceCode(c)) index += 1;
    else if (slashes && c === 47 && slashLineEnd(sql, index, length) >= 0) index += 1;
    else if (c === 45 && sql.charCodeAt(index + 1) === 45) {
      const newline = sql.indexOf("\n", index);
      index = newline < 0 ? length : newline + 1;
    } else if (c === 47 && sql.charCodeAt(index + 1) === 42) {
      const close = sql.indexOf("*/", index + 2);
      if (close < 0) return false;
      index = close + 2;
    } else return false;
  }
  return true;
}

export function runsOneStatementPerCall(dialect?: string): boolean {
  return (
    dialect === "oracle" || dialect === "postgres" || dialect === "mysql" || dialect === "mssql"
  );
}

export function sqlToRun(sql: string, selectedSql: string): string {
  return selectedSql.trim() ? selectedSql : sql;
}
