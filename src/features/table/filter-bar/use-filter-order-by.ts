import type { SortingState } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import { sameSorting } from "@/features/table/table-view/sortable-columns";
import { useActiveCapabilities } from "@/lib/db-selection";
import { formatOrderBy, parseOrderBy, splitFilterOrderBy } from "@/lib/filter-order-by";
import { useSettingsStore } from "@/lib/settings";
import type { FilterBarSort } from "./filter-sort-control";

export type OrderBySource = "where" | "order";

function focusIn(root: HTMLElement | null, selector: string): boolean {
  const field = root?.querySelector<HTMLElement>(`${selector} .cm-content`);
  field?.focus();
  return Boolean(field);
}

export const focusOrderBy = (root: HTMLElement | null) => focusIn(root, "[data-order-by]");
export const focusWhere = (root: HTMLElement | null) => focusIn(root, "[data-filter-sql]");

export function useFilterOrderBy(sort: FilterBarSort | undefined, columns: string[]) {
  const setting = useSettingsStore((state) => state.filterBarOrderBy);
  const caps = useActiveCapabilities();
  const enabled = setting && Boolean(sort) && caps.query_language === "sql" && caps.sort !== "none";
  const applied = formatOrderBy(sort?.sorting);
  const [draft, setDraft] = useState<{ base: string; text: string; error: string } | null>(null);
  const sortable = sort?.sortableColumns;
  const current = draft?.base === applied ? draft : null;
  const text = current?.text ?? applied;
  const dirty = enabled && text.trim() !== applied;
  const completions = useMemo(() => {
    if (!enabled || !sortable) return columns;
    const allowed = new Set(sortable);
    return columns.filter((column) => allowed.has(column));
  }, [enabled, columns, sortable]);

  const apply = (sorting: SortingState) => {
    setDraft(null);
    if (sort && !sameSorting(sorting, sort.sorting)) sort.onChange(sorting);
  };

  const take = (where: string): { where: string; sorting?: SortingState } => {
    if (!enabled || !sort) return { where };
    const split = splitFilterOrderBy(where);
    if (split.order === null) return { where };
    const parsed = parseOrderBy(split.order, columns, sortable);
    return "error" in parsed ? { where } : { where: split.where, sorting: parsed.sorting };
  };

  const submit = (where: string | null, from: OrderBySource): string | null => {
    const parsed = dirty ? parseOrderBy(text, columns, sortable) : null;
    const problem = parsed && "error" in parsed ? parsed.error : "";
    if (problem && from === "order") {
      setDraft({ base: applied, text, error: problem });
      return null;
    }
    const taken = where === null ? null : take(where);
    const own = parsed && "sorting" in parsed ? parsed.sorting : undefined;
    const sorting = from === "order" ? (own ?? taken?.sorting) : (taken?.sorting ?? own);
    if (sorting) apply(sorting);
    if (problem && !taken?.sorting) setDraft({ base: applied, text, error: problem });
    return taken ? taken.where : null;
  };

  return {
    enabled,
    text,
    dirty,
    error: current?.error ?? "",
    columns: completions,
    setText: (value: string) => setDraft({ base: applied, text: value, error: "" }),
    apply,
    take,
    submit,
  };
}

export type FilterOrderBy = ReturnType<typeof useFilterOrderBy>;
