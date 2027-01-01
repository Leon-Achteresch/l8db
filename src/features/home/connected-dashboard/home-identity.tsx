import { ProviderLogo } from "@/components/provider-logo";
import { connectionSummary, providerFor } from "@/lib/connection-url";
import type { SavedConnection } from "@/lib/connections";
import { useTablesQuery } from "@/lib/queries";
import { cn } from "@/lib/utils";

export function HomeIdentity({ connection }: { connection: SavedConnection }) {
  const tables = useTablesQuery();
  const provider = providerFor(connection);
  const status = tables.isError ? "Verbindung prüfen" : tables.isPending ? "Lädt" : "Verbunden";
  const facts = [
    connectionSummary(connection.connectionString, connection.kind).host,
    connection.ssh?.host ? "SSH-Tunnel" : "",
    provider.capabilities.ssl
      ? `TLS ${connection.sslMode === "disable" ? "aus" : connection.sslMode}`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div data-startup="" className="flex min-w-0 items-center gap-3">
      <span
        title={`${provider.name} · ${status}`}
        className="relative grid size-9 shrink-0 place-items-center rounded-xl bg-muted"
      >
        <ProviderLogo providerId={provider.id} kind={connection.kind} className="size-5" />
        <span
          className={cn(
            "absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background",
            tables.isError
              ? "bg-destructive"
              : tables.isPending
                ? "bg-muted-foreground"
                : "bg-emerald-500",
          )}
        />
        <span role="status" className="sr-only">
          {status}
        </span>
      </span>
      <div className="min-w-0">
        <h1 className="truncate text-[17px] font-semibold leading-tight tracking-[-0.02em]">
          {connection.name}
        </h1>
        <p title={facts} className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
          {facts}
        </p>
      </div>
    </div>
  );
}
