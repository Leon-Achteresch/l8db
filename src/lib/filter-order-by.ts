import type { SortingState } from "@tanstack/react-table";
import { filterIdentifier } from "@/lib/filter-bar-format";

export type OrderByResult = { sorting: SortingState } | { error: string };

const ORDER_BY = /order[ \t\n\f\r]+by(?![A-Za-z0-9_\u0080-￿])/iy;
const WORD = /[A-Za-z0-9_\u0080-￿]/;
const PREFIX = /^order\s+by\s+/i;
const TERM =
  /^("(?:[^"]|"")+"|`(?:[^`]|``)+`|\[[^\]]+\]|[\p{L}_][\p{L}\p{N}_$#]*)(?:\s+(asc|desc))?\s*;?$/iu;

function startsOrderBy(sql: string, at: number): boolean {
  if (at > 0 && WORD.test(sql[at - 1])) return false;
  ORDER_BY.lastIndex = at;
  return ORDER_BY.test(sql);
}

export function orderByStart(sql: string): number {
  let depth = 0;
  for (let index = 0; index < sql.length; index++) {
    const char = sql[index];
    if (char === "'" || char === '"' || char === "`") {
      const end = sql.indexOf(char, index + 1);
      if (end < 0) return -1;
      index = end;
    } else if (char === "-" && sql[index + 1] === "-") {
      const end = sql.indexOf("\n", index);
      if (end < 0) return -1;
      index = end;
    } else if (char === "/" && sql[index + 1] === "*") {
      const end = sql.indexOf("*/", index + 2);
      if (end < 0) return -1;
      index = end + 1;
    } else if (char === "(") depth++;
    else if (char === ")") depth = Math.max(0, depth - 1);
    else if ((char === "o" || char === "O") && depth === 0 && startsOrderBy(sql, index))
      return index;
  }
  return -1;
}

export function splitFilterOrderBy(sql: string): { where: string; order: string | null } {
  const start = orderByStart(sql);
  if (start < 0) return { where: sql, order: null };
  return {
    where: sql.slice(0, start).trimEnd(),
    order: sql
      .slice(start)
      .replace(/^order\s+by/i, "")
      .trim(),
  };
}

function resolveColumn(token: string, columns: string[]): string | undefined {
  const quote = token[0];
  if (quote === '"' || quote === "`") {
    const name = token.slice(1, -1).replaceAll(quote + quote, quote);
    return columns.find((column) => column === name);
  }
  const name = quote === "[" ? token.slice(1, -1) : token;
  const exact = columns.find((column) => column === name);
  if (exact !== undefined) return exact;
  const lower = name.toLowerCase();
  const matches = columns.filter((column) => column.toLowerCase() === lower);
  return matches.length === 1 ? matches[0] : undefined;
}

export function parseOrderBy(text: string, columns: string[], sortable?: string[]): OrderByResult {
  const value = text.trim().replace(PREFIX, "").trim();
  if (value === "" || /^order\s+by$/i.test(value)) return { sorting: [] };
  const term = TERM.exec(value);
  if (!term) {
    return {
      error: value.includes(",")
        ? "Hier geht eine Spalte. Mehrere Spalten im SQL-Filter mit ORDER BY sortieren."
        : "ORDER BY erwartet eine Spalte mit ASC oder DESC, z. B. id DESC.",
    };
  }
  const column = resolveColumn(term[1], columns);
  if (column === undefined) return { error: `Spalte „${term[1]}“ gibt es nicht.` };
  if (sortable && !sortable.includes(column))
    return { error: `Nach „${column}“ lässt sich nicht sortieren.` };
  return { sorting: [{ id: column, desc: term[2]?.toLowerCase() === "desc" }] };
}

export function formatOrderBy(sorting: SortingState | undefined): string {
  const active = sorting?.[0];
  return active?.id ? `${filterIdentifier(active.id)} ${active.desc ? "DESC" : "ASC"}` : "";
}
