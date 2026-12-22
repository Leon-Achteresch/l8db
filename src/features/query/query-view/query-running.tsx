import type { ReactNode } from "react";
import { CancelProgress } from "@/components/cancel-progress";
import { formatElapsed } from "@/lib/format-elapsed";
import { useElapsed } from "@/lib/hooks/use-elapsed";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { RUNTIME_VISIBLE_AFTER_MS, runtimeSegments, STUCK_TEXT } from "@/lib/running-query";
import type { AppTask } from "@/lib/tasks";

interface QueryRunningProps {
  task: AppTask;
  last: number | null;
  children: ReactNode;
}

export function QueryRunning({ task, last, children }: QueryRunningProps) {
  const elapsed = useElapsed(task.startedAt);
  const feature = useNewFeatureVisibility<HTMLDivElement>("query.results.runtime");
  if (elapsed < RUNTIME_VISIBLE_AFTER_MS) return children;
  const { stuck, cancelledAt } = task;
  return (
    <div ref={feature.ref} className="flex h-full flex-col justify-center gap-3 px-8">
      <p
        role="timer"
        aria-label="Laufzeit"
        className="text-5xl font-semibold tracking-tight tabular-nums"
      >
        {formatElapsed(elapsed)}
      </p>
      {stuck ? (
        <div role="alert" className="text-sm">
          <p className="font-medium text-amber-600 dark:text-amber-400">Lässt sich nicht beenden</p>
          <p className="text-muted-foreground">
            {STUCK_TEXT[stuck]} Die Abfrage läuft auf dem Server weiter.
          </p>
        </div>
      ) : cancelledAt ? (
        <p className="text-sm text-muted-foreground">
          <CancelProgress since={cancelledAt} forceAt={task.forceAt} />
        </p>
      ) : last !== null ? (
        <>
          <div aria-hidden className="flex h-2 max-w-md gap-0.5">
            {runtimeSegments(elapsed, last).map((filled, index) => (
              <span key={index} className="flex-1 overflow-hidden rounded-[2px] bg-muted">
                <span
                  className="block h-full origin-left bg-primary"
                  style={{ transform: `scaleX(${filled})` }}
                />
              </span>
            ))}
          </div>
          <p className="text-sm text-muted-foreground">
            Letztes Mal{" "}
            <span className="font-medium text-foreground tabular-nums">{formatElapsed(last)}</span>
          </p>
        </>
      ) : null}
    </div>
  );
}
