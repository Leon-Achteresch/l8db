import { create } from "zustand";

interface SettingsViewState {
  category: string;
  query: string;
  modifiedOnly: boolean;
  hit: string | null;
  setCategory: (category: string, hit?: string | null) => void;
  setQuery: (query: string) => void;
  setModifiedOnly: (modifiedOnly: boolean) => void;
}

const MOVED_TABS = new Map([
  ["discovery", "general"],
  ["reports", "privacy"],
  ["statistics", "privacy"],
]);

export const resolveSettingsTab = (tab: string) => MOVED_TABS.get(tab) ?? tab;

export const useSettingsViewState = create<SettingsViewState>((set) => ({
  category: "general",
  query: "",
  modifiedOnly: false,
  hit: null,
  setCategory: (category, hit = null) => set({ category, query: "", modifiedOnly: false, hit }),
  setQuery: (query) => set({ query, hit: null }),
  setModifiedOnly: (modifiedOnly) => set({ modifiedOnly, hit: null }),
}));
