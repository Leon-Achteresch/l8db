export function syncAcrossWindows(key: string, apply: (value: string | null) => void): () => void {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function")
    return () => undefined;
  const listener = (event: StorageEvent) => {
    if (event.key === key) apply(event.newValue);
  };
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}

export function mergeOwnChanges<T>(
  theirs: T[],
  before: T[],
  mine: T[],
  id: (item: T) => string,
  keepMine = false,
): T[] {
  const was = new Map(before.map((item) => [id(item), item]));
  const now = new Map(mine.map((item) => [id(item), item]));
  const latest = new Map(theirs.map((item) => [id(item), item]));
  const pick = (key: string, own: T) => {
    const other = latest.get(key);
    if (other !== undefined && own === was.get(key)) return other;
    return other !== undefined || keepMine || own !== was.get(key) ? own : undefined;
  };
  const common = (items: T[]) =>
    items
      .map(id)
      .filter((key) => was.has(key) && now.has(key))
      .join("\n");
  const merged: T[] = [];
  if (common(before) !== common(mine)) {
    for (const [key, own] of now) {
      const item = pick(key, own);
      if (item !== undefined) merged.push(item);
    }
    for (const [key, item] of latest) if (!now.has(key) && !was.has(key)) merged.push(item);
    return merged;
  }
  for (const [key, item] of latest) {
    const own = now.get(key);
    if (own !== undefined) merged.push(pick(key, own) as T);
    else if (!was.has(key)) merged.push(item);
  }
  for (const [key, own] of now) {
    if (latest.has(key)) continue;
    const item = pick(key, own);
    if (item !== undefined) merged.push(item);
  }
  return merged;
}

type Keyed = Record<string, unknown>;

interface SyncedStore<S> {
  subscribe: (listener: (state: S, previous: S) => void) => () => void;
  persist: { rehydrate: () => unknown };
}

export function ownKeys<S extends object>(
  fields: (keyof S)[],
  { pinned = () => [], track = true }: { pinned?: () => string[]; track?: boolean } = {},
) {
  const touched = new Map(fields.map((field) => [field, new Set<string>()]));
  let adopting = false;
  let incoming: Partial<S> | undefined;
  return {
    merge(persisted: unknown, current: S): S {
      const next = { ...current, ...((adopting && incoming) || (persisted as Partial<S>)) };
      if (!adopting) return next;
      for (const [field, keys] of touched) {
        const mine = current[field] as Keyed;
        const merged = { ...(next[field] as Keyed) };
        for (const key of [...keys, ...pinned()]) {
          if (key in mine) merged[key] = mine[key];
          else delete merged[key];
        }
        next[field] = merged as S[keyof S];
      }
      return next;
    },
    settle() {
      for (const keys of touched.values()) keys.clear();
    },
    sync(name: string, store: SyncedStore<S>) {
      if (track)
        store.subscribe((state, previous) => {
          if (adopting) return;
          for (const [field, keys] of touched) {
            const now = state[field] as Keyed;
            const before = previous[field] as Keyed;
            if (now === before) continue;
            for (const key in now) if (now[key] !== before[key]) keys.add(key);
            for (const key in before) if (!(key in now)) keys.add(key);
          }
        });
      return syncAcrossWindows(name, (value) => {
        try {
          incoming = (JSON.parse(value ?? "null") as { state?: Partial<S> } | null)?.state;
        } catch {
          return;
        }
        if (!incoming || typeof incoming !== "object") return;
        adopting = true;
        try {
          void store.persist.rehydrate();
        } finally {
          adopting = false;
          incoming = undefined;
        }
      });
    },
  };
}
