import { squarify } from "@/features/dashboard/charts/svg-geometry";
import type { DatabaseOverview } from "@/lib/db/replication";
import type { SchemaMap, SchemaMapLink } from "@/lib/db/schema-map";
import type { TableInfo } from "@/lib/db/types";

export const ATLAS_TILE_LIMIT = 20;

export type AtlasMetric = "bytes" | "rows" | "links" | null;

export interface AtlasTable {
  schema: string;
  name: string;
  rows: number | null;
  bytes: number | null;
  comment: string | null;
  links: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AtlasTile extends AtlasTable, Rect {
  key: string;
  heat: number;
}

export interface AtlasLayout {
  tiles: AtlasTile[];
  more: Rect | null;
  matching: number;
  hidden: number;
  metric: AtlasMetric;
}

export interface AtlasNeighbors {
  outgoing: string[];
  incoming: string[];
}

export function atlasKey(schema: string, name: string): string {
  return `${schema}\u001f${name}`;
}

export function splitAtlasKey(key: string): [string, string] {
  const at = key.indexOf("\u001f");
  return [key.slice(0, at), key.slice(at + 1)];
}

export function joinAtlas(tables: TableInfo[], map: SchemaMap | undefined): AtlasTable[] {
  const tableCount = tables.length;
  const stats = new Map<string, NonNullable<SchemaMap["tables"]>[number]>();
  const mapTables = map?.tables;
  if (mapTables) {
    for (let i = 0; i < mapTables.length; i++) {
      const entry = mapTables[i];
      stats.set(entry.name, entry);
    }
  }
  const schema = tables[0]?.schema;
  const degree = new Map<string, number>();
  const links = map?.links;
  if (links && schema !== undefined) {
    for (let i = 0; i < links.length; i++) {
      const link = links[i];
      const from = link.from;
      const to = link.to;
      if (from[0] === to[0] && from[1] === to[1]) continue;
      if (from[0] === schema) degree.set(from[1], (degree.get(from[1]) ?? 0) + 1);
      if (to[0] === schema) degree.set(to[1], (degree.get(to[1]) ?? 0) + 1);
    }
  }
  const out = new Array<AtlasTable>(tableCount);
  for (let i = 0; i < tableCount; i++) {
    const table = tables[i];
    const stat = stats.get(table.name);
    out[i] = {
      schema: table.schema,
      name: table.name,
      rows: stat?.rows ?? null,
      bytes: stat?.bytes ?? null,
      comment: stat?.comment ?? null,
      links: table.schema === schema ? (degree.get(table.name) ?? 0) : 0,
    };
  }
  return out;
}

export function atlasMetric(tables: AtlasTable[]): AtlasMetric {
  let hasRows = false;
  let hasLinks = false;
  for (let i = 0; i < tables.length; i++) {
    const table = tables[i];
    if ((table.bytes ?? 0) > 0) return "bytes";
    if (!hasRows && (table.rows ?? 0) > 0) hasRows = true;
    if (!hasLinks && table.links > 0) hasLinks = true;
  }
  if (hasRows) return "rows";
  if (hasLinks) return "links";
  return null;
}

export interface RankedSchema {
  name: string;
  bytes: number | null;
  tables: number | null;
  share: number;
}

export function rankSchemas(
  names: string[],
  overview: DatabaseOverview | undefined,
): RankedSchema[] {
  const sized = (overview?.size_bytes ?? 0) > 0;
  const stats = new Map(overview?.schemas.map((entry) => [entry.schema, entry]));
  const entries = names.map((name) => ({
    name,
    bytes: sized ? (stats.get(name)?.size_bytes ?? null) : null,
    tables: stats.get(name)?.table_count ?? null,
  }));
  const measure = (entry: (typeof entries)[number]) => (sized ? entry.bytes : entry.tables) ?? -1;
  entries.sort((a, b) => measure(b) - measure(a) || a.name.localeCompare(b.name));
  const largest = Math.max(1, measure(entries[0] ?? { name: "", bytes: null, tables: null }));
  return entries.map((entry) => ({ ...entry, share: Math.max(0, measure(entry)) / largest }));
}

export function layoutAtlas(
  tables: AtlasTable[],
  width: number,
  height: number,
  query = "",
  limit = ATLAS_TILE_LIMIT,
): AtlasLayout {
  const metric = atlasMetric(tables);
  const needle = query.trim().toLowerCase();
  const hasNeedle = needle.length > 0;
  let largest = 0;
  let matching = 0;
  const shown: { table: AtlasTable; size: number }[] = [];
  const metricCode = metric === "bytes" ? 1 : metric === "rows" ? 2 : metric === "links" ? 3 : 0;
  let cutoffSize = -1;
  let cutoffName = "";
  const len = tables.length;
  for (let i = 0; i < len; i++) {
    const table = tables[i];
    const size =
      metricCode === 1
        ? (table.bytes ?? 0)
        : metricCode === 2
          ? (table.rows ?? 0)
          : metricCode === 3
            ? table.links
            : 0;
    if (size > largest) largest = size;
    if (hasNeedle && !table.name.toLowerCase().includes(needle)) continue;
    matching++;
    if (limit <= 0) continue;
    if (shown.length >= limit) {
      if (size < cutoffSize || (size === cutoffSize && table.name >= cutoffName)) continue;
    }
    const entry = { table, size };
    let at = shown.length === limit ? limit - 1 : shown.length;
    while (
      at > 0 &&
      (size > shown[at - 1].size ||
        (size === shown[at - 1].size && table.name < shown[at - 1].table.name))
    ) {
      shown[at] = shown[at - 1];
      at--;
    }
    shown[at] = entry;
    if (shown.length === limit) {
      const tail = shown[limit - 1];
      cutoffSize = tail.size;
      cutoffName = tail.table.name;
    }
  }
  const hidden = matching - shown.length;
  const items: { table: AtlasTable | null; heat: number; value: number }[] = shown.map(
    ({ table, size }) => {
      const heat = largest > 0 ? Math.sqrt(size / largest) : 0;
      return { table, heat, value: 0.06 + heat ** 0.72 };
    },
  );
  const smallest = items.at(-1);
  if (hidden > 0 && smallest)
    items.push({ table: null, heat: 0, value: Math.min(0.1, smallest.value) });
  const tiles: AtlasTile[] = [];
  let more: Rect | null = null;
  for (const { item, x, y, width: w, height: h } of squarify(items, 0, 0, width, height)) {
    const { table, heat } = item;
    if (table) tiles.push({ ...table, x, y, w, h, key: atlasKey(table.schema, table.name), heat });
    else more = { x, y, w, h };
  }
  return { tiles, more, matching, hidden, metric };
}

export function atlasNeighbors(links: SchemaMapLink[], key: string): AtlasNeighbors {
  const [schema, name] = splitAtlasKey(key);
  const outgoing = new Set<string>();
  const incoming = new Set<string>();
  for (let i = 0; i < links.length; i++) {
    const link = links[i];
    const from = link.from;
    const to = link.to;
    if (from[1] === name && from[0] === schema) {
      if (to[1] !== name || to[0] !== schema) outgoing.add(atlasKey(to[0], to[1]));
    } else if (to[1] === name && to[0] === schema) {
      incoming.add(atlasKey(from[0], from[1]));
    }
  }
  return { outgoing: [...outgoing], incoming: [...incoming] };
}

export type AtlasDirection = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";

export function nextAtlasTile(tiles: Rect[], from: number, direction: AtlasDirection): number {
  const origin = tiles[from];
  if (!origin) return from;
  const cx = origin.x + origin.w / 2;
  const cy = origin.y + origin.h / 2;
  const horizontal = direction === "ArrowLeft" || direction === "ArrowRight";
  const sign = direction === "ArrowRight" || direction === "ArrowDown" ? 1 : -1;
  let best = from;
  let bestScore = Number.POSITIVE_INFINITY;
  tiles.forEach((tile, index) => {
    if (index === from) return;
    const dx = tile.x + tile.w / 2 - cx;
    const dy = tile.y + tile.h / 2 - cy;
    const forward = (horizontal ? dx : dy) * sign;
    if (forward <= 0.5) return;
    const score = forward + Math.abs(horizontal ? dy : dx) * 2;
    if (score < bestScore) {
      bestScore = score;
      best = index;
    }
  });
  return best;
}
