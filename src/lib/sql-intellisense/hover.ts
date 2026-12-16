import type { DatabaseKind, FunctionInfo } from "@/lib/db";
import type { PlsqlMember } from "@/lib/plsql";
import { quoteIdent as quoteFor } from "@/lib/sql-filter/quote";
import { columnsByTable } from "./catalog";
import { isReserved, isReservedUpper } from "./reserved";
import { eq } from "./resolve";
import type { SqlObjectRegistry, SymbolTarget } from "./types";

function truncate(value: unknown, max = 40): string {
  const text = String(value ?? "NULL")
    .replace(/\s+/g, " ")
    .replace(/\|/g, "\\|");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function rowsMarkdownTable(columns: string[], rows: Record<string, unknown>[]): string {
  if (columns.length === 0 || rows.length === 0) return "";
  const header = `| ${columns.map((c) => truncate(c)).join(" | ")} |`;
  const divider = `| ${columns.map(() => "---").join(" | ")} |`;
  const body = rows.map((row) => `| ${columns.map((c) => truncate(row[c])).join(" | ")} |`);
  return [header, divider, ...body].join("\n");
}

export interface HoverExtras {
  members?: PlsqlMember[];
  rows?: { columns: string[]; rows: Record<string, unknown>[] };
  routine?: FunctionInfo;
}

export function hoverMarkdown(
  registry: SqlObjectRegistry,
  target: SymbolTarget,
  extras: HoverExtras = {},
): string {
  if (target.kind === "local") {
    return `**${target.memberKind} ${target.name}** · Zeile ${target.line}`;
  }
  if (target.kind === "package") {
    if (target.member) {
      const member = extras.members?.find((m) => m.name === target.member);
      return member
        ? `**${member.kind} ${target.schema}.${target.name}.${member.name}**`
        : `**${target.schema}.${target.name}.${target.member}** · Package-Member`;
    }
    const members = (extras.members ?? []).map((m) => `- ${m.kind} \`${m.name}\``);
    return [`**PACKAGE ${target.schema}.${target.name}**`, ...members].join("\n");
  }
  if (target.kind !== "table") {
    const info = extras.routine;
    const name = `${quoteIdent(target.schema, registry.dialect)}.${quoteIdent(target.name, registry.dialect)}`;
    const signature = `${name}(${info?.identity_args ?? ""})`;
    const returns =
      target.kind === "function" && info?.return_type ? ` RETURNS ${info.return_type}` : "";
    const head = `\`\`\`sql\n${target.kind.toUpperCase()} ${signature}${returns}\n\`\`\``;
    return info?.language ? `${head}\n${info.language}` : head;
  }
  const candidates = columnsByTable(registry.columns).get(target.name.toLowerCase()) ?? [];
  const columns = candidates.filter((c) => eq(c.schema, target.schema));
  if (target.column) {
    const column = columns.find((c) => eq(c.name, target.column ?? ""));
    return `**${target.schema}.${target.name}.${target.column}** · ${column?.data_type ?? "Spalte"}`;
  }
  const lines = [`**${target.schema}.${target.name}** · ${target.entityType}`];
  for (const column of columns.slice(0, 40)) lines.push(`- \`${column.name}\` ${column.data_type}`);
  if (columns.length > 40) lines.push(`- … ${columns.length - 40} weitere`);
  if (extras.rows) {
    const table = rowsMarkdownTable(extras.rows.columns, extras.rows.rows);
    if (table) lines.push("", table);
  }
  return lines.join("\n");
}

const FOLD_LOWER = /^[a-z_][a-z0-9_$]*$/;
const PRESERVE_CASE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const UNQUOTED: Partial<Record<DatabaseKind, RegExp>> = {
  postgres: FOLD_LOWER,
  cassandra: FOLD_LOWER,
  athena: FOLD_LOWER,
  oracle: /^[A-Z][A-Z0-9_$#]*$/,
  snowflake: /^[A-Z_][A-Z0-9_$]*$/,
  mysql: PRESERVE_CASE,
  mssql: PRESERVE_CASE,
  sqlite: PRESERVE_CASE,
  sqlite_http: PRESERVE_CASE,
  duckdb: PRESERVE_CASE,
  clickhouse: PRESERVE_CASE,
  bigquery: PRESERVE_CASE,
};
const UNQUOTED_DEFAULT = /^(?:[a-z_][a-z0-9_$#]*|[A-Z_][A-Z0-9_$#]*)$/;

function isAsciiLowerIdent(name: string): boolean {
  const len = name.length;
  if (len === 0) return false;
  const c0 = name.charCodeAt(0);
  if (!((c0 >= 97 && c0 <= 122) || c0 === 95)) return false;
  for (let i = 1; i < len; i++) {
    const c = name.charCodeAt(i);
    if (!((c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95 || c === 36)) return false;
  }
  return true;
}

function isOracleUpperIdent(name: string): boolean {
  const len = name.length;
  if (len === 0) return false;
  const c0 = name.charCodeAt(0);
  if (c0 < 65 || c0 > 90) return false;
  for (let i = 1; i < len; i++) {
    const c = name.charCodeAt(i);
    if (!((c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95 || c === 36 || c === 35))
      return false;
  }
  return true;
}

export function quoteIdent(name: string, dialect?: DatabaseKind): string {
  if (dialect === "postgres" || dialect === "cassandra" || dialect === "athena") {
    return isAsciiLowerIdent(name) && !isReserved(name, dialect) ? name : quoteFor(name, dialect);
  }
  if (dialect === "oracle") {
    return isOracleUpperIdent(name) && !isReservedUpper(name, dialect)
      ? name
      : quoteFor(name, dialect);
  }
  const pattern = (dialect && UNQUOTED[dialect]) || UNQUOTED_DEFAULT;
  return pattern.test(name) && !isReserved(name, dialect) ? name : quoteFor(name, dialect);
}
