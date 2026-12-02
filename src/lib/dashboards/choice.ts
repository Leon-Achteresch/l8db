import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";

export interface ChoiceVariant {
  id: string;
  name: string;
  label: string;
  description?: string | null;
}

export interface DashboardChoiceRequest {
  kind: "choose";
  id: string;
  connectionId: string;
  question: string;
  variants: ChoiceVariant[];
}

interface ChoiceState {
  request: DashboardChoiceRequest | null;
  ask: (request: DashboardChoiceRequest) => void;
  answer: (choice: number | null) => Promise<void>;
  close: (id: string) => void;
}

export function isChoiceRequest(value: unknown): value is DashboardChoiceRequest {
  const request = value as DashboardChoiceRequest | null;
  return (
    request?.kind === "choose" &&
    typeof request.id === "string" &&
    typeof request.connectionId === "string" &&
    Array.isArray(request.variants) &&
    request.variants.length === 2
  );
}

export function isChoiceClosed(value: unknown): value is { kind: "choose_closed"; id: string } {
  const request = value as { kind?: unknown; id?: unknown } | null;
  return request?.kind === "choose_closed" && typeof request.id === "string";
}

export function declineChoice(id: string): Promise<void> {
  return invoke("mcp_answer_choice", { id, choice: null });
}

export const useDashboardChoiceStore = create<ChoiceState>((set, get) => ({
  request: null,
  ask: (request) => {
    const previous = get().request;
    if (previous && previous.id !== request.id)
      void declineChoice(previous.id).catch(() => undefined);
    set({ request });
  },
  answer: async (choice) => {
    const request = get().request;
    if (!request) return;
    set({ request: null });
    await invoke("mcp_answer_choice", { id: request.id, choice });
  },
  close: (id) => {
    if (get().request?.id === id) set({ request: null });
  },
}));
