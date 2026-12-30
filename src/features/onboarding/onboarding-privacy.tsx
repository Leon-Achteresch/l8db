import { ChartNoAxesColumn, ShieldCheck, ShieldOff } from "lucide-react";
import { useSettingsStore } from "@/lib/settings";
import { websiteUrl } from "@/lib/website";
import { OnboardingOption } from "./onboarding-option";

const OPTIONS = [
  {
    value: "all",
    icon: ChartNoAxesColumn,
    title: "Abstürze und Nutzung",
    hint: "Zusätzlich Start- und Ladezeiten, geöffnete Bereiche, Bedienwege, Sitzungen, Dauer von Datenbankbefehlen, Ruckler, wirkungslose Klicks, hektische Bereichswechsel, Ausgang von Suchen ohne Suchbegriff, RAM, CPU, Betriebssystem und grobe Geräteklasse.",
  },
  {
    value: "crash",
    icon: ShieldCheck,
    title: "Nur Abstürze",
    hint: "Fehlermeldung, Stacktrace, Fehlerprotokolle, App-Version und Betriebssystem.",
  },
  {
    value: "off",
    icon: ShieldOff,
    title: "Nichts senden",
    hint: "Fehler bleiben in der lokalen Log-Datei.",
  },
] as const;

export function OnboardingPrivacy() {
  const crashReports = useSettingsStore((state) => state.crashReports);
  const setCrashReports = useSettingsStore((state) => state.setCrashReports);
  const usageMetrics = useSettingsStore((state) => state.usageMetrics);
  const setUsageMetrics = useSettingsStore((state) => state.setUsageMetrics);
  const current = usageMetrics ? "all" : crashReports ? "crash" : "off";

  return (
    <div className="space-y-4">
      <div role="radiogroup" aria-label="Diagnosedaten" className="space-y-2">
        {OPTIONS.map(({ value, icon: Icon, title, hint }) => (
          <OnboardingOption
            key={value}
            name="onboarding-privacy"
            value={value}
            selected={value === current}
            onSelect={() => {
              setCrashReports(value !== "off");
              setUsageMetrics(value === "all");
            }}
            icon={<Icon className="size-4" />}
            title={title}
            hint={hint}
          />
        ))}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">
        Nie SQL, Tabellennamen, Verbindungsdaten oder Ergebnisse. Ziel: Sentry (EU). Jederzeit
        änderbar unter Einstellungen → Datenschutz.{" "}
        <a
          href={websiteUrl("/datenschutz")}
          target="_blank"
          rel="noreferrer"
          className="underline underline-offset-2 hover:text-foreground"
        >
          Datenschutzerklärung
        </a>
      </p>
    </div>
  );
}
