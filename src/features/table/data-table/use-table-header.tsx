import {
  type ColumnPinningState,
  type ColumnSizingState,
  flexRender,
  type HeaderGroup,
  type OnChangeFn,
  type SortingState,
} from "@tanstack/react-table";
import { useCallback, useMemo } from "react";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { DataTableColumnSettings } from "@/features/table/data-table-column-settings";
import { DataTableHeaderCell } from "@/features/table/data-table-header-cell";
import type { useColumnWindow } from "@/lib/hooks/use-column-window";
import {
  toggleHiddenColumn,
  togglePinnedColumn,
  type useTableColumnLayout,
} from "@/lib/table-column-prefs";
import type { DataTableProps, TableRow } from "../data-table-types";
import type { getColumnTypeInfo } from "./column-type-info";
import { INDEX_COLUMN } from "./constants";
import type { useColumnActions } from "./use-column-actions";
import type { useColumnFilter } from "./use-column-filter";

type Options = {
  headerGroups: HeaderGroup<TableRow>[];
  columnWindow: ReturnType<typeof useColumnWindow>;
  columnSizing: ColumnSizingState;
  resizingColumn: string | false;
  columnPinning: ColumnPinningState;
  typeInfoByColumn: Map<string, ReturnType<typeof getColumnTypeInfo>>;
  layout: ReturnType<typeof useTableColumnLayout>;
  columnActions: ReturnType<typeof useColumnActions>;
  filter: ReturnType<typeof useColumnFilter>;
  visibleDataColumns: string[];
  isFetching: boolean;
  sorting: SortingState;
  onSortingChange: OnChangeFn<SortingState>;
  onApplyFilter: DataTableProps["onApplyFilter"];
  filterableColumns: string[] | undefined;
  filterOperators: DataTableProps["filterOperators"];
  filterPrefix: string | undefined;
  pinnedSet: Set<string>;
};

export function useTableHeader({
  headerGroups,
  columnWindow,
  columnSizing,
  resizingColumn,
  columnPinning,
  typeInfoByColumn,
  layout,
  columnActions,
  filter,
  visibleDataColumns,
  isFetching,
  sorting,
  onSortingChange,
  onApplyFilter,
  filterableColumns,
  filterOperators,
  filterPrefix,
  pinnedSet,
}: Options) {
  const {
    order,
    hidden,
    pinned,
    setOrder,
    setHidden,
    setPinned,
    reset,
    isCustomized,
    profiles,
    canUseProfiles,
    hasLegacy,
    importLegacy,
    saveProfile,
    applyProfile,
    renameProfile,
    deleteProfile,
  } = layout;
  const {
    togglingColumn,
    handleColumnToggle,
    fitHeaderWidths,
    copyColumnNames,
    copyColumnValues,
    autosizeColumn,
  } = columnActions;
  const {
    filterColumn,
    setFilterColumn,
    filterOperator,
    setFilterOperator,
    filterValue,
    setFilterValue,
    compiledFilter,
    applyColumnFilter,
  } = filter;
  const changeFilterOpen = useCallback(
    (columnId: string, open: boolean) => setFilterColumn(open ? columnId : null),
    [setFilterColumn],
  );
  const hideColumn = useCallback(
    (columnId: string) => setHidden(toggleHiddenColumn(order, hidden, columnId)),
    [setHidden, order, hidden],
  );
  const togglePin = useCallback(
    (columnId: string) => setPinned(togglePinnedColumn(order, pinned, columnId)),
    [setPinned, order, pinned],
  );
  const activeFilter = useMemo(
    () =>
      filterColumn === null
        ? null
        : {
            operator: filterOperator,
            value: filterValue,
            compiled: compiledFilter,
            apply: applyColumnFilter,
          },
    [filterColumn, filterOperator, filterValue, compiledFilter, applyColumnFilter],
  );
  return useMemo(
    () => (
      <thead className="select-none" role={columnWindow.enabled ? "rowgroup" : undefined}>
        {headerGroups.map((headerGroup) => (
          <tr key={headerGroup.id} role={columnWindow.enabled ? "row" : undefined}>
            {columnWindow.items.map((item) => {
              const header = headerGroup.headers[item.index];
              const gridColumn = columnWindow.enabled ? item.index + 1 : undefined;
              if (header.id === INDEX_COLUMN) {
                return (
                  <ContextMenu key={header.id}>
                    <ContextMenuTrigger asChild>
                      <th
                        role={gridColumn ? "columnheader" : undefined}
                        aria-colindex={gridColumn}
                        title="Rechtsklick: Spalten"
                        className="w-12 sticky top-0 left-0 z-40 border-b border-r border-border bg-muted px-3 py-2 text-center align-middle"
                        style={{ width: header.getSize(), gridColumn }}
                      >
                        {header.isPlaceholder
                          ? null
                          : flexRender(header.column.columnDef.header, header.getContext())}
                      </th>
                    </ContextMenuTrigger>
                    <ContextMenuContent className="w-64">
                      <DataTableColumnSettings
                        columns={order}
                        hidden={hidden}
                        pinned={pinned}
                        isCustomized={isCustomized}
                        togglingColumn={togglingColumn}
                        onToggle={handleColumnToggle}
                        onReorder={setOrder}
                        onReset={reset}
                        onShowAll={() => setHidden([])}
                        onUnpinAll={() => setPinned([])}
                        onFitHeaderWidths={fitHeaderWidths}
                        onCopyColumnNames={copyColumnNames}
                        profiles={profiles}
                        canUseProfiles={canUseProfiles}
                        onImportLegacy={hasLegacy ? importLegacy : undefined}
                        onSaveProfile={saveProfile}
                        onApplyProfile={applyProfile}
                        onRenameProfile={renameProfile}
                        onDeleteProfile={deleteProfile}
                      />
                    </ContextMenuContent>
                  </ContextMenu>
                );
              }
              return (
                <DataTableHeaderCell
                  key={header.id}
                  gridColumn={gridColumn}
                  header={header}
                  size={header.getSize()}
                  resizing={header.column.getIsResizing()}
                  pinnedOffset={
                    header.column.getIsPinned() === "left" ? header.column.getStart("left") : null
                  }
                  typeInfo={typeInfoByColumn.get(header.id)}
                  isFetching={isFetching}
                  sorting={sorting}
                  onSortingChange={onSortingChange}
                  filter={filterColumn === header.id ? activeFilter : null}
                  onFilterOpenChange={changeFilterOpen}
                  onFilterOperatorChange={setFilterOperator}
                  onFilterValueChange={setFilterValue}
                  filterOperators={filterOperators}
                  filterPrefix={filterPrefix}
                  onApplyFilter={
                    !filterableColumns || filterableColumns.includes(header.id)
                      ? onApplyFilter
                      : undefined
                  }
                  onHideColumn={hideColumn}
                  canHide={visibleDataColumns.length > 1}
                  isPinned={pinnedSet.has(header.id)}
                  onTogglePin={togglePin}
                  onCopyColumn={copyColumnValues}
                  onAutosize={autosizeColumn}
                />
              );
            })}
          </tr>
        ))}
      </thead>
    ),
    [
      headerGroups,
      columnWindow.items,
      columnWindow.enabled,
      columnSizing,
      resizingColumn,
      columnPinning,
      typeInfoByColumn,
      order,
      hidden,
      pinned,
      isCustomized,
      togglingColumn,
      handleColumnToggle,
      setHidden,
      setOrder,
      reset,
      setPinned,
      hideColumn,
      togglePin,
      changeFilterOpen,
      setFilterOperator,
      setFilterValue,
      copyColumnNames,
      copyColumnValues,
      autosizeColumn,
      fitHeaderWidths,
      profiles,
      canUseProfiles,
      hasLegacy,
      importLegacy,
      saveProfile,
      applyProfile,
      renameProfile,
      deleteProfile,
      visibleDataColumns,
      isFetching,
      sorting,
      onSortingChange,
      filterColumn,
      activeFilter,
      onApplyFilter,
      filterableColumns,
      filterOperators,
      filterPrefix,
      pinnedSet,
    ],
  );
}
