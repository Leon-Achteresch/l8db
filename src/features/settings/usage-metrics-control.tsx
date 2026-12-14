import { Switch } from "@/components/ui/switch";
import { useSettingsStore } from "@/lib/settings";

export function UsageMetricsControl() {
  const usageMetrics = useSettingsStore((state) => state.usageMetrics);
  const setUsageMetrics = useSettingsStore((state) => state.setUsageMetrics);
  return (
    <Switch
      checked={usageMetrics}
      onCheckedChange={setUsageMetrics}
      aria-label="Nutzungs- und Leistungsdaten an Sentry senden"
    />
  );
}
