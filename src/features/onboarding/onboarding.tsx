import { ChartNoAxesColumn, Feather, Layers, ShieldCheck, ShieldOff } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useTheme } from "next-themes";
import { useCallback, useState } from "react";
import { AppLogo } from "@/components/app-logo";
import { PresenceButton } from "@/components/motion/presence-button";
import { Button } from "@/components/ui/button";
import { MigrationFlow } from "@/features/migration/migration-flow";
import { finishOnboarding } from "@/features/onboarding/finish-onboarding";
import { OnboardingChoice } from "@/features/onboarding/onboarding-choice";
import { OnboardingDrivers } from "@/features/onboarding/onboarding-drivers";
import { OnboardingExtensions } from "@/features/onboarding/onboarding-extensions";
import { OnboardingIntro } from "@/features/onboarding/onboarding-intro";
import { OnboardingThemePreview } from "@/features/onboarding/onboarding-theme-preview";
import { SettingsAppearance } from "@/features/settings/settings-appearance";
import { SettingsDynamicIsland } from "@/features/settings/settings-dynamic-island";
import { SettingsFilterRows } from "@/features/settings/settings-filter-rows";
import { SettingsNewBadges } from "@/features/settings/settings-new-badges";
import { SettingsTableAppearance } from "@/features/settings/settings-table-appearance";
import { TeamGettingStarted } from "@/features/settings/team-getting-started";
import { TelemetryExample } from "@/features/usage-consent/telemetry-example";
import { EASE_OUT } from "@/lib/ease";
import {
  LAYOUT_APPEARANCE_DEFAULTS,
  TABLE_APPEARANCE_DEFAULTS,
  useSettingsStore,
} from "@/lib/settings";
import { activateConnectionWithToast } from "@/lib/ssh";
import { cn } from "@/lib/utils";
import { websiteUrl } from "@/lib/website";

export function Onboarding() {
  const done = useSettingsStore((s) => s.onboardingDone);
  const easyMode = useSettingsStore((s) => s.easyMode);
  const setEasyMode = useSettingsStore((s) => s.setEasyMode);
  const crashReports = useSettingsStore((s) => s.crashReports);
  const setCrashReports = useSettingsStore((s) => s.setCrashReports);
  const usageMetrics = useSettingsStore((s) => s.usageMetrics);
  const setUsageMetrics = useSettingsStore((s) => s.setUsageMetrics);
  const { theme, setTheme } = useTheme();
  const [step, setStep] = useState(0);
  const [shownDone, setShownDone] = useState(done);
  if (shownDone !== done) {
    setShownDone(done);
    if (!done) setStep(0);
  }
  const finishIntro = useCallback(() => setStep((s) => Math.max(s, 1)), []);
  const overlayRef = useCallback((element: HTMLDivElement | null) => {
    document.body.toggleAttribute("data-onboarding-active", element !== null);
  }, []);

  const steps = [
    {
      id: "migration",
      content: (
        <MigrationFlow
          applyKeys
          continueLabel="Weiter einrichten"
          onFinish={(id) => {
            if (!id) return setStep(2);
            finishOnboarding(false);
            void activateConnectionWithToast(id);
          }}
        />
      ),
    },
    {
      id: "team-workflow",
      title: "Sicher mit Datenbanken arbeiten",
      subtitle: "Verbindungen, persönliche Rechte und der Ablauf für Änderungen.",
      content: (
        <div className="mt-8">
          <TeamGettingStarted />
        </div>
      ),
    },
    {
      id: "theme",
      title: "Wie soll l8db aussehen?",
      subtitle:
        "Die Vorschau wird sofort angewendet. Du kannst das später in den Einstellungen ändern.",
      value: theme ?? "system",
      select: setTheme,
      options: [
        {
          value: "light",
          label: "Hell",
          description: "Klar und kontrastreich für helle Umgebungen.",
          preview: <OnboardingThemePreview variant="light" />,
        },
        {
          value: "dark",
          label: "Dunkel",
          description: "Schont die Augen bei langen Sessions.",
          preview: <OnboardingThemePreview variant="dark" />,
        },
        {
          value: "system",
          label: "System",
          description: "Folgt automatisch deinem Betriebssystem.",
          preview: <OnboardingThemePreview variant="system" />,
        },
      ],
    },
    {
      id: "tables",
      title: "Wie sollen deine Tabellen aussehen?",
      subtitle: "Stil, Spaltenbreite und ob Werte nach Datentyp eingefärbt werden.",
      skippable: true,
      content: (
        <div className="@container mt-8 space-y-3">
          <SettingsTableAppearance />
          <SettingsFilterRows />
        </div>
      ),
    },
    {
      id: "layout",
      title: "Wie viel Platz soll die Oberfläche bekommen?",
      subtitle:
        "Größe, Dichte und Navigation. Alles lässt sich später in den Einstellungen ändern.",
      skippable: true,
      content: (
        <div className="@container mt-8 space-y-3">
          <SettingsAppearance />
          <SettingsDynamicIsland />
          <SettingsNewBadges />
        </div>
      ),
    },
    {
      id: "mode",
      title: "Wie viel Werkzeug brauchst du?",
      subtitle: "Deine Wahl lässt sich jederzeit in den Einstellungen umschalten.",
      value: easyMode ? "easy" : "normal",
      select: (value: string) => setEasyMode(value === "easy"),
      options: [
        {
          value: "easy",
          label: "Einfach",
          description:
            "Das Wesentliche: Verbindungen, Tabellen und SQL. Profi-Werkzeuge bleiben ausgeblendet.",
          preview: (
            <div className="flex h-28 items-center justify-center rounded-lg bg-muted">
              <Feather className="size-9 text-primary" />
            </div>
          ),
        },
        {
          value: "normal",
          label: "Normal",
          description:
            "Alles an Bord: Monitor, Versionierung, Replikation, ER-Diagramm, MCP und mehr.",
          preview: (
            <div className="flex h-28 items-center justify-center rounded-lg bg-muted">
              <Layers className="size-9 text-primary" />
            </div>
          ),
        },
      ],
    },
    {
      id: "drivers",
      title: "Welche Treiber brauchst du?",
      subtitle:
        "l8db prüft, welche Treiber auf diesem Gerät fehlen. Installiere nur die, die du verwenden möchtest.",
      content: <OnboardingDrivers />,
    },
    {
      id: "crash-reports",
      title: "Diagnosedaten teilen?",
      subtitle: (
        <>
          Hilft, Fehler schneller zu beheben und l8db gezielt zu verbessern. Du kannst das jederzeit
          in den Einstellungen unter Datenschutz ändern.{" "}
          <a
            href={websiteUrl("/datenschutz")}
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2 hover:text-foreground"
          >
            Datenschutzerklärung
          </a>
        </>
      ),
      value: usageMetrics ? "all" : crashReports ? "crash" : "off",
      select: (value: string) => {
        setCrashReports(value !== "off");
        setUsageMetrics(value === "all");
      },
      options: [
        {
          value: "all",
          label: "Abstürze und Nutzung",
          description:
            "Zusätzlich Start- und Ladezeiten, geöffnete Bereiche, Bedienwege und Sitzungen, Dauer von Datenbankbefehlen, Ruckler sowie RAM und CPU von l8db mit Betriebssystem und grober Geräteklasse. Nie SQL, Tabellennamen oder Verbindungsdaten.",
          preview: (
            <div className="flex h-28 items-center justify-center rounded-lg bg-muted">
              <ChartNoAxesColumn className="size-9 text-primary" />
            </div>
          ),
        },
        {
          value: "crash",
          label: "Nur Abstürze",
          description:
            "Fehlermeldung, Stacktrace, Fehlerprotokolle, App-Version und Betriebssystem gehen an Sentry (EU). Verbindungsdaten werden entfernt.",
          preview: (
            <div className="flex h-28 items-center justify-center rounded-lg bg-muted">
              <ShieldCheck className="size-9 text-primary" />
            </div>
          ),
        },
        {
          value: "off",
          label: "Nichts senden",
          description:
            "Fehler bleiben lokal in der Log-Datei und lassen sich bei Bedarf als Diagnosepaket exportieren.",
          preview: (
            <div className="flex h-28 items-center justify-center rounded-lg bg-muted">
              <ShieldOff className="size-9 text-primary" />
            </div>
          ),
        },
      ],
      example: (
        <div className="mt-8 space-y-2">
          <p className="text-[11px] uppercase tracking-[0.25em] text-muted-foreground">
            So sehen die Nutzungsdaten aus
          </p>
          <TelemetryExample />
        </div>
      ),
    },
    {
      id: "extensions",
      title: "Mach l8db zu deinem Werkzeug",
      subtitle:
        "Offizielle Erweiterungen aus dem Marketplace – mit einem Klick installiert, geprüft per SHA-256.",
      content: <OnboardingExtensions />,
    },
  ];
  const current = steps[Math.max(step, 1) - 1];
  const last = step === steps.length;
  const finish = () =>
    finishOnboarding(step > steps.findIndex((s) => s.id === "crash-reports") + 1);
  const skipAppearance = () => {
    useSettingsStore.setState(
      current.id === "tables" ? TABLE_APPEARANCE_DEFAULTS : LAYOUT_APPEARANCE_DEFAULTS,
    );
    setStep(step + 1);
  };

  return (
    <AnimatePresence>
      {!done && (
        <motion.div
          ref={overlayRef}
          key="onboarding"
          role="dialog"
          aria-modal="true"
          aria-label="Willkommen bei l8db"
          data-onboarding
          className="fixed inset-0 z-[10000002] overflow-hidden bg-background text-foreground"
          exit={{ opacity: 0, scale: 1.04, filter: "blur(10px)" }}
          transition={{ duration: 0.6, ease: EASE_OUT }}
        >
          <AnimatePresence>
            {step === 0 ? (
              <OnboardingIntro key="intro" onComplete={finishIntro} />
            ) : (
              <motion.div
                key="steps"
                className="absolute inset-0 flex justify-center overflow-y-auto px-8 py-10"
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 1, delay: 0.3, ease: EASE_OUT }}
              >
                <div className="my-auto w-full max-w-3xl">
                  <div className="mb-8 flex items-center gap-3">
                    <AppLogo className="size-9" />
                    <div>
                      <p className="text-sm font-semibold">Willkommen bei l8db</p>
                      <p className="text-[11px] uppercase tracking-[0.25em] text-muted-foreground">
                        Schritt {step} von {steps.length}
                      </p>
                    </div>
                    <AnimatePresence initial={false}>
                      {!last && (
                        <PresenceButton
                          key="presence"
                          exit={false}
                          variant="ghost"
                          size="sm"
                          className="ml-auto text-muted-foreground"
                          onClick={finish}
                        >
                          Alle überspringen
                        </PresenceButton>
                      )}
                    </AnimatePresence>
                  </div>

                  <AnimatePresence mode="wait" initial={false}>
                    <motion.div
                      key={current.id}
                      initial={{ opacity: 0, x: 48, filter: "blur(6px)" }}
                      animate={{ opacity: 1, x: 0, filter: "blur(0px)" }}
                      exit={{ opacity: 0, x: -48, filter: "blur(6px)" }}
                      transition={{ duration: 0.35, ease: EASE_OUT }}
                    >
                      {"title" in current && (
                        <>
                          <h2 className="text-3xl font-semibold tracking-tight">{current.title}</h2>
                          <p className="mt-2 text-sm text-muted-foreground">{current.subtitle}</p>
                        </>
                      )}
                      {"content" in current ? (
                        current.content
                      ) : (
                        <div
                          className={cn(
                            "mt-8 grid gap-4",
                            current.options.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2",
                          )}
                        >
                          {current.options.map((option, index) => (
                            <OnboardingChoice
                              key={option.value}
                              group={current.id}
                              index={index}
                              selected={current.value === option.value}
                              onSelect={() => current.select(option.value)}
                              title={option.label}
                              description={option.description}
                            >
                              {option.preview}
                            </OnboardingChoice>
                          ))}
                        </div>
                      )}
                      {"example" in current && current.example}
                    </motion.div>
                  </AnimatePresence>

                  <div className="mt-10 flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                      {steps.map((s, index) => (
                        <motion.span
                          key={s.id}
                          className="h-1.5 rounded-full bg-primary"
                          animate={{
                            width: index + 1 === step ? 24 : 6,
                            opacity: index + 1 === step ? 1 : 0.3,
                          }}
                        />
                      ))}
                    </div>
                    <div className={cn("flex gap-2", current.id === "migration" && "hidden")}>
                      <AnimatePresence initial={false}>
                        {"skippable" in current && (
                          <PresenceButton key="presence" variant="ghost" onClick={skipAppearance}>
                            Standard behalten
                          </PresenceButton>
                        )}
                      </AnimatePresence>
                      <AnimatePresence initial={false}>
                        {step > 1 && (
                          <PresenceButton
                            key="presence"
                            variant="ghost"
                            onClick={() => setStep(step - 1)}
                          >
                            Zurück
                          </PresenceButton>
                        )}
                      </AnimatePresence>
                      <Button onClick={() => (last ? finish() : setStep(step + 1))}>
                        {last ? "Los geht's" : "Weiter"}
                      </Button>
                    </div>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
