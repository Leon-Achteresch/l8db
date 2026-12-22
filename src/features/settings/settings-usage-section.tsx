import { Copy, Download, Trash2 } from "lucide-react";
import { useMemo } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SettingsDetails } from "@/features/settings/settings-details";
import { SettingsGroup } from "@/features/settings/settings-group";
import { SettingsRow } from "@/features/settings/settings-row";
import { SettingsUsageAreas } from "@/features/settings/settings-usage-areas";
import { SettingsUsageOperations } from "@/features/settings/settings-usage-operations";
import {
  formatUsageActivity,
  formatUsageCount,
  formatUsageDate,
  summarizeUsageStatistics,
} from "@/features/settings/usage-statistics-format";
import { copyWithToast } from "@/lib/clipboard";
import { useUsageStatistics } from "@/lib/hooks/use-usage-statistics";
import { useSettingsStore } from "@/lib/settings";
import { clearUsageStatistics, exportUsageStatistics } from "@/lib/usage-statistics";

export function SettingsUsageSection() {
  const statistics = useUsageStatistics();
  const summary = useMemo(() => summarizeUsageStatistics(statistics), [statistics]);
  const localUsageStats = useSettingsStore((state) => state.localUsageStats);
  const setLocalUsageStats = useSettingsStore((state) => state.setLocalUsageStats);

  const downloadStatistics = () => {
    let url: string | undefined;
    let anchor: HTMLAnchorElement | undefined;
    try {
      url = URL.createObjectURL(new Blob([exportUsageStatistics()], { type: "application/json" }));
      anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `l8db-nutzungsstatistik-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.append(anchor);
      anchor.click();
    } catch {
      toast.error("Nutzungsstatistik konnte nicht exportiert werden");
    } finally {
      anchor?.remove();
      if (url) URL.revokeObjectURL(url);
    }
  };

  return (
    <SettingsGroup title="Lokale Statistik" feature="settings.statistics">
      <SettingsRow settingId="local-usage-statistics" featureId="settings.statistics.overview">
        <Switch
          checked={localUsageStats}
          onCheckedChange={setLocalUsageStats}
          aria-label="Lokale Nutzungsstatistik erfassen"
        />
      </SettingsRow>

      {summary.hasActivity ? (
        <SettingsDetails label="Auswertung">
          <div className="space-y-4 pb-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-xs tabular-nums text-muted-foreground">
                Stand {formatUsageDate(statistics.updatedAt)}
              </span>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="ghost" onClick={downloadStatistics}>
                  <Download className="size-3.5" />
                  JSON exportieren
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void copyWithToast(exportUsageStatistics(), "Statistik")}
                >
                  <Copy className="size-3.5" />
                  Kopieren
                </Button>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button size="sm" variant="ghost">
                      <Trash2 className="size-3.5" />
                      Zurücksetzen
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Lokale Nutzungsstatistik zurücksetzen?</AlertDialogTitle>
                      <AlertDialogDescription>
                        Alle bisher lokal erfassten Werte werden gelöscht. Die Einstellungen zur
                        Erfassung und zur Entwickleranalyse bleiben erhalten. Bereits an Sentry
                        gesendete Daten werden dadurch nicht gelöscht.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Abbrechen</AlertDialogCancel>
                      <AlertDialogAction
                        variant="destructive"
                        onClick={() => {
                          clearUsageStatistics();
                          toast.success("Lokale Nutzungsstatistik zurückgesetzt");
                        }}
                      >
                        Statistik löschen
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            </div>

            <dl className="grid grid-cols-1 gap-3 @min-[24rem]:grid-cols-3">
              {[
                { label: "Fenstersitzungen", value: formatUsageCount(statistics.sessionCount) },
                { label: "Aktive Vordergrundzeit", value: formatUsageActivity(summary.activeMs) },
                { label: "Erfasste Vorgänge", value: formatUsageCount(summary.operationCount) },
              ].map((metric) => (
                <div key={metric.label} className="rounded-xl bg-muted/40 px-4 py-3">
                  <dt className="font-mono text-[10px] tracking-widest text-muted-foreground uppercase">
                    {metric.label}
                  </dt>
                  <dd className="mt-1.5 text-2xl font-medium tabular-nums">{metric.value}</dd>
                </div>
              ))}
            </dl>

            <p className="text-xs text-muted-foreground">
              Zeitraum ab {formatUsageDate(statistics.startedAt)} ·{" "}
              {formatUsageCount(summary.viewOpens)} Bereichsaufrufe. Aktivität zählt nur im
              sichtbaren, fokussierten Fenster nach Bedienung; längere Leerlaufzeit wird nicht
              mitgezählt.
            </p>
            <SettingsUsageAreas summary={summary} />
            <SettingsUsageOperations summary={summary} startup={statistics.startup} />
          </div>
        </SettingsDetails>
      ) : null}
    </SettingsGroup>
  );
}
