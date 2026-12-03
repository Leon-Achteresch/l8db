import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import type { RedactRule } from "@/lib/mcp";

interface McpRuleItemProps {
  rule: RedactRule;
  onUpdate: (patch: Partial<RedactRule>) => void;
  onRemove: () => void;
}

export function McpRuleItem({ rule, onUpdate, onRemove }: McpRuleItemProps) {
  return (
    <div className="group flex items-center gap-2 pl-1">
      <Checkbox
        checked={rule.enabled}
        onCheckedChange={(checked) => onUpdate({ enabled: checked === true })}
        aria-label={`${rule.name} aktiv`}
      />
      <Input
        className="h-8 w-36 shrink-0 bg-background text-xs"
        value={rule.name}
        placeholder="Regelname"
        onChange={(event) => onUpdate({ name: event.target.value })}
        aria-label="Regelname"
      />
      <Input
        className="h-8 min-w-0 flex-1 bg-background font-mono text-[11px]"
        value={rule.pattern}
        placeholder="Regex"
        onChange={(event) => onUpdate({ pattern: event.target.value })}
        aria-label="Regex-Muster"
      />
      <Button
        variant="ghost"
        size="icon"
        className="size-8 shrink-0 text-muted-foreground opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 hover:text-destructive pointer-coarse:opacity-100"
        onClick={onRemove}
        aria-label={`${rule.name} löschen`}
      >
        <Trash2 className="size-3.5" />
      </Button>
    </div>
  );
}
