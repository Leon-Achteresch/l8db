import { useDeferredValue, useMemo } from "react";
import { buildColumnIndex, matchingColumnNames } from "@/features/sidebar/column-index";
import { useInSidebarTree } from "@/features/sidebar/sidebar-tree-context";
import { useColumnsQuery } from "@/lib/queries/schema-queries";
import { compileSearchPatterns, searchMatcher } from "@/lib/regex-search";
import { useRegexEnabled, useRegexSearchPrefs } from "@/lib/regex-search-prefs";
import { useSettingsStore } from "@/lib/settings";
import { useSidebarSearch } from "@/lib/sidebar-search";

export interface SidebarEntityMatch {
  schema: string;
  name: string;
  matchingColumns?: string[];
  pinned?: boolean;
}

export function matchingColumnsWindow(
  filtered: SidebarEntityMatch[],
  isOpen?: (item: SidebarEntityMatch) => boolean,
) {
  const matching = filtered.some((item) => Boolean(item.matchingColumns?.length));
  if (!matching && !(isOpen && filtered.some(isOpen))) return undefined;
  const columns = (index: number) =>
    isOpen?.(filtered[index]) ? 8 : (filtered[index].matchingColumns?.length ?? 0);
  return {
    keepScroll: !matching,
    estimateSize: (index: number, rowSize: number) =>
      columns(index) ? rowSize + 3 + 25 * columns(index) : rowSize,
    getItemKey: (index: number) =>
      `${filtered[index].schema}.${filtered[index].name}:${columns(index)}`,
  };
}

export function useSidebarEntityFilter(
  items: SidebarEntityMatch[] | undefined,
  type: "table" | "view",
) {
  const [search, setSearch] = useSidebarSearch(
    useInSidebarTree() ? "tree" : type === "table" ? "tables" : "views",
  );
  const searchIncludeColumns = useSettingsStore((state) => state.searchIncludeColumns);
  const setSearchIncludeColumns = useSettingsStore((state) => state.setSearchIncludeColumns);
  const regexEnabled = useRegexEnabled("sidebar");
  const setRegexEnabled = useRegexSearchPrefs((state) => state.setRegexEnabled);
  const { data: columns } = useColumnsQuery(
    type === "table" ? "BASE TABLE" : "VIEW",
    search.trim().length > 0 && searchIncludeColumns,
  );

  const columnIndex = useMemo(() => buildColumnIndex(columns), [columns]);

  const deferredSearch = useDeferredValue(search);
  const compiled = useMemo(
    () =>
      regexEnabled && deferredSearch.trim() !== ""
        ? compileSearchPatterns(deferredSearch, { global: false })
        : null,
    [regexEnabled, deferredSearch],
  );
  const regexError = compiled && !compiled.ok ? compiled.error : null;
  const filtered = useMemo<SidebarEntityMatch[] | undefined>(() => {
    if (!items) return undefined;
    const matches = searchMatcher(deferredSearch, compiled);
    if (!matches) return items;
    const result: SidebarEntityMatch[] = [];
    for (const item of items) {
      const nameMatch = matches(item.name);
      if (!searchIncludeColumns) {
        if (nameMatch) result.push(item);
        continue;
      }
      const matchingColumns = matchingColumnNames(columnIndex, item, matches, compiled);
      if (nameMatch || matchingColumns.length > 0) result.push({ ...item, matchingColumns });
    }
    return result;
  }, [items, deferredSearch, columnIndex, searchIncludeColumns, compiled]);

  return {
    search,
    setSearch,
    searchIncludeColumns,
    setSearchIncludeColumns,
    regexEnabled,
    setRegexEnabled,
    regexError,
    filtered,
  };
}
