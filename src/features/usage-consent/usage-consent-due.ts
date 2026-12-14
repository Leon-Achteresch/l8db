import { lockedSetting } from "@/lib/organization-state";
import { type SettingsState, USAGE_METRICS_CONSENT } from "@/lib/settings";
import { isMainWindow } from "@/lib/window-role";

export function usageConsentDue(
  settings: Pick<SettingsState, "onboardingDone" | "usageMetricsAsked">,
  {
    main = isMainWindow,
    dev = import.meta.env.DEV,
    locked = lockedSetting("usageMetrics"),
  }: { main?: boolean; dev?: boolean; locked?: boolean } = {},
): boolean {
  return (
    main &&
    !dev &&
    !locked &&
    settings.onboardingDone &&
    settings.usageMetricsAsked < USAGE_METRICS_CONSENT
  );
}
