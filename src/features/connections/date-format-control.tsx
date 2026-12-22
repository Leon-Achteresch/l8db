import { SegmentedControl } from "@/components/motion/segmented-control";
import type { DateFormat } from "@/lib/connections";

interface Props {
  value: DateFormat | null;
  onChange: (value: DateFormat | null) => void;
}

export function DateFormatControl({ value, onChange }: Props) {
  return (
    <SegmentedControl<DateFormat | "iso">
      label="Datum und Zahlen in SQL"
      value={value ?? "iso"}
      options={[
        { value: "iso", label: "2026-12-24", title: "2026-12-24 und 1.5" },
        { value: "de", label: "24.12.2026", title: "24.12.2026 und 1,5" },
      ]}
      onChange={(next) => onChange(next === "iso" ? null : next)}
    />
  );
}
