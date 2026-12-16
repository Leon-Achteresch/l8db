import { writesData } from "@/lib/sql-safety";

export { HTTP_METHODS, SECRET_KEY_PATTERN } from "./rpc-constants";

export function isWriteQuery(sql: string, kind?: string): boolean {
  const cleaned = sql
    .replace(/--[^\n]*(\n|$)/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .trimStart();
  if (/;[\s\S]*\S/.test(cleaned) || writesData(sql, kind)) return true;
  const first = cleaned.match(/^\(?\s*([a-zA-Z]+)/)?.[1].toUpperCase() ?? "";
  return !["SELECT", "WITH", "EXPLAIN", "SHOW", "DESCRIBE", "DESC", "VALUES", "TABLE"].includes(
    first,
  );
}
