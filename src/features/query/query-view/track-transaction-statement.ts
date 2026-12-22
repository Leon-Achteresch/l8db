import type { SavedConnection } from "@/lib/connections";
import { cancelExecution, followCancellation } from "@/lib/db";
import { supports } from "@/lib/providers";
import { finishTask, startTask } from "@/lib/tasks";
import type { StatementExecution } from "@/lib/transaction-sql-changes";

export async function trackTransactionStatement<T extends { result: unknown }>(
  connection: SavedConnection,
  database: string | null,
  txId: string,
  onTask: (id: string) => void,
  run: (execution: Required<Pick<StatementExecution, "onJob" | "stopped">>) => Promise<T>,
): Promise<T> {
  let stopped = false;
  let current: string | null = null;
  const taskId = startTask(
    {
      title: "SQL-Abfrage",
      connectionId: connection.id,
      connectionName: connection.name,
      database,
      txId,
    },
    supports(connection, "query_cancel")
      ? async () => {
          stopped = true;
          const running = current;
          if (running && (await cancelExecution(running)) && connection.kind === "oracle")
            followCancellation(running, taskId, true);
        }
      : undefined,
  );
  onTask(taskId);
  try {
    const outcome = await run({
      onJob: (id) => {
        current = id;
      },
      stopped: () => stopped,
    });
    finishTask(taskId, outcome.result);
    return outcome;
  } catch (error) {
    finishTask(taskId, undefined, error);
    throw error;
  }
}
