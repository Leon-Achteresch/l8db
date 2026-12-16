import { Plug, Search, Sparkles } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { ProviderLogo } from "@/components/provider-logo";
import type { StoredServer } from "@/lib/ai/store";
import { providerFor } from "@/lib/connection-url";
import type { SavedConnection } from "@/lib/connections";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { appear, presence } from "@/lib/motion-presets";
import { searchMatcher } from "@/lib/regex-search/patterns";
import { cn } from "@/lib/utils";
import { AiContextRow as Row } from "./ai-context-row";

interface Props {
  connections: SavedConnection[];
  activeId: string | null;
  mentioned: string[];
  setMentioned: (ids: string[]) => void;
  skills: { name: string; path: string }[];
  selectedSkills: string[];
  setSelectedSkills: (paths: string[]) => void;
  servers: StoredServer[];
  selectedServers: string[];
  setSelectedServers: (ids: string[]) => void;
  disabled: boolean;
  part: "connections" | "tools";
}

const heading =
  "px-2 pt-1.5 pb-1 text-[10px] font-medium tracking-wide text-muted-foreground uppercase";
const empty = "px-2 py-2 text-[11px] text-muted-foreground";

export function AiContext({
  connections,
  activeId,
  mentioned,
  setMentioned,
  skills,
  selectedSkills,
  setSelectedSkills,
  servers,
  selectedServers,
  setSelectedServers,
  disabled,
  part,
}: Props) {
  const connectionsFeature = useNewFeatureVisibility<HTMLDivElement>("ai.context.connections");
  const skillsFeature = useNewFeatureVisibility<HTMLDivElement>("ai.context.skills");
  const toggle = (entries: string[], id: string) =>
    entries.includes(id) ? entries.filter((entry) => entry !== id) : [...entries, id];
  const [query, setQuery] = useState("");
  const visibleServers = servers.filter((server) => !server.deleted);
  if (part === "connections") {
    const matches = searchMatcher(query.trim(), null);
    const visible = connections
      .filter(
        (connection) => !matches || matches(`${connection.name} ${providerFor(connection).name}`),
      )
      .sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId));
    return (
      <div ref={connectionsFeature.ref} className="max-h-[65vh] overflow-auto p-1.5 pt-0">
        <div className="sticky top-0 z-10 -mx-1.5 mb-1 flex h-9 items-center gap-2 bg-popover px-3.5">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.stopPropagation();
                setQuery("");
              }
            }}
            aria-label="Verbindungen suchen"
            placeholder="Verbindung suchen…"
            autoComplete="off"
            className="h-full min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
          />
          <AnimatePresence initial={false}>
            {mentioned.length > 0 && (
              <motion.span
                key="presence"
                {...presence("fade")}
                className="text-[10px] text-muted-foreground tabular-nums"
              >
                {mentioned.length + (activeId ? 1 : 0)}
              </motion.span>
            )}
          </AnimatePresence>
        </div>
        <p className={heading}>Verbindungen</p>
        {visible.map((connection) => {
          const active = connection.id === activeId;
          const provider = providerFor(connection);
          return (
            <Row
              key={connection.id}
              icon={
                <ProviderLogo
                  providerId={provider.id}
                  kind={connection.kind}
                  className="size-3.5"
                />
              }
              label={connection.name}
              hint={active ? `${provider.name} · aktiv` : provider.name}
              checked={active || mentioned.includes(connection.id)}
              disabled={disabled || active}
              onToggle={() => setMentioned(toggle(mentioned, connection.id))}
            />
          );
        })}
        <AnimatePresence initial={false}>
          {connections.length === 0 && (
            <motion.p key="presence" {...appear("rise")} className={empty}>
              Noch keine Verbindungen vorhanden.
            </motion.p>
          )}
        </AnimatePresence>
        <AnimatePresence initial={false}>
          {connections.length > 0 && visible.length === 0 && (
            <motion.p key="presence" {...appear("rise")} className={empty}>
              Keine Treffer.
            </motion.p>
          )}
        </AnimatePresence>
        <p className="mt-1 border-t px-2 pt-2 pb-1 text-[10px] text-muted-foreground">
          Die aktive Verbindung ist immer dabei.
        </p>
      </div>
    );
  }
  return (
    <div className="max-h-[65vh] overflow-auto p-1.5">
      <div ref={skillsFeature.ref}>
        <p className={heading}>Skills</p>
        {skills.map((skill) => (
          <Row
            key={skill.path}
            icon={<Sparkles className="size-3.5 text-muted-foreground" />}
            label={skill.name}
            title={skill.path}
            checked={selectedSkills.includes(skill.path)}
            disabled={disabled}
            onToggle={() => setSelectedSkills(toggle(selectedSkills, skill.path))}
          />
        ))}
        <AnimatePresence initial={false}>
          {!skills.length && (
            <motion.p key="presence" {...appear("rise")} className={empty}>
              Keine lokalen Skills gefunden.
            </motion.p>
          )}
        </AnimatePresence>
      </div>
      <p className={cn(heading, "mt-1 border-t pt-2.5")}>MCP-Server</p>
      {visibleServers.map((server) => (
        <Row
          key={server.id}
          icon={<Plug className="size-3.5 text-muted-foreground" />}
          label={server.name}
          checked={selectedServers.includes(server.id)}
          disabled={disabled}
          onToggle={() => setSelectedServers(toggle(selectedServers, server.id))}
        />
      ))}
      <AnimatePresence initial={false}>
        {!visibleServers.length && (
          <motion.p key="presence" {...appear("rise")} className={empty}>
            Server unter Einstellungen hinzufügen.
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}
