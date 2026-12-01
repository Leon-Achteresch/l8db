import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createSafeJsonStorage } from "@/lib/buffered-storage";
import { syncAcrossWindows } from "@/lib/window-sync";

const STORAGE_KEY = "l8db.dashboard-action-approvals";
export const MAX_APPROVALS = 500;

interface ActionApprovals {
  approved: Record<string, number>;
  approve: (key: string) => void;
  revoke: (key: string) => void;
}

export function boundedApprovals(
  approved: Record<string, number>,
  max = MAX_APPROVALS,
): Record<string, number> {
  const entries = Object.entries(approved);
  if (entries.length <= max) return approved;
  return Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, max));
}

export const useActionApprovals = create<ActionApprovals>()(
  persist(
    (set) => ({
      approved: {},
      approve: (key) =>
        set((state) => ({ approved: boundedApprovals({ ...state.approved, [key]: Date.now() }) })),
      revoke: (key) =>
        set((state) => {
          const approved = { ...state.approved };
          delete approved[key];
          return { approved };
        }),
    }),
    { name: STORAGE_KEY, storage: createSafeJsonStorage() },
  ),
);

syncAcrossWindows(STORAGE_KEY, () => void useActionApprovals.persist.rehydrate());

export function isActionApproved(key: string): boolean {
  return Object.hasOwn(useActionApprovals.getState().approved, key);
}
