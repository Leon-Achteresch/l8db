import { DateInput } from "@/components/date-input";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { ActionParam } from "@/lib/dashboards";

export function ActionParamField({
  param,
  value,
  fixed,
  problem,
  onChange,
}: {
  param: ActionParam;
  value: string;
  fixed: boolean;
  problem: string | null;
  onChange: (value: string) => void;
}) {
  const id = `action-param-${param.name}`;
  const label = param.label || param.name;
  const field = fixed ? (
    <p id={id} className="truncate rounded-md bg-muted/40 px-2.5 py-1.5 text-sm">
      {value || "–"}
    </p>
  ) : param.type === "select" && param.options?.length ? (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} size="sm" aria-label={label}>
        <SelectValue placeholder="Wählen" />
      </SelectTrigger>
      <SelectContent searchable={param.options.length > 8}>
        {param.options.map((option) => (
          <SelectItem key={option} value={option}>
            {option}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  ) : param.type === "date" ? (
    <DateInput id={id} aria-label={label} value={value} onValueChange={onChange} />
  ) : (
    <Input
      id={id}
      aria-label={label}
      type={param.type === "number" ? "number" : "text"}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
        {param.optional && <span className="font-normal">optional</span>}
      </Label>
      {field}
      {problem && (fixed || value.trim()) && <p className="text-xs text-destructive">{problem}</p>}
    </div>
  );
}
