import { TriangleAlert } from "lucide-react";
import { useId } from "react";
import { NewBadge } from "@/components/new-badge";
import { Switch } from "@/components/ui/switch";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";

interface McpWorkflowsSectionProps {
  enabled: boolean;
  locked: boolean;
  onToggle: (enabled: boolean) => void;
}

export function McpWorkflowsSection({ enabled, locked, onToggle }: McpWorkflowsSectionProps) {
  const { ref, isNew } = useNewFeatureVisibility<HTMLLabelElement>("mcp.workflows");
  const id = useId();

  return (
    <label
      ref={ref}
      htmlFor={id}
      className="flex cursor-pointer items-start has-[:disabled]:cursor-not-allowed justify-between gap-6 rounded-xl px-3 py-3 transition-colors hover:bg-muted/40"
    >
      <span className="min-w-0 space-y-1">
        <span className="flex items-center gap-2 text-[13px] font-medium">
          Workflows steuern
          {isNew ? <NewBadge /> : null}
        </span>
        <span className="block text-xs text-muted-foreground">
          {locked
            ? "Von IT verwaltet"
            : "KI-Clients dürfen Workflows anlegen, ändern und ausführen"}
        </span>
        <span className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-400">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          Schritte laufen mit Automatisierungsrechten, ohne MCP-Masken, Read-only und
          Produktionssperre. Shell-Schritte laufen auf diesem Rechner.
        </span>
      </span>
      <Switch
        id={id}
        data-feature="mcp.workflows"
        checked={enabled && !locked}
        disabled={locked}
        onCheckedChange={onToggle}
        aria-label="KI-Clients dürfen Workflows steuern"
      />
    </label>
  );
}
