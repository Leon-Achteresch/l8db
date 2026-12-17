import { useShallow } from "zustand/shallow";
import { useAiStore } from "@/lib/ai/store";

type AiStoreState = ReturnType<typeof useAiStore.getState>;

export const selectAiViewState = (state: AiStoreState) => ({
  open: state.open,
  minimized: state.minimized,
  sessions: state.sessions,
  sessionId: state.sessionId,
  profiles: state.profiles,
  profileId: state.profileId,
  servers: state.servers,
  pendingPrompt: state.pendingPrompt,
  pendingDraft: state.pendingDraft,
  pendingContext: state.pendingContext,
  persistenceError: state.persistenceError,
});

export function useAiViewState() {
  return useAiStore(useShallow(selectAiViewState));
}
