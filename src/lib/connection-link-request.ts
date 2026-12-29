import { create } from "zustand";
import type { ConnectionLink } from "@/lib/connection-link";

export const CONNECTION_LINK_PREFIX = "l8db://connect/";

export const useConnectionLinkRequest = create<{ pending: ConnectionLink | null }>()(() => ({
  pending: null,
}));
