import { CircleSlashIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { DatabaseKind } from "@/lib/db";
import { formatElapsed } from "@/lib/format-elapsed";
import { finishManagedTransaction } from "@/lib/managed-transactions";
import { type CancelOutcome, TRANSACTION_LOST } from "@/lib/running-query";
import type { AppTask } from "@/lib/tasks";
import { useTransactionStore } from "@/lib/transactions";

interface QueryCancelledProps {
  task: AppTask;
  outcome: CancelOutcome;
  kind: DatabaseKind | undefined;
}

export function QueryCancelled({ task, outcome, kind }: QueryCancelledProps) {
  const transaction = useTransactionStore((state) =>
    task.txId ? state.transactions.find((entry) => entry.txId === task.txId) : undefined,
  );
  const busy = useTransactionStore((state) =>
    transaction ? state.finalizingTransactions.includes(transaction.txId) : false,
  );
  const lost = outcome === "killed" || task.error?.includes(TRANSACTION_LOST);
  const failed =
    transaction && kind === "postgres" && task.error?.includes("Abfrage vom Server abgebrochen");
  const open = failed || Boolean(transaction?.changes.length);
  const finish = (commit: boolean) => {
    if (!transaction) return;
    void finishManagedTransaction(transaction.txId, commit).catch((error: unknown) =>
      toast.error(String(error)),
    );
  };
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
      <CircleSlashIcon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="font-medium">
          {outcome === "killed" ? "Sitzung beendet" : "Abgebrochen"} nach{" "}
          <span className="tabular-nums">
            {formatElapsed((task.finishedAt ?? task.startedAt) - task.startedAt)}
          </span>
        </p>
        <p className="text-muted-foreground">
          {lost
            ? "Offene Änderungen dieser Sitzung wurden zurückgerollt."
            : failed
              ? "Die Transaktion ist fehlgeschlagen und lässt sich nur noch zurückrollen."
              : open
                ? "Offene Änderungen sind noch da."
                : "Keine offenen Änderungen."}
        </p>
      </div>
      {outcome === "cancelled" && open ? (
        <div className="flex gap-2">
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => finish(false)}>
            Rollback
          </Button>
          {failed ? null : (
            <Button size="sm" disabled={busy} onClick={() => finish(true)}>
              Commit
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}
