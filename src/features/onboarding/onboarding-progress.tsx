import { cn } from "@/lib/utils";

interface Props {
  steps: readonly { id: string; label: string }[];
  current: number;
  onStep: (index: number) => void;
}

export function OnboardingProgress({ steps, current, onStep }: Props) {
  return (
    <ol aria-label="Schritte" className="flex gap-1.5">
      {steps.map(({ id, label }, index) => (
        <li key={id} className="min-w-0 flex-1">
          <button
            type="button"
            aria-current={index === current ? "step" : undefined}
            onClick={() => onStep(index)}
            className="group w-full space-y-2 py-1 text-left"
          >
            <span
              className={cn(
                "block h-1 rounded-full transition-colors duration-300",
                index <= current ? "bg-primary" : "bg-muted group-hover:bg-muted-foreground/40",
              )}
            />
            <span
              className={cn(
                "block truncate text-[11px] transition-colors",
                index === current
                  ? "font-medium text-foreground"
                  : "text-muted-foreground group-hover:text-foreground",
              )}
            >
              {label}
            </span>
          </button>
        </li>
      ))}
    </ol>
  );
}
