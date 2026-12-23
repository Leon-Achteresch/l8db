import { memo } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useNow } from "@/lib/hooks/use-now";
import { type AppTask, cancelTask, isTaskActive } from "@/lib/tasks";

const STATUS_LABELS = {
  running: "Läuft",
  cancelling: "Abbruch angefordert",
  success: "Abgeschlossen",
  error: "Fehlgeschlagen",
  cancelled: "Abgebrochen",
  interrupted: "Unterbrochen",
};

export const TaskRow = memo(function TaskRow({ task }: { task: AppTask }) {
  const active = isTaskActive(task);
  const now = useNow(1000, active && task.finishedAt === undefined);
  return (
    <article className="space-y-2 rounded-md border p-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium">{task.title}</p>
          <p className="text-xs text-muted-foreground">
            {task.connectionName} {task.database ? `· ${task.database}` : ""}
          </p>
        </div>
        <span className="text-xs">
          {STATUS_LABELS[task.status]} ·{" "}
          {Math.max(0, Math.floor(((task.finishedAt ?? now) - task.startedAt) / 1000))} s
        </span>
      </div>
      {task.progress !== undefined && (
        <p className="text-xs tabular-nums">
          {task.progress}
          {task.total !== undefined ? ` / ${task.total}` : ""}
        </p>
      )}
      {task.detail && <p className="text-xs text-muted-foreground">{task.detail}</p>}
      {task.error && (
        <p role="alert" className="whitespace-pre-wrap break-words text-xs text-destructive">
          {task.error}
        </p>
      )}
      {task.cancellable && active && (
        <Button
          variant="outline"
          size="sm"
          disabled={task.status === "cancelling"}
          onClick={() => void cancelTask(task.id).catch((error) => toast.error(String(error)))}
        >
          Abbrechen
        </Button>
      )}
      {task.result !== undefined && (
        <details>
          <summary className="cursor-pointer text-xs">Ergebnis anzeigen</summary>
          <pre className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap break-all text-xs">
            {JSON.stringify(task.result, null, 2)}
          </pre>
        </details>
      )}
    </article>
  );
});
