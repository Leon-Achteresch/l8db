import { Switch } from "@/components/ui/switch";
import { SettingsRow } from "@/features/settings/settings-row";
import { useSettingsStore } from "@/lib/settings";

export function SettingsNewBadges() {
  const enabled = useSettingsStore((state) => state.newFeatureBadges);
  const setEnabled = useSettingsStore((state) => state.setNewFeatureBadges);
  return (
    <SettingsRow settingId="new-feature-badges" featureId="settings.appearance.new-feature-badges">
      <Switch aria-label="NEW-Hinweise" checked={enabled} onCheckedChange={setEnabled} />
    </SettingsRow>
  );
}
