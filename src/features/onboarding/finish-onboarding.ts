import { useSettingsStore } from "@/lib/settings";

export function finishOnboarding(answeredUsageMetrics: boolean): void {
  const settings = useSettingsStore.getState();
  if (answeredUsageMetrics) settings.setUsageMetrics(settings.usageMetrics);
  settings.setOnboardingDone(true);
}
