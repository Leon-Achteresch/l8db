import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { countHostRuleMatches, type HostGroupRule } from "@/lib/connection-groups";
import {
  type ConnectionEnvironment,
  createConnectionId,
  useConnectionsStore,
} from "@/lib/connections";
import { connectionsLeavingProduction, ENVIRONMENTS } from "@/lib/environments";
import { useListAnimation } from "@/lib/hooks/use-list-animation";
import { appear } from "@/lib/motion-presets";

interface Props {
  open: boolean;
  draft?: Omit<HostGroupRule, "id"> | null;
  onOpenChange: (open: boolean) => void;
}

export function HostGroupRulesDialog({ open, draft, onOpenChange }: Props) {
  const listRef = useListAnimation<HTMLDivElement>();
  const connections = useConnectionsStore((state) => state.connections);
  const [rules, setRules] = useState<HostGroupRule[]>([]);
  const counts = useMemo(
    () => (open ? countHostRuleMatches(connections, rules) : undefined),
    [connections, rules, open],
  );

  useEffect(() => {
    if (!open) return;
    const stored = useConnectionsStore.getState().hostGroupRules;
    setRules(draft ? [...stored, { ...draft, id: createConnectionId() }] : stored);
  }, [open, draft]);

  function update(id: string, patch: Partial<HostGroupRule>) {
    setRules((current) => current.map((rule) => (rule.id === id ? { ...rule, ...patch } : rule)));
  }

  function move(index: number, delta: number) {
    setRules((current) => {
      const target = index + delta;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  }

  function save() {
    const next = rules.filter((rule) => rule.pattern.trim() !== "");
    const state = useConnectionsStore.getState();
    const leaving = connectionsLeavingProduction(state.connections, state.hostGroupRules, next);
    if (
      leaving.length &&
      !window.confirm(
        `${leaving.length === 1 ? "1 Verbindung verliert" : `${leaving.length} Verbindungen verlieren`} dadurch die Umgebung „Produktion“ und deren Schreibschutz (${leaving
          .slice(0, 3)
          .map((connection) => connection.name)
          .join(", ")}${leaving.length > 3 ? ", …" : ""}). Trotzdem speichern?`,
      )
    )
      return;
    state.setHostGroupRules(next);
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Host-Gruppen</DialogTitle>
          <DialogDescription>
            Fasse ähnliche Hosts per Muster zusammen, z. B. <code>db-prod*</code>. Mehrere Muster
            mit Komma trennen. Die erste passende Regel gewinnt; Verbindungen ohne Treffer bleiben
            nach Server gruppiert. Eine Umgebung an der Regel gilt für alle passenden Verbindungen
            ohne eigene Umgebung.
          </DialogDescription>
        </DialogHeader>
        <div ref={listRef} className="flex max-h-[60vh] flex-col gap-2 overflow-y-auto">
          <AnimatePresence initial={false}>
            {rules.length === 0 && (
              <motion.p
                key="presence"
                {...appear("rise")}
                className="py-6 text-center text-xs text-muted-foreground"
              >
                Noch keine Regeln. Ohne Regeln wird nach exaktem Server gruppiert.
              </motion.p>
            )}
          </AnimatePresence>
          {rules.map((rule, index) => {
            const count = counts?.get(rule.id) ?? 0;
            return (
              <div key={rule.id} className="flex items-center gap-2">
                <Input
                  value={rule.name}
                  placeholder="Name"
                  aria-label="Gruppenname"
                  onChange={(event) => update(rule.id, { name: event.target.value })}
                  className="w-44"
                />
                <Input
                  value={rule.pattern}
                  placeholder="db-prod*"
                  aria-label="Host-Muster"
                  autoFocus={Boolean(draft) && index === rules.length - 1}
                  onChange={(event) => update(rule.id, { pattern: event.target.value })}
                  className="flex-1 font-mono"
                />
                <Select
                  value={rule.environment ?? "none"}
                  onValueChange={(value) =>
                    update(rule.id, {
                      environment: value === "none" ? null : (value as ConnectionEnvironment),
                    })
                  }
                >
                  <SelectTrigger size="sm" className="w-32" aria-label="Umgebung">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="none">Keine Umgebung</SelectItem>
                    {ENVIRONMENTS.map((entry) => (
                      <SelectItem key={entry.value} value={entry.value}>
                        {entry.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <span className="w-24 shrink-0 text-right text-[11px] text-muted-foreground">
                  {count} {count === 1 ? "Verbindung" : "Verbindungen"}
                </span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Regel nach oben"
                  disabled={index === 0}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp className="size-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Regel nach unten"
                  disabled={index === rules.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown className="size-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Regel entfernen"
                  onClick={() =>
                    setRules((current) => current.filter((entry) => entry.id !== rule.id))
                  }
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            );
          })}
        </div>
        <DialogFooter className="sm:justify-between">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              setRules((current) => [
                ...current,
                { id: createConnectionId(), name: "", pattern: "" },
              ])
            }
          >
            <Plus className="size-4" />
            Regel
          </Button>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              Abbrechen
            </Button>
            <Button size="sm" onClick={save}>
              Speichern
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
