import { Terminal } from "lucide-react";
import { ThesvgIcon } from "@/components/provider-logo";
import { Button } from "@/components/ui/button";
import { mcpClientSvg } from "@/features/mcp/mcp-client-icons";
import type { McpClient } from "@/lib/mcp";
import { cn } from "@/lib/utils";

interface McpClientTileProps {
  client: McpClient;
  onToggle: () => void;
}

export function McpClientTile({ client, onToggle }: McpClientTileProps) {
  const logo = mcpClientSvg(client.id);
  return (
    <div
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
          <span className="truncate text-[13px] font-medium">{client.name}</span>
          <span
            className={cn(
              "flex items-center gap-1.5 text-[11px]",
              client.registered
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-muted-foreground",
            )}
          >
            <span
              className={cn(
                "size-1.5 rounded-full",
                client.registered
                  ? "bg-emerald-500"
                  : client.installed
                    ? "bg-muted-foreground/60"
                    : "bg-muted-foreground/25",
              )}
            />
            {client.registered ? "Verbunden" : client.installed ? "Erkannt" : "Nicht gefunden"}
          </span>
        </div>
        <Button
          variant={client.registered ? "ghost" : client.installed ? "default" : "secondary"}
          size="sm"
          className="h-7 shrink-0 rounded-full px-3 text-xs"
          title={client.registered ? undefined : "Legt vorher eine .bak-Sicherung an"}
          onClick={onToggle}
        >
          {client.registered ? "Entfernen" : "Eintragen"}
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
