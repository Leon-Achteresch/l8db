import { CircleCheck, CircleHelp, CircleStop, CircleX, LoaderCircle } from "lucide-react";
import { cn } from "@/lib/utils";

export function T3StatusIcon({
  status,
  running,
  waiting,
  className,
}: {
  status: string;
  running?: boolean;
  waiting?: boolean;
  className?: string;
}) {
  const [Icon, label, tone] = waiting
    ? [CircleHelp, "Wartet auf dich", "text-amber-500"]
    : running || status === "running"
      ? [LoaderCircle, "Arbeitet", "animate-spin text-primary"]
      : status === "failed" || status === "error"
        ? [CircleX, "Fehlgeschlagen", "text-destructive"]
        : status === "interrupted"
          ? [CircleStop, "Gestoppt", "text-muted-foreground"]
          : [CircleCheck, "Fertig", "text-emerald-500"];
  return (
    <span title={label} role="img" aria-label={label} className="grid shrink-0">
      <Icon className={cn("size-3.5", tone, className)} />
    </span>
  );
}
