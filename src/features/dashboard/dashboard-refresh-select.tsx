import { TimerIcon } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

const REFRESH_OPTIONS = [
  ["0", "Manuell"],
  ["30", "Alle 30 s"],
  ["60", "Jede Minute"],
  ["300", "Alle 5 Min."],
] as const;

export function DashboardRefreshSelect({
  value,
  onChange,
  className,
}: {
  value: number;
  onChange: (seconds: number) => void;
  className?: string;
}) {
  return (
    <Select value={String(value)} onValueChange={(next) => onChange(Number(next))}>
      <SelectTrigger
        size="sm"
        aria-label="Automatisch neu laden"
        className={cn("h-7 text-xs", className)}
      >
        {value > 0 && <TimerIcon className="size-3.5" />}
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        {REFRESH_OPTIONS.map(([option, label]) => (
          <SelectItem key={option} value={option}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
