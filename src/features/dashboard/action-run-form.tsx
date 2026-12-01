import { LockIcon, ShieldCheckIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { queryErrorMessage } from "@/lib/connection-url";
import type { ActionRow, DashboardAction } from "@/lib/dashboards";
import { ActionParamField } from "./action-param-field";
import { ActionPreview } from "./action-preview";
import { useActionRun } from "./use-action-run";

export function ActionRunForm({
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
  const state = useActionRun({ action, row, connectionId, database, onDone });
  const invalid = Object.keys(state.problems).length > 0;
  const review = state.step === "review";
  const blocked = state.readOnly || Boolean(state.problem) || invalid;
  const fixed = (action.params ?? []).filter((param) => state.fixed.has(param.name));
  const previewDone = !state.preview.isPending || state.preview.fetchStatus === "idle";
  return (
    <>
      <DialogHeader>
        <DialogTitle>{action.name}</DialogTitle>
        <DialogDescription className="sr-only">Aktion ausführen</DialogDescription>
      </DialogHeader>
      {fixed.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2">
          {fixed.map((param) => (
            <ActionParamField
              key={param.name}
              param={param}
              value={state.values[param.name] ?? ""}
              fixed
              problem={state.problems[param.name] ?? null}
              onChange={() => undefined}
            />
          ))}
        </div>
      )}
      {!review && (
        <form
          id="action-run-form"
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!invalid) state.setStep("review");
          }}
        >
          {state.editable.map((param) => (
            <ActionParamField
              key={param.name}
              param={param}
              value={state.values[param.name] ?? ""}
              fixed={false}
              problem={state.problems[param.name] ?? null}
              onChange={(value) => state.setValue(param.name, value)}
            />
          ))}
        </form>
      )}
      {review && (
        <div className="grid gap-3">
          <pre className="max-h-40 overflow-auto rounded-md bg-muted/40 px-3 py-2 font-mono text-xs whitespace-pre-wrap">
            {state.sql}
          </pre>
          {state.readOnly ? (
            <p role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
              <LockIcon className="size-3.5" /> Verbindung ist schreibgeschützt
            </p>
          ) : state.problem ? (
            <p role="alert" className="text-xs text-destructive">
              {state.problem}
            </p>
          ) : !state.approved ? (
            <p className="flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400">
              <ShieldCheckIcon className="size-3.5" /> Noch nicht freigegeben
            </p>
          ) : (
            <ActionPreview query={state.preview} />
          )}
          {state.run.isError && (
            <p role="alert" className="text-xs text-destructive">
              {queryErrorMessage(state.run.error)}
            </p>
          )}
        </div>
      )}
      <DialogFooter>
        {review && state.editable.length > 0 && (
          <Button variant="ghost" onClick={() => state.setStep("form")}>
            Zurück
          </Button>
        )}
        {!review ? (
          <Button type="submit" form="action-run-form" disabled={invalid}>
            Weiter
          </Button>
        ) : !state.approved && !blocked ? (
          <Button onClick={state.approve}>
            <ShieldCheckIcon /> Freigeben
          </Button>
        ) : (
          <Button
            variant={action.danger ? "destructive" : "default"}
            disabled={blocked || !state.approved || !previewDone || state.run.isPending}
            onClick={() => state.run.mutate()}
          >
            {state.run.isPending ? "Läuft…" : "Ausführen"}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
