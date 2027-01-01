import { motion } from "motion/react";
import { useCallback, useMemo, useRef, useState } from "react";
import { useGroupRef } from "react-resizable-panels";
import { useShallow } from "zustand/shallow";
import { EditorExtensionActions } from "@/features/extensions/editor-extension-actions";
import { DmlPreviewDialog } from "@/features/query/dml-preview-dialog";
import { MultiTargetSheet } from "@/features/query/multi-target/multi-target-sheet";
import { useMultiTargetRun } from "@/features/query/multi-target/use-multi-target-run";
import type { QueryEditorApi } from "@/features/query/query-editor-pane";
import { QuerySchemaBrowser } from "@/features/query/query-schema-browser";
import { ServerOutputPanel } from "@/features/query/server-output-panel";
import { SqlStatesDialog } from "@/features/query/sql-states-dialog";
import { afterPaint } from "@/lib/after-paint";
import { useEditorAiAvailable } from "@/lib/ai/editor/use-editor-ai-available";
import { useActiveConnection } from "@/lib/connections";
import { useActiveDatabase } from "@/lib/db-selection";
import { SPRING_LAYOUT } from "@/lib/ease";
import { useExtensionEditorId } from "@/lib/hooks/use-extension-editor";
import { useCapabilities } from "@/lib/providers";
import { resolveQueryRunTarget } from "@/lib/query-run-target";
import { useQueryWorkspace } from "@/lib/query-workspace";
import { scopeKey, useSessionViews, useSessionViewsStore } from "@/lib/session-views";
import { useSettingsStore } from "@/lib/settings";
import { tabStateKey, useTabState } from "@/lib/tab-state";
import { findTransaction, useTransactionStore } from "@/lib/transactions";
import { DateFormatFix } from "./query-view/date-format-fix";
import { DmlPreviewButton } from "./query-view/dml-preview-button";
import { ExternalChangeBanner } from "./query-view/external-change-banner";
import { MultiTargetButton } from "./query-view/multi-target-button";
import { QueryEditorContent } from "./query-view/query-editor-content";
import { QueryFileEncodingDialog } from "./query-view/query-file-encoding-dialog";
import { QueryResultsContent } from "./query-view/query-results-content";
import { QueryToolsMenu } from "./query-view/query-tools-menu";
import { QueryViewDialogs } from "./query-view/query-view-dialogs";
import { type QueryHistoryHandle, QueryViewDrawers } from "./query-view/query-view-drawers";
import { QueryWorkspacePanels } from "./query-view/query-workspace-panels";
import { ResultActions } from "./query-view/result-actions";
import { ResultAskAiButton } from "./query-view/result-ask-ai-button";
import { ResultRowLimitChip } from "./query-view/result-row-limit-chip";
import { ResultServerOutputItem } from "./query-view/result-server-output-item";
import { ResultTabs } from "./query-view/result-tabs";
import { buildStatusText, runLabelFor } from "./query-view/result-text";
import { RunControls } from "./query-view/run-controls";
import { SelectRowLimit } from "./query-view/select-row-limit";
import { ToolbarViewControls } from "./query-view/toolbar-view-controls";
import type { QueryWorkspaceState, QueryWorkspaceStore } from "./query-view/types";
import { useAnalysisSheet } from "./query-view/use-analysis-sheet";
import { useAutoAssessment } from "./query-view/use-auto-assessment";
import { useDmlPreview } from "./query-view/use-dml-preview";
import { useEditorCursorState } from "./query-view/use-editor-cursor-state";
import { useEditorStateSync } from "./query-view/use-editor-state-sync";
import { useExplainPlan } from "./query-view/use-explain-plan";
import { useLastResultSync } from "./query-view/use-last-result-sync";
import { useQueryExecutionState } from "./query-view/use-query-execution-state";
import { useQueryFileActions } from "./query-view/use-query-file-actions";
import { useQueryRegistry } from "./query-view/use-query-registry";
import { useQueryTabBookmarks, useQueryTabSql } from "./query-view/use-query-tab-state";
import { useQueryViewHotkeys } from "./query-view/use-query-view-hotkeys";
import { useResetOnTabChange } from "./query-view/use-reset-on-tab-change";
import { useResultChartBinding } from "./query-view/use-result-chart-binding";
import { useResultExport } from "./query-view/use-result-export";
import { useRevealRequest } from "./query-view/use-reveal-request";
import { useRunActions } from "./query-view/use-run-actions";
import { useRunSql } from "./query-view/use-run-sql";
import { useScriptRun } from "./query-view/use-script-run";
import { useServerOutput } from "./query-view/use-server-output";
import { useSubstitutionPrompt } from "./query-view/use-substitution-prompt";
import { useWorkspaceLayoutSync } from "./query-view/use-workspace-layout-sync";
import { ResultCompareButton } from "./result-compare/result-compare-button";

interface QueryViewProps {
  tabId: string;
}

function viewWorkspace({
  navigatorVisible: _visible,
  navigatorShare: _share,
  resultView: _resultView,
  ...workspace
}: QueryWorkspaceStore): QueryWorkspaceState {
  return workspace;
}

export function QueryView({ tabId }: QueryViewProps) {
  const workspace = useQueryWorkspace(useShallow(viewWorkspace));
  const workspaceGroup = useGroupRef();
  const [editorFocus, setEditorFocus] = useState(false);
  const editorAiAvailable = useEditorAiAvailable();
  const [resultFocus, setResultFocus] = useState(false);
  const toggleResultFocus = () => {
    setEditorFocus(false);
    setResultFocus((focus) => !focus);
  };
  useWorkspaceLayoutSync(workspaceGroup, workspace, editorFocus || resultFocus);
  const connection = useActiveConnection();
  const database = useActiveDatabase();
  const duckdbTransactionId = useTransactionStore((state) =>
    connection?.kind === "duckdb"
      ? findTransaction(state.transactions, connection.id, database, { type: "query" })?.txId
      : undefined,
  );
  const postgresTransaction = useTransactionStore((state) => {
    if (connection?.kind !== "postgres") return undefined;
    const transaction = findTransaction(state.transactions, connection.id, database, {
      type: "query",
    });
    if (!transaction) return "unassigned";
    return state.finalizingTransactions.includes(transaction.txId) ? "finalizing" : "assigned";
  });
  const {
    sql,
    updateQuerySql,
    markQueryTabExecuted,
    filePath,
    fileDirty,
    externalChange,
    fileReadEncoding,
    fileRequiresUtf8Copy,
  } = useQueryTabSql(tabId);
  const file = useQueryFileActions(tabId, filePath);

  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [snippetDialogOpen, setSnippetDialogOpen] = useState(false);
  const [sqlStatesOpen, setSqlStatesOpen] = useState(false);
  const editorApiRef = useRef<QueryEditorApi | null>(null);
  const extensionEditorId = useExtensionEditorId(tabId);
  const historyRef = useRef<QueryHistoryHandle | null>(null);

  const exec = useQueryExecutionState(tabId);
  useLastResultSync(tabId, connection?.id ?? null, exec.executedSql, exec.result);
  const cursor = useEditorCursorState(sql);
  const bookmarks = useQueryTabBookmarks(tabId);
  const [tabSearchOpen, setTabSearchOpen] = useState(false);
  const analysis = useAnalysisSheet();
  const editorSync = useEditorStateSync((snapshot) => {
    if (snapshot.sql !== undefined) {
      exec.setStatementRange(null);
      exec.setStatementError(null);
      updateQuerySql(snapshot.tabId, snapshot.sql);
    }
    if (snapshot.tabId !== tabId) return;
    if (snapshot.selectedSql !== undefined) cursor.setSelectedSql(snapshot.selectedSql);
    if (snapshot.cursorOffset !== undefined) cursor.setCursorOffset(snapshot.cursorOffset);
  });
  useResetOnTabChange(tabId, cursor, exec);
  useRevealRequest(tabId, editorApiRef);

  const caps = useCapabilities(connection?.kind);
  const schema = useQueryRegistry(connection, database, caps);
  const errorNames = useMemo(
    () => ({
      columns: schema.registry.columns.map((column) => column.name),
      tables: schema.registry.tables.map((table) => table.name),
    }),
    [schema.registry.columns, schema.registry.tables],
  );
  const sessionViews = useSessionViews(connection?.id, database);
  const output = useServerOutput(connection, database, caps, exec.isRunning);
  const substitution = useSubstitutionPrompt();

  const script = useScriptRun({
    sql,
    selectedSql: cursor.selectedSql,
    filePath,
    tabId,
    askVariables: substitution.ask,
    connection,
    database,
    caps,
    exec,
    editorApiRef,
    setEditorFocus,
    collectOutput: output.collectOutput,
    cursorOffsetRef: cursor.cursorOffsetRef,
  });

  const dmlPreview = useDmlPreview(connection, database, caps);
  const multiTargetRun = useMultiTargetRun();
  const [multiTargetOpen, setMultiTargetOpen] = useState(false);
  const dmlPreviewWarnThreshold = useSettingsStore((state) => state.dmlPreviewWarnThreshold);
  const blankLines = useSettingsStore((state) => state.editorBlankLineTerminator);

  const { runSql, prepareSql, bind, unlimited } = useRunSql({
    tabId,
    sql,
    connection,
    database,
    caps,
    exec,
    cursor,
    markQueryTabExecuted,
    setEditorFocus,
    collectOutput: output.collectOutput,
    runMultiStatement: script.runScriptFor,
    confirmPreview: dmlPreview.confirmBeforeRun,
    askVariables: substitution.ask,
  });
  const rerun = unlimited?.result === exec.result ? unlimited : null;
  const exportState = useResultExport(exec.result, rerun?.load);

  const actions = useRunActions({
    sql,
    connection,
    database,
    workspace,
    exec,
    cursor,
    runSql,
    previewSql: dmlPreview.preview,
    prepareSql,
    setEditorFocus,
    setOutputOpen: output.setOutputOpen,
  });

  const failed = exec.editorError;
  const failedInPlace =
    failed && sql.slice(failed.base, failed.base + failed.text.length) === failed.text
      ? failed
      : null;
  const replaceSql = (start: number, end: number, text: string) => {
    updateQuerySql(tabId, sql.slice(0, start) + text + sql.slice(end));
    const prefix = sql.slice(0, start);
    const line = prefix.split("\n").length;
    const column = prefix.length - prefix.lastIndexOf("\n");
    requestAnimationFrame(() => editorApiRef.current?.revealMatch(line, column, text.length));
  };

  const hasSelection = cursor.selectedSql.trim().length > 0;
  const canRun = connection !== null && Boolean(sql.trim()) && !exec.isRunning;

  const explain = useExplainPlan({
    sql,
    selectedSql: cursor.selectedSql,
    cursorOffset: cursor.cursorOffset,
    connection,
    database,
    workspace,
  });

  const { handleExplain } = explain;
  const { openAnalysis } = analysis;
  const showPlan = useCallback(() => {
    openAnalysis("plan");
    void handleExplain(false);
  }, [openAnalysis, handleExplain]);
  const handleRunScript =
    caps.query_language === "sql" ? script.handleRunScript : actions.handleRun;
  const toggleHistory = () => afterPaint(() => historyRef.current?.toggle());

  const shortcutLabel = useQueryViewHotkeys({
    actions,
    connected: connection !== null,
    editorApiRef,
    handleFileSave: file.handleFileSave,
    handleRunScript,
    handleExplain: showPlan,
    toggleHistory,
    openCsvExport: exportState.openCsvExport,
    possible: {
      run: canRun,
      runSelection: canRun && hasSelection,
      check: canRun && !exec.isChecking,
      explain: Boolean(sql.trim()),
      bookmarks: bookmarks.normalizedBookmarks.length > 0,
      export: exec.result !== null,
    },
  });

  useAutoAssessment({
    sql,
    selectedSql: cursor.selectedSql,
    cursorOffset: cursor.cursorOffset,
    connection,
    database,
    workspace,
    editorApiRef,
  });

  const runLabel = runLabelFor(workspace.runTarget, hasSelection);
  const statusText = buildStatusText(exec.result);
  const chart = useResultChartBinding(tabId, exec.executedSql, connection, database, caps);
  const isSql = caps.query_language === "sql";

  const [compareOpen, setCompareOpen] = useTabState(tabStateKey(exec.scope, "compareOpen"), false);
  const hasColumns = Boolean(exec.result && exec.result.columns.length > 0);
  const resultMenuItems = (
    <>
      {hasColumns && (
        <ResultCompareButton open={compareOpen} onToggle={() => setCompareOpen((open) => !open)} />
      )}
      {caps.server_output && (
        <ResultServerOutputItem
          open={output.outputOpen}
          connected={Boolean(connection)}
          onToggle={() => output.setOutputOpen((open) => !open)}
        />
      )}
      {exec.result && hasColumns && (
        <ResultAskAiButton result={exec.result} sql={exec.executedSql ?? undefined} />
      )}
    </>
  );
  const resultActions = (
    <>
      {exec.result?.autoLimit ? (
        <ResultRowLimitChip
          limit={exec.result.autoLimit}
          disabled={exec.isRunning}
          exceedsWarnLimit={rerun?.exceedsWarnLimit}
          onRunUnlimited={rerun?.run}
        />
      ) : null}
      <ResultActions result={exec.result} exportState={exportState} />
    </>
  );

  const outputTabs =
    connection && caps.server_output ? (
      <ResultTabs
        connectionId={connection.id}
        label={connection.kind === "oracle" ? "DBMS Output" : "Server-Ausgabe"}
        outputOpen={output.outputOpen}
        onOutputOpenChange={output.setOutputOpen}
      />
    ) : null;

  return (
    <div className="flex h-full w-full min-h-0">
      <motion.div
        layout
        layoutDependency={tabId}
        transition={{ layout: SPRING_LAYOUT }}
        className="flex h-full min-w-0 flex-1 flex-col"
      >
        <div
          className="@container/qtb flex h-12 shrink-0 flex-nowrap items-center gap-1.5 overflow-hidden border-b bg-card px-3"
          data-tour="query-toolbar"
        >
          <div className="-mx-1 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-1 py-1 [scrollbar-width:none]">
            <RunControls
              actions={actions}
              exec={exec}
              runLabel={runLabel}
              hasSelection={hasSelection}
              connected={Boolean(connection)}
              hasSql={Boolean(sql.trim())}
              showScript={isSql}
              onOpenScript={script.handleOpenScriptDialog}
              shortcutLabel={shortcutLabel}
            />
            {caps.dml_preview && (
              <DmlPreviewButton
                disabled={exec.isRunning || !connection || !sql.trim()}
                disabledReason={
                  exec.isRunning
                    ? "Eine Abfrage läuft bereits"
                    : !connection
                      ? "Keine Verbindung aktiv"
                      : "Kein SQL im Editor"
                }
                shortcut={shortcutLabel("query.preview")}
                onPreview={() => void actions.handlePreview()}
              />
            )}
            {caps.multi_target_query && (
              <MultiTargetButton
                disabled={!connection}
                disabledReason="Keine Verbindung aktiv"
                running={multiTargetRun.running}
                onOpen={() => setMultiTargetOpen(true)}
              />
            )}
            {isSql && <SelectRowLimit />}
            {connection && isSql && (
              <SqlStatesDialog
                key={JSON.stringify([connection.id, database, tabId])}
                connectionId={connection.id}
                database={database}
                tabId={tabId}
                sql={sql}
                running={exec.isRunning}
                onRestore={(text) => {
                  editorApiRef.current?.replaceText(text);
                  editorSync.flush();
                }}
                open={sqlStatesOpen}
                onOpenChange={setSqlStatesOpen}
              />
            )}
            <EditorExtensionActions editorId={extensionEditorId} size="sm" />
          </div>
          <ToolbarViewControls
            isSql={isSql}
            editorFocus={editorFocus}
            onEditorFocusChange={(focus) => {
              setEditorFocus(focus);
              if (focus) setResultFocus(false);
            }}
            toolsMenu={
              <QueryToolsMenu
                key={JSON.stringify([
                  tabId,
                  connection?.id,
                  connection?.kind,
                  database,
                  duckdbTransactionId,
                ])}
                duckdbPathScope={
                  isSql && connection?.kind === "duckdb"
                    ? {
                        connection,
                        database,
                        transaction: duckdbTransactionId !== undefined,
                      }
                    : undefined
                }
                pgvectorReferenceAvailable={isSql && connection?.kind === "postgres"}
                postgresTransaction={isSql ? postgresTransaction : undefined}
                hasResult={Boolean(exec.result)}
                editorApiRef={editorApiRef}
                shortcutLabel={shortcutLabel}
                hasSql={Boolean(sql.trim())}
                connected={Boolean(connection)}
                isSql={isSql}
                serverOutput={caps.server_output}
                bookmarkCount={bookmarks.normalizedBookmarks.length}
                filePath={filePath}
                fileBusy={file.fileBusy}
                fileRequiresUtf8Copy={fileRequiresUtf8Copy}
                isRunning={exec.isRunning}
                onOpenHistory={() => afterPaint(() => historyRef.current?.open())}
                onOpenSqlStates={connection && isSql ? () => setSqlStatesOpen(true) : undefined}
                onOpenAnalysis={
                  caps.query_language === "redis"
                    ? undefined
                    : () => analysis.openAnalysis(caps.explain ? "plan" : "perf")
                }
                onOpenOutput={() => {
                  setEditorFocus(false);
                  output.setOutputOpen(true);
                }}
                onOpenSave={() => setSaveDialogOpen(true)}
                onOpenSnippets={() => setSnippetDialogOpen(true)}
                onOpenTabSearch={() => setTabSearchOpen(true)}
                onClearBookmarks={() => bookmarks.clearQueryBookmarks(tabId)}
                onFileOpen={() => void file.handleFileOpen()}
                onChooseFileEncoding={file.setEncodingAction}
                onFileSave={(saveAs) => void file.handleFileSave(saveAs)}
                onClearEditor={() => {
                  exec.setResultState(null);
                  exec.setError(null);
                  updateQuerySql(tabId, "");
                }}
              />
            }
          />
        </div>

        {file.encodingAction && (
          <QueryFileEncodingDialog
            action={file.encodingAction}
            dirty={fileDirty}
            initial={file.encodingAction === "reload" ? fileReadEncoding : "auto"}
            onClose={() => file.setEncodingAction(null)}
            onRead={file.applyEncoding}
          />
        )}

        {externalChange && (
          <ExternalChangeBanner
            fileDirty={fileDirty}
            fileBusy={file.fileBusy}
            onReload={() => void file.reloadFromFile()}
            onKeepLocal={() => void file.keepLocal()}
          />
        )}

        <QueryWorkspacePanels
          workspace={workspace}
          workspaceGroup={workspaceGroup}
          editorFocus={editorFocus}
          resultFocus={resultFocus && !editorFocus}
          navigator={
            isSql &&
            connection && (
              <QuerySchemaBrowser
                tables={schema.registry.tables}
                columns={schema.registry.columns}
                kind={connection.kind}
                sql={sql}
                loading={schema.loading}
                error={schema.error}
                waitingForMetadata={schema.waitingForMetadata}
                onRefresh={schema.refresh}
                onInsert={(text) => editorApiRef.current?.insertText(text)}
                onJump={(line, column) => editorApiRef.current?.revealMatch(line, column)}
                onClose={() => workspace.update({ navigatorVisible: false })}
                sessionViews={sessionViews}
                onRemoveSessionView={(name) =>
                  useSessionViewsStore.getState().remove(scopeKey(connection.id, database), name)
                }
              />
            )
          }
          editor={
            <QueryEditorContent
              tabId={tabId}
              extensionEditorId={extensionEditorId}
              sql={sql}
              caps={caps}
              editorApiRef={editorApiRef}
              actions={actions}
              exec={exec}
              cursor={cursor}
              bookmarks={bookmarks}
              registry={schema.registry}
              statusVisible={workspace.statusVisible}
              dialect={connection?.kind}
              dialectLabel={schema.dialectLabel}
              editorSync={editorSync}
              onSave={() => void file.handleFileSave(false)}
              onRunScript={handleRunScript}
              onExplain={showPlan}
              onHistory={toggleHistory}
              onSearchTabs={() => setTabSearchOpen(true)}
            />
          }
          results={
            <QueryResultsContent
              exec={exec}
              kind={connection?.kind}
              statusText={statusText}
              actions={resultActions}
              menuItems={resultMenuItems}
              chart={chart}
              tables={schema.registry.tables}
              maximized={resultFocus && !editorFocus}
              onToggleMaximized={toggleResultFocus}
              compareOpen={compareOpen}
              connectionId={connection?.id ?? null}
              database={database}
              outputTabs={outputTabs}
              outputPanel={
                connection && caps.server_output && output.outputOpen ? (
                  <ServerOutputPanel
                    connectionId={connection.id}
                    enabled={output.outputEnabled}
                    busy={output.outputBusy}
                    onToggle={(next) => void output.handleToggleServerOutput(next)}
                    tabs={outputTabs}
                  />
                ) : null
              }
              formatFix={
                connection &&
                failedInPlace && (
                  <DateFormatFix
                    key={failedInPlace.text}
                    connection={connection}
                    error={failedInPlace.message}
                    source={failedInPlace}
                    script={exec.scriptEntries !== null}
                    onReplace={replaceSql}
                    onRun={runSql}
                  />
                )
              }
              sql={sql}
              names={errorNames}
              onFixWithAi={
                editorAiAvailable ? () => editorApiRef.current?.action("l8db.ai.fix") : undefined
              }
              onRevealError={(marker) => {
                const prefix = sql.slice(0, marker.start);
                const line = prefix.split("\n").length;
                const column = prefix.length - prefix.lastIndexOf("\n");
                editorApiRef.current?.revealMatch(line, column, marker.end - marker.start);
              }}
              onReplaceSql={replaceSql}
            />
          }
        />

        <QueryViewDialogs
          tabId={tabId}
          sql={sql}
          selectedSql={cursor.selectedSql}
          connection={connection}
          database={database}
          caps={caps}
          isRunning={exec.isRunning}
          result={exec.result}
          editorApiRef={editorApiRef}
          saveDialog={{ open: saveDialogOpen, onOpenChange: setSaveDialogOpen }}
          snippetDialog={{ open: snippetDialogOpen, onOpenChange: setSnippetDialogOpen }}
          tabSearch={{ open: tabSearchOpen, onOpenChange: setTabSearchOpen }}
          bind={bind}
          script={script}
          exportState={exportState}
          analysis={analysis}
          explain={explain}
          substitution={substitution.dialog}
        />

        <DmlPreviewDialog
          state={dmlPreview.state}
          kind={connection?.kind}
          connectionName={connection?.name}
          database={database}
          warnThreshold={dmlPreviewWarnThreshold}
          onRun={dmlPreview.run}
          onCancel={dmlPreview.cancel}
          onStop={dmlPreview.stop}
        />

        {caps.multi_target_query && (
          <MultiTargetSheet
            open={multiTargetOpen}
            onOpenChange={setMultiTargetOpen}
            sql={
              multiTargetOpen
                ? resolveQueryRunTarget(
                    sql,
                    cursor.selectedSql,
                    cursor.cursorOffset,
                    workspace.runTarget,
                    connection?.kind,
                    { blankLines, sqlOnly: true },
                  )
                : ""
            }
            connection={connection}
            database={database}
            run={multiTargetRun}
          />
        )}

        <QueryViewDrawers
          connection={connection}
          exec={exec}
          onSelectScriptEntry={script.handleSelectScriptEntry}
          historyRef={historyRef}
          tabId={tabId}
          onReplaceSql={updateQuerySql}
        />
      </motion.div>
    </div>
  );
}
