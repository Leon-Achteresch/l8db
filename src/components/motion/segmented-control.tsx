import { motion, useReducedMotion } from "motion/react";
import { type KeyboardEvent, useId } from "react";
import { SPRING } from "@/lib/ease";
import { cn } from "@/lib/utils";

interface Props<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: readonly { value: T; label: string; title?: string }[];
  label: string;
}

export function SegmentedControl<T extends string>({ value, onChange, options, label }: Props<T>) {
  const id = useId();
  const reduce = useReducedMotion();
  const selectedIndex = options.findIndex((option) => option.value === value);
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>, index: number) {
    let next = index;
    if (event.key === "ArrowRight" || event.key === "ArrowDown")
      next = (index + 1) % options.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp")
      next = (index - 1 + options.length) % options.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = options.length - 1;
    else return;
    event.preventDefault();
    onChange(options[next].value);
    const buttons = event.currentTarget
      .closest('[role="radiogroup"]')
      ?.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    buttons?.[next]?.focus();
  }
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="relative isolate grid auto-cols-fr grid-flow-col rounded-xl bg-muted p-1"
    >
      {selectedIndex >= 0 && (
        <motion.span
          initial={false}
          animate={{ x: `${selectedIndex * 100}%` }}
          transition={reduce ? { duration: 0 } : SPRING}
          style={{ width: `calc((100% - 0.5rem) / ${options.length})` }}
          className="absolute inset-y-1 left-1 -z-10 rounded-xl bg-card shadow-sm ring-1 ring-border/60"
        />
      )}
      {options.map((option, index) => (
        <label
          key={option.value}
          title={option.title}
          className={cn(
            "relative isolate cursor-pointer rounded-xl px-3 py-[max(0.125rem,calc(0.5rem+var(--ui-density-step)))] text-center text-xs font-medium transition-colors has-focus-visible:outline-2 has-focus-visible:outline-ring has-focus-visible:-outline-offset-2",
            value === option.value
              ? "text-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <input
            type="radio"
            name={id}
            value={option.value}
            checked={value === option.value}
            onChange={() => onChange(option.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className="sr-only"
          />
          {option.label}
        </label>
      ))}
    </div>
  );
}
