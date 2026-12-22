import { AnimatePresence, motion } from "motion/react";
import { type ReactNode, useState } from "react";
import { Collapse } from "@/components/motion/collapse";
import { PresenceButton } from "@/components/motion/presence-button";
import { ResultError } from "@/features/query/query-result-table/result-error";
import { QueryResultView } from "@/features/query/query-result-view/query-result-view";
import { QueryResultWorkbench } from "@/features/query/query-result-workbench";
import type { ResultChartBinding } from "@/features/query/result-chart/types";
import { ResultCompareView } from "@/features/query/result-compare/result-compare-view";
import { ResultSnapshots } from "@/features/query/result-snapshots";
import { ResultSnapshotsItem } from "@/features/query/result-snapshots-item";
import type { DatabaseKind, TableInfo } from "@/lib/db";
import { appear, presence } from "@/lib/motion-presets";
import { queryTimingDescription } from "@/lib/query-result-timing";
import type { SqlMarker } from "@/lib/sql-diagnostics";
import { tabStateKey, useTabState } from "@/lib/tab-state";
import { PreviousResultNotice } from "./previous-result-notice";
import { ResultHeader } from "./result-header";
import { ResultMoreMenu } from "./result-more-menu";
import type { QueryExecutionState } from "./use-query-execution-state";

interface QueryResultsContentProps {
  exec: QueryExecutionState;
  kind: DatabaseKind | undefined;
  statusText: string | null;
  actions: ReactNode;
  menuItems?: ReactNode;
  onRevealError: (marker: SqlMarker) => void;
  onReplaceSql?: (start: number, end: number, text: string) => void;
  onFixWithAi?: () => void;
  sql?: string;
  names?: { columns: string[]; tables: string[] };
  chart?: ResultChartBinding;
  tables: TableInfo[];
  maximized: boolean;
  onToggleMaximized: () => void;
  compareOpen: boolean;
  connectionId: string | null;
  database: string | null;
  formatFix?: ReactNode;
  outputTabs?: ReactNode;
  outputPanel?: ReactNode;
}

export function QueryResultsContent({
  exec,
  kind,
  statusText,
  actions,
  menuItems,
  onRevealError,
  onReplaceSql,
  onFixWithAi,
  sql,
  names,
  chart,
  tables,
  maximized,
  onToggleMaximized,
  compareOpen,
  connectionId,
  database,
  formatFix,
  outputTabs,
  outputPanel,
}: QueryResultsContentProps) {
  const { result, isRunning, error, statementError, viewSource, scriptEntries } = exec;
  const statusDetails = result ? queryTimingDescription(result) : undefined;
  const [classicRun, setClassicRun] = useTabState<string | null>(
    tabStateKey(exec.scope, "classicRun"),
    null,
  );
  const [snapshotCompare, setSnapshotCompare] = useTabState<string | null>(
    tabStateKey(exec.scope, "snapshotCompare"),
    null,
  );
  const [snapshotsOpen, setSnapshotsOpen] = useState(false);
  const viewable =
    viewSource !== null && !scriptEntries && result !== null && result.columns.length > 0;
  const showView = viewable && !isRunning && classicRun !== viewSource.runId;
  const showCompare =
    (compareOpen || snapshotCompare) &&
    !isRunning &&
    !error &&
    result !== null &&
    result.columns.length > 0;
  const snapshotRun =
    !isRunning &&
    !error &&
    result?.columns.length &&
    exec.resultOrigin?.connectionId === connectionId &&
    exec.resultOrigin.database === database
      ? { ...exec.resultOrigin, result }
      : null;
  const moreItems = (
    <>
      <ResultSnapshotsItem onSelect={() => setSnapshotsOpen(true)} />
      {menuItems}
    </>
  );
  const resultActions = (
    <>
      <ResultMoreMenu>{moreItems}</ResultMoreMenu>
      {actions}
    </>
  );
  const previousResult = Boolean(error && result?.columns.length);
  const showResultHeader = !result || isRunning || result.columns.length === 0;
  if (outputPanel) return outputPanel;
  return (
    <>
      <ResultSnapshots
        open={snapshotsOpen}
        onOpenChange={setSnapshotsOpen}
        run={snapshotRun}
        connectionId={connectionId}
        database={database}
        onCompare={(baseline, name) => {
          exec.setRuns({ baseline, latest: snapshotRun, pinned: true });
          setSnapshotCompare(name);
        }}
      />
      <div className="shrink-0 bg-muted/20 px-2 empty:hidden">{outputTabs}</div>
      {showResultHeader && (
        <ResultHeader
          isRunning={isRunning}
          error={error}
          result={result}
          statusText={statusText}
          statusDetails={statusDetails}
          actions={resultActions}
        />
      )}

      <Collapse open={Boolean(statementError)} className="shrink-0">
        <AnimatePresence initial={false}>
          {statementError && (
            <motion.p
              key="presence"
              {...presence("rise")}
              className="border-b px-3 py-1.5 text-xs text-amber-600 dark:text-amber-400"
            >
              {statementError}
            </motion.p>
          )}
        </AnimatePresence>
      </Collapse>

      <AnimatePresence initial={false}>
        {error && !isRunning && previousResult && (
          <motion.div
            key="presence"
            {...appear("rise")}
            className="max-h-48 shrink-0 overflow-auto border-b"
          >
            {formatFix}
            <ResultError
              error={error}
              kind={kind}
              source={exec.editorError}
              sql={sql}
              columns={names?.columns}
              tables={names?.tables}
              onReveal={onRevealError}
              onReplace={onReplaceSql}
              onFixWithAi={onFixWithAi}
            />
          </motion.div>
        )}
      </AnimatePresence>
      {previousResult && !isRunning && (
        <PreviousResultNotice sql={exec.executedSql} at={exec.resultOrigin?.at ?? null} />
      )}
      <AnimatePresence initial={false}>
        {snapshotCompare && !isRunning && !error && (
          <PresenceButton
            key="presence"
            exit={false}
            variant="ghost"
            size="sm"
            className="h-7 shrink-0 self-start text-xs"
            aria-label="Ergebnisstand-Vergleich schließen"
            onClick={() => setSnapshotCompare(null)}
          >
            Vergleich „{snapshotCompare}“ schließen
          </PresenceButton>
        )}
      </AnimatePresence>
      <div className="min-h-0 flex-1">
        {error && !isRunning && !previousResult ? (
          <div className="flex h-full flex-col">
            {formatFix}
            <div className="min-h-0 flex-1">
              <ResultError
                error={error}
                kind={kind}
                source={exec.editorError}
                sql={sql}
                columns={names?.columns}
                tables={names?.tables}
                onReveal={onRevealError}
                onReplace={onReplaceSql}
                onFixWithAi={onFixWithAi}
              />
            </div>
          </div>
        ) : showCompare ? (
          <ResultCompareView
            scope={exec.scope}
            result={result}
            runs={exec.runs}
            onRunsChange={exec.setRuns}
            connectionId={connectionId}
            database={database}
            actions={resultActions}
            maximized={maximized}
            onToggleMaximized={onToggleMaximized}
          />
        ) : showView && viewSource && result ? (
          <QueryResultView
            key={viewSource.runId}
            text={viewSource.text}
            runId={viewSource.runId}
            result={result}
            tables={tables}
            statusText={statusText}
            statusDetails={statusDetails}
            actions={actions}
            menuItems={moreItems}
            chart={previousResult ? undefined : chart}
            maximized={maximized}
            onToggleMaximized={onToggleMaximized}
            onShowClassic={() => setClassicRun(viewSource.runId)}
          />
        ) : (
          <QueryResultWorkbench
            key={exec.scope}
            stateKey={tabStateKey(exec.scope, "resultView")}
            result={result}
            isLoading={isRunning}
            error={previousResult ? null : error}
            kind={kind}
            statusText={statusText}
            statusDetails={statusDetails}
            actions={actions}
            menuItems={moreItems}
            chart={previousResult ? undefined : chart}
            previous={previousResult}
          />
        )}
      </div>
    </>
  );
}
