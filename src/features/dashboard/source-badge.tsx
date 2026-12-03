import { ProviderLogo } from "@/components/provider-logo";
import { cn } from "@/lib/utils";
import type { ResolvedSource } from "./use-chart-sources";

export function SourceBadge({
  source,
  className,
}: {
  source: Pick<ResolvedSource, "label" | "connection">;
  className?: string;
}) {
  return (
    <span
      title={`Datenbank: ${source.label}`}
      className={cn(
        "inline-flex min-w-0 shrink-0 items-center gap-1 rounded-full bg-muted/60 py-px pr-2 pl-1.5 text-[11px] text-foreground/80",
        className,
      )}
    >
      <ProviderLogo kind={source.connection?.kind} className="size-3" />
      <span className="max-w-40 truncate">{source.label}</span>
    </span>
  );
}
