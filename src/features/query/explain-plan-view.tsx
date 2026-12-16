import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { CopyIcon, SaveIcon, Sparkles, XIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import { PresenceButton } from "@/components/motion/presence-button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { IndexAdvisorPanel } from "@/features/explain/index-advisor-panel";
import { PlanVisualizer } from "@/features/explain/plan-visualizer";
import { useAiEnabled } from "@/lib/ai/access";
import { explainPlanPrompt } from "@/lib/ai/editor/chat-prompts";
import { compactExplain } from "@/lib/ai/editor/compact";
import { useAiStore } from "@/lib/ai/store";
import { copyWithToast } from "@/lib/clipboard";
import type { ExplainNode } from "@/lib/db";
import {
  buildSavedExplainPlan,
  defaultExplainFileName,
  EXPLAIN_EXPORT_HINT,
  serializeExplainPlan,
} from "@/lib/explain-file";
import type { Json } from "@/lib/extensions/contracts";
import { summarizeExplainPlan } from "@/lib/extensions/plan-summary";
import { useExtensionHost, useExtensionSnapshot } from "@/lib/extensions/react-context";
import { presence } from "@/lib/motion-presets";

const PLAN_FILTERS = [{ name: "l8db-Plan", extensions: ["json"] }];

interface ExplainPlanViewProps {
  plan: ExplainNode;
  analyzed: boolean;
  sql: string;
  connectionName: string;
  databaseKind: string;
  database?: string | null;
  connectionString?: string;
  onExtensionResult?: (result: unknown) => void;
  onClose: () => void;
}

export function ExplainPlanView({
  plan,
  analyzed,
  sql,
  connectionName,
  databaseKind,
  database,
  connectionString,
  onExtensionResult,
  onClose,
}: ExplainPlanViewProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const aiOn = useAiEnabled();
  const [saving, setSaving] = useState(false);
  const host = useExtensionHost();
  const planActions = useExtensionSnapshot((manager) => {
    const enabled = new Set(
      manager
        .listExtensions()
        .filter((item) => item.enabled)
        .map((item) => item.archive.manifest.id),
    );
    return manager.commands
      .menusFor("explain/toolbar")
      .filter((item) => enabled.has(item.owner))
      .map((item) => ({
        id: item.command,
        title:
          manager.commands.list().find((command) => command.id === item.command)?.title ??
          item.command,
      }));
  });

  const serializedPlan = useCallback(
    (capturedAt: Date) =>
      serializeExplainPlan(
        buildSavedExplainPlan(plan, {
          sql,
          connectionName,
          databaseKind,
          database,
          analyzed,
          capturedAt,
        }),
      ),
    [plan, sql, connectionName, databaseKind, database, analyzed],
  );

  const handleSave = useCallback(async () => {
    setSaving(true);
    try {
      const capturedAt = new Date();
      const path = await save({
        defaultPath: defaultExplainFileName({ connectionName, analyzed, capturedAt }),
        filters: PLAN_FILTERS,
      });
      if (!path) return;
      await writeTextFile(path, serializedPlan(capturedAt));
      toast.success("Ausführungsplan gespeichert.");
    } catch (error) {
      toast.error(
        `Plan konnte nicht gespeichert werden: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setSaving(false);
      setConfirmOpen(false);
    }
  }, [serializedPlan, connectionName, analyzed]);

  return (
    <div className="flex min-h-0 w-full flex-col border-b bg-muted/20">
      <div className="flex shrink-0 items-center gap-2 px-3 py-1.5">
        <span className="text-xs font-medium">
          Ausführungsplan{analyzed ? " (ANALYZE – Query wurde ausgeführt)" : ""}
        </span>
        {planActions.map((action) => (
          <Button
            key={action.id}
            variant="outline"
            size="sm"
            className="h-7 text-xs"
            onClick={() =>
              void host
                .executeCommand(action.id, summarizeExplainPlan(plan, analyzed) as unknown as Json)
                .then((result) => {
                  if (result !== undefined) onExtensionResult?.(result);
                })
                .catch((error) => toast.error(String(error)))
            }
          >
            {action.title}
          </Button>
        ))}
        <AnimatePresence initial={false}>
          {aiOn && (
            <PresenceButton
              key="presence"
              variant="ghost"
              size="sm"
              className="ml-auto h-7 gap-1.5 px-2 text-xs"
              title="Plan verdichtet an den KI-Chat senden"
              onClick={() =>
                useAiStore.getState().ask(explainPlanPrompt(sql, compactExplain(plan)))
              }
            >
              <Sparkles className="size-3.5" />
              Mit KI erklären
            </PresenceButton>
          )}
        </AnimatePresence>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1.5 px-2 text-xs"
          onClick={() => setConfirmOpen(true)}
          disabled={saving}
          title="Plan mit SQL und Kontext als Datei speichern (führt nichts aus)"
        >
          <SaveIcon className="size-3.5" />
          Plan speichern
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1.5 px-2 text-xs"
          onClick={() => void copyWithToast(serializedPlan(new Date()), "Plan")}
        >
          <CopyIcon className="size-3.5" />
          Kopieren
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-7"
          onClick={onClose}
          title="Plan schließen"
        >
          <XIcon className="size-4" />
        </Button>
      </div>
      <div className="min-h-0 px-3 pb-2">
        <PlanVisualizer plan={plan} />
        <AnimatePresence initial={false}>
          {databaseKind === "postgres" && connectionString && (
            <motion.div key="presence" {...presence("rise")} className="mt-2">
              <IndexAdvisorPanel
                plan={plan}
                connectionString={connectionString}
                database={database ?? null}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Ausführungsplan speichern?</AlertDialogTitle>
            <AlertDialogDescription>{EXPLAIN_EXPORT_HINT}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Abbrechen</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleSave()} disabled={saving}>
              Speichern
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
