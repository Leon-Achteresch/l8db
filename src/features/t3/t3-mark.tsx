import { cn } from "@/lib/utils";

export function T3Mark({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-grid size-4 shrink-0 place-items-center rounded-[4px] bg-foreground font-mono text-[8px] font-bold leading-none tracking-tighter text-background",
        className,
      )}
    >
      T3
    </span>
  );
}
