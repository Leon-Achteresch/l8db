import { useTheme } from "next-themes";
import { toast } from "sonner";
import { SettingsGroup } from "@/features/settings/settings-group";
import { SettingsResetAppearance } from "@/features/settings/settings-reset-appearance";
import { SettingsResetRow } from "@/features/settings/settings-reset-row";
import { useSettingsStore } from "@/lib/settings";

async function resetProgress() {
  try {
    const { resetDiscoveryProgress } = await import("@/lib/discovery/usage");
    const { resetCoordinatorSession } = await import("@/lib/discovery/coordinator");
    resetDiscoveryProgress();
    resetCoordinatorSession();
    toast.success("Fortschritt zurückgesetzt");
  } catch (error) {
    toast.error("Zurücksetzen fehlgeschlagen", { description: String(error) });
  }
}

export function SettingsResetGroup() {
  const { setTheme } = useTheme();
  const resetToDefaults = useSettingsStore((state) => state.resetToDefaults);
  return (
    <SettingsGroup title="Zurücksetzen">
      <SettingsResetAppearance />
      <SettingsResetRow
        settingId="discovery-reset"
        question="Tipps zurücksetzen?"
        description="Genutzte Funktionen und gezeigte Hinweise werden vergessen."
        onReset={() => void resetProgress()}
      />
      <SettingsResetRow
        settingId="reset"
        question="Auf Werkseinstellungen zurücksetzen?"
        description="Eigene Farbthemen werden gelöscht. Tastenkürzel, KI, Fehlerberichte, Synchronisation und Verlaufslimit bleiben unverändert."
        onReset={() => {
          resetToDefaults();
          setTheme("system");
          toast.success("Einstellungen wurden auf Standardwerte zurückgesetzt");
        }}
      />
    </SettingsGroup>
  );
}
