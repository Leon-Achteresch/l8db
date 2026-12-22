import { formatElapsed } from "@/lib/format-elapsed";
import { useElapsed } from "@/lib/hooks/use-elapsed";
import { cn } from "@/lib/utils";

interface ElapsedProps {
  since: number;
  after?: number;
  className?: string;
}

export function Elapsed({ since, after = 0, className }: ElapsedProps) {
  const elapsed = useElapsed(since);
  if (elapsed < after) return null;
  return (
    <span aria-hidden className={cn("shrink-0 font-mono tabular-nums", className)}>
      {formatElapsed(elapsed)}
    </span>
  );
}
