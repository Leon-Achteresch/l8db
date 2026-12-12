import { NewBadge } from "@/components/new-badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { DECIMAL_SEPARATOR_OPTIONS } from "./constants";
import type { CsvImportState } from "./use-csv-import";

type DecimalSeparatorSelectProps = Pick<CsvImportState, "decimalSeparator" | "setDecimalSeparator">;

export function DecimalSeparatorSelect({
  decimalSeparator,
  setDecimalSeparator,
}: DecimalSeparatorSelectProps) {
  const feature = useNewFeatureVisibility<HTMLDivElement>("import.csv.decimal-separator");
  return (
    <div ref={feature.ref} className="flex items-center gap-1.5">
      <Select
        value={decimalSeparator}
        onValueChange={(value) => setDecimalSeparator(value as typeof decimalSeparator)}
      >
        <SelectTrigger
          size="sm"
          className="w-auto gap-1.5 text-xs"
          aria-label="Dezimaltrennzeichen"
        >
          <span className="text-muted-foreground">Dezimal</span>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {DECIMAL_SEPARATOR_OPTIONS.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {feature.isNew && <NewBadge />}
    </div>
  );
}
