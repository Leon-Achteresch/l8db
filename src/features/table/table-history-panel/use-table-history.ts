import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useActiveConnection } from "@/lib/connections";
import {
  cancelExecution,
  compareTableSnapshots,
  createTableSnapshot,
  deleteTableSnapshot,
  listTableSnapshots,
  type TableSnapshotDiff,
  type TableSnapshotMeta,
  type TableSnapshotProgress,
  type TableSnapshotScope,
  tableSnapshotRestoreSql,
} from "@/lib/db";
import { useActiveDatabase } from "@/lib/db-selection";
import { errorMessageOf } from "@/lib/error-details";
import { effectiveConnectionString } from "@/lib/ssh";
import { CURRENT_STATE, connectionServer, orderSnapshots } from "@/lib/table-history";
import { useTableTabs } from "@/lib/table-tabs";

interface Job {
  id: string;
  task: "create" | "compare";
  rows: number;
  cancelling: boolean;
}

export interface TableComparison {
  older: TableSnapshotMeta;
  newer: TableSnapshotMeta;
  target: string;
  diff: TableSnapshotDiff;
}

export function useTableHistory(schema: string, table: string) {
  const connection = useActiveConnection();
  const database = useActiveDatabase();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [job, setJob] = useState<Job | null>(null);
  const [comparison, setComparison] = useState<TableComparison | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef<{ id: string; cancelled: boolean } | null>(null);
  const temporary = useRef<string | null>(null);

  const connectionId = connection?.id ?? "";
  const scope = useMemo<TableSnapshotScope>(
    () => ({ connectionId, database, schema, table }),
    [connectionId, database, schema, table],
  );
  const queryKey = useMemo(() => ["table-snapshots", scope], [scope]);
  const list = useQuery({
    queryKey,
    queryFn: () => listTableSnapshots(scope),
    enabled: Boolean(connectionId),
  });

  const dropTemporary = useCallback(() => {
    const id = temporary.current;
    temporary.current = null;
    if (id) void deleteTableSnapshot(id).catch(() => undefined);
  }, []);

  const cancel = useCallback(() => {
    const current = running.current;
    if (!current || current.cancelled) return;
    current.cancelled = true;
    setJob((value) => value && { ...value, cancelling: true });
    void cancelExecution(current.id).catch(() => undefined);
  }, []);

  const scopeKey = JSON.stringify(scope);
  useEffect(() => {
    void scopeKey;
    setComparison(null);
    setError(null);
    return () => {
      cancel();
      dropTemporary();
    };
  }, [scopeKey, cancel, dropTemporary]);

  const run = async (
    task: Job["task"],
    work: (state: { id: string; cancelled: boolean }) => Promise<void>,
  ) => {
    if (running.current) return;
    const state = { id: crypto.randomUUID(), cancelled: false };
    running.current = state;
    setError(null);
    setJob({ id: state.id, task, rows: 0, cancelling: false });
    const unlisten = await listen<TableSnapshotProgress>(
      "table-snapshot-progress",
      ({ payload }) => {
        if (payload.jobId === state.id)
          setJob((value) => value && { ...value, rows: payload.rows });
      },
    ).catch(() => undefined);
    try {
      if (!state.cancelled) await work(state);
    } catch (cause) {
      if (!state.cancelled) setError(errorMessageOf(cause));
    } finally {
      unlisten?.();
      running.current = null;
      setJob(null);
    }
  };

  const capture = (state: { id: string }, name: string, isTemporary: boolean) => {
    if (!connection) throw new Error("Keine Verbindung aktiv.");
    return createTableSnapshot(
      connection.kind,
      effectiveConnectionString(connection),
      { scope, name, temporary: isTemporary, server: connectionServer(connection) },
      { jobId: state.id },
    );
  };

  const create = (name: string, onDone: () => void) =>
    run("create", async (state) => {
      const saved = await capture(state, name, false);
      if (state.cancelled) {
        await deleteTableSnapshot(saved.id);
        return;
      }
      onDone();
      await queryClient.invalidateQueries({ queryKey });
    });

  const compare = (base: TableSnapshotMeta, target: string) =>
    run("compare", async (state) => {
      setComparison(null);
      dropTemporary();
      let other = list.data?.snapshots.find((entry) => entry.id === target);
      if (target === CURRENT_STATE) {
        other = await capture(state, "Aktueller Stand", true);
        if (state.cancelled) {
          await deleteTableSnapshot(other.id);
          return;
        }
        temporary.current = other.id;
      }
      if (!other) throw new Error("Der Schnappschuss ist nicht mehr vorhanden.");
      const [older, newer] = orderSnapshots(base, other);
      const diff = await compareTableSnapshots(older.id, newer.id, { jobId: state.id });
      if (!state.cancelled) setComparison({ older, newer, target, diff });
    });

  const remove = async (id: string) => {
    try {
      await deleteTableSnapshot(id);
      if (comparison?.older.id === id || comparison?.newer.id === id) setComparison(null);
    } catch (cause) {
      toast.error(errorMessageOf(cause));
    }
    await queryClient.invalidateQueries({ queryKey });
  };

  const openRestoreSql = async () => {
    if (!comparison) return;
    try {
      const { sql } = await tableSnapshotRestoreSql(comparison.older.id, comparison.newer.id);
      const id = useTableTabs.getState().openQueryTabWithSql(sql, `Zurückdrehen: ${table}`);
      void navigate({ to: "/query/$id", params: { id } });
    } catch (cause) {
      toast.error(errorMessageOf(cause));
    }
  };

  return { list, job, comparison, error, create, compare, cancel, remove, openRestoreSql };
}
