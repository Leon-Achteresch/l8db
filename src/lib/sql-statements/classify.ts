import { sqlPreviewLine } from "../sql-preview-line";
import { splitSqlStatements } from "./split";

export interface StatementSummary {
  kind: string;
  preview: string;
}

const LEAD_WORD = /[A-Za-z]+/y;

function leadIndex(text: string): number {
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === "(" || char.trim() === "") {
      index += 1;
      continue;
    }
    const close = text.startsWith("--", index) ? "\n" : text.startsWith("/*", index) ? "*/" : null;
    if (!close) return index;
    const end = text.indexOf(close, index + 2);
    if (end < 0) return index;
    index = end + close.length;
  }
  return index;
}

function leadWord(text: string): string | null {
  LEAD_WORD.lastIndex = leadIndex(text);
  return LEAD_WORD.exec(text)?.[0] ?? null;
}

export function summarizeStatement(text: string): StatementSummary {
  const trimmed = text.trim();
  const kind = leadWord(trimmed)?.toUpperCase() ?? "SQL";
  const preview = sqlPreviewLine(trimmed, 80) || "Leeres Statement";
  return { kind, preview };
}

const DML_PATTERN = /^(INSERT|UPDATE|DELETE|MERGE|CALL|EXEC|EXECUTE)\b/i;

const PLSQL_BLOCK_PATTERN = /^(BEGIN|DECLARE)\b/i;

const OUTPUT_ONLY_BLOCK_PATTERN =
  /^BEGIN\s+(?:(?:DBMS_OUTPUT\s*\.\s*[A-Z_]+\s*(?:\((?:[^'()]|'[^']*')*\))?|NULL)\s*;\s*)+END\s*;?\s*\/?$/i;

const DDL_PATTERN = /^(CREATE|ALTER|DROP|TRUNCATE|GRANT|REVOKE)\b/i;

const CREATE_VIEW_PATTERN = /^CREATE(\s+OR\s+REPLACE)?(\s+(TEMP|TEMPORARY|RECURSIVE))*\s+VIEW\b/i;

const IMPLICIT_DDL_COMMIT = new Set(["oracle", "mysql", "clickhouse", "cassandra"]);

export function isTransactionalStatement(sql: string, kind?: string): boolean {
  return someStatement(sql, kind, (text) => isTransactionalUnit(text, kind));
}

export function opensManagedTransaction(sql: string, kind?: string): boolean {
  return someStatement(sql, kind, (text) => changesData(text, kind));
}

function someStatement(sql: string, kind: string | undefined, test: (text: string) => boolean) {
  const { statements } = splitSqlStatements(sql, kind);
  if (statements.length > 1) return statements.some((statement) => test(leadText(statement.text)));
  return test(leadText(sql));
}

function leadText(sql: string): string {
  const trimmed = sql.trim();
  return leadWord(trimmed) === null ? trimmed : trimmed.slice(leadIndex(trimmed));
}

function changesData(text: string, kind?: string): boolean {
  return (
    DML_PATTERN.test(text) ||
    (kind === "oracle" && PLSQL_BLOCK_PATTERN.test(text) && !OUTPUT_ONLY_BLOCK_PATTERN.test(text))
  );
}

function isTransactionalUnit(text: string, kind?: string): boolean {
  if (changesData(text, kind)) return true;
  if (!DDL_PATTERN.test(text)) return false;
  return !CREATE_VIEW_PATTERN.test(text) && !IMPLICIT_DDL_COMMIT.has(kind ?? "");
}

const CREATE_OBJECT_PATTERN =
  /^CREATE(?:\s+OR\s+REPLACE)?(?:\s+(?:EDITIONABLE|NONEDITIONABLE|FORCE|NO\s+FORCE|PUBLIC|GLOBAL|PRIVATE))*\s+(PACKAGE\s+BODY|TYPE\s+BODY|MATERIALIZED\s+VIEW|PACKAGE|VIEW|FUNCTION|PROCEDURE|TRIGGER|TYPE|SYNONYM)\s+((?:"[^"]+"|[A-Za-z0-9_$#]+)(?:\.(?:"[^"]+"|[A-Za-z0-9_$#]+))*)/i;

export function createObjectMessage(sql: string): string | null {
  const match = CREATE_OBJECT_PATTERN.exec(leadText(sql));
  if (!match) return null;
  return `${match[1].toUpperCase().replace(/\s+/g, " ")} ${match[2]} erstellt`;
}
