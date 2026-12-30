import { Database, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { McpConnectionTile } from "@/features/mcp/mcp-connection-tile";
import { McpEmptyState } from "@/features/mcp/mcp-empty-state";
import { McpSectionHeader } from "@/features/mcp/mcp-section-header";
import { matchesConnectionQuery } from "@/lib/connection-groups";
import { sortConnectionsByName, useConnectionsStore } from "@/lib/connections";
import type { McpConnection } from "@/lib/mcp";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 120;

interface McpConnectionsSectionProps {
  connections: McpConnection[];
  focusSearch?: boolean;
  onUpdateConnection: (id: string, patch: Partial<McpConnection>) => void;
}

export function McpConnectionsSection({
  connections,
  focusSearch,
  onUpdateConnection,
}: McpConnectionsSectionProps) {
  const searchRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [onlyExposed, setOnlyExposed] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);

  useEffect(() => {
    if (focusSearch) searchRef.current?.focus();
  }, [focusSearch]);
  const saved = useConnectionsStore((state) => state.connections);

  const byId = useMemo(
    () => new Map(connections.map((connection) => [connection.id, connection])),
    [connections],
  );
  const filtered = useMemo(
    () =>
      sortConnectionsByName(
        saved.filter((connection) => {
          const mcp = byId.get(connection.id);
          if (!mcp || (onlyExposed && !mcp.exposed)) return false;
          return matchesConnectionQuery(connection, search);
        }),
      ),
    [saved, byId, onlyExposed, search],
  );
  const exposed = connections.some((connection) => connection.exposed);
  return (
    <section
      data-tour="mcp-connections"
      data-tour-ready={exposed || undefined}
      className="space-y-4"
    >
      <McpSectionHeader title="Verbindungen">
        <div className="relative w-full sm:w-56">
          <Search className="absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={searchRef}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Suchen…"
            aria-label="Verbindung suchen"
            className="h-8 pl-8 text-xs"
          />
        </div>
        <div className="flex h-8 shrink-0 items-center rounded-full bg-muted/50 p-0.5 text-xs">
          {[false, true].map((value) => (
            <button
              key={String(value)}
              type="button"
              aria-pressed={onlyExposed === value}
              onClick={() => setOnlyExposed(value)}
              className={cn(
                "h-full cursor-pointer rounded-full px-3 font-medium transition-colors",
                onlyExposed === value
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {value ? "Freigegeben" : "Alle"}
            </button>
          ))}
        </div>
      </McpSectionHeader>

      {connections.length === 0 ? (
        <McpEmptyState icon={Database} title="Noch keine Verbindungen" />
      ) : filtered.length === 0 ? (
        <McpEmptyState
          icon={Search}
          title="Keine Treffer"
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setSearch("");
                setOnlyExposed(false);
              }}
            >
              Filter zurücksetzen
            </Button>
          }
        />
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-2">
          {filtered.slice(0, limit).map((connection) => {
            const mcp = byId.get(connection.id);
            if (!mcp) return null;
            return (
              <McpConnectionTile
                key={connection.id}
                connection={connection}
                mcp={mcp}
                onUpdate={onUpdateConnection}
              />
            );
          })}
          {filtered.length > limit ? (
            <Button
              variant="ghost"
              className="col-span-full h-10 rounded-2xl bg-muted/20 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => setLimit((current) => current + PAGE_SIZE)}
            >
              {filtered.length - limit} weitere anzeigen
            </Button>
          ) : null}
        </div>
      )}
    </section>
  );
}
