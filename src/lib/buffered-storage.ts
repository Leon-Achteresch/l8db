import { toast } from "sonner";
import {
  createJSONStorage,
  type PersistStorage,
  type StateStorage,
  type StorageValue,
} from "zustand/middleware";
import { appRouter } from "@/lib/app-router";

const MAX_WRITE_DELAY_MS = 2000;
const WRITE_COST_FACTOR = 20;

type KeyValueStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

let storageFailureNotified = false;

export function isStorageFull(error: unknown): boolean {
  return error instanceof DOMException && error.name === "QuotaExceededError";
}

export function reportStorageFailure(key: string, error: unknown, unavailable = false) {
  console.warn(`Speichern von ${key} fehlgeschlagen.`, error);
  const full = isStorageFull(error);
  if (storageFailureNotified || !(full || unavailable)) return;
  storageFailureNotified = true;
  toast.error(full ? "Lokaler Speicher ist voll" : "Lokaler Speicher nicht erreichbar", {
    description: "Einige Änderungen werden nicht dauerhaft gespeichert.",
    duration: 15_000,
    action: full
      ? {
          label: "Speicher verwalten",
          onClick: () =>
            void appRouter()?.navigate({ to: "/settings", search: { tab: "storage" } }),
        }
      : undefined,
  });
}

export function safeSetItem(storage: KeyValueStorage, key: string, value: string) {
  try {
    storage.setItem(key, value);
  } catch (error) {
    reportStorageFailure(key, error);
  }
}

export function createSafeJsonStorage<S>(): PersistStorage<S> | undefined {
  return createJSONStorage<S>(() => {
    const storage = window.localStorage;
    return {
      getItem: (key) => storage.getItem(key),
      setItem: (key, value) => safeSetItem(storage, key, value),
      removeItem: (key) => storage.removeItem(key),
    };
  });
}

export function createQuotaSafeStorage(listKey: string): StateStorage {
  return {
    getItem: (name) => window.localStorage.getItem(name),
    removeItem: (name) => window.localStorage.removeItem(name),
    setItem: (name, value) => {
      let payload = value;
      let parsed: StorageValue<Record<string, unknown>> | undefined;
      for (;;) {
        try {
          window.localStorage.setItem(name, payload);
          return;
        } catch (error) {
          if (isStorageFull(error)) {
            parsed ??= JSON.parse(payload) as StorageValue<Record<string, unknown>>;
            const list = parsed.state[listKey];
            if (Array.isArray(list) && list.length > 0) {
              parsed = {
                ...parsed,
                state: { ...parsed.state, [listKey]: list.slice(0, Math.floor(list.length / 2)) },
              };
              payload = JSON.stringify(parsed);
              continue;
            }
          }
          reportStorageFailure(name, error);
          return;
        }
      }
    },
  };
}

export function createChangedOnlyJsonStorage<S>(
  getStorage: () => KeyValueStorage = () => window.localStorage,
): PersistStorage<S> | undefined {
  return createJSONStorage<S>(() => {
    const storage = getStorage();
    return {
      getItem: (key) => storage.getItem(key),
      setItem: (key, value) => {
        if (storage.getItem(key) !== value) safeSetItem(storage, key, value);
      },
      removeItem: (key) => storage.removeItem(key),
    };
  });
}

export function createBufferedJsonStorage<S>(
  getStorage: () => KeyValueStorage,
  delay = 250,
  prepare?: (value: StorageValue<S>) => StorageValue<S>,
): PersistStorage<S> & {
  flush: () => void;
  setNow: (key: string, value: StorageValue<S>) => void;
  dispose: () => void;
} {
  const pending = new Map<string, StorageValue<S>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writeCost = 0;

  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    const started = performance.now();
    for (const [key, value] of pending) {
      const json = JSON.stringify(prepare ? prepare(value) : value);
      if (getStorage().getItem(key) !== json) getStorage().setItem(key, json);
      pending.delete(key);
    }
    writeCost = performance.now() - started;
    unlisten();
  };
  const flushInBackground = () => {
    try {
      flush();
    } catch (error) {
      reportStorageFailure("Tabs und Arbeitsbereiche", error);
    }
  };
  const win = typeof window !== "undefined" ? window : undefined;
  const doc = typeof document !== "undefined" ? document : undefined;
  const onVisibility = () => {
    if (doc?.visibilityState === "hidden") flushInBackground();
  };
  let listening = false;
  function listen() {
    if (listening) return;
    listening = true;
    win?.addEventListener?.("pagehide", flushInBackground);
    win?.addEventListener?.("beforeunload", flushInBackground);
    doc?.addEventListener?.("visibilitychange", onVisibility);
  }
  function unlisten() {
    if (!listening) return;
    listening = false;
    win?.removeEventListener?.("pagehide", flushInBackground);
    win?.removeEventListener?.("beforeunload", flushInBackground);
    doc?.removeEventListener?.("visibilitychange", onVisibility);
  }

  return {
    getItem: (key) => {
      const value = pending.get(key);
      if (value) return value;
      const stored = getStorage().getItem(key);
      return stored ? JSON.parse(stored) : null;
    },
    setItem: (key, value) => {
      pending.set(key, value);
      listen();
      timer ??= setTimeout(
        flushInBackground,
        Math.max(delay, Math.min(MAX_WRITE_DELAY_MS, writeCost * WRITE_COST_FACTOR)),
      );
    },
    removeItem: (key) => {
      pending.delete(key);
      if (pending.size === 0) {
        clearTimeout(timer);
        timer = undefined;
        unlisten();
      }
      return getStorage().removeItem(key);
    },
    flush,
    setNow: (key, value) => {
      pending.set(key, value);
      flush();
    },
    dispose: () => {
      flushInBackground();
      unlisten();
    },
  };
}
