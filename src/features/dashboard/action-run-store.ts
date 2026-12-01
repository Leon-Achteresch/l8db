import { create } from "zustand";
import type { ActionRow } from "@/lib/dashboards";

export interface ActionRunRequest {
  dashboardId: string;
  actionId: string;
  row: ActionRow | null;
}

export const useActionRunStore = create<{
  request: ActionRunRequest | null;
  open: (request: ActionRunRequest) => void;
  close: () => void;
}>()((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));
