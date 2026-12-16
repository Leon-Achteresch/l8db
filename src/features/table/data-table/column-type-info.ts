import type { DetailedColumnInfo } from "@/lib/db";
import type { GridColumnKind } from "@/lib/grid-cell-format";
import type { TableRow } from "../data-table-types";

export type ColumnTypeKind = GridColumnKind;

const UNWRAP_RE = /^(?:nullable|lowcardinality)\((.*)\)$/;
const COMPOSITE_TYPE_RE = /^(?:array|map|tuple|nested|variant|dynamic|json)\(/;
const SPECIAL_TEXT_RE = /^(?:enum(?:8|16)?\(|ipv[46]|fixedstring)/;
const NUMBER_TYPE_RE = /^(number|numeric|dec|float|double|real|serial|money|binary_)|int/;
const TEXT_TYPE_RE = /char|text|clob|string/;
const TIME_START_RE = /^time\b/;
const UUID_VALUE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const unwrapCache = new Map<string, string>();
const kindCache = new Map<string, ColumnTypeKind | null>();
const temporalCache = new Map<string, string>();

export function unwrapDataType(dataType: string): string {
  const cached = unwrapCache.get(dataType);
  if (cached !== undefined) return cached;
  let lower = dataType.toLowerCase().trim();
  for (;;) {
    const inner = UNWRAP_RE.exec(lower);
    if (!inner) break;
    lower = inner[1];
  }
  if (unwrapCache.size >= 256) unwrapCache.clear();
  unwrapCache.set(dataType, lower);
  return lower;
}

const LONG_TYPE_NAMES: [RegExp, string][] = [
  [/^timestamp with time zone$/, "timestamptz"],
  [/^timestamp without time zone$/, "timestamp"],
  [/^time with time zone$/, "timetz"],
  [/^time without time zone$/, "time"],
  [/^character varying$/, "varchar"],
  [/^character$/, "char"],
];

export function compactTypeName(dataType: string | undefined): string | null {
  if (!dataType) return null;
  let name = unwrapDataType(dataType)
    .replace(/\s*\([^()]*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  for (const [pattern, short] of LONG_TYPE_NAMES) name = name.replace(pattern, short);
  return name && name.length <= 16 ? name : null;
}

function kindFromDataType(dataType: string): ColumnTypeKind | null {
  const cached = kindCache.get(dataType);
  if (cached !== undefined) return cached;
  const lower = unwrapDataType(dataType);
  let kind: ColumnTypeKind | null = null;
  if (COMPOSITE_TYPE_RE.test(lower)) kind = "json";
  else if (SPECIAL_TEXT_RE.test(lower) || lower === "rowversion") kind = "text";
  else if (lower.includes("bool")) kind = "boolean";
  else if (lower.includes("uuid") || lower === "uniqueidentifier") kind = "uuid";
  else if (lower.includes("json") || lower === "object" || lower === "array") kind = "json";
  else if (lower.includes("time") || lower.includes("date") || lower.includes("interval"))
    kind = "date";
  else if (NUMBER_TYPE_RE.test(lower)) kind = "number";
  else if (TEXT_TYPE_RE.test(lower)) kind = "text";
  if (kindCache.size >= 256) kindCache.clear();
  kindCache.set(dataType, kind);
  return kind;
}

function temporalLabel(dataType: string | undefined): string {
  if (!dataType) return "date";
  const cached = temporalCache.get(dataType);
  if (cached !== undefined) return cached;
  const lower = unwrapDataType(dataType);
  const label =
    lower.includes("timestamp") || lower.includes("datetime")
      ? "timestamp"
      : lower.includes("interval")
        ? "interval"
        : TIME_START_RE.test(lower)
          ? "time"
          : "date";
  if (temporalCache.size >= 256) temporalCache.clear();
  temporalCache.set(dataType, label);
  return label;
}

const KEY_INFO = {
  kind: "key" as const,
  label: "id",
  align: "text-left" as const,
  iconName: "Key",
};
const UUID_INFO = {
  kind: "uuid" as const,
  label: "uuid",
  align: "text-left" as const,
  iconName: "Fingerprint",
};
const NUMBER_INFO = {
  kind: "number" as const,
  label: "num",
  align: "text-left" as const,
  iconName: "Hash",
};
const BOOLEAN_INFO = {
  kind: "boolean" as const,
  label: "bool",
  align: "text-left" as const,
  iconName: "Binary",
};
const JSON_INFO = {
  kind: "json" as const,
  label: "json",
  align: "text-left" as const,
  iconName: "Braces",
};
const TEXT_INFO = {
  kind: "text" as const,
  label: "text",
  align: "text-left" as const,
  iconName: "Type",
};
const DATE_INFOS: Record<
  string,
  { kind: "date"; label: string; align: "text-left"; iconName: string }
> = {
  date: { kind: "date", label: "date", align: "text-left", iconName: "Calendar" },
  timestamp: { kind: "date", label: "timestamp", align: "text-left", iconName: "Calendar" },
  interval: { kind: "date", label: "interval", align: "text-left", iconName: "Calendar" },
  time: { kind: "date", label: "time", align: "text-left", iconName: "Calendar" },
};

export function getColumnTypeInfo(col: string, rows: TableRow[], detail?: DetailedColumnInfo) {
  let type: ColumnTypeKind = "text";
  const known = detail ? kindFromDataType(detail.data_type) : null;

  if (detail?.is_primary_key && known !== "date" && known !== "json" && known !== "boolean") {
    type = "key";
  } else if (known) {
    type = known;
  } else {
    let first: unknown;
    for (let i = 0; i < rows.length; i++) {
      const value = rows[i][col];
      if (value !== null && value !== undefined) {
        first = value;
        break;
      }
    }
    const colLower = col.toLowerCase();
    if (colLower === "id" || colLower === "uuid") {
      type = colLower === "id" ? "key" : "uuid";
    } else if (first === undefined) {
      type = colLower.endsWith("id") ? "key" : "text";
    } else if (typeof first === "boolean") {
      type = "boolean";
    } else if (typeof first === "number") {
      type = "number";
    } else if (typeof first === "object") {
      type = "json";
    } else if (typeof first === "string") {
      if (UUID_VALUE_RE.test(first)) {
        type = "uuid";
      } else if (
        (first.includes("-") || first.includes("T") || first.includes(":")) &&
        !Number.isNaN(Date.parse(first))
      ) {
        type = "date";
      } else if (colLower.endsWith("id")) {
        type = "key";
      }
    }
  }

  switch (type) {
    case "key":
      return KEY_INFO;
    case "uuid":
      return UUID_INFO;
    case "number":
      return NUMBER_INFO;
    case "boolean":
      return BOOLEAN_INFO;
    case "date":
      return DATE_INFOS[temporalLabel(detail?.data_type)] ?? DATE_INFOS.date;
    case "json":
      return JSON_INFO;
    case "text":
      return TEXT_INFO;
  }
}
