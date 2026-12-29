import { ArrowDown, ArrowUp, Plus, Trash2, Users } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { NewBadge } from "@/components/new-badge";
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
import {
  countHostRuleMatches,
  type HostGroupRule,
  plainRule,
  withTeamRules,
} from "@/lib/connection-groups";
import {
  type ConnectionEnvironment,
  createConnectionId,
  useConnectionsStore,
} from "@/lib/connections";
import { connectionsLeavingProduction, ENVIRONMENTS } from "@/lib/environments";
import { useListAnimation } from "@/lib/hooks/use-list-animation";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { appear } from "@/lib/motion-presets";
import { publishTeamHostGroups } from "@/lib/team/host-groups";
import { useTeamStore } from "@/lib/team/store";
import { freshTeamSync, teamErrorText } from "@/lib/team/sync";
import { cn } from "@/lib/utils";

interface Props {
  open: boolean;
  draft?: Omit<HostGroupRule, "id"> | null;
  onOpenChange: (open: boolean) => void;
}

const teamRules = (rules: HostGroupRule[]) => rules.filter((rule) => rule.team);
const privateRules = (rules: HostGroupRule[]) => rules.filter((rule) => !rule.team);
const sharedContent = (rules: HostGroupRule[]) =>
  JSON.stringify(teamRules(rules).map((rule) => plainRule(rule)));
const ownFirst = (rules: HostGroupRule[]) => [...privateRules(rules), ...teamRules(rules)];

export function HostGroupRulesDialog({ open, draft, onOpenChange }: Props) {
  const listRef = useListAnimation<HTMLDivElement>();
  const connections = useConnectionsStore((state) => state.connections);
  const [rules, setRules] = useState<HostGroupRule[]>([]);
  const [opened, setOpened] = useState<{ team: string; rev: number | null }>();
  const [saving, setSaving] = useState(false);
  const canShare = useTeamStore(
    ({ hostGroupsRev, serverStatus }) =>
      hostGroupsRev !== null &&
      serverStatus?.state === "signedIn" &&
      serverStatus.user?.role !== "viewer",
  );
  const share = useNewFeatureVisibility<HTMLButtonElement>(
    canShare ? "connections.host-groups.team" : undefined,
  );
  const ownCount = privateRules(rules).length;
  const counts = useMemo(
    () => (open ? countHostRuleMatches(connections, rules) : undefined),
    [connections, rules, open],
  );

  useEffect(() => {
    if (!open) return;
    const stored = useConnectionsStore.getState().hostGroupRules;
    setRules(ownFirst(draft ? [...stored, { ...draft, id: createConnectionId() }] : stored));
    setOpened({
      team: sharedContent(stored),
      rev: useTeamStore.getState().hostGroupsRev,
    });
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

  async function save() {
    const edited = rules
      .filter((rule) => rule.pattern.trim() !== "")
      .map((rule) => (rule.mine ? { ...rule, mine: plainRule(rule) } : rule));
    const state = useConnectionsStore.getState();
    const team = teamRules(edited);
    const publish = sharedContent(edited) !== opened?.team;
    const current = teamRules(state.hostGroupRules);
    const own = connectionsLeavingProduction(
      state.connections,
      state.hostGroupRules,
      withTeamRules(edited, publish ? team : current),
    );
    const leaving =
      own.length || !publish ? own : connectionsLeavingProduction(state.connections, current, team);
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
    state.setHostGroupRules(withTeamRules(edited, current));
    if (publish) {
      setSaving(true);
      try {
        await publishTeamHostGroups(team, opened?.rev ?? 0);
      } catch (error) {
        toast.error(teamErrorText(error));
        return;
      } finally {
        setSaving(false);
        void freshTeamSync();
      }
    }
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Host-Gruppen</DialogTitle>
          <DialogDescription>
            Fasse ähnliche Hosts per Muster zusammen, z. B. <code>db-prod*</code>. Mehrere Muster
            mit Komma trennen. Die erste passende Regel gewinnt; Verbindungen ohne Treffer bleiben
            nach Server gruppiert. Eine Umgebung an der Regel gilt für alle passenden Verbindungen
            ohne eigene Umgebung.
            {ownCount < rules.length && " Eigene Regeln gehen vor Team-Regeln."}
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
            const locked = saving || (Boolean(rule.team) && !canShare);
            return (
              <div key={rule.id} className="flex items-center gap-2">
                <Input
                  value={rule.name}
                  placeholder="Name"
                  aria-label="Gruppenname"
                  maxLength={200}
                  disabled={locked}
                  onChange={(event) => update(rule.id, { name: event.target.value })}
                  className="w-44"
                />
                <Input
                  value={rule.pattern}
                  placeholder="db-prod*"
                  aria-label="Host-Muster"
                  maxLength={500}
                  disabled={locked}
                  autoFocus={Boolean(draft) && index === ownCount - 1}
                  onChange={(event) => update(rule.id, { pattern: event.target.value })}
                  className="flex-1 font-mono"
                />
                <Select
                  value={rule.environment ?? "none"}
                  disabled={locked}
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
                {(canShare || rule.team) && (
                  <Button
                    ref={index === 0 ? share.ref : undefined}
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Mit dem Team teilen"
                    title={rule.team ? "Mit dem Team geteilt" : "Mit dem Team teilen"}
                    aria-pressed={Boolean(rule.team)}
                    disabled={locked}
                    className={cn(
                      "relative",
                      rule.team && "bg-primary/10 text-primary hover:bg-primary/20",
                    )}
                    onClick={() =>
                      setRules((current) =>
                        ownFirst(
                          current.map((entry) =>
                            entry.id === rule.id
                              ? entry.team
                                ? plainRule(entry)
                                : { ...entry, team: true, mine: plainRule(entry) }
                              : entry,
                          ),
                        ),
                      )
                    }
                  >
                    <Users className="size-3.5" />
                    {index === 0 && share.isNew && (
                      <NewBadge className="absolute -top-1.5 -right-2 px-1 text-[8px]" />
                    )}
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Regel nach oben"
                  disabled={locked || index === 0 || index === ownCount}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp className="size-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Regel nach unten"
                  disabled={locked || index === rules.length - 1 || index === ownCount - 1}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown className="size-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label="Regel entfernen"
                  disabled={locked}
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
            disabled={saving}
            onClick={() =>
              setRules((current) =>
                ownFirst([...current, { id: createConnectionId(), name: "", pattern: "" }]),
              )
            }
          >
            <Plus className="size-4" />
            Regel
          </Button>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              Abbrechen
            </Button>
            <Button size="sm" disabled={saving} onClick={() => void save()}>
              Speichern
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
