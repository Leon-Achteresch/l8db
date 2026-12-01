import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { queryErrorMessage } from "@/lib/connection-url";
import { useConnectionsStore, useReadOnlyConnection } from "@/lib/connections";
import {
  type ActionRow,
  actionKey,
  actionProblem,
  actionSql,
  type DashboardAction,
  fixedParams,
  formProblems,
  initialValues,
  templateProblem,
  useActionApprovals,
} from "@/lib/dashboards";
import { executeQuery, type QueryResult } from "@/lib/db";
import { deriveDmlPreview, isDmlPreviewUnavailable, runDmlPreview } from "@/lib/dml-preview";
import { dmlPreviewExecutor } from "@/lib/dml-preview/executor";
import { supports } from "@/lib/providers";
import { useSettingsStore } from "@/lib/settings";
import { effectiveConnectionString } from "@/lib/ssh";
import { useDashboardScope } from "./dashboard-scope";

export const PREVIEW_ROWS = 5;

export type ActionPreview =
  | { status: "ready"; count: number | null; sample: QueryResult }
  | { status: "skipped"; reason: string };

export function useActionRun({
  action,
  row,
  connectionId,
  database,
  onDone,
}: {
  action: DashboardAction;
  row: ActionRow | null;
  connectionId: string;
  database: string | null;
  onDone: () => void;
}) {
  const scope = useDashboardScope();
  const queryClient = useQueryClient();
  const connection = useConnectionsStore(
    (state) => state.connections.find((entry) => entry.id === connectionId) ?? null,
  );
  const readOnly = useReadOnlyConnection();
  const kind = connection?.kind ?? null;
  const fixed = useMemo(() => fixedParams(action, row, kind), [action, row, kind]);
  const editable = (action.params ?? []).filter((param) => !fixed.has(param.name));
  const [values, setValues] = useState(() => initialValues(action, row));
  const [step, setStep] = useState<"form" | "review">(editable.length ? "form" : "review");
  const problems = formProblems(action, values);
  const sql = actionSql(action, values, scope, kind, row);
  const problem = templateProblem(action, scope.variables, kind) ?? actionProblem(sql, kind);
  const key = actionKey(connectionId, database, action);
  const approved = useActionApprovals((state) => Object.hasOwn(state.approved, key));
  const preview = useQuery({
    queryKey: ["dashboard-action-preview", connectionId, database, sql],
    enabled: step === "review" && approved && !readOnly && !problem && Boolean(connection),
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }): Promise<ActionPreview> => {
      if (!connection) throw new Error("Keine Verbindung");
      const derived = deriveDmlPreview(sql, connection.kind, PREVIEW_ROWS);
      if (!derived) return { status: "skipped", reason: "Legt neue Zeilen an." };
      if (derived.status === "unavailable") return { status: "skipped", reason: derived.reason };
      if (!supports(connection, "dml_preview"))
        return { status: "skipped", reason: "Keine Vorschau für diese Datenbank." };
      const settings = useSettingsStore.getState();
      try {
        const outcome = await runDmlPreview(
          derived,
          dmlPreviewExecutor(
            connection,
            database,
            settings.dmlPreviewTimeout,
            settings.dmlPreviewLockTimeout,
          ),
          { signal },
        );
        return { status: "ready", count: outcome.count, sample: outcome.sample };
      } catch (error) {
        if (isDmlPreviewUnavailable(error))
          return { status: "skipped", reason: queryErrorMessage(error) ?? "Keine Vorschau" };
        throw error;
      }
    },
  });
  const run = useMutation({
    mutationFn: async () => {
      if (!connection) throw new Error("Keine Verbindung");
      return executeQuery(
        connection.kind,
        effectiveConnectionString(connection),
        sql,
        database ?? undefined,
        { connectionId: connection.id },
      );
    },
    onSuccess: (result) => {
      const count = result.rows_affected;
      toast.success(
        count === null || count === undefined
          ? `${action.name} ausgeführt`
          : `${action.name}: ${count} ${count === 1 ? "Zeile" : "Zeilen"}`,
      );
      void queryClient.invalidateQueries({ queryKey: ["dashboard-data", connectionId] });
      onDone();
    },
  });
  return {
    sql,
    problem,
    problems,
    values,
    setValue: (name: string, value: string) =>
      setValues((current) => ({ ...current, [name]: value })),
    fixed,
    editable,
    step,
    setStep,
    approved,
    approve: () => useActionApprovals.getState().approve(key),
    readOnly,
    preview,
    run,
  };
}
