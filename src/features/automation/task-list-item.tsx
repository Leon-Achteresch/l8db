import {
  CopyIcon,
  DownloadIcon,
  EllipsisIcon,
  PlayIcon,
  TerminalIcon,
  Trash2Icon,
} from "lucide-react";
import { type MouseEvent, memo } from "react";
import { IconMenu, IconMenuContent, IconMenuItem, IconMenuSeparator } from "@/components/icon-menu";
import { Checkbox } from "@/components/ui/checkbox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { runStatusLabel } from "@/lib/automation/format";
import { useAutomationStore } from "@/lib/automation/store";
import type { TaskSummary } from "@/lib/db/automation";
import { formatMenuShortcut } from "@/lib/hotkeys";
import { cn } from "@/lib/utils";
import { AiFlash } from "./ai-flash";
import { StatusIcon } from "./status-icon";
import type { useTaskActions } from "./use-task-actions";

interface Props {
  summary: TaskSummary;
  depth: number;
  active: boolean;
  checked: boolean;
  selectionMode: boolean;
  nextRun: string | null;
  actions: ReturnType<typeof useTaskActions>;
  onOpen: (id: string, event: MouseEvent) => void;
  onCheck: (id: string) => void;
}

function subline(summary: TaskSummary, nextRun: string | null, progress: string | null): string {
  if (summary.runningRunId) return progress ? `läuft · ${progress}` : "läuft …";
  if (!summary.task.enabled)
    return summary.state.disabledReason ? "Automatisch pausiert" : "Pausiert";
  if (nextRun) return nextRun;
  if (summary.state.lastStatus) return runStatusLabel(summary.state.lastStatus);
  return summary.task.schedules.length ? "Kein nächster Termin" : "Nur manuell";
}

export const TaskListItem = memo(function TaskListItem({
  summary,
  depth,
  active,
  checked,
  selectionMode,
  nextRun,
  actions,
  onOpen,
  onCheck,
}: Props) {
  const { task, state } = summary;
  const progress = useAutomationStore((store) => {
    const run = summary.runningRunId ? store.activeRuns[summary.runningRunId] : undefined;
    return run
      ? `Schritt ${Math.min(run.summary.stepsDone + 1, run.summary.stepsTotal)}/${run.summary.stepsTotal}`
      : null;
  });
  const status = summary.runningRunId ? "running" : state.lastStatus;
  const failing = state.lastStatus === "failed" || state.lastStatus === "timeout";
  const text = subline(summary, nextRun, progress);
  const targets = () => {
    const selection = useAutomationStore.getState().selection;
    return selection.includes(task.id) && selection.length > 1 ? selection : [task.id];
  };

  const row = (
    <div
      data-task-row={task.id}
      data-active={active || undefined}
      data-checked={checked || undefined}
      className={cn(
        "group/row relative flex min-h-11 items-center gap-2 rounded-lg pr-1.5 transition-colors",
        "hover:bg-muted/70 data-[active]:bg-accent data-[checked]:bg-primary/8",
        !task.enabled && "text-muted-foreground",
      )}
      style={{ paddingLeft: `${0.5 + depth * 0.75}rem` }}
    >
      <span className="relative flex size-4 shrink-0 items-center justify-center">
        <span
          className={cn(
            "transition-opacity duration-150",
            selectionMode || checked
              ? "opacity-0"
              : "group-hover/row:opacity-0 group-has-[[role=checkbox]:focus-visible]/row:opacity-0",
          )}
        >
          <StatusIcon status={status} />
        </span>
        <Checkbox
          checked={checked}
          onCheckedChange={() => onCheck(task.id)}
          aria-label={`„${task.name}“ auswählen`}
          className={cn(
            "absolute inset-0 m-auto transition-opacity duration-150",
            selectionMode || checked
              ? "opacity-100"
              : "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100",
          )}
        />
      </span>
      <button
        type="button"
        data-task-open={task.id}
        onClick={(event) => onOpen(task.id, event)}
        aria-current={active ? "true" : undefined}
        className="flex min-w-0 flex-1 flex-col items-start gap-0.5 rounded-md py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
      >
        <span className="flex w-full min-w-0 items-center gap-1.5">
          <span
            title={task.name}
            className={cn("truncate text-[13px] font-medium", !task.enabled && "opacity-70")}
          >
            {task.name || "Unbenannter Task"}
          </span>
          {task.needsReview && (
            <span className="shrink-0 rounded-md bg-amber-500/12 px-1.5 py-px text-[10px] font-semibold text-amber-700 dark:text-amber-400">
              Prüfen
            </span>
          )}
        </span>
        <span
          className={cn(
            "truncate text-[11px] tabular-nums",
            summary.runningRunId
              ? "text-primary"
              : failing && task.enabled
                ? "text-destructive"
                : "text-muted-foreground",
          )}
        >
          {failing && task.enabled && !summary.runningRunId
            ? `${runStatusLabel(state.lastStatus ?? "failed")} · ${text}`
            : text}
        </span>
      </button>
      <IconMenu>
        <DropdownMenuTrigger
          aria-label={`Aktionen für „${task.name}“`}
          className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity duration-150 hover:bg-background hover:text-foreground focus-visible:opacity-100 group-hover/row:opacity-100 aria-expanded:opacity-100"
        >
          <EllipsisIcon className="size-4" />
        </DropdownMenuTrigger>
        <IconMenuContent>
          <IconMenuItem
            icon={<PlayIcon />}
            label="Ausführen"
            onSelect={() => void actions.run(summary)}
            disabled={Boolean(summary.runningRunId)}
          />
          <IconMenuItem
            icon={<CopyIcon />}
            label="Duplizieren"
            onSelect={() => void actions.duplicate(summary)}
          />
          <IconMenuItem
            icon={<TerminalIcon />}
            label="Als Befehl kopieren"
            onSelect={() => void actions.copyCommand(summary)}
          />
          <IconMenuItem
            icon={<DownloadIcon />}
            label="Exportieren…"
            onSelect={() => void actions.exportTasks(targets())}
          />
          <IconMenuSeparator />
          <IconMenuItem
            icon={<Trash2Icon />}
            label="Löschen…"
            variant="destructive"
            onSelect={() => actions.remove(targets())}
          />
        </IconMenuContent>
      </IconMenu>
      <Switch
        size="sm"
        checked={task.enabled}
        onCheckedChange={(enabled) => void actions.setEnabled([task.id], enabled)}
        aria-label={task.enabled ? `„${task.name}“ pausieren` : `„${task.name}“ aktivieren`}
      />
      <AiFlash id={`task:${task.id}`} />
    </div>
  );

  const reason = !task.enabled ? state.disabledReason : null;

  return (
    <ContextMenu>
      {reason ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={6}>
            {reason}
          </TooltipContent>
        </Tooltip>
      ) : (
        <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
      )}
      <ContextMenuContent>
        <ContextMenuItem
          onSelect={() => void actions.run(summary)}
          disabled={Boolean(summary.runningRunId)}
        >
          Ausführen
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void actions.duplicate(summary)}>
          Duplizieren
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void actions.copyCommand(summary)}>
          Als Befehl kopieren
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => void actions.exportTasks(targets())}>
          Exportieren…
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={() => actions.remove(targets())}>
          Löschen…
          <ContextMenuShortcut>{formatMenuShortcut("Backspace")}</ContextMenuShortcut>
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
});
