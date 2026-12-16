import type { DatabaseKind } from "@/lib/db/providers";

export type SqlIdentifierStyle = "double" | "backtick" | "bracket";

export function identifierStyleForKind(kind: DatabaseKind | null | undefined): SqlIdentifierStyle {
  if (kind === "mysql" || kind === "bigquery") return "backtick";
  if (kind === "mssql") return "bracket";
  return "double";
}

const BACKTICK_RE = /`/g;
const BRACKET_RE = /\]/g;
const DOUBLE_QUOTE_RE = /"/g;
const BACKSLASH_RE = /\\/g;
const SINGLE_QUOTE_RE = /'/g;

export function quoteIdentifier(name: string, style: SqlIdentifierStyle): string {
  if (style === "backtick") {
    return name.indexOf("`") >= 0 ? `\`${name.replace(BACKTICK_RE, "``")}\`` : `\`${name}\``;
  }
  if (style === "bracket") {
    return name.indexOf("]") >= 0 ? `[${name.replace(BRACKET_RE, "]]")}]` : `[${name}]`;
  }
  return name.indexOf('"') >= 0 ? `"${name.replace(DOUBLE_QUOTE_RE, '""')}"` : `"${name}"`;
}

const MYSQL_BACKSLASH = "LEFT('\\\\\\\\', 1)";

export function quoteSqlString(text: string, kind?: DatabaseKind | null): string {
  if (kind === "mysql" && text.includes("\\")) {
    return `CONCAT(${text
      .split("\\")
      .map((part) => quoteSqlString(part, kind))
      .join(`, ${MYSQL_BACKSLASH}, `)})`;
  }
  if (kind === "bigquery") {
    return `'${text
      .replace(BACKSLASH_RE, "\\\\")
      .replace(SINGLE_QUOTE_RE, "\\'")
      .replaceAll("\n", "\\n")
      .replaceAll("\r", "\\r")}'`;
  }
  const escaped =
    (kind === "clickhouse" || kind === "snowflake") && text.indexOf("\\") >= 0
      ? text.replace(BACKSLASH_RE, "\\\\")
      : text;
  const quoted = escaped.indexOf("'") >= 0 ? escaped.replace(SINGLE_QUOTE_RE, "''") : escaped;
  return `${kind === "mssql" ? "N" : ""}'${quoted}'`;
}
