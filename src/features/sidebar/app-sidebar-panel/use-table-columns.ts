import { useMemo } from "react";
import { useDetailedColumnsQuery, useForeignKeysQuery } from "@/lib/queries/table-meta-queries";

export interface SidebarColumn {
  name: string;
  type: string;
  required: boolean;
  primary: boolean;
  target: string | null;
}

export function useTableColumns(schema: string, table: string) {
  const { data, isLoading, isError, error } = useDetailedColumnsQuery(schema, table);
  const { data: foreignKeys } = useForeignKeysQuery(schema, table);
  const columns = useMemo<SidebarColumn[]>(() => {
    const targets = new Map(
      (foreignKeys ?? []).map((key) => [
        key.from_column,
        `${key.to_schema}.${key.to_table}.${key.to_column}`,
      ]),
    );
    return (data ?? []).map((column) => ({
      name: column.name,
      type: column.data_type,
      required: !column.is_nullable,
      primary: column.is_primary_key,
      target: targets.get(column.name) ?? null,
    }));
  }, [data, foreignKeys]);
  return { columns, isLoading, isError, error };
}
