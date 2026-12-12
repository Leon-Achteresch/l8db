import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SortingState, Updater } from "@tanstack/react-table";
import { Download, Filter, Pencil, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DataTable } from "@/features/table/data-table";
import { FilterSortControl } from "@/features/table/filter-bar/filter-sort-control";
import { TableDataError } from "@/features/table/table-data-error";
import { TableDataSkeleton } from "@/features/table/table-data-skeleton";
import { changedRowValues } from "@/lib/cell-editor";
import { copyWithToast } from "@/lib/clipboard";
import {
  type StudioColumn,
  type StudioRow,
  type StudioRowFilter,
  type StudioTableInfo,
  studioTablesDeleteRows,
  studioTablesInsertRow,
  studioTablesRows,
  studioTablesUpdateRow,
} from "@/lib/db/supabase-studio-tables";
import { SupabaseTableConfirmDialog } from "./supabase-table-confirm-dialog";
import { SupabaseTableFilters } from "./supabase-table-filters";
import { SupabaseTableRowDialog } from "./supabase-table-row-dialog";
import {
  apiValue,
  isWritableKind,
  PAGE_SIZE,
  rowKey,
  rowsCsvText,
  rowsJson,
  saveRows,
} from "./supabase-tables-utils";

export function SupabaseTableGrid({
  reference,
  info,
  sql,
}: {
  reference: string;
  info: StudioTableInfo;
  sql: boolean;
}) {
  const queryClient = useQueryClient();
  const primary = info.columns.filter((column) => column.is_primary_key).map((c) => c.name);
  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState<{ column: string; desc: boolean } | null>(
    primary[0] ? { column: primary[0], desc: false } : null,
  );
  const [filters, setFilters] = useState<StudioRowFilter[]>([]);
  const [showFilters, setShowFilters] = useState(false);
  const [editing, setEditing] = useState<{ row: StudioRow | null } | null>(null);
  const [deleting, setDeleting] = useState<StudioRow | null>(null);
  const [manualKey, setManualKey] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const rowsKey = ["supabase", reference, "studio-tables", "rows", info.schema, info.name];
  const rows = useQuery({
    queryKey: [...rowsKey, offset, sort, filters],
    queryFn: () =>
      studioTablesRows(reference, info.schema, info.name, {
        offset,
        sort_column: sort?.column ?? null,
        sort_desc: sort?.desc ?? false,
        filters,
      }),
    placeholderData: keepPreviousData,
  });

  const pageRows = useMemo(() => rows.data?.rows ?? [], [rows.data]);
  const columns: StudioColumn[] = info.columns.length
    ? info.columns
    : Object.keys(pageRows[0] ?? {}).map((name) => ({
        name,
        data_type: "",
        nullable: true,
        default_value: null,
        is_primary_key: false,
        is_unique: false,
        is_identity: false,
        is_generated: false,
        enum_values: null,
      }));
  const columnNames = columns.map((column) => column.name);
  const guessedKey = columnNames.includes("id") ? "id" : null;
  const keySpec = primary.length
    ? primary.join("\u0000")
    : !info.introspected
      ? (manualKey ?? guessedKey ?? "")
      : "";
  const keyColumns = useMemo(() => (keySpec ? keySpec.split("\u0000") : []), [keySpec]);
  const writableKind = isWritableKind(info.kind);
  const canEdit = writableKind && keyColumns.length > 0;
  const readOnlyReason = !writableKind
    ? "Views und Fremdtabellen sind hier nur lesbar."
    : keyColumns.length === 0
      ? info.introspected
        ? "Die Tabelle hat keinen Primärschlüssel. Ohne eindeutigen Schlüssel ist sie nur lesbar."
        : "Wähle eine Schlüsselspalte, um Zeilen zu bearbeiten oder zu löschen."
      : null;
  const identify = (row: StudioRow) => JSON.stringify(rowKey(row, keyColumns));
  const tableRows = useMemo(
    () =>
      pageRows.map((row, index) => ({
        ...row,
        __ctid__: canEdit ? JSON.stringify(rowKey(row, keyColumns)) : String(offset + index),
      })),
    [pageRows, canEdit, keyColumns, offset],
  );
  const rowById = (id: unknown) => pageRows.find((row) => identify(row) === id);
  const sorting = useMemo<SortingState>(
    () => (sort ? [{ id: sort.column, desc: sort.desc }] : []),
    [sort],
  );
  const columnDetails = useMemo(
    () =>
      columns.map((column, index) => ({
        name: column.name,
        data_type: column.data_type,
        is_nullable: column.nullable,
        column_default: column.default_value,
        is_primary_key: column.is_primary_key,
        ordinal_position: index + 1,
        character_maximum_length: null,
      })),
    [columns],
  );

  function refresh() {
    return queryClient.invalidateQueries({ queryKey: rowsKey });
  }

  function changeSorting(updater: Updater<SortingState>) {
    const next = typeof updater === "function" ? updater(sorting) : updater;
    setOffset(0);
    setSort(next[0] ? { column: next[0].id, desc: Boolean(next[0].desc) } : null);
  }

  async function saveRow(
    id: string,
    updates: Record<string, string | null>,
    oldValues: Record<string, unknown>,
  ) {
    const original = rowById(id) ?? oldValues;
    const changed = changedRowValues(updates, oldValues).updates;
    const values = Object.fromEntries(
      Object.entries(changed).map(([name, text]) => [
        name,
        text === null
          ? null
          : apiValue(
              text,
              columns.find((column) => column.name === name),
              original[name],
              sql,
            ),
      ]),
    );
    if (Object.keys(values).length === 0) return;
    await studioTablesUpdateRow(
      reference,
      info.schema,
      info.name,
      rowKey(original as StudioRow, keyColumns),
      values,
    );
    await refresh();
  }

  async function exportRows(format: "csv" | "json", target: "copy" | "save") {
    setMessage(null);
    try {
      if (target === "copy") {
        await copyWithToast(
          format === "csv" ? rowsCsvText(columnNames, pageRows) : rowsJson(pageRows),
          format.toUpperCase(),
        );
      } else if (await saveRows(`${info.schema}_${info.name}`, format, columnNames, pageRows)) {
        setMessage("Export gespeichert.");
      }
    } catch (cause) {
      setMessage(String(cause));
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b px-3">
        <Button
          variant={filters.length ? "secondary" : "ghost"}
          size="sm"
          aria-pressed={showFilters}
          onClick={() => setShowFilters((value) => !value)}
        >
          <Filter className="size-3.5" /> Filter{filters.length ? ` (${filters.length})` : ""}
        </Button>
        <FilterSortControl sort={{ sorting, onChange: changeSorting }} columns={columnNames} />
        {writableKind && (
          <Button variant="ghost" size="sm" onClick={() => setEditing({ row: null })}>
            <Plus className="size-3.5" /> Zeile
          </Button>
        )}
        {!info.introspected && primary.length === 0 && writableKind && columnNames.length > 0 && (
          <Select value={keyColumns[0] ?? ""} onValueChange={setManualKey}>
            <SelectTrigger size="sm" className="h-7 w-48 text-xs" aria-label="Schlüsselspalte">
              <SelectValue placeholder="Schlüsselspalte" />
            </SelectTrigger>
            <SelectContent>
              {columnNames.map((name) => (
                <SelectItem key={name} value={name}>
                  Schlüssel: {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <div className="ml-auto">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" disabled={pageRows.length === 0}>
                <Download className="size-3.5" /> Export
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void exportRows("csv", "copy")}>
                Seite als CSV kopieren
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void exportRows("json", "copy")}>
                Seite als JSON kopieren
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => void exportRows("csv", "save")}>
                Seite als CSV speichern…
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void exportRows("json", "save")}>
                Seite als JSON speichern…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      {showFilters && (
        <div className="shrink-0 border-b px-3 py-2">
          <SupabaseTableFilters
            columns={columnNames}
            filters={filters}
            onApply={(next) => {
              setFilters(next);
              setOffset(0);
            }}
          />
        </div>
      )}
      {(readOnlyReason || !sql || message) && (
        <div className="shrink-0 space-y-0.5 border-b bg-muted/20 px-3 py-1.5 text-xs text-muted-foreground">
          {readOnlyReason && <p>{readOnlyReason}</p>}
          {!sql && (
            <p>
              Zugriff über die Data API: Row Level Security gilt für alle Lese- und Schreibzugriffe.
            </p>
          )}
          {message && <p role="status">{message}</p>}
        </div>
      )}
      {rows.isError ? (
        <TableDataError
          title="Fehler beim Laden der Tabelle"
          error={rows.error}
          onRetry={() => void rows.refetch()}
        />
      ) : rows.isPending ? (
        <TableDataSkeleton />
      ) : (
        <DataTable
          key={`supabase:${reference}:${info.schema}.${info.name}`}
          stateKey={`supabase:${reference}:${info.schema}.${info.name}`}
          scrollIdentity={JSON.stringify([offset, sort, filters])}
          className="h-full min-h-0 flex-1"
          columns={columnNames}
          data={tableRows}
          emptyMessage={filters.length ? "Keine Zeilen für diesen Filter." : "Keine Daten."}
          sorting={sorting}
          sortableColumns={columnNames}
          onSortingChange={changeSorting}
          isFetching={rows.isFetching}
          onSaveRow={canEdit ? saveRow : undefined}
          canEditCell={(_, column) => !columns.find((item) => item.name === column)?.is_generated}
          page={Math.floor(offset / PAGE_SIZE)}
          pageSize={PAGE_SIZE}
          rowOffset={offset}
          countLabel={
            rows.data?.has_more ? "mehr" : (offset + pageRows.length).toLocaleString("de-DE")
          }
          hasNextPage={Boolean(rows.data?.has_more)}
          onPageChange={(next) => {
            if (next > Math.floor(offset / PAGE_SIZE) && !rows.data?.has_more) return;
            setOffset(Math.max(0, next * PAGE_SIZE));
          }}
          onDeleteRow={
            canEdit
              ? (id) => {
                  const row = rowById(id);
                  if (row) setDeleting(row);
                }
              : undefined
          }
          onRefresh={() => refresh()}
          columnDetails={columnDetails}
          rowMenuItems={
            canEdit
              ? (row) => {
                  const original = rowById(row.__ctid__);
                  return original ? (
                    <>
                      <ContextMenuItem onSelect={() => setEditing({ row: original })}>
                        <Pencil className="size-3.5" /> Zeile bearbeiten…
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                    </>
                  ) : null;
                }
              : undefined
          }
        />
      )}
      {editing && (
        <SupabaseTableRowDialog
          open
          columns={columns}
          row={editing.row}
          sql={sql}
          onOpenChange={(open) => !open && setEditing(null)}
          onSubmit={async (values) => {
            if (editing.row) {
              await studioTablesUpdateRow(
                reference,
                info.schema,
                info.name,
                rowKey(editing.row, keyColumns),
                values,
              );
            } else {
              await studioTablesInsertRow(reference, info.schema, info.name, values);
            }
            await refresh();
          }}
        />
      )}
      <SupabaseTableConfirmDialog
        open={deleting !== null}
        title="Zeile löschen?"
        description={`Die Zeile wird endgültig aus ${info.schema}.${info.name} gelöscht.`}
        action="Löschen"
        onOpenChange={(open) => !open && setDeleting(null)}
        onConfirm={async () => {
          if (!deleting) return;
          const deleted = await studioTablesDeleteRows(reference, info.schema, info.name, [
            rowKey(deleting, keyColumns),
          ]);
          setMessage(`${deleted} Zeilen gelöscht.`);
          await refresh();
        }}
      />
    </div>
  );
}
