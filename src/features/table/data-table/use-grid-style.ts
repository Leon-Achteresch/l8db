import { useMemo } from "react";
import { columnProfile } from "@/lib/column-profile";
import type { DatabaseKind, DetailedColumnInfo } from "@/lib/db";
import {
  categoryColorMap,
  extractCategoriesFromRows,
  isEnumDataType,
} from "@/lib/grid-cell-format";
import { useQueryQolSettings } from "@/lib/query-qol-settings";
import { useSettingsStore } from "@/lib/settings";
import type { TableRow } from "../data-table-types";
import type { getColumnTypeInfo } from "./column-type-info";
import type { GridColumnStyle, GridStyle } from "./grid-style-context";

const NUMERIC_TEXT_RE = /^-?\d+(\.\d+)?$/;

function isNumericValue(value: unknown): boolean {
  if (typeof value === "number" || typeof value === "bigint") return true;
  return typeof value === "string" && NUMERIC_TEXT_RE.test(value);
}

function isNumericKeyColumn(data: readonly TableRow[], name: string): boolean {
  let hasPresent = false;
  for (let i = 0; i < data.length; i++) {
    const value = data[i][name];
    if (value === null || value === undefined) continue;
    hasPresent = true;
    if (!isNumericValue(value)) return false;
  }
  return hasPresent;
}

export function useGridStyle(
  columnNames: string[],
  data: TableRow[],
  columnDetails: DetailedColumnInfo[] | undefined,
  typeInfoByColumn: Map<string, ReturnType<typeof getColumnTypeInfo>>,
  databaseKind?: DatabaseKind,
): GridStyle {
  const style = useSettingsStore((state) => state.tableStyle);
  const timestamps = useQueryQolSettings((state) => state.timestamps);
  const numbers = useQueryQolSettings((state) => state.numbers);
  const base = useMemo(() => {
    const columns = new Map<string, GridColumnStyle>();
    const now = new Date();
    if (style === "classic") return { style, columns, now, databaseKind };
    const primaryKeys = new Set(
      (columnDetails ?? []).filter((column) => column.is_primary_key).map((column) => column.name),
    );
    const dataTypes = new Map(
      (columnDetails ?? []).map((column) => [column.name, column.data_type]),
    );
    const needProfile = style === "profile";
    for (const name of columnNames) {
      const kind = typeInfoByColumn.get(name)?.kind ?? "text";
      const dataType = dataTypes.get(name);
      const categories =
        kind === "text" ? extractCategoriesFromRows(data, name, isEnumDataType(dataType)) : null;
      const categorical = categories !== null;
      const numeric = kind === "number" || (kind === "key" && isNumericKeyColumn(data, name));
      const values = needProfile ? data.map((row) => row[name]) : null;
      columns.set(name, {
        dataType,
        kind,
        numeric,
        primaryKey: primaryKeys.has(name),
        categorical,
        categoryColors: categories ? categoryColorMap(categories) : null,
        profile: values ? columnProfile(values, kind, categorical) : null,
      });
    }
    return { style, columns, now, databaseKind };
  }, [style, columnNames, data, columnDetails, typeInfoByColumn, databaseKind]);
  return useMemo(() => ({ ...base, timestamps, numbers }), [base, timestamps, numbers]);
}
