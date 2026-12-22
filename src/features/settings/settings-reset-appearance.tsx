import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SettingsRow } from "@/features/settings/settings-row";
import {
  LAYOUT_APPEARANCE_DEFAULTS,
  type SettingsState,
  TABLE_APPEARANCE_DEFAULTS,
  useSettingsStore,
} from "@/lib/settings";

const DEFAULTS = Object.entries({ ...LAYOUT_APPEARANCE_DEFAULTS, ...TABLE_APPEARANCE_DEFAULTS });

export function SettingsResetAppearance() {
  const unchanged = useSettingsStore((state) =>
    DEFAULTS.every(([key, value]) => state[key as keyof SettingsState] === value),
  );
  const resetAppearance = useSettingsStore((state) => state.resetAppearance);
  return (
    <SettingsRow settingId="reset-appearance">
      <Button variant="outline" size="sm" disabled={unchanged} onClick={resetAppearance}>
        <RotateCcw className="size-3.5" />
        Zurücksetzen
      </Button>
    </SettingsRow>
  );
}
