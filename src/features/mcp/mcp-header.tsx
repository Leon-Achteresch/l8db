import { Route } from "lucide-react";
import { useId } from "react";
import { HotkeyKbd } from "@/components/hotkey-kbd";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { cn } from "@/lib/utils";

interface McpHeaderProps {
  enabled: boolean;
  onToggleEnabled: (enabled: boolean) => void;
  onGuide: () => void;
}

export function McpHeader({ enabled, onToggleEnabled, onGuide }: McpHeaderProps) {
  const id = useId();
  const guide = useNewFeatureVisibility<HTMLButtonElement>("mcp.guide");
  return (
    <header className="flex items-center justify-between gap-4">
      <div className="flex min-w-0 items-center gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">MCP</h1>
        <span
          className={cn(
            "flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium",
            enabled
              ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
              : "bg-amber-500/10 text-amber-600 dark:text-amber-400",
          )}
        >
          <span
            className={cn("size-1.5 rounded-full", enabled ? "bg-emerald-500" : "bg-amber-500")}
          />
          {enabled ? "Läuft" : "Pausiert"}
        </span>
        <span className="hidden text-muted-foreground sm:inline-flex">
          <HotkeyKbd command="go.mcp" />
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button
          ref={guide.ref}
          data-feature="mcp.guide"
          variant="ghost"
          size="sm"
          className="rounded-full text-xs text-muted-foreground"
          onClick={onGuide}
        >
          <Route />
          Einführung
          {guide.isNew ? <NewBadge /> : null}
        </Button>
        <label
          htmlFor={id}
          data-tour="mcp-server"
          className="flex shrink-0 cursor-pointer items-center gap-2.5 rounded-full bg-muted/40 py-1.5 pr-1.5 pl-3.5 text-xs font-medium transition-colors hover:bg-muted/70"
        >
          Server
          <Switch
            id={id}
            data-feature="mcp.server"
            checked={enabled}
            onCheckedChange={onToggleEnabled}
            aria-label="MCP-Server aktivieren oder pausieren"
          />
        </label>
      </div>
    </header>
  );
}
