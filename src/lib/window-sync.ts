export function syncAcrossWindows(key: string, apply: (value: string | null) => void): () => void {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function")
    return () => undefined;
  const listener = (event: StorageEvent) => {
    if (event.key === key) apply(event.newValue);
  };
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}

type Keyed = Record<string, unknown>;

interface SyncedStore<S> {
  subscribe: (listener: (state: S, previous: S) => void) => () => void;
  persist: { rehydrate: () => unknown };
}

export function ownKeys<S extends object>(fields: (keyof S)[], pinned: () => string[] = () => []) {
  const touched = new Map(fields.map((field) => [field, new Set<string>()]));
  let adopting = false;
  return {
    merge(persisted: unknown, current: S): S {
      const next = { ...current, ...(persisted as Partial<S>) };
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
    sync(name: string, store: SyncedStore<S>) {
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
      return syncAcrossWindows(name, () => {
        adopting = true;
        try {
          void store.persist.rehydrate();
        } finally {
          adopting = false;
        }
      });
    },
  };
}
