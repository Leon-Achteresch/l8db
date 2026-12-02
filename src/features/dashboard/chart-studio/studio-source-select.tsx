import { ChevronDownIcon, LayoutDashboardIcon } from "lucide-react";
import { NewBadge } from "@/components/new-badge";
import { ProviderLogo } from "@/components/provider-logo";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { type DatasetSource, MAX_SOURCES, sourceKey } from "@/lib/dashboards";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { cn } from "@/lib/utils";
import { SourceList } from "../source-list";
import type { ResolvedSource } from "../use-chart-sources";

export function StudioSourceSelect({
  sources,
  own,
  onChange,
  className,
}: {
  sources: ResolvedSource[];
  own: DatasetSource[] | undefined;
  onChange: (next: DatasetSource[] | undefined) => void;
  className?: string;
}) {
  const feature = useNewFeatureVisibility<HTMLButtonElement>("dashboard.studio.sources");
  const pinned = Boolean(own?.length);
  const selected = new Set((own ?? []).map(sourceKey));
  const toggle = (source: DatasetSource) => {
    const key = sourceKey(source);
    const next = selected.has(key)
      ? (own ?? []).filter((entry) => sourceKey(entry) !== key)
      : [...(own ?? []), source].slice(0, MAX_SOURCES);
    onChange(next.length ? next : undefined);
  };
  const first = sources[0];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          ref={feature.ref}
          variant="outline"
          size="sm"
          aria-label="Datenbank des Charts"
          className={cn("h-8 max-w-full justify-start gap-1.5 px-2 text-xs font-normal", className)}
        >
          {pinned ? (
            <ProviderLogo kind={first?.connection?.kind} className="size-3.5" />
          ) : (
            <LayoutDashboardIcon className="size-3.5 text-muted-foreground" />
          )}
          <span className="min-w-0 flex-1 truncate text-left">
            {pinned
              ? sources.map((source) => source.label).join(", ")
              : sources.length > 1
                ? `Wie Dashboard · ${sources.length} Datenbanken`
                : `Wie Dashboard · ${first?.label ?? ""}`}
          </span>
          {feature.isNew && <NewBadge />}
          <ChevronDownIcon className="size-3.5 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 gap-0 p-0" align="start">
        <button
          type="button"
          aria-pressed={!pinned}
          onClick={() => onChange(undefined)}
          className={cn(
            "flex w-full cursor-pointer items-center gap-2 border-b px-3 py-2.5 text-left text-xs hover:bg-muted/60",
            !pinned && "font-medium",
          )}
        >
          <LayoutDashboardIcon className="size-3.5 text-muted-foreground" />
          Wie Dashboard
          {!pinned && <span className="ml-auto size-1.5 rounded-full bg-primary" />}
        </button>
        <SourceList selected={selected} onPick={toggle} />
      </PopoverContent>
    </Popover>
  );
}
