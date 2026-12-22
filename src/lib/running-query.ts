import type { QueryHistoryEntry } from "@/lib/query-history";
import type { AppTask, StuckReason } from "@/lib/tasks";

export const RUNTIME_VISIBLE_AFTER_MS = 2000;
export const TRANSACTION_KEPT =
  "Abfrage vom Benutzer abgebrochen; die Transaktion ist unverändert.";
export const TRANSACTION_LOST = "ganze Transaktion zurückgerollt";
const MINUTE_MS = 60_000;
const MAX_SEGMENTS = 30;

export const STUCK_TEXT: Record<StuckReason, string> = {
  privileges: "Dein Datenbankbenutzer darf die Sitzung nicht beenden.",
  transaction: "Deine Transaktion ist noch offen, deshalb wird die Sitzung nicht beendet.",
  unresponsive: "Die Datenbank antwortet nicht.",
};

export function lastDuration(
  entries: readonly QueryHistoryEntry[],
  connectionId: string | null,
  sql: string,
): number | null {
  if (!connectionId || !sql) return null;
  const match = entries.find(
    (entry) =>
      entry.connectionId === connectionId &&
      entry.sql === sql &&
      !entry.error &&
      entry.durationMs !== null,
  );
  return match?.durationMs ?? null;
}

export function runtimeSegments(elapsedMs: number, lastMs: number): number[] {
  const minutes = Math.max(1, Math.ceil(lastMs / MINUTE_MS));
  const step = Math.ceil(minutes / MAX_SEGMENTS) * MINUTE_MS;
  return Array.from({ length: Math.ceil((minutes * MINUTE_MS) / step) }, (_, index) =>
    Math.min(1, Math.max(0, (elapsedMs - index * step) / step)),
  );
}

export type CancelOutcome = "killed" | "cancelled";

export function cancelOutcome(
  task: Pick<AppTask, "status" | "cancelledAt" | "error"> | undefined,
): CancelOutcome | null {
  if (task?.status !== "cancelled" || !task.cancelledAt) return null;
  return /Sitzung wurde beendet/.test(task.error ?? "") ? "killed" : "cancelled";
}
