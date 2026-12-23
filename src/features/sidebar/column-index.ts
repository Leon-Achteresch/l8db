import type { SearchPatternCompileResult } from "@/lib/regex-search";

type Matcher = (value: string) => boolean;

interface ColumnGroup {
  names: string[];
  text: string;
}

export type ColumnIndex = ReadonlyMap<string, ColumnGroup>;

export function buildColumnIndex(
  columns: readonly { schema: string; table: string; name: string }[] | undefined,
): ColumnIndex {
  const index = new Map<string, ColumnGroup>();
  for (const { schema, table, name } of columns ?? []) {
    const key = `${schema}.${table}`;
    const group = index.get(key);
    if (group) group.names.push(name);
    else index.set(key, { names: [name], text: "" });
  }
  for (const group of index.values()) group.text = group.names.join("\0").toLowerCase();
  return index;
}

export function matchingColumnNames(
  index: ColumnIndex,
  item: { schema: string; name: string },
  matches: Matcher,
  compiled: SearchPatternCompileResult | null,
): string[] {
  const group = index.get(`${item.schema}.${item.name}`);
  if (!group || (!compiled && !matches(group.text))) return [];
  return group.names.filter(matches);
}
