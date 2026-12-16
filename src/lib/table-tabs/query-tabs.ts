import { isReadOnlyStatement } from "@/lib/read-only-statement";
import type { QueryTab, Tab } from "./types";

export function isQueryTabDirty(tab: QueryTab): boolean {
  return tab.filePath !== undefined && tab.sql !== (tab.savedSql ?? "");
}

function sameExceptSql(a: QueryTab, b: QueryTab): boolean {
  if (isQueryTabDirty(a) !== isQueryTabDirty(b)) return false;
  for (const key in a) {
    if (key === "sql" || key === "lastExecutedSql") continue;
    if (!Object.is(a[key as keyof QueryTab], b[key as keyof QueryTab])) return false;
  }
  for (const key in b) {
    if (key === "sql" || key === "lastExecutedSql" || key in a) continue;
    if (b[key as keyof QueryTab] !== undefined) return false;
  }
  return true;
}

export function sameTabBarTabs(a: Tab[], b: Tab[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const tab = a[i];
    const other = b[i];
    if (
      tab !== other &&
      !(tab.kind === "query" && other.kind === "query" && sameExceptSql(tab, other))
    ) {
      return false;
    }
  }
  return true;
}

const SIMPLE_DOLLAR_TAG = /\$([A-Za-z_][A-Za-z0-9_]*)?\$/y;

function isSimpleSpace(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13);
}

function isSimpleWord(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 95
  );
}

function onlyReadsData(sql: string): boolean {
  const length = sql.length;
  let index = 0;
  let segmentStart = -1;
  let hasCode = false;
  let count = 0;
  const checkSegment = (endExclusive: number): boolean => {
    if (segmentStart < 0 || !hasCode) {
      segmentStart = -1;
      hasCode = false;
      return true;
    }
    let end = endExclusive;
    while (end > segmentStart && isSimpleSpace(sql.charCodeAt(end - 1))) end -= 1;
    const start = segmentStart;
    segmentStart = -1;
    hasCode = false;
    if (end <= start) return true;
    count += 1;
    return isReadOnlyStatement(sql.slice(start, end));
  };
  while (index < length) {
    const code = sql.charCodeAt(index);
    if (segmentStart < 0) {
      if (isSimpleSpace(code)) {
        index += 1;
        continue;
      }
      segmentStart = index;
    }
    if (code === 45 && sql.charCodeAt(index + 1) === 45) {
      const nl = sql.indexOf("\n", index);
      index = nl < 0 ? length : nl + 1;
      continue;
    }
    if (code === 47 && sql.charCodeAt(index + 1) === 42) {
      index += 2;
      let depth = 1;
      while (index < length && depth > 0) {
        const c = sql.charCodeAt(index);
        if (c === 47 && sql.charCodeAt(index + 1) === 42) {
          depth += 1;
          index += 2;
        } else if (c === 42 && sql.charCodeAt(index + 1) === 47) {
          depth -= 1;
          index += 2;
        } else {
          index += 1;
        }
      }
      if (depth > 0) return count > 0;
      continue;
    }
    if (code === 39) {
      hasCode = true;
      const prev = index > 0 ? sql.charCodeAt(index - 1) : 0;
      const prev2 = index > 1 ? sql.charCodeAt(index - 2) : 0;
      const backslash =
        (prev === 69 || prev === 101) && (index < 2 || (!isSimpleWord(prev2) && prev2 !== 46));
      index += 1;
      let closed = false;
      while (index < length) {
        const c = sql.charCodeAt(index);
        if (backslash && c === 92) {
          index += 2;
          continue;
        }
        if (c === 39) {
          if (sql.charCodeAt(index + 1) === 39) {
            index += 2;
            continue;
          }
          index += 1;
          closed = true;
          break;
        }
        index += 1;
      }
      if (!closed) return count > 0;
      continue;
    }
    if (code === 34 || code === 96 || code === 91) {
      const closeCode = code === 91 ? 93 : code;
      hasCode = true;
      index += 1;
      let closed = false;
      while (index < length) {
        if (sql.charCodeAt(index) === closeCode) {
          if (sql.charCodeAt(index + 1) === closeCode) {
            index += 2;
            continue;
          }
          index += 1;
          closed = true;
          break;
        }
        index += 1;
      }
      if (!closed) return count > 0;
      continue;
    }
    if (code === 36 && (index === 0 || !isSimpleWord(sql.charCodeAt(index - 1)))) {
      SIMPLE_DOLLAR_TAG.lastIndex = index;
      const match = SIMPLE_DOLLAR_TAG.exec(sql);
      if (match) {
        hasCode = true;
        const tag = match[0];
        const closing = sql.indexOf(tag, index + tag.length);
        if (closing < 0) return count > 0;
        index = closing + tag.length;
        continue;
      }
    }
    if (code === 59) {
      index += 1;
      if (!checkSegment(index)) return false;
      continue;
    }
    if (!isSimpleSpace(code)) hasCode = true;
    index += 1;
  }
  if (!checkSegment(length)) return false;
  return count > 0;
}

export function queryNeedsCloseConfirmation(tab: QueryTab): boolean {
  return (
    isQueryTabDirty(tab) || (!tab.filePath && tab.sql.trim().length > 0 && !onlyReadsData(tab.sql))
  );
}

export function hasUnexecutedQueryChanges(tab: QueryTab): boolean {
  return (
    tab.sql.trim().length > 0 &&
    tab.lastExecutedSql !== undefined &&
    tab.sql !== tab.lastExecutedSql
  );
}

export function withoutRepeatedSql<T extends Tab>(tab: T): T {
  if (tab.kind !== "query" || tab.lastExecutedSql !== tab.sql) return tab;
  const { lastExecutedSql: _repeated, ...rest } = tab;
  return rest as T;
}

export function normalizeBookmarks(lines: number[]): number[] {
  return [...new Set(lines.filter((line) => Number.isInteger(line) && line > 0))].sort(
    (a, b) => a - b,
  );
}

export function queryTabBookmarks(tab: QueryTab): number[] {
  return normalizeBookmarks(tab.bookmarks ?? []);
}

export type BookmarkSlots = Record<string, number>;

export function normalizeBookmarkSlots(slots: BookmarkSlots | undefined): BookmarkSlots {
  if (!slots) return {};
  const next: BookmarkSlots = {};
  for (const [key, line] of Object.entries(slots)) {
    const slot = Number(key);
    if (Number.isInteger(slot) && slot >= 1 && slot <= 9 && Number.isInteger(line) && line > 0) {
      next[String(slot)] = line;
    }
  }
  return next;
}

export function queryTabBookmarkSlots(tab: QueryTab): BookmarkSlots {
  return normalizeBookmarkSlots(tab.bookmarkSlots);
}

export function pruneBookmarkSlots(slots: BookmarkSlots, lines: number[]): BookmarkSlots {
  return Object.fromEntries(Object.entries(slots).filter(([, line]) => lines.includes(line)));
}

export function patchQueryTab(tabs: Tab[], id: string, patch: Partial<QueryTab>): Tab[] {
  let index = -1;
  for (let i = 0; i < tabs.length; i++) {
    const t = tabs[i];
    if (t.kind === "query" && t.id === id) {
      index = i;
      break;
    }
  }
  if (index === -1) return tabs;
  const next = tabs.slice();
  next[index] = { ...(tabs[index] as QueryTab), ...patch };
  return next;
}
