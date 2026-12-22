import { SearchX } from "lucide-react";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import { hasNewFeatures, useSeenNewFeatures } from "@/lib/new-features";
import { SEARCH_ITEMS } from "./settings-search-results/search-items";

interface SettingsSearchResultsProps {
  query: string;
  modifiedOnly?: boolean;
  modified: ReadonlySet<string>;
  onSelectSetting: (tabId: string, settingId?: string) => void;
  onClearQuery: () => void;
}

export function SettingsSearchResults({
  query,
  modifiedOnly = false,
  modified,
  onSelectSetting,
  onClearQuery,
}: SettingsSearchResultsProps) {
  const normalized = query.trim().toLowerCase();
  const seenFeatures = useSeenNewFeatures();

  const results = SEARCH_ITEMS.filter((item) => {
    return (
      (!modifiedOnly || modified.has(item.id)) &&
      (item.title.toLowerCase().includes(normalized) ||
        item.description.toLowerCase().includes(normalized) ||
        item.info?.toLowerCase().includes(normalized) ||
        item.keywords.some((k) => k.toLowerCase().includes(normalized)))
    );
  });

  if (results.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-2xl bg-muted/30 p-8 text-center">
        <SearchX className="size-8 text-muted-foreground" />
        <p className="mt-3 text-sm font-medium">
          {modifiedOnly && !normalized
            ? "Keine geänderten Einstellungen"
            : "Keine Einstellungen gefunden"}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {modifiedOnly && !normalized
            ? "Alle Einstellungen entsprechen den Standardwerten."
            : `Keine Treffer für „${query}“. Probiere einen anderen Suchbegriff.`}
        </p>
        <Button variant="outline" size="sm" className="mt-4" onClick={onClearQuery}>
          Filter zurücksetzen
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">
          {results.length}{" "}
          {modifiedOnly
            ? results.length === 1
              ? "geänderte Einstellung"
              : "geänderte Einstellungen"
            : "Treffer"}
          {normalized ? ` für „${query}“` : ""}
        </p>
        <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={onClearQuery}>
          Zurück zur Kategorie
        </Button>
      </div>

      <ul className="space-y-0.5 rounded-2xl bg-muted/30 p-1.5">
        {results.map((result) => (
          <li key={result.id}>
            <button
              type="button"
              className="flex w-full cursor-pointer items-center justify-between gap-6 rounded-xl px-3 py-2 text-left transition-colors outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/50"
              onClick={() => {
                onSelectSetting(result.tabId, result.id);
                onClearQuery();
              }}
            >
              <span className="min-w-0">
                <span className="flex items-center gap-2 text-sm font-medium">
                  {result.title}
                  {hasNewFeatures(`settings.${result.tabId}.${result.id}`, seenFeatures) ? (
                    <NewBadge />
                  ) : null}
                </span>
                {result.description ? (
                  <span className="block truncate text-xs text-muted-foreground">
                    {result.description}
                  </span>
                ) : null}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">{result.tabLabel}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
