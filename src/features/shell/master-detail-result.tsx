import { useQueryClient } from "@tanstack/react-query";
import type { SortingState } from "@tanstack/react-table";
import { RefreshCwIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/features/table/data-table";
import { useActiveConnection } from "@/lib/connections";
import type { TableData } from "@/lib/db/types";
import { useActiveDatabase } from "@/lib/db-selection";
import { useMasterDetailQuery } from "@/lib/hooks/use-master-detail-query";
import { stagesTableChanges } from "@/lib/managed-transactions";
import { useActiveMasks } from "@/lib/masking-display";
import { useDeleteRowMutation, useDetailedColumnsQuery, useUpdateRowMutation } from "@/lib/queries";
import { applyResultView } from "@/lib/result-grid";
import {
  collectsTableChanges,
  overlayStagedRows,
  stageDelete,
  stagedTableKey,
  stageUpdate,
  useStagedEdits,
} from "@/lib/staged-edits";

export function MasterDetailResult({
  source,
  sql,
  column,
  preview = false,
}: {
  source: string;
  sql: string;
  column?: string;
  preview?: boolean;
}) {
  const { query, queryKey, selection, supported, waiting, error, table } = useMasterDetailQuery(
    source,
    sql,
    column,
    !preview,
  );
  const queryClient = useQueryClient();
  const connection = useActiveConnection();
  const database = useActiveDatabase();
  const staged = () =>
    Boolean(
      connection &&
        table &&
        stagesTableChanges(connection, database ?? null, table.schema, table.table),
    );
  const target =
    connection && table
      ? {
          connectionId: connection.id,
          database: database ?? null,
          schema: table.schema,
          table: table.table,
        }
      : null;
  const stagedKey = target ? stagedTableKey(target) : null;
  const stagedEntry = useStagedEdits((state) => (stagedKey ? state.tables[stagedKey] : undefined));
  const collecting = () =>
    Boolean(
      connection &&
        table &&
        collectsTableChanges(connection, database ?? null, table.schema, table.table),
    );
  const { active: masks } = useActiveMasks(query.data?.columns ?? []);
  const editable = table && masks.length === 0;
  const updateRow = useUpdateRowMutation(table?.schema ?? "", table?.table ?? "");
  const deleteRow = useDeleteRowMutation(table?.schema ?? "", table?.table ?? "");
  const { data: columnDetails } = useDetailedColumnsQuery(table?.schema ?? "", table?.table ?? "");
  const [sorting, setSorting] = useState<SortingState>([]);
  const columns = query.data?.columns ?? [];
  const loadedRows = query.data?.rows ?? [];
  const rows = useMemo(
    () => overlayStagedRows(loadedRows, stagedEntry, false),
    [loadedRows, stagedEntry],
  );
  const sortedRows = useMemo(
    () =>
      applyResultView(
        rows,
        columns,
        sorting.map((sort) => ({ column: sort.id, direction: sort.desc ? "desc" : "asc" })),
        {},
      ),
    [rows, columns, sorting],
  );
  const patchRows = (change: (rows: TableData["rows"]) => TableData["rows"]) =>
    queryClient.setQueriesData<TableData>({ queryKey }, (old) =>
      old ? { ...old, rows: change(old.rows) } : old,
    );
  const saveRow = async (
    ctid: string,
    updates: Record<string, string | null>,
    oldValues: Record<string, unknown>,
  ) => {
    if (target && collecting()) {
      stageUpdate(target, ctid, updates, oldValues);
      return "collected" as const;
    }
    const pending = staged();
    const { newCtid } = await updateRow.mutateAsync({ ctid, updates, oldValues });
    patchRows((rows) =>
      rows.map((row) => (row.__ctid__ === ctid ? { ...row, ...updates, __ctid__: newCtid } : row)),
    );
    return pending ? ("staged" as const) : undefined;
  };
  const removeRow = async (ctid: string, oldValues: Record<string, unknown>) => {
    try {
      if (target && collecting()) {
        stageDelete(target, ctid, oldValues);
        return;
      }
      const pending = staged();
      await deleteRow.mutateAsync({ ctid, oldValues });
      patchRows((rows) => rows.filter((row) => row.__ctid__ !== ctid));
      toast.success(pending ? "Löschen in Transaktion vorgemerkt." : "Zeile gelöscht.");
    } catch (err) {
      toast.error(typeof err === "string" ? err : String(err));
    }
  };
  if (!supported)
    return (
      <p role="alert" className="p-4 text-sm text-muted-foreground">
        Diese Verbindung unterstützt keine SQL-Bind-Parameter für Master-Detail.
      </p>
    );
  if (error)
    return (
      <p role="alert" className="p-4 text-sm text-destructive">
        {error}
      </p>
    );
  if (!selection)
    return (
      <p className="p-4 text-sm text-muted-foreground">
        Wähle eine Zelle im Master, um die Details zu laden.
      </p>
    );
  if (waiting || query.isPending)
    return (
      <p role="status" className="p-4 text-sm text-muted-foreground">
        Details werden geladen…
      </p>
    );
  if (query.error)
    return (
      <div role="alert" className="overflow-auto p-4 text-sm text-destructive">
        <p>{query.error.message}</p>
        <Button variant="outline" size="sm" className="mt-3" onClick={() => void query.refetch()}>
          Erneut versuchen
        </Button>
      </div>
    );
  const count = query.data?.rows.length ?? 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b bg-muted/20 px-3 py-1.5 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1">
          {preview ? "Vorschau" : "Details"} · {count} {count === 1 ? "Datensatz" : "Datensätze"} ·
          {selection.rows
            ? `${selection.rows.length} Master-Zeilen`
            : `Master-Zeile ${selection.rowIndex + 1}`}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Details aktualisieren"
          disabled={query.isFetching}
          onClick={() => void query.refetch()}
        >
          <RefreshCwIcon className="size-3" />
        </Button>
      </div>
      <DataTable
        layoutKey={`master-detail:${source}:${column ?? ""}:${sql}`}
        columns={columns}
        data={sortedRows}
        emptyMessage="Keine passenden Details für diese Master-Zeile."
        sorting={sorting}
        onSortingChange={setSorting}
        isFetching={query.isFetching}
        autoSelectFirstCell={!preview}
        onSaveRow={editable ? saveRow : undefined}
        onDeleteRow={editable ? removeRow : undefined}
        columnDetails={editable ? columnDetails : undefined}
      />
    </div>
  );
}
