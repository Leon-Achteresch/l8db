import { create } from "zustand";

interface SidebarExpansionState {
  open: ReadonlySet<string>;
  toggle: (key: string) => void;
}

export const useSidebarExpansion = create<SidebarExpansionState>()((set) => ({
  open: new Set(["folder:tables"]),
  toggle: (key) =>
    set((state) => {
      const open = new Set(state.open);
      if (!open.delete(key)) open.add(key);
      return { open };
    }),
}));
