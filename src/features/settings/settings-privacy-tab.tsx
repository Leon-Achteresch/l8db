import { Switch } from "@/components/ui/switch";
import { SettingsGroup } from "@/features/settings/settings-group";
import { SettingsReportsSection } from "@/features/settings/settings-reports-section";
import { SettingsRow } from "@/features/settings/settings-row";
import { SettingsUsageSection } from "@/features/settings/settings-usage-section";
import { UsageExampleButton } from "@/features/settings/usage-example-button";
import { UsageMetricsControl } from "@/features/settings/usage-metrics-control";
import { useSettingsStore } from "@/lib/settings";

export function SettingsPrivacyTab() {
  const crashReports = useSettingsStore((state) => state.crashReports);
  const setCrashReports = useSettingsStore((state) => state.setCrashReports);

  return (
    <div className="@container space-y-6">
      <h2 className="text-base font-semibold tracking-tight">Datenschutz</h2>
      <SettingsGroup title="An die Entwickler">
        <SettingsRow settingId="crash-reports" featureId="settings.about.crash-reports">
          <Switch
            checked={crashReports}
            onCheckedChange={setCrashReports}
            aria-label="Absturzberichte senden"
          />
        </SettingsRow>
        <SettingsRow
          settingId="usage-metrics"
          featureId="settings.about.usage-metrics"
          aside={<UsageExampleButton />}
        >
          <UsageMetricsControl />
        </SettingsRow>
      </SettingsGroup>
      <SettingsReportsSection />
      <SettingsUsageSection />
    </div>
  );
}
