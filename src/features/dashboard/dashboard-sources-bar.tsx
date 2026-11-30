import { PlusIcon, XIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { NewBadge } from "@/components/new-badge";
import { ProviderLogo } from "@/components/provider-logo";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  type Dashboard,
  type DatasetSource,
  dashboardSources,
  MAX_SOURCES,
  PALETTE,
  sourceKey,
} from "@/lib/dashboards";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { cn } from "@/lib/utils";
import { SourceList } from "./source-list";
import { useResolvedSources } from "./use-chart-sources";

export function DashboardSourcesBar({
  dashboard,
  editing,
  onChange,
}: {
  dashboard: Pick<Dashboard, "connectionId" | "compare" | "compareOff">;
  editing: boolean;
  onChange: (patch: Pick<Dashboard, "compare" | "compareOff">) => void;
}) {
  const [adding, setAdding] = useState(false);
  const feature = useNewFeatureVisibility<HTMLDivElement>("dashboard.sources");
  const { connectionId, compare, compareOff } = dashboard;
  const listed = useMemo(
    () => dashboardSources({ connectionId, compare }),
    [connectionId, compare],
  );
  const sources = useResolvedSources(connectionId, listed);
  const off = new Set(
    (compareOff ?? []).filter((key) => sources.some((source) => source.key === key)),
  );
  const active = sources.filter((source) => !off.has(source.key));
  const taken = new Set(sources.map((source) => source.key));
  if (sources.length < 2 && !editing) return null;

  const toggle = (key: string) => {
    const next = off.has(key) ? [...off].filter((entry) => entry !== key) : [...off, key];
    if (next.length >= sources.length) return;
    onChange({ compare, compareOff: next.length ? next : undefined });
  };
  const add = (source: DatasetSource) => {
    setAdding(false);
    if (taken.has(sourceKey(source))) return;
    onChange({ compare: [...(compare ?? []), source], compareOff });
  };
  const remove = (key: string) => {
    const rest = (compare ?? []).filter((source) => sourceKey(source) !== key);
    const kept = (compareOff ?? []).filter((entry) => entry !== key);
    const allOff = kept.length > rest.length;
    onChange({
      compare: rest.length ? rest : undefined,
      compareOff: kept.length && !allOff ? kept : undefined,
    });
  };

  return (
    <div
      ref={feature.ref}
      role="toolbar"
      aria-label="Datenbanken"
      className="flex flex-wrap items-center gap-1.5"
    >
      {sources.length > 1 &&
        sources.map((source) => {
          const on = !off.has(source.key);
          const index = active.indexOf(source);
          return (
            <span
              key={source.key}
              className={cn(
                "group/chip flex h-7 items-center rounded-full text-xs transition-colors",
                on ? "bg-muted/70 text-foreground" : "text-muted-foreground",
              )}
            >
              <button
                type="button"
                aria-pressed={on}
                title={on ? `${source.label} ausblenden` : `${source.label} einblenden`}
                onClick={() => toggle(source.key)}
                className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-full pr-2.5 pl-2 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
              >
                <span
                  aria-hidden="true"
                  className={cn("size-2 shrink-0 rounded-full", !on && "border border-current")}
                  style={on ? { background: PALETTE[index % PALETTE.length] } : undefined}
                />
                <ProviderLogo
                  kind={source.connection?.kind}
                  className={cn("size-3.5", !on && "opacity-50 grayscale")}
                />
                <span className={cn("max-w-44 truncate", !on && "line-through")}>
                  {source.label}
                </span>
              </button>
              {editing && !source.home && (
                <button
                  type="button"
                  aria-label={`${source.label} entfernen`}
                  onClick={() => remove(source.key)}
                  className="-ml-1.5 mr-1 grid size-5 cursor-pointer place-items-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground"
                >
                  <XIcon className="size-3" />
                </button>
              )}
            </span>
          );
        })}
      {editing && sources.length < MAX_SOURCES && (
        <Popover open={adding} onOpenChange={setAdding}>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="xs" className="rounded-full border border-dashed">
              <PlusIcon /> {sources.length > 1 ? "Datenbank" : "Datenbank vergleichen"}
              {feature.isNew && <NewBadge />}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-72 p-0" align="start">
            <SourceList selected={taken} onPick={add} />
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}
