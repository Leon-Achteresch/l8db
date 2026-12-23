import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  type AutoRefreshConditions,
  autoRefreshPauseReason,
  shouldAutoRefresh,
  useAutoRefreshStore,
} from "@/lib/auto-refresh";
import { useTransactionStore } from "@/lib/transactions";
import type { EditingCell, FkPickerCell, InspectCell } from "../data-table-types";
import { startVisibleInterval } from "./visible-interval";

type Options = {
  stateKey: string | undefined;
  connection: { id: string } | null | undefined;
  onRefresh: (() => void | Promise<void>) | undefined;
  hasDraft: boolean;
  editingCell: EditingCell | null;
  inspectCell: InspectCell | null;
  fkPickerCell: FkPickerCell | null;
  isSaving: boolean;
  isFetching: boolean;
};

export function useAutoRefresh({
  stateKey,
  connection,
  onRefresh,
  hasDraft,
  editingCell,
  inspectCell,
  fkPickerCell,
  isSaving,
  isFetching,
}: Options) {
  const [localMs, setLocalMs] = useState(0);
  const storedMs = useAutoRefreshStore((state) => (stateKey ? state.intervals[stateKey] : 0));
  const autoRefreshMs = stateKey ? (storedMs ?? 0) : localMs;
  const setAutoRefreshMs = useCallback(
    (ms: number) => {
      if (stateKey) useAutoRefreshStore.getState().setIntervalMs(stateKey, ms);
      else setLocalMs(ms);
    },
    [stateKey],
  );
  const hasOpenTransaction = useTransactionStore((state) =>
    connection ? state.transactions.some((tx) => tx.connectionId === connection.id) : false,
  );

  const autoRefreshConditions: AutoRefreshConditions = {
    intervalMs: autoRefreshMs,
    isTabVisible: true,
    isWindowVisible: true,
    isEditing: hasDraft || editingCell !== null || inspectCell !== null || fkPickerCell !== null,
    isSaving,
    isFetching,
    hasOpenTransaction,
  };

  const autoRefreshRef = useRef(autoRefreshConditions);
  autoRefreshRef.current = autoRefreshConditions;
  const autoRefreshPause = autoRefreshPauseReason(autoRefreshConditions);

  useEffect(() => {
    if (!onRefresh || autoRefreshMs <= 0) return;
    return startVisibleInterval(autoRefreshMs, () => {
      if (!shouldAutoRefresh(autoRefreshRef.current)) return;
      void Promise.resolve(onRefresh()).catch((err) => {
        toast.error(typeof err === "string" ? err : String(err));
      });
    });
  }, [onRefresh, autoRefreshMs]);
  return { autoRefreshMs, setAutoRefreshMs, autoRefreshPause };
}
