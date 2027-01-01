import { Suspense, useEffect, useRef, useState } from "react";
import { HotkeyKbd } from "@/components/hotkey-kbd";
import { CommandMatchText } from "@/components/motion/command-palette/command-match-text";
import { NewBadge } from "@/components/new-badge";
import { MissingButton } from "@/features/discovery/feedback/missing-button";
import { lazy } from "@/lib/lazy";
import { hasNewFeatures, useSeenNewFeatures } from "@/lib/new-features";
import { cn } from "@/lib/utils";
import { type SettingHitGroup, titleHighlight } from "./settings-search-results/search-settings";

const MissingDialog = lazy(() =>
  import("@/features/discovery/feedback/missing-dialog").then(({ MissingDialog }) => ({
    default: MissingDialog,
  })),
);

interface SettingsSearchResultsProps {
  id: string;
  query: string;
  groups: SettingHitGroup[];
  activeId?: string;
  onSelect: (settingId: string) => void;
}

export function SettingsSearchResults({
  id,
  query,
  groups,
  activeId,
  onSelect,
}: SettingsSearchResultsProps) {
  const seenFeatures = useSeenNewFeatures();
  const [missingOpen, setMissingOpen] = useState(false);
  const activeRef = useRef<HTMLButtonElement>(null);
  const count = groups.reduce((sum, group) => sum + group.hits.length, 0);

  useEffect(() => {
    if (activeId) activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  return (
    <>
      <p
        role="status"
        className={cn("px-2.5 py-1 text-sm text-muted-foreground", count && "sr-only")}
      >
        {count ? `${count} Treffer` : "Keine Treffer"}
      </p>
      <div id={id} role="listbox" aria-label="Treffer" className="flex flex-col gap-4">
        {groups.map((group) => (
          <div
            key={group.tabId}
            role="group"
            aria-label={group.label}
            className="flex flex-col gap-0.5"
          >
            <p className="px-2.5 pb-1 text-xs text-muted-foreground/70">{group.label}</p>
            {group.hits.map((hit) => {
              const active = hit.id === activeId;
              return (
                <button
                  key={hit.id}
                  ref={active ? activeRef : undefined}
                  id={`${id}-${hit.id}`}
                  type="button"
                  role="option"
                  aria-selected={active}
                  tabIndex={-1}
                  onClick={() => onSelect(hit.id)}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-[calc(0.375rem+var(--ui-density-step)/2)] text-left text-sm transition-colors outline-none",
                    active
                      ? "bg-muted font-medium text-foreground"
                      : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                  )}
                >
                  <span className="line-clamp-2 min-w-0" title={hit.title}>
                    <CommandMatchText text={hit.title} query={titleHighlight(query, hit.title)} />
                  </span>
                  {hasNewFeatures(`settings.${hit.tabId}.${hit.id}`, seenFeatures) ? (
                    <NewBadge />
                  ) : null}
                  {hit.command ? (
                    <span className="ml-auto shrink-0">
                      <HotkeyKbd command={hit.command} />
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {query.trim() ? (
        <MissingButton
          className="mt-3 rounded-md px-2.5 py-1 text-xs text-muted-foreground"
          onClick={() => setMissingOpen(true)}
        />
      ) : null}
      {missingOpen ? (
        <Suspense fallback={null}>
          <MissingDialog
            query={query.trim()}
            source="settings"
            onClose={() => setMissingOpen(false)}
          />
        </Suspense>
      ) : null}
    </>
  );
}
