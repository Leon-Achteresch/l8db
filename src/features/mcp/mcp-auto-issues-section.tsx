import { useId } from "react";
import { NewBadge } from "@/components/new-badge";
import { Switch } from "@/components/ui/switch";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import type { NewFeatureId } from "@/lib/new-features";

interface McpAutoIssuesSectionProps {
  label: string;
  featureId: NewFeatureId;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
}

export function McpAutoIssuesSection({
  label,
  featureId,
  enabled,
  onToggle,
}: McpAutoIssuesSectionProps) {
  const { ref, isNew } = useNewFeatureVisibility<HTMLLabelElement>(featureId);
  const id = useId();

  return (
    <label
      ref={ref}
      htmlFor={id}
      className="flex cursor-pointer items-center justify-between gap-6 rounded-xl px-3 py-3 transition-colors hover:bg-muted/40"
    >
      <span className="flex min-w-0 items-center gap-2 text-[13px] font-medium">
        {label}
        {isNew ? <NewBadge /> : null}
      </span>
      <Switch
        id={id}
        data-feature={featureId}
        checked={enabled}
        onCheckedChange={onToggle}
        aria-label={label}
      />
    </label>
  );
}
