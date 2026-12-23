import { Check } from "lucide-react";
import { GUIDE_STEPS } from "@/lib/mcp-guide";
import { cn } from "@/lib/utils";

interface McpGuideStepsProps {
  step: number;
  reached: number;
  onSelect: (step: number) => void;
}

export function McpGuideSteps({ step, reached, onSelect }: McpGuideStepsProps) {
  return (
    <ol className="flex flex-wrap gap-1.5">
      {GUIDE_STEPS.map((label, index) => {
        const done = index < reached;
        return (
          <li key={label}>
            <button
              type="button"
              disabled={index > reached}
              aria-current={index === step ? "step" : undefined}
              onClick={() => onSelect(index)}
              className={cn(
                "flex h-8 cursor-pointer items-center gap-2 rounded-full py-1 pr-3.5 pl-1.5 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default",
                index === step
                  ? "bg-primary/12 text-foreground"
                  : "text-muted-foreground enabled:hover:bg-muted/60",
              )}
            >
              <span
                className={cn(
                  "grid size-5 place-items-center rounded-full text-[11px] tabular-nums",
                  done
                    ? "bg-emerald-500 text-white"
                    : index === step
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted",
                )}
              >
                {done ? <Check className="size-3" strokeWidth={3} /> : index + 1}
              </span>
              {label}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
