import { PlayIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { CopyButton } from "@/components/copy-button";
import { PresenceButton } from "@/components/motion/presence-button";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { ScriptResultList } from "@/features/query/script-result-list";
import {
  SCRIPT_RUN_MODE_TEXT,
  type ScriptRunMode,
  SQLPLUS_MODE_TEXT,
} from "@/features/query/script-run-dialog";
import { useActiveConnection } from "@/lib/connections";
import { useActiveDatabase } from "@/lib/db-selection";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { readImportFile } from "@/lib/import-file";
import { beginSqlImport, EMPTY_SQL_IMPORT, useImportWorkspace } from "@/lib/import-workspace";
import { appear, presence } from "@/lib/motion-presets";
import { supports } from "@/lib/providers";
import { runSqlScript } from "@/lib/script-runner";
import { createSubstitutionState } from "@/lib/sql-statements/sqlplus";
import { tabStateKey, useTabState } from "@/lib/tab-state";
import { cancelTask, isTaskActive, useTasksStore } from "@/lib/tasks";
import type { SqlImportSummary } from "./sql-import-summary";

export function SqlImportPanel({
  actions,
  onPickFile,
  script,
  mode,
}: {
  actions: HTMLElement | null;
  onPickFile: () => void;
  script: SqlImportSummary;
  mode: ScriptRunMode;
}) {
  const connection = useActiveConnection();
  const database = useActiveDatabase();
  const key = JSON.stringify([connection?.id, database]);
  const draft = useImportWorkspace((state) => state.sql[key] ?? EMPTY_SQL_IMPORT);
  const update = (
    patch: Parameters<ReturnType<typeof useImportWorkspace.getState>["patchSql"]>[1],
  ) => useImportWorkspace.getState().patchSql(key, patch);
  const active = draft.activeRun;
  const taskId = active?.jobId ?? draft.jobId;
  const task = useTasksStore((state) => state.tasks.find((entry) => entry.id === taskId));
  const existing = mode === "existing-transaction";
  const commands = useNewFeatureVisibility<HTMLSpanElement>(
    script?.hasCommands ? "import.sql.sqlplus" : undefined,
  );
  const [activeIndex, setActiveIndex] = useTabState<number | null>(
    tabStateKey(`import:${key}`, "activeStatement"),
    null,
  );
  const running = Boolean(active || (task && isTaskActive(task)));
  const runningLabel =
    active && !active.attached ? `Import läuft · ${active.fileName}` : "Import läuft…";

  useEffect(() => {
    if (!draft.filePath || draft.sql !== null) return;
    let active = true;
    void readImportFile(draft.filePath)
      .then((file) => {
        if (active) useImportWorkspace.getState().patchSql(key, { sql: file.text });
      })
      .catch((failure) => {
        if (active)
          useImportWorkspace
            .getState()
            .patchSql(key, { error: `Datei erneut wählen: ${String(failure)}` });
      });
    return () => {
      active = false;
    };
  }, [draft.filePath, draft.sql, key]);

  const run = async () => {
    if (!connection || !draft.sql || !script?.runnable || running) return;
    const execution = beginSqlImport(key);
    if (!execution) return;
    let error: string | null = null;
    try {
      const outcome = await runSqlScript({
        connection,
        database,
        sql: draft.sql,
        mode,
        stopOnError: draft.stopOnError,
        filePath: draft.filePath,
        variables: { state: { ...createSubstitutionState(), marker: null }, answers: {} },
        title: `SQL-Import · ${draft.fileName}`,
        onJob: execution.onJob,
        onProgress: execution.onProgress,
      });
      error = outcome.error;
    } catch (failure) {
      error = String(failure);
    } finally {
      if (!execution.finish(error) && error)
        toast.error(`SQL-Import · ${draft.fileName}`, { description: error });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-1.5">
        <span className="min-w-0 truncate font-mono text-sm">
          {draft.fileName ?? "Kein Skript gewählt"}
        </span>
        {script && (
          <span
            ref={commands.ref}
            className="inline-flex items-center gap-1.5 text-xs text-muted-foreground tabular-nums"
          >
            {script.label}
            {commands.isNew && <NewBadge />}
          </span>
        )}
        <div className="ml-auto flex items-center gap-3">
          <Label htmlFor="sql-import-mode" className="text-xs font-normal text-muted-foreground">
            Ausführung
          </Label>
          <Select
            value={mode}
            disabled={running || existing}
            onValueChange={(value) => update({ mode: value as ScriptRunMode })}
          >
            <SelectTrigger
              id="sql-import-mode"
              size="sm"
              className="w-64 text-xs"
              title={
                (connection?.kind === "oracle" ? SQLPLUS_MODE_TEXT : SCRIPT_RUN_MODE_TEXT)[mode]
              }
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {existing && (
                <SelectItem value="existing-transaction">Offene Transaktion verwenden</SelectItem>
              )}
              {supports(connection, "transactions") && (
                <SelectItem value="new-transaction">Transaktion · anschließend prüfen</SelectItem>
              )}
              <SelectItem value="autocommit">Autocommit je Statement</SelectItem>
            </SelectContent>
          </Select>
          <Switch
            id="sql-import-stop"
            size="sm"
            checked={mode !== "autocommit" || draft.stopOnError}
            disabled={running || mode !== "autocommit"}
            onCheckedChange={(stopOnError) => update({ stopOnError })}
          />
          <Label htmlFor="sql-import-stop" className="text-xs font-normal">
            Bei Fehler stoppen
          </Label>
        </div>
      </div>
      <AnimatePresence initial={false}>
        {script?.unterminated && (
          <motion.p
            key="presence"
            {...presence("drop")}
            role="alert"
            className="border-b px-4 py-2 text-xs text-destructive"
          >
            Offenes Literal oder Kommentar. Datei korrigieren und erneut auswählen.
          </motion.p>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {draft.error && (
          <motion.p
            key="presence"
            {...appear("drop")}
            role="alert"
            className="border-b px-4 py-2 text-xs whitespace-pre-wrap break-all text-destructive"
          >
            {draft.error}
          </motion.p>
        )}
      </AnimatePresence>
      {draft.sql !== null ? (
        <div className="relative flex min-h-0 flex-1 flex-col">
          <pre className="min-h-0 flex-1 overflow-auto px-4 py-3 pr-11 font-mono text-xs leading-5 whitespace-pre-wrap">
            {draft.sql}
          </pre>
          <CopyButton text={draft.sql} label="SQL" className="absolute top-2 right-3" />
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center">
          <Button variant="outline" size="sm" disabled={running} onClick={onPickFile}>
            SQL-Skript wählen…
          </Button>
        </div>
      )}
      <AnimatePresence initial={false}>
        {draft.entries && (
          <motion.div
            key="presence"
            {...appear("rise")}
            className="max-h-[45%] min-h-0 shrink-0 overflow-hidden border-t"
          >
            <ScriptResultList
              issuesFeatureId="import.sql.result-issues"
              entries={draft.entries}
              activeIndex={activeIndex}
              onSelect={(entry) => setActiveIndex(entry.index)}
              onClose={() => update({ entries: null })}
              note={
                (connection?.kind === "oracle" ? SQLPLUS_MODE_TEXT : SCRIPT_RUN_MODE_TEXT)[mode]
              }
            />
          </motion.div>
        )}
      </AnimatePresence>
      {actions &&
        createPortal(
          <>
            <AnimatePresence initial={false}>
              {draft.sql !== null && (
                <PresenceButton key="presence" variant="ghost" size="sm" onClick={onPickFile}>
                  Andere Datei…
                </PresenceButton>
              )}
            </AnimatePresence>
            <AnimatePresence initial={false}>
              {task?.cancellable && (
                <PresenceButton
                  key="presence"
                  variant="outline"
                  size="sm"
                  disabled={task.status === "cancelling"}
                  onClick={() =>
                    void cancelTask(task.id).catch((failure) =>
                      toast.error(task.title, { description: String(failure) }),
                    )
                  }
                >
                  Abbrechen
                </PresenceButton>
              )}
            </AnimatePresence>
            <Button
              size="sm"
              disabled={running || !script?.runnable}
              disabledReason={
                running
                  ? runningLabel
                  : script?.unterminated
                    ? "Das Skript endet mit einer nicht abgeschlossenen Anweisung"
                    : "Keine ausführbaren Anweisungen gefunden"
              }
              onClick={() => void run()}
            >
              {running ? <Spinner aria-hidden="true" className="size-3.5" /> : <PlayIcon />}
              {running ? runningLabel : "Ausführen"}
            </Button>
          </>,
          actions,
        )}
    </div>
  );
}
