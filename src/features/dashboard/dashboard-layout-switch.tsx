import { NewBadge } from "@/components/new-badge";
import { Switch } from "@/components/ui/switch";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";

export function DashboardLayoutSwitch({
  featureId,
  label,
  checked,
  onChange,
}: {
  featureId: "dashboard.design.timeline" | "dashboard.design.outline";
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const feature = useNewFeatureVisibility<HTMLDivElement>(featureId);
  return (
    <div ref={feature.ref} className="flex items-center justify-between gap-2 text-xs">
      <span className="flex items-center gap-1.5">
        {label}
        {feature.isNew && <NewBadge />}
      </span>
      <Switch aria-label={label} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}
