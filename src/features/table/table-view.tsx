import { Suspense } from "react";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { ObjectAuditPanel } from "@/features/object-admin/object-audit-panel";
import { RowWatchProvider } from "@/features/table/row-watch-provider";
import { TableColumnsList } from "@/features/table/table-columns-list";
import { TableConstraintsList } from "@/features/table/table-constraints-list";
import { TableDetailTabBar } from "@/features/table/table-detail-tab-bar";
import { TableGrantsPanel } from "@/features/table/table-grants-panel";
import { TableIndexesList } from "@/features/table/table-indexes-list";
import { TablePartitionsPanel } from "@/features/table/table-partitions-panel";
import { TableRlsPanel } from "@/features/table/table-rls-panel";
import { TableTriggersList } from "@/features/table/table-triggers-list";
import { TableUsedByPanel } from "@/features/table/table-used-by-panel";
import { useTableExtensionActions } from "@/lib/hooks/use-table-extension-actions";
import { mysqlColumnOnUpdate } from "@/lib/mysql-column-update";
import { oracleColumnTextLimit } from "@/lib/oracle-column-text-limit";
import type { TableDetailTab } from "@/lib/table-detail-tabs";
import { ClickhouseMergeEngineBadge } from "./table-view/clickhouse-merge-engine-badge";
import { TableHistoryPanel, TablePerfPanel } from "./table-view/lazy-panels";
import { TableDataContent } from "./table-view/table-data-content";
import { TableExportDialogs } from "./table-view/table-export-dialogs";
import { TableToolbarActions } from "./table-view/table-toolbar-actions";
import { UnloggedTableBadge } from "./table-view/unlogged-table-badge";
import { useTableViewModel } from "./table-view/use-table-view-model";
import { ViewDetailTabs } from "./table-view/view-detail-tabs";

export interface TableViewProps {
  schema: string;
  table: string;
  type?: "table" | "view";
  fkFilter?: string;
  fkRaw?: boolean;
  fkSort?: string;
  fkSortDesc?: boolean;
  column?: string;
  drawerId?: string;
}

export function TableView(props: TableViewProps) {
  const { schema, table } = props;
  const {
    inDrawer,
    isView,
    unlogged,
    mergeEngine,
    connection,
    database,
    saveRedisRow,
    rowLimit,
    stateKey,
    caps,
    availableTabs,
    viewTab,
    tableTab,
    tableRows,
    stagedKey,
    collecting,
    collectBlocked,
    masked,
    saveRow,
    addRow,
    insertRowMutation,
    handleFilterChange,
    requestAddRow,
    handleDeleteRow,
    handleRefresh,
    handleNavigateToTable,
    foreignKeys,
    data,
    isLoading,
    isFetching,
    isError,
    error,
    refetch,
    totalCount,
    countLabel,
    handleExactCount,
    columnDetails,
    exporting,
    csvExportOpen,
    setCsvExportOpen,
    xlsxExportOpen,
    dataExportFormat,
    setXlsxExportOpen,
    setDataExportFormat,
    exportColumns,
    exportRows,
    fullExportSource,
    handleExport,
    setDetailTab,
    openHistory,
    canOpenHistory,
    filter,
    filterRaw,
    sorting,
    setSorting,
    sortableColumns,
    revealColumn,
    setPage,
    addRowSignal,
    rowOffset,
    rowExtent,
    onVisibleRowsChange,
  } = useTableViewModel(props);

  const extensionActions = useTableExtensionActions(
    { connection, database, schema, table, filter, filterRaw, sorting, isView },
    !caps.object_storage &&
      caps.query_language === "sql" &&
      (isView ? viewTab : tableTab) === "data",
  );

  if (!connection) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 bg-background">
        <p className="text-sm text-muted-foreground font-medium">Keine Verbindung aktiv.</p>
      </div>
    );
  }

  const emptyMessage = filter.trim() === "" ? "Keine Daten." : "Keine Zeilen für diesen Filter.";

  const dataContent = (
    <TableDataContent
      inDrawer={inDrawer}
      isView={isView}
      connection={connection}
      database={database}
      saveRedisRow={saveRedisRow}
      rowLimit={rowLimit}
      stateKey={stateKey}
      caps={caps}
      tableRows={tableRows}
      stagedKey={stagedKey}
      collecting={collecting}
      rowOffset={rowOffset}
      rowExtent={rowExtent}
      onVisibleRowsChange={onVisibleRowsChange}
      masked={masked}
      saveRow={saveRow}
      addRow={addRow}
      handleFilterChange={handleFilterChange}
      handleDeleteRow={handleDeleteRow}
      handleRefresh={handleRefresh}
      handleNavigateToTable={handleNavigateToTable}
      foreignKeys={foreignKeys}
      data={data}
      isLoading={isLoading}
      isFetching={isFetching}
      isError={isError}
      error={error}
      refetch={refetch}
      totalCount={totalCount}
      countLabel={countLabel}
      handleExactCount={handleExactCount}
      columnDetails={columnDetails}
      filter={filter}
      filterRaw={filterRaw}
      sorting={sorting}
      setSorting={setSorting}
      sortableColumns={sortableColumns}
      revealColumn={revealColumn}
      setPage={setPage}
      addRowSignal={addRowSignal}
      schema={schema}
      table={table}
      emptyMessage={emptyMessage}
    />
  );

  const watchScope =
    stateKey &&
    !masked &&
    (isView ? viewTab : tableTab) === "data" &&
    (columnDetails ?? []).some((column) => column.is_primary_key)
      ? stateKey
      : undefined;

  if (isView) {
    return (
      <RowWatchProvider scope={watchScope} rows={tableRows}>
        <ViewDetailTabs
          extensionActions={extensionActions}
          caps={caps}
          connection={connection}
          availableTabs={availableTabs}
          columnDetails={columnDetails}
          viewTab={viewTab}
          data={data}
          exporting={exporting}
          csvExportOpen={csvExportOpen}
          setCsvExportOpen={setCsvExportOpen}
          xlsxExportOpen={xlsxExportOpen}
          dataExportFormat={dataExportFormat}
          setXlsxExportOpen={setXlsxExportOpen}
          setDataExportFormat={setDataExportFormat}
          exportColumns={exportColumns}
          exportRows={exportRows}
          fullExportSource={fullExportSource}
          handleExport={handleExport}
          setDetailTab={setDetailTab}
          filter={filter}
          schema={schema}
          table={table}
          dataContent={dataContent}
        />
      </RowWatchProvider>
    );
  }

  return (
    <RowWatchProvider scope={watchScope} rows={tableRows}>
      <Tabs
        value={tableTab}
        onValueChange={(v) => setDetailTab(v as TableDetailTab)}
        className="flex h-full min-h-0 flex-1 flex-col gap-0 overflow-hidden"
      >
        <div
          className="flex shrink-0 items-center border-b bg-muted/30 px-3"
          data-tour="table-toolbar"
        >
          <TableDetailTabBar
            tabs={availableTabs}
            activeTab={tableTab}
            hasColumnUpdateRules={
              connection?.kind === "mysql" &&
              columnDetails?.some((column) => Boolean(mysqlColumnOnUpdate(column, "mysql")))
            }
            hasOracleTextLimits={
              connection?.kind === "oracle" &&
              columnDetails?.some((column) => Boolean(oracleColumnTextLimit(column, "oracle")))
            }
          />
          {unlogged ? <UnloggedTableBadge key={stateKey} /> : null}
          {mergeEngine && <ClickhouseMergeEngineBadge key={stateKey} context={mergeEngine} />}
          <TableToolbarActions
            openHistory={openHistory}
            canOpenHistory={canOpenHistory}
            extensionActions={extensionActions}
            connection={connection}
            database={database}
            stateKey={stateKey}
            caps={caps}
            tableTab={tableTab}
            insertRowMutation={insertRowMutation}
            data={data}
            columnDetails={columnDetails}
            refetch={refetch}
            exporting={exporting}
            setCsvExportOpen={setCsvExportOpen}
            setXlsxExportOpen={setXlsxExportOpen}
            setDataExportFormat={setDataExportFormat}
            handleExport={handleExport}
            requestAddRow={requestAddRow}
            stagedKey={stagedKey}
            collectBlocked={collectBlocked}
            schema={schema}
            table={table}
          />
        </div>

        <TabsContent value="data" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {dataContent}
        </TabsContent>

        <TabsContent value="columns" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <TableColumnsList schema={schema} table={table} editable />
        </TabsContent>

        <TabsContent value="triggers" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <TableTriggersList schema={schema} table={table} />
        </TabsContent>

        <TabsContent value="indexes" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <TableIndexesList schema={schema} table={table} />
        </TabsContent>

        <TabsContent value="constraints" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <TableConstraintsList schema={schema} table={table} />
        </TabsContent>

        <TabsContent value="rls" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <TableRlsPanel schema={schema} table={table} />
        </TabsContent>

        <TabsContent value="partitions" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <TablePartitionsPanel schema={schema} table={table} />
        </TabsContent>

        <TabsContent value="history" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <Suspense
            fallback={
              <div role="status" className="p-4 text-sm text-muted-foreground">
                Ansicht wird geladen…
              </div>
            }
          >
            <TableHistoryPanel
              key={stateKey}
              schema={schema}
              table={table}
              hasPrimaryKey={
                !columnDetails || columnDetails.some((column) => column.is_primary_key)
              }
            />
          </Suspense>
        </TabsContent>

        <TabsContent value="grants" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <TableGrantsPanel schema={schema} name={table} />
        </TabsContent>

        <TabsContent value="used-by" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <TableUsedByPanel schema={schema} name={table} />
        </TabsContent>

        <TabsContent value="performance" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <Suspense
            fallback={
              <div role="status" className="p-4 text-sm text-muted-foreground">
                Ansicht wird geladen…
              </div>
            }
          >
            <TablePerfPanel schema={schema} table={table} filter={filter} isView={false} />
          </Suspense>
        </TabsContent>

        <TabsContent value="audit" className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {caps.object_admin && (
            <ObjectAuditPanel schema={schema} name={table} objectType="table" />
          )}
        </TabsContent>

        <TableExportDialogs
          table={table}
          csvExportOpen={csvExportOpen}
          setCsvExportOpen={setCsvExportOpen}
          xlsxExportOpen={xlsxExportOpen}
          dataExportFormat={dataExportFormat}
          setXlsxExportOpen={setXlsxExportOpen}
          setDataExportFormat={setDataExportFormat}
          exportColumns={exportColumns}
          exportRows={exportRows}
          fullExportSource={fullExportSource}
          columnTypes={columnDetails}
        />
      </Tabs>
    </RowWatchProvider>
  );
}
