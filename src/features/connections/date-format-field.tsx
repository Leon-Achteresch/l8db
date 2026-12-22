import { NewBadge } from "@/components/new-badge";
import type { DateFormat } from "@/lib/connections";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { DateFormatControl } from "./date-format-control";

interface Props {
  value: DateFormat | null;
  onChange: (value: DateFormat | null) => void;
}

export function DateFormatField({ value, onChange }: Props) {
  const feature = useNewFeatureVisibility("connections.advanced.date-format");
  return (
    <div
      ref={feature.ref}
      className="flex items-center justify-between gap-3 text-xs font-medium tabular-nums"
    >
      <span>Datum und Zahlen in SQL {feature.isNew && <NewBadge />}</span>
      <DateFormatControl value={value} onChange={onChange} />
    </div>
  );
}
