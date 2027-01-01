import { useHotkey } from "@tanstack/react-hotkeys";
import { useCallback, useMemo, useState } from "react";
import { toast } from "sonner";

import type { ScriptRunEntry } from "@/features/query/script-result-list";
import type { QueryResult } from "@/lib/db";
import { useHotkeyAction, useResolvedHotkey } from "@/lib/hotkeys";
import { inFront } from "@/lib/open-layers";
import {
  EMPTY_RESULT_RUNS,
  nextResultRuns,
  type ResultRun,
  type ResultRuns,
} from "@/lib/result-compare";
import {
  queryTabScope,
  readTabState,
  tabStateKey,
  useTabState,
  writeTabState,
} from "@/lib/tab-state";
import { cancelTask, updateTask, useTasksStore } from "@/lib/tasks";
import { useWorkspacePane } from "@/lib/workspace-pane";

export function useQueryExecutionState(tabId: string) {
  const scope = queryTabScope(tabId);
  const key = (field: string) => tabStateKey(scope, field);
  const [result, setResultState] = useTabState<QueryResult | null>(key("result"), null);
  const [error, setError] = useTabState<string | null>(key("error"), null);
  const [executedSql, setExecutedSql] = useTabState(key("executedSql"), "");
  const [viewSource, setViewSource] = useTabState<{ text: string; runId: string } | null>(
    key("viewSource"),
    null,
  );
  const [errorSource, setErrorSource] = useTabState<{ text: string; base: number } | null>(
    key("errorSource"),
    null,
  );
  const [isRunning, setIsRunning] = useTabState(key("running"), false);
  const [isChecking, setIsChecking] = useState(false);
  const [activeJobId, setJobId] = useTabState<string | null>(key("activeJobId"), null);
  const setActiveJobId = useCallback(
    (id: string | null) => {
      if (id) updateTask(id, { tabId });
      setJobId(id);
    },
    [setJobId, tabId],
  );
  const [runningSql, setRunningSql] = useTabState(key("runningSql"), "");
  const activeJob = useTasksStore((state) => state.tasks.find((task) => task.id === activeJobId));
  const stopActiveJob = useCallback(() => {
    if (activeJobId) void cancelTask(activeJobId).catch((failure) => toast.error(String(failure)));
  }, [activeJobId]);
  const pane = useWorkspacePane();
  const canCancel = Boolean(activeJob?.cancellable);
  useHotkeyAction("query.cancel", stopActiveJob, canCancel && activeJob?.status !== "cancelling");
  const cancelHotkey = useResolvedHotkey("query.cancel");
  useHotkey(cancelHotkey, stopActiveJob, {
    enabled: canCancel && (pane === null || pane.focused) && inFront,
    ignoreInputs: false,
  });
  const runningKey = key("running");
  const runningRef = useMemo(
    () => ({
      get current() {
        return readTabState<boolean>(runningKey) ?? false;
      },
      set current(value: boolean) {
        writeTabState(runningKey, value);
      },
    }),
    [runningKey],
  );
  const editorError = useMemo(
    () => (error && errorSource ? { message: error, ...errorSource } : null),
    [error, errorSource],
  );
  const [statementRange, setStatementRange] = useState<{ start: number; end: number } | null>(null);
  const [statementError, setStatementError] = useState<string | null>(null);
  const [scriptEntries, setScriptEntries] = useTabState<ScriptRunEntry[] | null>(
    key("scriptEntries"),
    null,
  );
  const [scriptActiveIndex, setScriptActiveIndex] = useTabState<number | null>(
    key("scriptActiveIndex"),
    null,
  );
  const [scriptNote, setScriptNote] = useTabState(key("scriptNote"), "");
  const [runs, setRuns] = useTabState<ResultRuns>(key("runs"), EMPTY_RESULT_RUNS);
  const [resultOrigin, setResultOrigin] = useTabState<{
    sql: string;
    at: number;
    connectionId: string;
    database: string | null;
  } | null>(key("resultOrigin"), null);
  const recordRun = useCallback(
    (run: ResultRun) => {
      setResultOrigin({
        sql: run.sql,
        at: run.at,
        connectionId: run.connectionId,
        database: run.database,
      });
      setRuns((current) => nextResultRuns(current, run));
    },
    [setRuns, setResultOrigin],
  );

  return {
    scope,
    result,
    setResultState,
    executedSql,
    setExecutedSql,
    viewSource,
    setViewSource,
    error,
    setError,
    setErrorSource,
    isRunning,
    setIsRunning,
    runningSql,
    setRunningSql,
    isChecking,
    setIsChecking,
    setActiveJobId,
    activeJob,
    stopActiveJob,
    runningRef,
    editorError,
    statementRange,
    setStatementRange,
    statementError,
    setStatementError,
    scriptEntries,
    setScriptEntries,
    scriptActiveIndex,
    setScriptActiveIndex,
    scriptNote,
    setScriptNote,
    runs,
    setRuns,
    recordRun,
    resultOrigin,
    setResultOrigin,
  };
}

export type QueryExecutionState = ReturnType<typeof useQueryExecutionState>;
