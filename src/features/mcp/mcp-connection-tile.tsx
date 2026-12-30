import { memo, useId } from "react";
import { ProviderLogo } from "@/components/provider-logo";
import { Switch } from "@/components/ui/switch";
import { McpConnectionSettings } from "@/features/mcp/mcp-connection-settings";
import { connectionSummary, providerFor } from "@/lib/connection-url";
import type { SavedConnection } from "@/lib/connections";
import { type McpConnection, mcpConnectionUnsupported } from "@/lib/mcp";
import { ensureStoredPassword } from "@/lib/password-prompt";
import { cn } from "@/lib/utils";

interface McpConnectionTileProps {
  connection: SavedConnection;
  mcp: McpConnection;
  onUpdate: (id: string, patch: Partial<McpConnection>) => void;
}

export const McpConnectionTile = memo(function McpConnectionTile({
  connection,
  mcp,
  onUpdate,
}: McpConnectionTileProps) {
  const id = useId();
  const disabledReason = mcpConnectionUnsupported(mcp);
  const provider = providerFor(connection);
  const endpoint = connectionSummary(connection.connectionString, connection.kind);
  const target = [endpoint.host, endpoint.database].filter(Boolean).join(" / ");
  const flags = mcp.exposed
    ? [
        { label: mcp.readOnly ? "Nur Lesen" : "Schreiben", warn: false },
        { label: "Prod", warn: mcp.allowProductionWrites && !mcp.readOnly },
        { label: "DDL", warn: mcp.allowDdl },
        { label: "Skripte", warn: mcp.allowScripts },
      ].filter((flag, index) => index === 0 || flag.warn)
    : [];

  return (
    <label
      htmlFor={id}
      title={disabledReason ?? undefined}
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-2xl p-3.5 transition-colors [contain-intrinsic-size:auto_6.5rem] [content-visibility:auto]",
        disabledReason
          ? "bg-muted/20 opacity-55"
          : mcp.exposed
            ? "cursor-pointer bg-primary/10 hover:bg-primary/14"
            : "cursor-pointer bg-muted/30 hover:bg-muted/55",
      )}
    >
      <span className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-background/80 shadow-xs">
          <ProviderLogo providerId={provider.id} kind={connection.kind} className="size-[18px]" />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[13px] font-medium">{connection.name}</span>
          <span className="truncate font-mono text-[11px] text-muted-foreground">
            {target || provider.name}
          </span>
        </span>
        <Switch
          id={id}
          checked={mcp.exposed}
          disabled={Boolean(disabledReason) && !mcp.exposed}
          onCheckedChange={async (exposed) => {
            if (exposed && !(await ensureStoredPassword(connection))) return;
            onUpdate(connection.id, { exposed });
          }}
          aria-label={`${connection.name} freigeben`}
        />
      </span>
      <span
        data-tour={mcp.exposed ? "mcp-rights" : undefined}
        className="flex min-h-6 items-center gap-1"
      >
        {disabledReason ? (
          <span className="truncate text-[11px] text-muted-foreground">{disabledReason}</span>
        ) : mcp.exposed ? (
          <>
            {flags.map((flag) => (
              <span
                key={flag.label}
                className={cn(
                  "rounded-full px-2 py-0.5 text-[10px] font-medium",
                  flag.warn
                    ? "bg-amber-500/12 text-amber-600 dark:text-amber-400"
                    : "bg-background/70 text-muted-foreground",
                )}
              >
                {flag.label}
              </span>
            ))}
            <span className="ml-auto">
              <McpConnectionSettings
                connection={mcp}
                onUpdate={(patch) => onUpdate(connection.id, patch)}
              />
            </span>
          </>
        ) : (
          <span className="truncate text-[11px] text-muted-foreground">{provider.name}</span>
        )}
      </span>
    </label>
  );
});
