import {
  BinaryIcon,
  BracesIcon,
  CalendarIcon,
  CheckIcon,
  HashIcon,
  KeyRoundIcon,
  TypeIcon,
} from "lucide-react";
import { unwrapDataType } from "@/features/table/data-table/column-type-info";
import type { DetailedColumnInfo } from "@/lib/db";

const COMPOSITE = /^(?:array|map|tuple|nested|variant|dynamic|json)\(/;

function isJsonLike(lower: string): boolean {
  return lower.includes("json") || lower === "object" || lower === "array" || COMPOSITE.test(lower);
}

export function getTypeConfig(dataType: string, isPrimaryKey: boolean) {
  const lower = unwrapDataType(dataType);
  if (isJsonLike(lower)) {
    return {
      icon: BracesIcon,
      color: "text-pink-500 bg-rose-500/10 border-rose-500/20",
      label: "JSON",
      badgeColor: "bg-rose-500/10 text-rose-500 border-rose-500/20",
    };
  }
  if (isPrimaryKey) {
    return {
      icon: KeyRoundIcon,
      color: "text-amber-500 bg-amber-500/10 border-amber-500/20",
      label: "Primärschlüssel",
      badgeColor: "bg-amber-500/10 text-amber-500 border-amber-500/20",
    };
  }
  if (
    lower === "long" ||
    lower.includes("int") ||
    lower.includes("numeric") ||
    lower.includes("double") ||
    lower.includes("real") ||
    lower.includes("decimal") ||
    lower.includes("serial") ||
    lower.includes("float")
  ) {
    return {
      icon: HashIcon,
      color: "text-blue-500 bg-blue-500/10 border-blue-500/20",
      label: "Numerisch",
      badgeColor: "bg-blue-500/10 text-blue-500 border-blue-500/20",
    };
  }
  if (
    lower === "string" ||
    lower.includes("char") ||
    lower.includes("text") ||
    lower.includes("varchar") ||
    lower.includes("uuid") ||
    lower.includes("xml") ||
    /^(?:enum(?:8|16)?\(|ipv[46]|fixedstring)/.test(lower)
  ) {
    return {
      icon: TypeIcon,
      color: "text-emerald-500 bg-emerald-500/10 border-emerald-500/20",
      label: "Text",
      badgeColor: "bg-emerald-500/10 text-emerald-500 border-emerald-500/20",
    };
  }
  if (lower.includes("time") || lower.includes("date") || lower.includes("interval")) {
    return {
      icon: CalendarIcon,
      color: "text-purple-500 bg-purple-500/10 border-purple-500/20",
      label: "Datum/Zeit",
      badgeColor: "bg-purple-500/10 text-purple-500 border-purple-500/20",
    };
  }
  if (lower.includes("bool")) {
    return {
      icon: CheckIcon,
      color: "text-teal-500 bg-teal-500/10 border-teal-500/20",
      label: "Boolean",
      badgeColor: "bg-teal-500/10 text-teal-500 border-teal-500/20",
    };
  }
  if (isJsonLike(lower)) {
    return {
      icon: BracesIcon,
      color: "text-pink-500 bg-rose-500/10 border-rose-500/20",
      label: "JSON",
      badgeColor: "bg-rose-500/10 text-rose-500 border-rose-500/20",
    };
  }
  return {
    icon: BinaryIcon,
    color: "text-slate-500 bg-slate-500/10 border-slate-500/20",
    label: "Andere",
    badgeColor: "bg-slate-500/10 text-slate-500 border-slate-500/20",
  };
}

const FILTER_NUMERIC = 1;
const FILTER_TEXT = 2;
const FILTER_DATE = 4;
const FILTER_BOOLEAN = 8;
const FILTER_JSON = 16;

function classifyColumnTypeFlags(dataType: string): number {
  const lower = unwrapDataType(dataType);
  if (isJsonLike(lower)) return FILTER_JSON;
  if (COMPOSITE.test(lower)) return 0;
  let flags = 0;
  if (
    lower === "long" ||
    lower.includes("int") ||
    lower.includes("numeric") ||
    lower.includes("double") ||
    lower.includes("real") ||
    lower.includes("decimal") ||
    lower.includes("serial") ||
    lower.includes("float")
  )
    flags |= FILTER_NUMERIC;
  if (
    lower === "string" ||
    lower.includes("char") ||
    lower.includes("text") ||
    lower.includes("varchar") ||
    lower.includes("uuid") ||
    lower.includes("xml")
  )
    flags |= FILTER_TEXT;
  if (
    !lower.startsWith("enum") &&
    (lower.includes("time") || lower.includes("date") || lower.includes("interval"))
  )
    flags |= FILTER_DATE;
  if (lower.includes("bool")) flags |= FILTER_BOOLEAN;
  return flags;
}

export function matchesColumnFilter(
  column: DetailedColumnInfo,
  search: string,
  selectedFilter: string,
): boolean {
  if (search.length > 0) {
    const needle = search.toLowerCase();
    const matchesSearch =
      column.name.toLowerCase().includes(needle) ||
      column.data_type.toLowerCase().includes(needle) ||
      Boolean(column.comment?.toLowerCase().includes(needle));
    if (!matchesSearch) return false;
  }

  if (selectedFilter === "all") return true;
  if (selectedFilter === "pk") return column.is_primary_key;
  if (selectedFilter === "not-null") return !column.is_nullable;
  if (selectedFilter === "has-default") return column.column_default !== null;

  const flags = classifyColumnTypeFlags(column.data_type);
  if (selectedFilter === "json") return (flags & FILTER_JSON) !== 0;
  if (selectedFilter === "numeric") return (flags & FILTER_NUMERIC) !== 0;
  if (selectedFilter === "text") return (flags & FILTER_TEXT) !== 0;
  if (selectedFilter === "date") return (flags & FILTER_DATE) !== 0;
  if (selectedFilter === "boolean") return (flags & FILTER_BOOLEAN) !== 0;

  return true;
}

export function columnFilterCounts(
  columns: DetailedColumnInfo[],
  constraints = true,
  primaryKey = "Primärschlüssel",
) {
  let pk = 0;
  let notNull = 0;
  let hasDefault = 0;
  let numeric = 0;
  let text = 0;
  let date = 0;
  let boolean = 0;
  let json = 0;
  const flagCache = new Map<string, number>();
  const len = columns.length;
  for (let i = 0; i < len; i++) {
    const column = columns[i];
    if (constraints) {
      if (column.is_primary_key) pk++;
      if (!column.is_nullable) notNull++;
      if (column.column_default !== null) hasDefault++;
    }
    const dt = column.data_type;
    let flags = flagCache.get(dt);
    if (flags === undefined) {
      flags = classifyColumnTypeFlags(dt);
      flagCache.set(dt, flags);
    }
    if ((flags & FILTER_JSON) !== 0) {
      json++;
    } else {
      if ((flags & FILTER_NUMERIC) !== 0) numeric++;
      if ((flags & FILTER_TEXT) !== 0) text++;
      if ((flags & FILTER_DATE) !== 0) date++;
      if ((flags & FILTER_BOOLEAN) !== 0) boolean++;
    }
  }
  const out: { id: string; label: string; always: boolean; count: number }[] = [
    { id: "all", label: "Alle", always: true, count: len },
  ];
  if (constraints) {
    out.push(
      { id: "pk", label: primaryKey, always: true, count: pk },
      { id: "not-null", label: "Nicht null", always: true, count: notNull },
      { id: "has-default", label: "Standardwert", always: true, count: hasDefault },
    );
  }
  if (numeric > 0) out.push({ id: "numeric", label: "Numerisch", always: false, count: numeric });
  if (text > 0) out.push({ id: "text", label: "Text", always: false, count: text });
  if (date > 0) out.push({ id: "date", label: "Datum/Zeit", always: false, count: date });
  if (boolean > 0) out.push({ id: "boolean", label: "Boolean", always: false, count: boolean });
  if (json > 0) out.push({ id: "json", label: "JSON", always: false, count: json });
  return out;
}
