import { Switch } from "@/components/ui/switch";
import { SettingsRow } from "@/features/settings/settings-row";
import { useSettingsStore } from "@/lib/settings";

export function SettingsFilterOperators() {
  const enabled = useSettingsStore((state) => state.translateFilterOperators);
  const setEnabled = useSettingsStore((state) => state.setTranslateFilterOperators);
  return (
    <SettingsRow settingId="filter-operators">
      <Switch
        checked={enabled}
        onCheckedChange={setEnabled}
        aria-label="Filteroperatoren übersetzen"
      />
    </SettingsRow>
  );
}
