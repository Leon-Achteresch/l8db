import { lazy, Suspense, useRef } from "react";
import { usageConsentDue } from "@/features/usage-consent/usage-consent-due";
import { lockedSetting, useOrganizationStore } from "@/lib/organization-state";
import { usePasswordPrompt } from "@/lib/password-prompt";
import { useSettingsStore } from "@/lib/settings";
import { useTourStore } from "@/lib/tour/store";

const UsageConsentDialog = lazy(() =>
  import("@/features/usage-consent/usage-consent-dialog").then(({ UsageConsentDialog }) => ({
    default: UsageConsentDialog,
  })),
);

export function UsageConsentHost() {
  const locked = useOrganizationStore(() => lockedSetting("usageMetrics"));
  const touring = useTourStore((state) => state.active || state.offerOpen);
  const prompting = usePasswordPrompt((state) => state.connection !== null);
  const due = useSettingsStore(
    (state) => !touring && !prompting && usageConsentDue(state, { locked }),
  );
  const shown = useRef(due);
  if (due) shown.current = true;
  if (!shown.current) return null;
  return (
    <Suspense fallback={null}>
      <UsageConsentDialog open={due} />
    </Suspense>
  );
}
