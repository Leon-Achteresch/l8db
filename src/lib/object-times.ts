import type { ObjectTimes } from "@/lib/db";

export interface ObjectTimesRow {
  label: string | null;
  created: string;
  lastDdl: string;
  invalid: boolean;
}

const PART_LABELS: Record<string, string> = {
  PACKAGE: "Spec",
  "PACKAGE BODY": "Body",
  TYPE: "Spec",
  "TYPE BODY": "Body",
};

export function formatOracleTimestamp(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  return match ? `${match[3]}.${match[2]}.${match[1]} ${match[4]}:${match[5]}` : value;
}

export function objectTimesRows(times: ObjectTimes[], types: readonly string[]): ObjectTimesRow[] {
  const picked = types
    .map((type) => times.find((t) => t.object_type === type))
    .filter((t): t is ObjectTimes => Boolean(t));
  return picked.map((t) => ({
    label: picked.length > 1 ? (PART_LABELS[t.object_type] ?? t.object_type) : null,
    created: formatOracleTimestamp(t.created),
    lastDdl: formatOracleTimestamp(t.last_ddl),
    invalid: t.status === "INVALID",
  }));
}

export const PACKAGE_TYPES = ["PACKAGE", "PACKAGE BODY"] as const;
export const PROCEDURE_TYPES = ["PROCEDURE"] as const;
export const FUNCTION_TYPES = ["FUNCTION"] as const;
export const SEQUENCE_TYPES = ["SEQUENCE"] as const;
export const MATVIEW_TYPES = ["MATERIALIZED VIEW"] as const;
export const TABLE_TYPES = ["TABLE"] as const;
export const VIEW_TYPES = ["VIEW"] as const;
