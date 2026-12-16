const quotedKeyCache = new Map<string, string>();

function quotedKey(column: string): string {
  let cached = quotedKeyCache.get(column);
  if (cached === undefined) {
    cached = JSON.stringify(column);
    if (quotedKeyCache.size >= 256) quotedKeyCache.clear();
    quotedKeyCache.set(column, cached);
  }
  return cached;
}

export function stableMarkerKey(row: unknown, primaryKeys: string[] = []): string | undefined {
  if (!row || typeof row !== "object") return undefined;
  const value = row as Record<string, unknown>;
  const pkLen = primaryKeys.length;
  if (pkLen === 1) {
    const column = primaryKeys[0];
    const v = value[column];
    if (v != null) {
      const colJson = quotedKey(column);
      if (typeof v === "number") {
        return `[[${colJson},${Number.isFinite(v) ? v : "null"}]]`;
      }
      if (typeof v === "boolean") {
        return `[[${colJson},${v}]]`;
      }
      return `[[${colJson},${JSON.stringify(v)}]]`;
    }
  } else if (pkLen > 1) {
    let allPresent = true;
    for (let i = 0; i < pkLen; i++) {
      if (value[primaryKeys[i]] == null) {
        allPresent = false;
        break;
      }
    }
    if (allPresent) {
      const pairs = new Array<[string, unknown]>(pkLen);
      for (let i = 0; i < pkLen; i++) {
        const col = primaryKeys[i];
        pairs[i] = [col, value[col]];
      }
      return JSON.stringify(pairs);
    }
  }
  if (typeof value.__ctid__ === "string") return `row:${value.__ctid__}`;
  if (value._id != null) return `document:${JSON.stringify(value._id)}`;
  return undefined;
}

export function markRowRange<T, K>(
  keys: Set<K | T>,
  rows: T[],
  from: number,
  to: number,
  keyOf: (row: T) => K | T,
): Set<K | T> {
  const end = Math.max(from, to);
  for (let index = Math.min(from, to); index <= end; index++) keys.add(keyOf(rows[index]));
  return keys;
}
