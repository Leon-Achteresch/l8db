import type { LucideIcon } from "lucide-react";
import { useId } from "react";

interface McpLimitFieldProps {
  label: string;
  value: number;
  unit: string;
  min: number;
  max: number;
  icon: LucideIcon;
  onChange: (value: number) => void;
}

export function McpLimitField({
  label,
  value,
  unit,
  min,
  max,
  icon: Icon,
  onChange,
}: McpLimitFieldProps) {
  const id = useId();

  return (
    <label
      htmlFor={id}
      className="flex cursor-text flex-col gap-4 rounded-2xl bg-muted/30 p-4 transition-colors focus-within:bg-muted/55 hover:bg-muted/45"
    >
      <span className="flex items-center gap-2 text-xs text-muted-foreground">
        <Icon className="size-3.5" strokeWidth={1.75} />
        {label}
      </span>
      <input
        key={value}
        id={id}
        type="number"
        min={min}
        max={max}
        defaultValue={value}
        className="w-full min-w-0 bg-transparent text-3xl font-semibold tracking-tight tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        onBlur={(event) => {
          const raw = event.target.value.trim();
          const next = Number(raw);
          const clamped =
            raw && Number.isFinite(next) ? Math.min(max, Math.max(min, Math.round(next))) : value;
          event.target.value = String(clamped);
          if (clamped !== value) onChange(clamped);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
      <span className="text-[11px] tabular-nums text-muted-foreground">
        {unit} · {min.toLocaleString("de-DE")} – {max.toLocaleString("de-DE")}
      </span>
    </label>
  );
}
