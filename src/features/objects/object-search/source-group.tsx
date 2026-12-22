import { memo } from "react";
import {
  centerHit,
  type SourceHit,
  type SourceHitGroup,
  sourceTypeLabel,
} from "@/lib/source-search";
import { cn } from "@/lib/utils";
import { MarkedText } from "./marked-text";

interface SourceGroupProps {
  group: SourceHitGroup;
  selectedId: string | undefined;
  pattern: RegExp;
  onSelect: (hit: SourceHit) => void;
  onOpen: (hit: SourceHit) => void;
}

export const SourceGroup = memo(function SourceGroup({
  group,
  selectedId,
  pattern,
  onSelect,
  onOpen,
}: SourceGroupProps) {
  const { match } = group;
  return (
    <div role="group" aria-label={`${match.schema}.${match.name}`}>
      <div className="sticky top-0 z-10 flex items-baseline gap-2 bg-popover px-2 pt-2 pb-1 text-xs">
        <span className="truncate text-sm font-medium">
          {match.name}
          {match.identity ? `(${match.identity})` : ""}
        </span>
        <span className="truncate text-muted-foreground">
          {match.schema} · {sourceTypeLabel(match.object_type)}
        </span>
        <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">{group.count}</span>
      </div>
      {group.hits.map((hit) => (
        <button
          key={hit.id}
          id={hit.id}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={hit.id === selectedId}
          onPointerMove={() => onSelect(hit)}
          onClick={() => onOpen(hit)}
          className={cn(
            "flex w-full items-baseline gap-3 rounded-md px-2 py-1 text-left font-mono text-xs active:bg-accent/80",
            hit.id === selectedId && "bg-accent",
          )}
        >
          <span className="w-9 shrink-0 text-right text-muted-foreground tabular-nums">
            {hit.line}
          </span>
          <span className="min-w-0 flex-1 truncate">
            <MarkedText text={centerHit(hit.text, pattern)} pattern={pattern} />
          </span>
        </button>
      ))}
    </div>
  );
});
