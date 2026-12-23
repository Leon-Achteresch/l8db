import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ReportsFlow } from "@/features/settings/reports/reports-flow";
import { ReportsHistory } from "@/features/settings/reports/reports-history";
import { ReportsModelSelect } from "@/features/settings/reports/reports-model-select";
import { SettingsDetails } from "@/features/settings/settings-details";
import { SettingsGroup } from "@/features/settings/settings-group";
import { SettingsRow } from "@/features/settings/settings-row";
import { aiConsentGiven, requestAiConsent, useAiAccess } from "@/lib/ai/access";
import { editorAiSupported } from "@/lib/ai/editor/client";
import { AI_PROVIDERS, holdAiSessions, useAiStore } from "@/lib/ai/store";
import { issueReportsAvailable } from "@/lib/db/issues";
import type { ProblemKind } from "@/lib/problem-reports/detector";
import {
  problemReportBase,
  problemReportModel,
  problemReportModelLabel,
} from "@/lib/problem-reports/profile";
import { useProblemReports } from "@/lib/problem-reports/settings";

const AUTO = "__auto";
const SIGNALS: { kind: ProblemKind; label: string }[] = [
  { kind: "error", label: "Programmfehler" },
  { kind: "dead-click", label: "Klicks ohne Reaktion" },
  { kind: "rage-click", label: "Hektisches Mehrfachklicken" },
];
const providerName = (id: string) =>
  AI_PROVIDERS.find((provider) => provider.id === id)?.name ?? id;

export function SettingsReportsSection() {
  const settings = useProblemReports();
  const profiles = useAiStore((state) => state.profiles);
  useAiStore((state) => state.profileId);
  useAiStore((state) => state.sessions);
  const master = useAiAccess((state) => state.enabled);
  useAiAccess((state) => state.consent);
  const [available, setAvailable] = useState(true);

  useEffect(() => holdAiSessions(), []);
  useEffect(() => {
    let live = true;
    issueReportsAvailable()
      .then((ready) => {
        if (live) setAvailable(ready);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  const auto = problemReportBase("");
  const effective = problemReportBase(settings.profileId);
  const supported = effective ? editorAiSupported(effective) : false;
  const chosenModel = effective ? problemReportModel(effective) : "";
  const model = chosenModel || (effective ? problemReportModelLabel(effective) : "Standardmodell");
  const target = effective ? `${providerName(effective.provider)} · ${model}` : "Die KI";
  const off = !settings.enabled || !master;
  const status = !available
    ? "In diesem Build nicht eingerichtet."
    : !master
      ? "KI ist ausgeschaltet."
      : !effective
        ? "Noch kein KI-Anbieter eingerichtet."
        : !supported
          ? `${providerName(effective.provider)} kann keine Hintergrundläufe. Claude Code, Codex oder einen API- bzw. lokalen Anbieter wählen.`
          : settings.enabled && !aiConsentGiven(effective)
            ? `${providerName(effective.provider)} ist nicht freigegeben. Es wird nichts gesendet.`
            : `${settings.enabled ? "Aktiv" : "Aus"} · ${target}`;

  async function toggle(enabled: boolean) {
    if (!enabled) return settings.update({ enabled: false });
    if (!available) return;
    if (!effective || !supported) {
      toast.error("Erst einen passenden KI-Anbieter wählen");
      return;
    }
    if (await requestAiConsent(effective)) settings.update({ enabled: true });
  }

  async function selectProfile(value: string) {
    const profileId = value === AUTO ? "" : value;
    const next = problemReportBase(profileId);
    if (settings.enabled && next && !(await requestAiConsent(next))) return;
    settings.update({ profileId, model: "", modelProfileId: "" });
  }

  return (
    <SettingsGroup title="Automatische Fehlerberichte" feature="settings.reports">
      <SettingsRow settingId="problem-reports" featureId="settings.reports.auto">
        <Switch
          checked={settings.enabled && master}
          disabled={!master || (!available && !settings.enabled)}
          onCheckedChange={(enabled) => void toggle(enabled)}
          aria-label="Probleme automatisch melden"
        />
      </SettingsRow>
      <p className="pb-1 text-xs leading-snug text-muted-foreground" aria-live="polite">
        {status}
      </p>

      <SettingsDetails label="Anbieter, Modell und Signale">
        <SettingsRow settingId="problem-reports-provider">
          <Select
            value={settings.profileId || AUTO}
            disabled={!master}
            onValueChange={(value) => void selectProfile(value)}
          >
            <SelectTrigger
              size="sm"
              className="h-8 w-56 text-xs"
              aria-label="Anbieter für Fehlerberichte"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={AUTO} className="text-xs">
                Automatisch{auto ? ` (${providerName(auto.provider)})` : ""}
              </SelectItem>
              {profiles
                .filter((profile) => editorAiSupported(profile))
                .map((profile) => (
                  <SelectItem key={profile.id} value={profile.id} className="text-xs">
                    {providerName(profile.provider)}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </SettingsRow>
        <SettingsRow settingId="problem-reports-model">
          <ReportsModelSelect
            profile={supported ? effective : null}
            value={chosenModel}
            fallback={effective ? problemReportModelLabel(effective) : "Standardmodell"}
            disabled={!master}
            onChange={(value) =>
              settings.update({ model: value, modelProfileId: value ? (effective?.id ?? "") : "" })
            }
          />
        </SettingsRow>

        <div data-feature="settings.reports.signals">
          {SIGNALS.map(({ kind, label }) => (
            <SettingsRow key={kind} settingId={`problem-reports-signal-${kind}`}>
              <Switch
                checked={settings.signals[kind]}
                disabled={off}
                onCheckedChange={(checked) =>
                  settings.update({ signals: { ...settings.signals, [kind]: checked } })
                }
                aria-label={label}
              />
            </SettingsRow>
          ))}
          <SettingsRow settingId="problem-reports-labels">
            <Switch
              checked={settings.labels}
              disabled={off}
              onCheckedChange={(labels) => settings.update({ labels })}
              aria-label="Beschriftungen mitsenden"
            />
          </SettingsRow>
        </div>
      </SettingsDetails>
      <SettingsDetails label="So funktioniert es">
        <div className="pb-3">
          <ReportsFlow target={target} />
        </div>
      </SettingsDetails>
      <ReportsHistory />
    </SettingsGroup>
  );
}
