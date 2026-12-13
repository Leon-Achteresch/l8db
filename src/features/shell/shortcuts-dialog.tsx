import { useNavigate } from "@tanstack/react-router";
import { SearchIcon, Settings2Icon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { ScrollArea } from "@/components/ui/scroll-area";
import { asWorkbenchTab } from "@/features/shell/as-workbench-tab";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/features/shell/workbench-dialog";
import { useActiveConnection } from "@/lib/connections";
import {
  EASY_MODE_HIDDEN_HOTKEYS,
  filterHotkeyCommands,
  groupHotkeyCommands,
  isHotkeyAvailable,
  resolveHotkey,
  splitHotkeyForKbd,
  useHotkeysStore,
} from "@/lib/hotkeys";
import { appear } from "@/lib/motion-presets";
import { useSettingsStore } from "@/lib/settings";
import { cn } from "@/lib/utils";

interface ShortcutsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function ShortcutsDialogContent({ open, onOpenChange }: ShortcutsDialogProps) {
  const easyMode = useSettingsStore((state) => state.easyMode);
  const [term, setTerm] = useState("");
  const connection = useActiveConnection();
  const navigate = useNavigate();
  const overrides = useHotkeysStore((state) => state.overrides);

  const groups = useMemo(
    () =>
      groupHotkeyCommands(
        filterHotkeyCommands(term).filter(
          (command) => !easyMode || !EASY_MODE_HIDDEN_HOTKEYS.includes(command.id),
        ),
      ),
    [term, easyMode],
  );
  void overrides;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Tastenkürzel</DialogTitle>
          <DialogDescription>
            Alle registrierten Befehle mit aktueller Belegung. Nicht verfügbare Aktionen sind
            ausgegraut.
          </DialogDescription>
        </DialogHeader>
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            autoFocus
            value={term}
            onChange={(event) => setTerm(event.target.value)}
            placeholder="Befehl oder Tastenkürzel suchen…"
            className="pl-8"
            aria-label="Tastenkürzel durchsuchen"
          />
        </div>
        <ScrollArea className="max-h-[60vh] w-full overflow-x-clip [&_[data-slot=scroll-area-viewport]>div]:!block">
          <div className="flex flex-col gap-4 pr-4">
            <AnimatePresence initial={false}>
              {groups.length === 0 && (
                <motion.p
                  key="presence"
                  {...appear("rise")}
                  className="py-6 text-center text-sm text-muted-foreground"
                >
                  Keine Treffer
                </motion.p>
              )}
            </AnimatePresence>
            {groups.map((group) => (
              <section key={group.area} className="flex flex-col gap-1">
                <h3 className="px-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
                  {group.area}
                </h3>
                {group.commands.map((command) => {
                  const available = isHotkeyAvailable(command.id, {
                    hasConnection: connection !== null,
                  });
                  const current = resolveHotkey(command.id);
                  const customized = command.id in overrides;
                  return (
                    <div
                      key={command.id}
                      className={cn(
                        "flex min-w-0 items-center justify-between gap-4 overflow-x-clip rounded-md px-2 py-1.5 text-sm",
                        available ? "text-foreground" : "text-muted-foreground",
                      )}
                    >
                      <span className="min-w-0 truncate">
                        {command.label}
                        {customized && (
                          <span className="ml-2 text-xs text-primary">(angepasst)</span>
                        )}
                        {!available && (
                          <span className="ml-2 text-xs">(Verbindung erforderlich)</span>
                        )}
                      </span>
                      <KbdGroup className="shrink-0">
                        {splitHotkeyForKbd(current).map((key) => (
                          <Kbd key={key}>{key}</Kbd>
                        ))}
                      </KbdGroup>
                    </div>
                  );
                })}
              </section>
            ))}
          </div>
        </ScrollArea>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              onOpenChange(false);
              void navigate({ to: "/settings", search: { tab: "hotkeys" } });
            }}
          >
            <Settings2Icon className="size-4" />
            Kürzel anpassen
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export const ShortcutsDialog = asWorkbenchTab(ShortcutsDialogContent, "Tastenkürzel");
