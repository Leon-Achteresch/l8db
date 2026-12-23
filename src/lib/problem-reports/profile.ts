import { aiConsentGiven, isLocalAiProfile } from "@/lib/ai/access";
import { editorAiSupported } from "@/lib/ai/editor/client";
import { lastAiSession, recentAiProfileId, useAiStore } from "@/lib/ai/store";
import type { AiProfile } from "@/lib/db/ai";
import { useProblemReports } from "./settings";

export function problemReportBase(profileId: string): AiProfile | null {
  const ai = useAiStore.getState();
  const chosen = ai.profiles.find((profile) => profile.id === profileId);
  if (chosen) return chosen;
  const supported = ai.profiles.filter((profile) => editorAiSupported(profile));
  const recent = [recentAiProfileId(), ai.profileId]
    .map((id) => supported.find((profile) => profile.id === id))
    .filter((profile): profile is (typeof supported)[number] => profile !== undefined);
  return (
    recent.find((profile) => aiConsentGiven(profile)) ??
    supported.find((profile) => aiConsentGiven(profile) && !isLocalAiProfile(profile)) ??
    supported.find((profile) => aiConsentGiven(profile)) ??
    recent[0] ??
    supported[0] ??
    null
  );
}

export function problemReportModelLabel(profile: AiProfile): string {
  return (
    profile.model ||
    lastAiSession(useAiStore.getState().sessions, profile.id)?.usageModel ||
    "Standardmodell"
  );
}

export function problemReportModel(profile: AiProfile): string {
  const { model, modelProfileId } = useProblemReports.getState();
  return modelProfileId === profile.id ? model.trim() : "";
}

export function problemReportProfile(): AiProfile | null {
  const base = problemReportBase(useProblemReports.getState().profileId);
  if (!base || !editorAiSupported(base) || !aiConsentGiven(base)) return null;
  return { ...base, model: problemReportModel(base) || base.model, effort: "", approval: "" };
}
