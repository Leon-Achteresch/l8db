import { CornerDownRight } from "lucide-react";
import { NewBadge } from "@/components/new-badge";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { cn } from "@/lib/utils";
import { CommandMatchText } from "./command-match-text";
import type { CommandItem } from "./types";

export function CommandPaletteOption({
  item,
  query,
  index,
  isActive,
  uid,
  hasIcons,
  onPointerMove,
  onSelect,
}: {
  item: CommandItem;
  query: string;
  index: number;
  isActive: boolean;
  uid: string;
  reduce: boolean | null;
  hasIcons: boolean;
  onPointerMove: (event: React.PointerEvent) => void;
  onSelect: () => void;
}) {
  const Icon = item.icon;
  const feature = useNewFeatureVisibility<HTMLButtonElement>(item.featureId);
  return (
    <button
      ref={feature.ref}
      type="button"
      id={`${uid}-opt-${index}`}
      role="option"
      aria-selected={isActive}
      data-index={index}
      onPointerMove={onPointerMove}
      onClick={onSelect}
      className={cn(
        "relative isolate flex w-full items-center gap-3 rounded-md px-2 py-2 text-left text-sm transition-colors",
        isActive ? "text-foreground" : "text-muted-foreground",
        item.parentId && "pl-4",
      )}
    >
      {isActive ? (
        <span aria-hidden className="absolute inset-0 z-0 rounded-md bg-primary/[0.05]" />
      ) : null}
      {item.parentId ? (
        <CornerDownRight
          aria-hidden
          className="relative z-10 -mr-1.5 h-3.5 w-3.5 shrink-0 opacity-60"
        />
      ) : null}
      {item.logo ? (
        <span className="relative z-10 grid h-4 w-4 shrink-0 place-items-center">{item.logo}</span>
      ) : Icon ? (
        <Icon className="relative z-10 h-4 w-4" />
      ) : hasIcons ? (
        <span className="relative z-10 h-4 w-4" />
      ) : null}
      {item.summary ? (
        <span className="relative z-10 flex min-w-0 flex-1 items-baseline gap-2">
          <span className="max-w-full shrink-0 truncate">
            <CommandMatchText text={item.label} query={query} />
          </span>
          <span className="min-w-0 truncate text-xs text-muted-foreground">{item.summary}</span>
        </span>
      ) : (
        <span className="relative z-10 flex-1 truncate">
          <CommandMatchText text={item.label} query={query} />
        </span>
      )}
      {item.badge ? <span className="relative z-10 shrink-0">{item.badge}</span> : null}
      {feature.isNew ? <NewBadge className="relative z-10" /> : null}
      {item.context ? (
        <span className="relative z-10 shrink-0 text-[10px] text-muted-foreground">
          {item.context}
        </span>
      ) : null}
      {item.hint ? (
        <kbd className="relative z-10 rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground">
          <CommandMatchText text={item.hint} query={query} />
        </kbd>
      ) : null}
    </button>
  );
}
