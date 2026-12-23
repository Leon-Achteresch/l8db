import { useEffect } from "react";
import { toast } from "sonner";
import { useWriteModeStore } from "@/lib/environments-core";
import { finishManagedTransaction } from "@/lib/managed-transactions";
import { useSettingsStore } from "@/lib/settings";
import { useTransactionStore } from "@/lib/transactions";

export const EXPIRY_RECHECK_MS = 60_000;

function endWriteMode(connectionId: string) {
  if (!(connectionId in useWriteModeStore.getState().unlockedUntil)) return;
  useWriteModeStore.getState().lock(connectionId);
  toast.info("Schreibmodus für Produktion beendet.");
  if (!useSettingsStore.getState().productionAutoRollback) return;
  for (const tx of useTransactionStore
    .getState()
    .transactions.filter((entry) => entry.connectionId === connectionId)) {
    void finishManagedTransaction(tx.txId, false)
      .then(() => toast.warning("Offene Produktions-Transaktion automatisch zurückgerollt."))
      .catch((error) => toast.error(String(error)));
  }
}

export function scheduleWriteModeExpiry(
  unlockedUntil: Record<string, number>,
  expire: (connectionId: string) => void,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    const now = Date.now();
    let next = Number.POSITIVE_INFINITY;
    for (const [connectionId, until] of Object.entries(unlockedUntil)) {
      if (until <= now) expire(connectionId);
      else next = Math.min(next, until - now);
    }
    if (next !== Number.POSITIVE_INFINITY)
      timer = setTimeout(check, Math.min(next, EXPIRY_RECHECK_MS));
  };
  check();
  return () => clearTimeout(timer);
}

export function useWriteModeExpiry() {
  const unlockedUntil = useWriteModeStore((state) => state.unlockedUntil);
  useEffect(() => scheduleWriteModeExpiry(unlockedUntil, endWriteMode), [unlockedUntil]);
}
