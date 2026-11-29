import { Plus } from "lucide-react";
import { useRef } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { McpRuleItem } from "@/features/mcp/mcp-rule-item";
import type { RedactRule } from "@/lib/mcp";

interface McpRuleListProps {
  title: string;
  rules: RedactRule[];
  onChange: (rules: RedactRule[]) => void;
}

export function McpRuleList({ title, rules, onChange }: McpRuleListProps) {
  const latest = useRef(rules);
  latest.current = rules;
  const nextId = useRef(0);
  const ids = useRef<number[]>([]);
  if (ids.current.length !== rules.length) ids.current = rules.map(() => nextId.current++);
  const activeCount = rules.filter((r) => r.enabled).length;

  const setRule = (index: number, patch: Partial<RedactRule>) => {
    onChange(rules.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)));
  };

  const removeRule = (index: number) => {
    const removed = rules[index];
    const removedId = ids.current[index];
    ids.current = ids.current.filter((_, i) => i !== index);
    onChange(rules.filter((_, i) => i !== index));
    toast(`Regel „${removed.name}“ gelöscht`, {
      action: {
        label: "Rückgängig",
        onClick: () => {
          const current = latest.current;
          ids.current = [...ids.current.slice(0, index), removedId, ...ids.current.slice(index)];
          onChange([...current.slice(0, index), removed, ...current.slice(index)]);
        },
      },
    });
  };

  const addRule = () => {
    ids.current = [...ids.current, nextId.current++];
    onChange([...rules, { name: "Neue Regel", pattern: "", enabled: true }]);
  };

  return (
    <div className="space-y-2 rounded-2xl bg-muted/30 p-3">
      <div className="flex items-center justify-between gap-2 pl-1">
        <h3 className="flex items-baseline gap-2 text-[13px] font-semibold">
          {title}
          <span className="font-mono text-[11px] font-normal tabular-nums text-muted-foreground">
            {activeCount}/{rules.length}
          </span>
        </h3>
        <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={addRule}>
          <Plus className="size-3.5" />
          Regel
        </Button>
      </div>

      {rules.length === 0 ? (
        <p className="px-1 py-3 text-xs text-muted-foreground">Keine Regeln</p>
      ) : (
        <div className="space-y-1">
          {rules.map((rule, index) => (
            <McpRuleItem
              key={ids.current[index]}
              rule={rule}
              onUpdate={(patch) => setRule(index, patch)}
              onRemove={() => removeRule(index)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
