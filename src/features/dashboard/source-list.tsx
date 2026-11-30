import { useQuery } from "@tanstack/react-query";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, DatabaseIcon } from "lucide-react";
import { useState } from "react";
import { ProviderLogo } from "@/components/provider-logo";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { queryErrorMessage } from "@/lib/connection-url";
import { type SavedConnection, useConnectionsStore } from "@/lib/connections";
import { type DatasetSource, sourceKey } from "@/lib/dashboards";
import { listDatabases, listSchemas } from "@/lib/db";
import { prepareConnection } from "@/lib/prepare-connection";
import { capabilitiesFor } from "@/lib/providers";
import { effectiveConnectionString } from "@/lib/ssh";

export function SourceList({
  selected,
  onPick,
}: {
  selected: Set<string>;
  onPick: (source: DatasetSource) => void;
}) {
  const connections = useConnectionsStore((state) => state.connections);
  const usable = connections.filter(
    (connection) => capabilitiesFor(connection.kind).query_language === "sql",
  );
  const [open, setOpen] = useState<SavedConnection | null>(null);
  const byDatabase = Boolean(open && capabilitiesFor(open.kind).databases);
  const databases = useQuery({
    queryKey: ["source-databases", open?.id],
    queryFn: async () => {
      const ready = await prepareConnection(open?.id ?? "");
      const url = effectiveConnectionString(ready);
      return capabilitiesFor(ready.kind).databases
        ? listDatabases(ready.kind, url)
        : listSchemas(ready.kind, url);
    },
    enabled: Boolean(open),
    staleTime: 60_000,
  });
  const mark = (source: DatasetSource) =>
    selected.has(sourceKey(source)) ? <CheckIcon className="size-3.5" /> : null;

  if (open)
    return (
      <Command>
        <button
          type="button"
          onClick={() => setOpen(null)}
          className="flex items-center gap-1.5 border-b px-3 py-2 text-left text-xs font-medium hover:bg-muted/60"
        >
          <ChevronLeftIcon className="size-3.5" />
          <ProviderLogo kind={open.kind} className="size-3.5" />
          <span className="truncate">{open.name}</span>
        </button>
        <CommandInput placeholder={byDatabase ? "Datenbank suchen…" : "Schema suchen…"} />
        <CommandList>
          {databases.isPending ? (
            <p className="px-3 py-4 text-xs text-muted-foreground">Wird geladen…</p>
          ) : databases.isError ? (
            <p role="alert" className="px-3 py-4 text-xs text-destructive">
              {queryErrorMessage(databases.error)}
            </p>
          ) : (
            <>
              <CommandEmpty>Nichts gefunden.</CommandEmpty>
              <CommandGroup>
                {databases.data.map((database) => {
                  const source = byDatabase
                    ? { connectionId: open.id, database, name: open.name }
                    : { connectionId: open.id, schema: database, name: open.name };
                  return (
                    <CommandItem key={database} value={database} onSelect={() => onPick(source)}>
                      <DatabaseIcon className="size-3.5 text-muted-foreground" />
                      <span className="truncate">{database}</span>
                      <span data-slot="command-shortcut" className="ml-auto">
                        {mark(source)}
                      </span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            </>
          )}
        </CommandList>
      </Command>
    );

  return (
    <Command>
      <CommandInput placeholder="Verbindung suchen…" />
      <CommandList>
        <CommandEmpty>Keine Verbindung gefunden.</CommandEmpty>
        <CommandGroup>
          {usable.map((connection) => {
            const source = { connectionId: connection.id, name: connection.name };
            return (
              <CommandItem
                key={connection.id}
                value={`${connection.name} ${connection.id}`}
                onSelect={() => onPick(source)}
              >
                <ProviderLogo kind={connection.kind} className="size-3.5" />
                <span className="truncate">{connection.name}</span>
                <span
                  data-slot="command-shortcut"
                  className="ml-auto flex shrink-0 items-center gap-1"
                >
                  {mark(source)}
                  {(capabilitiesFor(connection.kind).databases ||
                    capabilitiesFor(connection.kind).schemas) && (
                    <button
                      type="button"
                      aria-label={`Datenbank oder Schema von ${connection.name} wählen`}
                      title="Datenbank oder Schema dieser Verbindung wählen"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation();
                        setOpen(connection);
                      }}
                      className="-mr-1 grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground"
                    >
                      <ChevronRightIcon className="size-3.5" />
                    </button>
                  )}
                </span>
              </CommandItem>
            );
          })}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}
