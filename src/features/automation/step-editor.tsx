import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  EllipsisIcon,
  Trash2Icon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useId } from "react";
import { IconMenu, IconMenuContent, IconMenuItem, IconMenuSeparator } from "@/components/icon-menu";
import { PresenceButton } from "@/components/motion/presence-button";
import { Button } from "@/components/ui/button";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Switch } from "@/components/ui/switch";
import { STEP_CATALOG, STEP_GROUP_TONE } from "@/lib/automation/step-catalog";
import type { FlatStep } from "@/lib/automation/step-tree";
import type { Step } from "@/lib/db/automation";
import { presence } from "@/lib/motion-presets";
import { cn } from "@/lib/utils";
import { StepActionForm } from "./step-action-form";
import { StepFlowFields } from "./step-flow-fields";

interface Props {
  entry: FlatStep;
  onChange: (step: Step) => void;
  onDuplicate: () => void;
  onRemove: () => void;
  onMove: (delta: number) => void;
  onClose?: () => void;
}

export function StepEditor({ entry, onChange, onDuplicate, onRemove, onMove, onClose }: Props) {
  const { step, number, index, siblings } = entry;
  const catalog = STEP_CATALOG[step.action.type];
  const Icon = catalog.icon;
  const enabledId = useId();
  const risky = catalog.risky && (step.action.type !== "unzip" || step.action.overwrite);

  return (
    <div className="@container/step flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-3 border-b px-5 py-3">
        <span
          className={cn(
            "grid size-9 shrink-0 place-items-center rounded-xl",
            STEP_GROUP_TONE[catalog.group],
          )}
        >
          <Icon className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <span className="tabular-nums">Schritt {number}</span>
            <span aria-hidden>·</span>
            <span className="truncate">{catalog.label}</span>
          </span>
          <input
            value={step.name}
            onChange={(event) => onChange({ ...step, name: event.target.value })}
            placeholder={catalog.label}
            aria-label="Name des Schritts"
            className="-mx-1 min-w-0 text-ellipsis rounded-md bg-transparent px-1 text-[15px] font-semibold tracking-tight outline-none placeholder:text-muted-foreground/60 hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50"
          />
        </div>
        <AnimatePresence initial={false}>
          {risky && (
            <motion.span
              key="presence"
              {...presence("rise")}
              className="hidden shrink-0 items-center gap-1 rounded-md bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-700 @xl/step:inline-flex dark:text-amber-400"
            >
              <TriangleAlertIcon className="size-3" aria-hidden />
              Verändert Daten/Dateien
            </motion.span>
          )}
        </AnimatePresence>
        <div className="flex shrink-0 items-center gap-2">
          <Switch
            id={enabledId}
            checked={step.enabled}
            onCheckedChange={(enabled) => onChange({ ...step, enabled })}
          />
          <label htmlFor={enabledId} className="text-xs text-muted-foreground select-none">
            {step.enabled ? "Aktiv" : "Übersprungen"}
          </label>
        </div>
        <IconMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Schritt-Aktionen">
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          <IconMenuContent>
            <IconMenuItem
              icon={<CopyIcon />}
              label="Duplizieren"
              shortcut="⌘D"
              onSelect={onDuplicate}
            />
            <IconMenuItem
              icon={<ArrowUpIcon />}
              label="Nach oben"
              shortcut="⌥↑"
              disabled={index === 0}
              onSelect={() => onMove(-1)}
            />
            <IconMenuItem
              icon={<ArrowDownIcon />}
              label="Nach unten"
              shortcut="⌥↓"
              disabled={index === siblings.length - 1}
              onSelect={() => onMove(1)}
            />
            <IconMenuSeparator />
            <IconMenuItem
              icon={<Trash2Icon />}
              label="Löschen"
              shortcut="⌫"
              variant="destructive"
              onSelect={onRemove}
            />
          </IconMenuContent>
        </IconMenu>
        <AnimatePresence initial={false}>
          {onClose && (
            <PresenceButton
              key="presence"
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Schritt schließen"
              title="Schließen (Esc)"
              onClick={onClose}
              className="-mr-2"
            >
              <XIcon />
            </PresenceButton>
          )}
        </AnimatePresence>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div
          key={step.id}
          className="mx-auto flex max-w-3xl flex-col gap-8 px-5 pt-5 pb-16 animate-in duration-150 fade-in-0"
        >
          <AnimatePresence initial={false}>
            {risky && (
              <motion.p
                key="presence"
                {...presence("rise")}
                className="flex items-start gap-2 rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-pretty text-amber-800 @xl/step:hidden dark:text-amber-300"
              >
                <TriangleAlertIcon className="mt-px size-3.5 shrink-0" aria-hidden />
                Verändert Daten/Dateien
              </motion.p>
            )}
          </AnimatePresence>
          <StepActionForm
            action={step.action}
            onChange={(action) => onChange({ ...step, action })}
          />
          <div className="border-t pt-6">
            <StepFlowFields step={step} onChange={onChange} />
          </div>
        </div>
      </div>
    </div>
  );
}
