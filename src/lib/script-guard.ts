import { writesData } from "@/lib/sql-safety";
import { splitSqlStatements } from "@/lib/sql-statements";
import { parseSqlPlusCommand, type SqlPlusCommand } from "@/lib/sql-statements/sqlplus";

const HARMLESS_COMMANDS = new Set<SqlPlusCommand["type"]>([
  "define",
  "define-show",
  "undefine",
  "set-define",
  "set-escape",
  "set-concat",
  "set-verify",
  "set-autoprint",
  "set-display",
  "serveroutput",
  "prompt",
  "describe",
  "remark",
  "show",
  "variable",
  "print",
  "accept",
  "pause",
  "column",
  "timing",
  "display",
  "run",
]);

function harmless(command: SqlPlusCommand): boolean {
  if (command.type === "set-many") return command.commands.every(harmless);
  return HARMLESS_COMMANDS.has(command.type);
}

export interface ScriptReview {
  writes: number;
  needsConfirmation: boolean;
}

export function reviewScript(sql: string, kind?: string): ScriptReview {
  const split = splitSqlStatements(sql, kind, { slashRuns: kind === "oracle" });
  const writes = split.statements.filter((statement) => writesData(statement.text, kind)).length;
  return {
    writes,
    needsConfirmation:
      writes > 0 ||
      split.unterminated ||
      split.commands.some((command) => !harmless(parseSqlPlusCommand(command.text))),
  };
}
