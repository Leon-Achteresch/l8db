import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SettingsRow } from "@/features/settings/settings-row";
import { islandName, previewIsland } from "@/lib/dynamic-island";
import { useSettingsStore } from "@/lib/settings";

export function SettingsDynamicIsland() {
  const enabled = useSettingsStore((state) => state.dynamicIsland);
  const setEnabled = useSettingsStore((state) => state.setDynamicIsland);
  return (
    <SettingsRow settingId="dynamic-island" featureId="settings.general.dynamic-island">
      <div className="flex items-center gap-3">
        <Button
          variant="ghost"
          size="sm"
          disabled={!enabled}
          onClick={() => void islandName().then(previewIsland)}
        >
          Vorschau
        </Button>
        <Switch aria-label="Dynamic Island" checked={enabled} onCheckedChange={setEnabled} />
      </div>
    </SettingsRow>
  );
}
