import {
  ArrowDown,
  ArrowUp,
  Group,
  KeyRound,
  MoreHorizontal,
  Pencil,
  Plus,
  Star,
  Trash2,
} from "lucide-react";
import { AnimatePresence } from "motion/react";
import type { ReactNode } from "react";
import { IconMenu, IconMenuContent, IconMenuItem, IconMenuSeparator } from "@/components/icon-menu";
import { PresenceButton } from "@/components/motion/presence-button";
import { ProviderLogo } from "@/components/provider-logo";
import { Button } from "@/components/ui/button";
import { DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
  type Groupable,
  type HostGroupRule,
  type ServerGroup,
  suggestHostPattern,
} from "@/lib/connection-groups";
import { providerFor } from "@/lib/connection-url";
import type { SavedConnection } from "@/lib/connections";

export function ServerGroupSection<T extends Groupable>({
  group,
  favorite,
  actions,
  children,
}: {
  group: ServerGroup<T>;
  favorite?: boolean;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const provider = providerFor(group.connections[0]);
  return (
    <section className="flex flex-col gap-3">
      <header className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/60 bg-background/95 px-3 py-2 shadow-2xs backdrop-blur-sm">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg border bg-muted/40">
            <ProviderLogo providerId={provider.id} kind={group.kind} className="size-4" />
          </span>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate font-mono text-sm font-semibold tracking-tight">
                {group.label}
              </h2>
              {favorite && <Star className="size-3 shrink-0 fill-current text-amber-500" />}
            </div>
            <p className="text-[11px] text-muted-foreground">
              {group.connections.length}{" "}
              {group.connections.length === 1 ? "Verbindung" : "Verbindungen"}
              {` · ${provider.name}`}
            </p>
          </div>
        </div>
        {actions}
      </header>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(15rem,100%),1fr))] gap-3.5">
        {children}
      </div>
    </section>
  );
}

export function ConnectionServerGroupSection({
  group,
  favoriteServerKeys,
  allGroups,
  openEditor,
  setBulkGroup,
  setSchemasToUser,
  toggleServerFavorite,
  setRulesDialog,
  moveServerGroup,
  setDeleteGroup,
  children,
}: {
  group: ServerGroup;
  favoriteServerKeys: string[];
  allGroups: ServerGroup[];
  openEditor: (id: string | null, from?: SavedConnection | null) => void;
  setBulkGroup: (group: ServerGroup) => void;
  setSchemasToUser: (group: ServerGroup) => void;
  toggleServerFavorite: (value: string) => void;
  setRulesDialog: (value: { draft: Omit<HostGroupRule, "id"> | null }) => void;
  moveServerGroup: (key: string, delta: number) => void;
  setDeleteGroup: (group: ServerGroup) => void;
  children: ReactNode;
}) {
  return (
    <ServerGroupSection
      group={group}
      favorite={favoriteServerKeys.includes(group.key)}
      actions={
        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="xs"
            onClick={() => openEditor("new", group.connections[0])}
          >
            <Plus className="size-3.5" />
            Verbindung hinzufügen
          </Button>
          <AnimatePresence initial={false}>
            {group.connections.length > 1 && !group.ruleId && group.kind === "oracle" && (
              <PresenceButton
                key="presence"
                exit={false}
                variant="outline"
                size="xs"
                onClick={() => setBulkGroup(group)}
              >
                <Pencil className="size-3.5" />
                Host &amp; Service
              </PresenceButton>
            )}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {group.connections.length > 1 && group.kind === "oracle" && (
              <PresenceButton
                key="presence"
                exit={false}
                variant="outline"
                size="xs"
                title="Setzt den Schema-Filter jeder Verbindung auf ihren Benutzer"
                onClick={() => setSchemasToUser(group)}
              >
                <KeyRound className="size-3.5" />
                Schema = Benutzer
              </PresenceButton>
            )}
          </AnimatePresence>
          <IconMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-xs" aria-label={`${group.label} Aktionen`}>
                <MoreHorizontal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <IconMenuContent>
              <IconMenuItem
                icon={
                  <Star
                    className={
                      favoriteServerKeys.includes(group.key) ? "fill-current text-amber-500" : ""
                    }
                  />
                }
                label={favoriteServerKeys.includes(group.key) ? "Aus Favoriten" : "Als Favorit"}
                onSelect={() => toggleServerFavorite(group.key)}
              />
              <IconMenuItem
                icon={<Group />}
                label={group.ruleId ? "Gruppierung bearbeiten" : "Ähnliche Hosts gruppieren"}
                onSelect={() => {
                  const first = group.connections[0];
                  setRulesDialog({
                    draft:
                      group.ruleId || !first
                        ? null
                        : { name: "", pattern: suggestHostPattern(first) },
                  });
                }}
              />
              <IconMenuSeparator />
              <IconMenuItem
                icon={<ArrowUp />}
                label="Nach oben"
                disabled={allGroups[0]?.key === group.key}
                onSelect={() => moveServerGroup(group.key, -1)}
              />
              <IconMenuItem
                icon={<ArrowDown />}
                label="Nach unten"
                disabled={allGroups.at(-1)?.key === group.key}
                onSelect={() => moveServerGroup(group.key, 1)}
              />
              <IconMenuSeparator />
              <IconMenuItem
                icon={<Trash2 />}
                label="Alle löschen"
                variant="destructive"
                onSelect={() => setDeleteGroup(group)}
              />
            </IconMenuContent>
          </IconMenu>
        </div>
      }
    >
      {children}
    </ServerGroupSection>
  );
}
