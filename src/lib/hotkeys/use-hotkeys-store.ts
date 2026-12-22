import type { HotkeyChord as Hotkey } from "@tanstack/react-hotkeys";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createSafeJsonStorage } from "@/lib/buffered-storage";
import { syncAcrossWindows } from "@/lib/window-sync";
import { commandById, HOTKEY_COMMANDS } from "./commands";
import {
  activeHotkeyProfile,
  type HotkeyProfileId,
  hotkeyProfileKeys,
  withHotkeyProfile,
} from "./profiles";

interface HotkeysState {
  overrides: Record<string, string>;
  setOverride: (id: string, hotkey: string | null) => void;
  applyProfile: (id: HotkeyProfileId) => void;
  resetAll: () => void;
}

export const useHotkeysStore = create<HotkeysState>()(
  persist(
    (set) => ({
      overrides: {},
      setOverride: (id, hotkey) =>
        set((state) => {
          if (hotkey === null) {
            if (!(id in state.overrides)) return state;
            const base = hotkeyProfileKeys(activeHotkeyProfile(state.overrides))[id];
            if (base) return { overrides: { ...state.overrides, [id]: base } };
            const next = { ...state.overrides };
            delete next[id];
            return { overrides: next };
          }
          if (state.overrides[id] === hotkey) return state;
          return { overrides: { ...state.overrides, [id]: hotkey } };
        }),
      applyProfile: (id) => set((state) => ({ overrides: withHotkeyProfile(state.overrides, id) })),
      resetAll: () =>
        set((state) => ({
          overrides: { ...hotkeyProfileKeys(activeHotkeyProfile(state.overrides)) },
        })),
    }),
    { name: "l8db.hotkeys", storage: createSafeJsonStorage(), version: 1 },
  ),
);

export function resolveHotkey(id: string, overrides?: Record<string, string>): Hotkey {
  const command = commandById(id);
  const fallback = command?.defaultHotkey ?? ("Escape" as Hotkey);
  const raw = overrides?.[id] ?? useHotkeysStore.getState().overrides[id] ?? fallback;
  return raw as Hotkey;
}

export function useResolvedHotkey(id: string): Hotkey {
  const read = useCallback(() => useHotkeysStore.getState().overrides[id], [id]);
  const override = useSyncExternalStore(useHotkeysStore.subscribe, read, read);
  return useMemo(() => {
    const command = commandById(id);
    return (override ?? command?.defaultHotkey ?? "Escape") as Hotkey;
  }, [id, override]);
}

export function useAllResolvedHotkeys(): Record<string, Hotkey> {
  const overrides = useHotkeysStore((state) => state.overrides);
  return useMemo(() => {
    const resolved: Record<string, Hotkey> = {};
    for (const command of HOTKEY_COMMANDS) {
      resolved[command.id] = (overrides[command.id] ?? command.defaultHotkey) as Hotkey;
    }
    return resolved;
  }, [overrides]);
}

syncAcrossWindows("l8db.hotkeys", () => void useHotkeysStore.persist.rehydrate());
