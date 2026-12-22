import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  type BindParamRef,
  type BindParamValue,
  buildParameterizedQuery,
  editorBindParams,
  inlineBindValues,
  type ParameterizedQuery,
} from "@/lib/bind-params";
import { confirmSqlExecution, type QueryResult } from "@/lib/db";
import { beginQueryEvent } from "@/lib/discovery/events";
import { ROW_COUNT_CAP } from "@/lib/queries";
import { invalidateAfterSql } from "@/lib/query-client";
import { beginQueryCompletion } from "@/lib/query-completion";
import { useQueryHistoryStore } from "@/lib/query-history";
import { queryCountSql, readCount, viewableSelect } from "@/lib/query-result-view";
import { enableOracleOutput } from "@/lib/server-output";
import { locateText } from "@/lib/sql-diagnostics";
import { runsOneStatementPerCall, splitSqlStatements } from "@/lib/sql-statements";
import {
  type AskVariables,
  askMissingVariables,
  substitute,
  substitutionSession,
} from "@/lib/sql-statements/sqlplus";
import { effectiveConnectionString } from "@/lib/ssh";
import { useTableTabs } from "@/lib/table-tabs";
import { recordUserQueryOutcome } from "@/lib/telemetry";
import { recordSuccessfulSql } from "@/lib/workbench/sql-states";

import { executeSqlWithTransactions } from "./execute-sql";
import { rowCountOf, withCreateNotice } from "./result-text";
import type { QueryViewCapabilities, QueryViewConnection } from "./types";
import type { EditorCursorState } from "./use-editor-cursor-state";
import type { QueryExecutionState } from "./use-query-execution-state";

interface UseRunSqlParams {
  tabId: string;
  sql: string;
  connection: QueryViewConnection;
  database: string | null;
  caps: QueryViewCapabilities;
  exec: QueryExecutionState;
  cursor: EditorCursorState;
  markQueryTabExecuted: (tabId: string, sql: string) => void;
  setEditorFocus: (focus: boolean) => void;
  collectOutput: (reveal?: boolean) => Promise<void>;
  runMultiStatement: (text: string) => Promise<void>;
  askVariables: AskVariables;
  confirmPreview: (sql: string, bound?: boolean) => Promise<boolean>;
}

export function useRunSql({
  tabId,
  sql: tabSql,
  connection,
  database,
  caps,
  exec,
  cursor,
  markQueryTabExecuted,
  setEditorFocus,
  collectOutput,
  runMultiStatement,
  askVariables,
  confirmPreview,
}: UseRunSqlParams) {
  const queryClient = useQueryClient();
  const recordHistory = useQueryHistoryStore((state) => state.record);
  const [bindDialogOpen, setBindDialogOpen] = useState(false);
  const [bindRefs, setBindRefs] = useState<BindParamRef[]>([]);
  const [bindPendingSql, setBindPendingSql] = useState<string | null>(null);
  const [bindValues, setBindValues] = useState<Record<string, BindParamValue>>({});
  const [lastRun, setLastRun] = useState<{
    result: QueryResult;
    sql: string;
    bound?: ParameterizedQuery;
    recoverySql: string;
  } | null>(null);
  const {
    runningRef,
    setIsRunning,
    setRunningSql,
    setActiveJobId,
    setScriptEntries,
    setScriptActiveIndex,
    setError,
    setErrorSource,
    setResultState,
    setExecutedSql,
    setViewSource,
    recordRun,
  } = exec;
  const { editorSqlRef, cursorOffsetRef } = cursor;

  const prepareSql = useCallback(
    async (text: string): Promise<string | null> => {
      if (connection?.kind !== "oracle") return text;
      const split = splitSqlStatements(text, connection.kind);
      if (split.statements.length !== 1 || split.commands.length > 0) return text;
      const session = substitutionSession(`${tabId}:${connection.id}`);
      const answers = await askMissingVariables([{ kind: "sql", text }], session, askVariables);
      return answers ? substitute(text, session.state, answers).text : null;
    },
    [connection?.kind, connection?.id, tabId, askVariables],
  );

  const runSql = useCallback(
    async (
      text: string,
      bound?: ParameterizedQuery,
      skipBind = false,
      previewed = false,
      recoverySql = text,
      rowLimit?: number | null,
    ) => {
      let sql = text;
      if (!connection || !sql.trim() || runningRef.current) return;
      const split =
        !bound && runsOneStatementPerCall(connection.kind)
          ? splitSqlStatements(sql, connection.kind)
          : null;
      if (split && (split.statements.length > 1 || split.commands.length > 0)) {
        if (!previewed && !(await confirmPreview(sql))) return;
        await runMultiStatement(sql);
        return;
      }
      if (!bound && !skipBind && !previewed) {
        const prepared = await prepareSql(sql);
        if (prepared === null) return;
        sql = prepared;
      }
      if (
        !bound &&
        !skipBind &&
        caps.query_language !== "redis" &&
        caps.query_language !== "json"
      ) {
        const refs = editorBindParams(sql, connection?.kind);
        if (refs.length > 0) {
          setBindValues((previous) => {
            const next: Record<string, BindParamValue> = {};
            for (const ref of refs) {
              next[ref.name] = previous[ref.name] ?? { type: "text", value: "" };
            }
            return next;
          });
          setBindRefs(refs);
          setBindPendingSql(sql);
          setBindDialogOpen(true);
          return;
        }
      }
      if (!previewed && !(await confirmPreview(sql, Boolean(bound)))) return;
      if (runningRef.current) return;
      setEditorFocus(false);
      const currentTab = useTableTabs
        .getState()
        .tabs.find((tab) => tab.kind === "query" && tab.id === tabId);
      if (currentTab?.kind === "query" && currentTab.sql === text) {
        markQueryTabExecuted(tabId, sql);
      }
      runningRef.current = true;
      setIsRunning(true);
      setRunningSql(sql);
      setActiveJobId(null);
      setScriptEntries(null);
      setScriptActiveIndex(null);
      setError(null);
      const startedAt = performance.now();
      let finishEvent: ((ok: boolean) => void) | undefined;
      const finishHistory = (outcome: { rowCount: number | null; error: string | null }) => {
        recordUserQueryOutcome(connection.kind, outcome.error, performance.now() - startedAt);
        finishEvent?.(!outcome.error);
        recordHistory({
          connectionId: connection.id,
          database: database ?? null,
          sql,
          durationMs: Math.round(performance.now() - startedAt),
          rowCount: outcome.rowCount,
          error: outcome.error ? outcome.error.slice(0, 500) : null,
        });
      };
      const setResult = (res: QueryResult | null) => setResultState(withCreateNotice(res, sql));
      let executionStarted = false;
      let revealOutput = false;
      let finishNotification: ReturnType<typeof beginQueryCompletion> | undefined;
      try {
        await confirmSqlExecution(
          connection.kind,
          effectiveConnectionString(connection),
          sql,
          database ?? undefined,
          undefined,
          connection.id,
        );
        executionStarted = true;
        await enableOracleOutput(
          connection.kind,
          effectiveConnectionString(connection),
          connection.id,
          database ?? undefined,
        );
        finishEvent = beginQueryEvent(sql, connection.kind);
        finishNotification = beginQueryCompletion();
        const res = await executeSqlWithTransactions({
          connection,
          database,
          sql,
          bound,
          transactionsCapable: caps.transactions,
          onJob: setActiveJobId,
          rowLimit,
          noTimeLimit: true,
        });
        void recordSuccessfulSql(connection.id, database, tabId, recoverySql).catch((error) =>
          toast.error("Erfolgreicher SQL-Stand konnte nicht gespeichert werden", {
            description: String(error),
          }),
        );
        setExecutedSql(sql);
        const viewText =
          !bound && res.columns.length > 0 ? viewableSelect(sql, connection.kind) : null;
        setViewSource(viewText ? { text: viewText, runId: crypto.randomUUID() } : null);
        setResult(res);
        setLastRun(res.autoLimit ? { result: res, sql, bound, recoverySql } : null);
        revealOutput = res.columns.length === 0;
        if (res.columns.length > 0)
          recordRun({
            result: res,
            sql,
            at: Date.now(),
            connectionId: connection.id,
            database: database ?? null,
          });
        finishHistory({ rowCount: rowCountOf(res), error: null });
        finishNotification("success");
      } catch (err) {
        const message = String(err);
        setError(message);
        const base = locateText(editorSqlRef.current, sql, cursorOffsetRef.current);
        setErrorSource(base === null ? null : { text: sql, base });
        finishNotification?.(
          /abgebrochen|cancelled|canceled/i.test(message) ? "cancelled" : "error",
        );
        finishHistory({ rowCount: null, error: message });
      } finally {
        await collectOutput(revealOutput);
        if (executionStarted) await invalidateAfterSql(queryClient, connection.id, database, sql);
        runningRef.current = false;
        setIsRunning(false);
      }
    },
    [
      connection,
      database,
      markQueryTabExecuted,
      recordHistory,
      caps.transactions,
      caps.query_language,
      queryClient,
      collectOutput,
      tabId,
      runningRef,
      setIsRunning,
      setRunningSql,
      setActiveJobId,
      setScriptEntries,
      setScriptActiveIndex,
      setError,
      setErrorSource,
      setResultState,
      setExecutedSql,
      setViewSource,
      recordRun,
      editorSqlRef,
      cursorOffsetRef,
      setEditorFocus,
      runMultiStatement,
      prepareSql,
      confirmPreview,
    ],
  );

  const autoRun = useTableTabs((state) => {
    const tab = state.tabs.find((t) => t.kind === "query" && t.id === tabId);
    return tab?.kind === "query" ? Boolean(tab.autoRun) : false;
  });
  useEffect(() => {
    if (!autoRun || !connection) return;
    useTableTabs.setState((state) => ({
      tabs: state.tabs.map((t) =>
        t.kind === "query" && t.id === tabId ? { ...t, autoRun: undefined } : t,
      ),
    }));
    void runSql(tabSql);
  }, [autoRun, connection, runSql, tabSql, tabId]);

  const handleBindConfirm = useCallback(() => {
    const pending = bindPendingSql;
    if (!pending) return;
    setBindDialogOpen(false);
    setBindPendingSql(null);
    if (caps.bind_parameters) {
      void runSql(pending, buildParameterizedQuery(pending, bindValues, connection?.kind));
    } else {
      markQueryTabExecuted(tabId, pending);
      void runSql(
        inlineBindValues(pending, bindValues, connection?.kind),
        undefined,
        true,
        false,
        pending,
      );
    }
  }, [
    bindPendingSql,
    bindValues,
    markQueryTabExecuted,
    runSql,
    caps.bind_parameters,
    tabId,
    connection?.kind,
  ]);

  const unlimited = useMemo(() => {
    if (!connection || !lastRun) return null;
    const { result, sql, bound, recoverySql } = lastRun;
    const read = (
      statement: string,
      onJob: (id: string) => void,
      params?: ParameterizedQuery,
      noTimeLimit = false,
    ) =>
      executeSqlWithTransactions({
        connection,
        database,
        sql: statement,
        bound: params,
        transactionsCapable: caps.transactions,
        onJob,
        rowLimit: null,
        noTimeLimit,
      });
    return {
      result,
      exceedsWarnLimit: async () => {
        const view = bound ? null : viewableSelect(sql, connection.kind);
        if (!view) return false;
        const counted = await read(
          queryCountSql(view, connection.kind, result.columns, "", ROW_COUNT_CAP),
          () => undefined,
        ).catch(() => null);
        return counted ? readCount(counted.rows) > ROW_COUNT_CAP : false;
      },
      run: () => runSql(sql, bound, true, true, recoverySql, null),
      load: (onJob: (id: string) => void) => read(sql, onJob, bound, true),
    };
  }, [connection, database, caps.transactions, lastRun, runSql]);

  return {
    runSql,
    prepareSql,
    unlimited,
    bind: {
      open: bindDialogOpen,
      sql: bindPendingSql ?? "",
      onOpenChange: (open: boolean) => {
        setBindDialogOpen(open);
        if (!open) setBindPendingSql(null);
      },
      refs: bindRefs,
      values: bindValues,
      onValuesChange: setBindValues,
      onConfirm: handleBindConfirm,
      onSkip: () => {
        const pending = bindPendingSql;
        setBindDialogOpen(false);
        setBindPendingSql(null);
        if (pending) void runSql(pending, undefined, true);
      },
    },
  };
}
