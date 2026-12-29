import { create } from "zustand";

export type ConnectionsRequest = { action: "new"; url?: string } | { action: "import" };

export const useConnectionsRequest = create<{ request: ConnectionsRequest | null }>()(() => ({
  request: null,
}));
