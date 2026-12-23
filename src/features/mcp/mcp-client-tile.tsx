import { Terminal, Trash2 } from "lucide-react";
import { NewBadge } from "@/components/new-badge";
import { ThesvgIcon } from "@/components/provider-logo";
import { Button } from "@/components/ui/button";
import { mcpClientSvg } from "@/features/mcp/mcp-client-icons";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import type { McpClient } from "@/lib/mcp";
import { cn } from "@/lib/utils";

interface McpClientTileProps {
  client: McpClient;
  onToggle: () => void;
  onGuide?: () => void;
}

export function McpClientTile({ client, onToggle, onGuide }: McpClientTileProps) {
  const logo = mcpClientSvg(client.id);
  const { ref, isNew } = useNewFeatureVisibility<HTMLDivElement>(
    onGuide ? "mcp.clients.deutschlandgpt" : undefined,
  );
  const pending = Boolean(onGuide) && client.registered && client.lastSeen === null;
  return (
    <div
      ref={ref}
      data-feature={onGuide ? "mcp.clients.deutschlandgpt" : undefined}
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-2xl p-3.5 transition-colors",
        client.registered ? "bg-primary/10" : "bg-muted/30 hover:bg-muted/50",
      )}
    >
      <div className="flex items-center gap-3">
        <span
          className={cn(
            "grid size-9 shrink-0 place-items-center rounded-xl bg-background/80 shadow-xs",
            !client.installed && !client.registered && "opacity-50 grayscale",
          )}
        >
          {logo ? (
            <ThesvgIcon svg={logo} className="size-[18px]" />
          ) : (
            <Terminal className="size-4" />
          )}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-[13px] font-medium">{client.name}</span>
            {onGuide && isNew ? <NewBadge /> : null}
          </span>
          <span
            className={cn(
              "flex items-center gap-1.5 text-[11px]",
              pending
                ? "text-amber-600 dark:text-amber-400"
                : client.registered
                  ? "text-emerald-600 dark:text-emerald-400"
                  : "text-muted-foreground",
            )}
          >
            <span
              className={cn(
                "size-1.5 rounded-full",
                pending
                  ? "bg-amber-500"
                  : client.registered
                    ? "bg-emerald-500"
                    : client.installed
                      ? "bg-muted-foreground/60"
                      : "bg-muted-foreground/25",
              )}
            />
            {pending
              ? "Freigabe fehlt"
              : client.registered
                ? "Verbunden"
                : client.installed
                  ? "Erkannt"
                  : "Nicht gefunden"}
          </span>
        </div>
        {onGuide && client.registered ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`Aus ${client.name} entfernen`}
            title="Entfernen"
            onClick={onToggle}
          >
            <Trash2 />
          </Button>
        ) : null}
        <Button
          variant={
            pending || (!client.registered && client.installed)
              ? "default"
              : client.registered
                ? "ghost"
                : "secondary"
          }
          size="sm"
          className="h-7 shrink-0 rounded-full px-3 text-xs"
          title={client.registered ? undefined : "Legt vorher eine .bak-Sicherung an"}
          onClick={onGuide ?? onToggle}
        >
          {onGuide
            ? pending
              ? "Fortsetzen"
              : client.registered
                ? "Anleitung"
                : "Einrichten"
            : client.registered
              ? "Entfernen"
              : "Eintragen"}
        </Button>
      </div>
      <span
        className="truncate font-mono text-[11px] text-muted-foreground"
        title={client.configPath}
      >
        {client.configPath}
      </span>
    </div>
  );
}
