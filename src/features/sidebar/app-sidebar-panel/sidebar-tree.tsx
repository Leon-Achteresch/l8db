import { Columns2Icon, FilterIcon } from "lucide-react";
import { Suspense, useDeferredValue, useMemo, useState } from "react";
import { SidebarSearchInput } from "@/components/sidebar-search-input";
import { Button } from "@/components/ui/button";
import { Toggle } from "@/components/ui/toggle";
import { usePackageFilter } from "@/features/sidebar/sidebar-package-list/use-package-filter";
import { useActiveCapabilities } from "@/lib/db-selection";
import { INVALID_GROUP_TYPES } from "@/lib/invalid-objects";
import { lazy } from "@/lib/lazy";
import { compileSearchPatterns, searchMatcher } from "@/lib/regex-search";
import { useRegexEnabled, useRegexSearchPrefs } from "@/lib/regex-search-prefs";
import { useSettingsStore } from "@/lib/settings";
import { useSidebarExpansion } from "@/lib/sidebar-expansion";
import { isTreeSearch, useSidebarSearch } from "@/lib/sidebar-search";
import type { SidebarTabValue } from "./sidebar-tab";
import { SidebarTabContent } from "./sidebar-tab-content";
import { SidebarTreeFolder } from "./sidebar-tree-folder";
import { usePinnedFavorites } from "./use-pinned-favorites";
import { useSidebarEntityFilter } from "./use-sidebar-entity-filter";
import type { SidebarObjectQueries } from "./use-sidebar-object-queries";
import type { useSidebarTabs } from "./use-sidebar-tabs";

const CompileInvalidButton = lazy(() =>
  import("@/features/sidebar/compile-invalid-button").then((module) => ({
    default: module.CompileInvalidButton,
  })),
);

const COLORS: Record<SidebarTabValue, string> = {
  tables: "text-emerald-500",
  views: "text-cyan-500",
  functions: "text-violet-500",
  procedures: "text-fuchsia-500",
  packages: "text-violet-500",
  synonyms: "text-teal-500",
  extensions: "text-amber-500",
  roles: "text-rose-500",
  queries: "text-sky-500",
  sequences: "text-orange-500",
};

export function SidebarTree({
  tabs,
  q,
  packages,
  plainFunctions,
  onSearch,
}: {
  tabs: ReturnType<typeof useSidebarTabs>;
  q: SidebarObjectQueries;
  packages: SidebarObjectQueries["functions"];
  plainFunctions: SidebarObjectQueries["functions"];
  onSearch?: () => void;
}) {
  const caps = useActiveCapabilities();
  const [search, setSearch] = useSidebarSearch("tree");
  const includeColumns = useSettingsStore((state) => state.searchIncludeColumns);
  const setIncludeColumns = useSettingsStore((state) => state.setSearchIncludeColumns);
  const regexEnabled = useRegexEnabled("sidebar");
  const setRegexEnabled = useRegexSearchPrefs((state) => state.setRegexEnabled);
  const open = useSidebarExpansion((state) => state.open);
  const toggle = useSidebarExpansion((state) => state.toggle);
  const deferred = useDeferredValue(search);
  const compiled = useMemo(
    () =>
      regexEnabled && deferred.trim() !== ""
        ? compileSearchPatterns(deferred, { global: false })
        : null,
    [regexEnabled, deferred],
  );
  const matches = useMemo(() => searchMatcher(deferred, compiled), [deferred, compiled]);
  const functions = useMemo(
    () =>
      matches
        ? plainFunctions?.filter((item) => matches(item.name) || matches(item.identity_args))
        : plainFunctions,
    [plainFunctions, matches],
  );
  const shown = useMemo(() => {
    if (!matches) return q;
    const byName = <T extends { name: string }>(items: T[] | undefined) =>
      items?.filter((item) => matches(item.name));
    return {
      ...q,
      procedures: byName(q.procedures),
      sequences: byName(q.sequences),
      synonyms: byName(q.synonyms),
      extensions: byName(q.extensions),
      roles: byName(q.roles),
      matviews: byName(q.matviews),
    };
  }, [q, matches]);
  const searching = isTreeSearch(search);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  if (!searching && folded.size) setFolded(new Set());
  const tables = useSidebarEntityFilter(usePinnedFavorites(q.tables, "table"), "table").filtered;
  const views = useSidebarEntityFilter(usePinnedFavorites(q.views, "view"), "view").filtered;
  const packageMatches = usePackageFilter(packages).filtered;
  const counts: Partial<Record<SidebarTabValue, number>> = {
    tables: tables?.length,
    views:
      views || shown.matviews ? (views?.length ?? 0) + (shown.matviews?.length ?? 0) : undefined,
    functions: functions?.length,
    procedures: shown.procedures?.length,
    packages: packageMatches?.length,
    synonyms: shown.synonyms?.length,
    extensions: shown.extensions?.length,
    roles: shown.roles?.length,
    sequences: shown.sequences?.length,
  };
  const unsettled = (value: SidebarTabValue) => {
    if (value === "queries") return false;
    const source = value === "packages" ? "functions" : value;
    return q[`${source}Loading`] || q[`${source}Error`];
  };
  const visible = searching
    ? tabs.filter((tab) => {
        const value = tab.value as SidebarTabValue;
        return counts[value] || unsettled(value);
      })
    : tabs;
  const toggleFolder = (key: string) => {
    if (!searching) return toggle(key);
    const next = new Set(folded);
    if (!next.delete(key)) next.add(key);
    setFolded(next);
  };

  return (
    <>
      <div
        className="sticky top-0 z-30 flex h-10.5 shrink-0 items-center gap-1 bg-sidebar pt-1"
        data-tour="sidebar-search"
      >
        <SidebarSearchInput
          placeholder={includeColumns ? "Objekte & Spalten…" : "Objekte…"}
          value={search}
          onChange={setSearch}
          regexEnabled={regexEnabled}
          onRegexEnabledChange={(enabled) => setRegexEnabled("sidebar", enabled)}
          regexError={compiled && !compiled.ok ? compiled.error : null}
        />
        <Toggle
          size="sm"
          pressed={includeColumns}
          onPressedChange={setIncludeColumns}
          aria-label="Spalten in Suche einbeziehen"
          title="Spalten in Suche einbeziehen"
          className="h-7 shrink-0 px-1.5"
        >
          <Columns2Icon className="size-3.5" />
        </Toggle>
        {onSearch ? (
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-7 shrink-0"
            onClick={onSearch}
            aria-label="Erweiterte Suche"
            title="Erweiterte Suche mit Regex & SQL WHERE"
          >
            <FilterIcon />
          </Button>
        ) : null}
      </div>
      <div className="flex flex-col gap-px" data-tour="sidebar-tabs">
        {visible.length === 0 ? (
          <p className="px-2 py-1 text-sm text-muted-foreground">Keine Treffer.</p>
        ) : null}
        {visible.map((tab) => {
          const value = tab.value as SidebarTabValue;
          const key = `folder:${value}`;
          const isOpen = searching ? !folded.has(key) : open.has(key);
          const types = caps.invalid_objects ? INVALID_GROUP_TYPES[value] : undefined;
          return (
            <SidebarTreeFolder
              key={value}
              label={tab.label}
              icon={tab.icon}
              iconColor={COLORS[value]}
              count={counts[value]}
              open={isOpen}
              onToggle={() => toggleFolder(key)}
              action={
                types && isOpen ? (
                  <Suspense fallback={null}>
                    <CompileInvalidButton types={types} />
                  </Suspense>
                ) : null
              }
            >
              <SidebarTabContent
                hasConnection
                objectStorage={caps.object_storage}
                sidebarTab={value}
                q={shown}
                packages={packages}
                plainFunctions={plainFunctions}
              />
            </SidebarTreeFolder>
          );
        })}
      </div>
    </>
  );
}
