import { Eye, Star, Table2 } from "lucide-react";
import { rowListKeyDown } from "@/lib/keyboard-nav";
import { onPress } from "@/lib/press";
import { cn } from "@/lib/utils";
import { formatAgo } from "./atlas-format";
import type { TrailEntry } from "./use-atlas-trail";

interface TrailListProps {
  schema: string;
  entries: TrailEntry[];
  onSpotlight: (key: string | null) => void;
  onOpen: (schema: string, name: string, view: boolean) => void;
}

export function TrailList({ schema, entries, onSpotlight, onOpen }: TrailListProps) {
  const now = Date.now();
  if (!entries.length)
    return <p className="px-2.5 pt-1 pb-2 text-xs text-muted-foreground">Noch nichts geöffnet</p>;
  return (
    <ul onPointerLeave={() => onSpotlight(null)} onKeyDown={rowListKeyDown}>
      {entries.map((entry) => {
        const here = entry.schema === schema;
        const Icon = entry.state === "favorite" ? Star : entry.view ? Eye : Table2;
        return (
          <li key={entry.key}>
            <button
              type="button"
              title={here ? entry.name : `${entry.schema}.${entry.name}`}
              tabIndex={0}
              {...onPress(() => onOpen(entry.schema, entry.name, entry.view))}
              onPointerEnter={() => onSpotlight(here ? entry.key : null)}
              onFocus={() => onSpotlight(here ? entry.key : null)}
              onBlur={() => onSpotlight(null)}
              className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left transition-colors hover:bg-foreground/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              <Icon
                className={cn(
                  "size-3.5 shrink-0 text-muted-foreground",
                  entry.state === "favorite" && "fill-current text-foreground",
                )}
              />
              <span className="min-w-0 flex-1 truncate text-[13px]">
                {!here && <span className="text-muted-foreground">{entry.schema}.</span>}
                {entry.name}
              </span>
              {entry.state === "open" ? (
                <span title="Geöffnet" className="size-1.5 shrink-0 rounded-full bg-emerald-500">
                  <span className="sr-only">geöffnet</span>
                </span>
              ) : (
                entry.at && (
                  <span
                    data-startup="off"
                    className="shrink-0 text-[11px] tabular-nums text-muted-foreground"
                  >
                    {formatAgo(entry.at, now)}
                  </span>
                )
              )}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
