import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { AiAccessRow } from "@/features/settings/ai-access-row";
import { OrganizationPanel } from "@/features/settings/organization-panel";
import { SettingsGroup } from "@/features/settings/settings-group";
import { SettingsHintsGroup } from "@/features/settings/settings-hints-group";
import { SettingsResetGroup } from "@/features/settings/settings-reset-group";
import { SettingsRow } from "@/features/settings/settings-row";
import { TourSection } from "@/features/settings/tour-section";
import { useSettingsStore } from "@/lib/settings";

export function SettingsGeneralTab() {
  const easyMode = useSettingsStore((state) => state.easyMode);
  const setEasyMode = useSettingsStore((state) => state.setEasyMode);
  const setOnboardingDone = useSettingsStore((state) => state.setOnboardingDone);

  return (
    <div className="@container space-y-6">
      <h2 className="text-base font-semibold tracking-tight">Allgemein</h2>
      <OrganizationPanel />
      <SettingsGroup title="Umfang">
        <SettingsRow settingId="easy-mode">
          <Switch
            checked={easyMode}
            onCheckedChange={setEasyMode}
            aria-label="Easy Mode"
            data-feature="settings.easy-mode"
          />
        </SettingsRow>
        <AiAccessRow />
      </SettingsGroup>
      <SettingsHintsGroup />
      <SettingsGroup title="Einführung">
        <SettingsRow settingId="onboarding">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setOnboardingDone(false)}
          >
            Erneut anzeigen
          </Button>
        </SettingsRow>
        <TourSection />
      </SettingsGroup>
      <SettingsResetGroup />
    </div>
  );
}
