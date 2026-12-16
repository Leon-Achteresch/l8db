import {
  type SqlSplitOptions,
  splitSqlStatements,
  sqlToRun,
  statementAtOffsetDetailed,
} from "@/lib/sql-statements";

export type QueryRunTarget = "selection-or-all" | "selection-or-statement" | "all";

export interface QueryRunTargetOptions extends SqlSplitOptions {
  sqlOnly?: boolean;
}

export function resolveQueryRunTarget(
  sql: string,
  selection: string,
  offset: number,
  target: QueryRunTarget,
  dialect?: string,
  options: QueryRunTargetOptions = {},
): string {
  if (target === "selection-or-statement" && !selection.trim()) {
    const match = statementAtOffsetDetailed(sql, offset, dialect, options);
    if (!match) return "";
    if (options.sqlOnly && dialect === "oracle" && match.isCommand) return "";
    return match.statement.text;
  }
  const text = target === "all" ? sql : sqlToRun(sql, selection);
  if (!options.sqlOnly || dialect !== "oracle") return text;
  const split = splitSqlStatements(text, dialect, options);
  return split.statements.length === 0 && split.commands.length > 0 ? "" : text;
}
