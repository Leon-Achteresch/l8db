import { CheckIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface Props {
  name: string;
  value: string;
  selected: boolean;
  onSelect: () => void;
  icon: ReactNode;
  title: string;
  hint?: string;
}

export function OnboardingOption({ name, value, selected, onSelect, icon, title, hint }: Props) {
  return (
    <label
      data-option={value}
      className={cn(
        "flex cursor-pointer items-center gap-3 rounded-xl p-3 transition-colors active:bg-muted has-focus-visible:outline-2 has-focus-visible:outline-ring",
        selected ? "bg-primary/10" : "bg-muted/60 hover:bg-muted",
      )}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={selected}
        onChange={onSelect}
        className="sr-only"
      />
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-background text-primary">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{title}</span>
        {hint && (
          <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{hint}</span>
        )}
      </span>
      <CheckIcon
        aria-hidden
        className={cn("size-4 shrink-0 text-primary", !selected && "opacity-0")}
        strokeWidth={2.5}
      />
    </label>
  );
}
