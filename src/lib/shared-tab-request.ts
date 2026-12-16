import { create } from "zustand";
import type { SharedTab } from "@/lib/shared-tabs";

const MAX_SHARED_TAB_LINK = 1_000_000;
const LINK_PATTERN = /l8db:\/\/tab\/([A-Za-z0-9_-]+)/i;

export function hasSharedTabLink(text: string): boolean {
  return text.length <= MAX_SHARED_TAB_LINK && LINK_PATTERN.test(text);
}

export interface PendingSharedTab {
  tab: SharedTab;
  source: "link" | "saved";
}

export const useSharedTabRequest = create<{
  pending: PendingSharedTab | null;
  close: () => void;
}>()((set) => ({ pending: null, close: () => set({ pending: null }) }));
