import { useEffect, useState } from "react";
import { aiReady } from "@/lib/ai/setup";
import { useAiStore } from "@/lib/ai/store";
import { aiStatus } from "@/lib/db/ai";

export const AI_TOOLS = [
  "claude",
  "codex",
  "gemini-cli",
  "copilot",
  "opencode",
  "ollama",
  "lmstudio",
] as const;

export function useAiTools(active: boolean): string[] | null {
  const [found, setFound] = useState<string[] | null>(null);
  const search = active && found === null;
  useEffect(() => {
    if (!search) return;
    let live = true;
    const { profiles } = useAiStore.getState();
    void Promise.all(
      AI_TOOLS.map(async (id) => {
        const profile = profiles.find((entry) => entry.id === id);
        if (!profile) return false;
        return aiStatus(profile)
          .then((status) => aiReady(profile, status))
          .catch(() => false);
      }),
    ).then((ready) => {
      if (live) setFound(AI_TOOLS.filter((_, index) => ready[index]));
    });
    return () => {
      live = false;
    };
  }, [search]);
  return found;
}
