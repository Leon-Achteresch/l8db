import { useNavigate } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/button";
import { MigrationFlow } from "@/features/migration/migration-flow";
import { finishOnboarding } from "@/features/onboarding/finish-onboarding";
import { WindowControls } from "@/features/shell/window-controls";
import { TelemetryExample } from "@/features/usage-consent/telemetry-example";
import { useAiEnabled } from "@/lib/ai/access";
import { EASE_OUT, EASE_OUT_CSS } from "@/lib/ease";
import { presence } from "@/lib/motion-presets";
import { lockedSetting, useOrganizationStore } from "@/lib/organization-state";
import { USE_CUSTOM_WINDOW_CONTROLS } from "@/lib/platform";
import { useSettingsStore } from "@/lib/settings";
import { activateConnectionWithToast } from "@/lib/ssh";
import { cn } from "@/lib/utils";
import { useIntro } from "./intro/use-intro";
import { OnboardingAi } from "./onboarding-ai";
import { OnboardingConnect } from "./onboarding-connect";
import { OnboardingLook } from "./onboarding-look";
import { OnboardingOrigin } from "./onboarding-origin";
import { OnboardingPreview } from "./onboarding-preview";
import { OnboardingPrivacy } from "./onboarding-privacy";
import { OnboardingProgress } from "./onboarding-progress";
import type { OnboardingTool } from "./onboarding-tools";
import { OnboardingWelcome } from "./onboarding-welcome";
import { useAiTools } from "./use-ai-tools";

const STEPS = [
  { id: "origin", label: "Arbeitsweise", title: "Womit arbeitest du bisher?" },
  { id: "look", label: "Aussehen", title: "Wie soll l8db aussehen?" },
  { id: "ai", label: "KI", title: "Welche KI soll dir helfen?" },
  { id: "privacy", label: "Datenschutz", title: "Diagnosedaten teilen?" },
  { id: "connect", label: "Verbinden", title: "Mit welcher Datenbank startest du?" },
] as const;

const enterStep = (heading: HTMLHeadingElement | null) => {
  heading?.focus({ preventScroll: true });
  heading?.closest("[data-onboarding-scroll]")?.scrollTo(0, 0);
};

export function Onboarding() {
  const navigate = useNavigate();
  const done = useSettingsStore((state) => state.onboardingDone);
  const aiAllowed = useOrganizationStore(
    ({ policy }) => !policy?.managed || policy.allowAi !== false,
  );
  const aiEnabled = useAiEnabled();
  const [stepIndex, setStep] = useState(-1);
  const [consentSeen, setConsentSeen] = useState(false);
  const [tool, setTool] = useState<OnboardingTool | null>(null);
  const [importing, setImporting] = useState(false);
  const [shownDone, setShownDone] = useState(done);
  const intro = useIntro();
  if (shownDone !== done) {
    setShownDone(done);
    if (!done) {
      setStep(-1);
      setConsentSeen(false);
      setTool(null);
      setImporting(false);
      intro.replay();
    }
  }
  const { root } = intro;
  const overlayRef = useCallback(
    (element: HTMLDivElement | null) => {
      root.current = element;
      document.body.toggleAttribute("data-onboarding-active", element !== null);
    },
    [root],
  );

  const consentLocked = lockedSetting("usageMetrics") || lockedSetting("crashReports");
  const steps = STEPS.filter(
    ({ id }) => (id !== "ai" || aiAllowed) && (id !== "privacy" || !consentLocked),
  );
  const step = Math.min(stepIndex, steps.length - 1);
  const welcome = step < 0;
  const current = steps[Math.max(step, 0)];
  const last = step === steps.length - 1;
  const aiTools = useAiTools(!done && aiAllowed && aiEnabled && current.id === "ai");

  const go = (next: number) => {
    if (current.id === "privacy" && next > step) setConsentSeen(true);
    if (next < 0) intro.stop();
    setStep(next);
  };
  const finish = () => finishOnboarding(consentSeen);
  const open = async (id: string) => {
    finish();
    if (await activateConnectionWithToast(id)) await navigate({ to: "/" });
  };

  return (
    <AnimatePresence onExitComplete={intro.stop}>
      {!done && (
        <motion.div
          ref={overlayRef}
          key="onboarding"
          role="dialog"
          aria-modal="true"
          aria-label="Willkommen bei l8db"
          data-onboarding={welcome ? "welcome" : current.id}
          className="fixed inset-0 z-[10000002] overflow-hidden bg-background text-foreground"
          exit={{ opacity: 0, transform: "scale(1.03)" }}
          transition={{ duration: 0.4, ease: EASE_OUT }}
        >
          <div data-tauri-drag-region className="absolute inset-x-0 top-0 z-20 h-10">
            {USE_CUSTOM_WINDOW_CONTROLS && <WindowControls />}
          </div>

          <AnimatePresence>
            {welcome && (
              <OnboardingWelcome
                key="welcome"
                stage={intro.stage}
                onStart={() => {
                  intro.leave();
                  setStep(0);
                }}
                onSkip={finish}
              />
            )}
          </AnimatePresence>

          {importing && tool?.importFrom ? (
            <motion.div
              {...presence("rise")}
              className="absolute inset-0 flex justify-center overflow-y-auto px-8 pt-16 pb-10"
            >
              <div className="my-auto w-full max-w-3xl">
                <MigrationFlow
                  tool={tool.importFrom}
                  continueLabel="Fertig"
                  onBack={() => setImporting(false)}
                  onFinish={(id) => (id ? void open(id) : finish())}
                />
              </div>
            </motion.div>
          ) : (
            <>
              <div
                className={cn(
                  "absolute inset-y-0 right-0 left-[31rem] hidden items-center justify-center p-10 lg:flex",
                  current.id === "privacy" && !welcome && "lg:hidden",
                )}
              >
                <div
                  className="flex w-full justify-center perspective-[1500px] transition-transform duration-700 motion-reduce:transition-none"
                  style={{
                    transform: welcome
                      ? "translate(-15.5rem, round(39vh, 1px))"
                      : "translate(0rem, 0px)",
                    transitionTimingFunction: EASE_OUT_CSS,
                  }}
                >
                  <OnboardingPreview chat={!welcome && current.id === "ai" && aiEnabled} />
                </div>
              </div>

              {!welcome && (
                <motion.div
                  data-onboarding-scroll
                  className="absolute inset-0 overflow-y-auto"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: 0.4, delay: 0.15 }}
                >
                  <div
                    className={cn(
                      "mx-auto flex min-h-full w-full max-w-[31rem] flex-col px-8 pt-14 pb-4 lg:mx-0",
                      current.id === "privacy" && "lg:max-w-none",
                    )}
                  >
                    <div className="w-full max-w-[27rem]">
                      <OnboardingProgress steps={steps} current={step} onStep={go} />
                    </div>
                    <AnimatePresence mode="wait" initial={false}>
                      <motion.div
                        key={current.id}
                        {...presence("rise")}
                        className={cn(
                          "my-auto py-8",
                          current.id === "privacy" &&
                            "grid items-center gap-10 lg:grid-cols-[27rem_minmax(0,40rem)] lg:justify-between",
                        )}
                      >
                        <div className="min-w-0">
                          <h2
                            ref={enterStep}
                            tabIndex={-1}
                            className="mb-7 text-3xl font-semibold tracking-[-0.02em] text-balance outline-none"
                          >
                            {current.title}
                          </h2>
                          {current.id === "origin" && (
                            <OnboardingOrigin tool={tool} onChange={setTool} />
                          )}
                          {current.id === "look" && <OnboardingLook />}
                          {current.id === "ai" && <OnboardingAi found={aiTools} />}
                          {current.id === "privacy" && <OnboardingPrivacy />}
                          {current.id === "connect" && (
                            <OnboardingConnect
                              tool={tool}
                              onImport={() => setImporting(true)}
                              onOpen={(id) => void open(id)}
                              onFinish={finish}
                            />
                          )}
                        </div>
                        {current.id === "privacy" && (
                          <div className="min-w-0 space-y-3">
                            <h3 className="text-xs font-medium text-muted-foreground">
                              So sehen die Nutzungsdaten aus
                            </h3>
                            <TelemetryExample />
                          </div>
                        )}
                      </motion.div>
                    </AnimatePresence>
                    <div className="sticky bottom-0 flex w-full max-w-[27rem] items-center gap-2 bg-background py-4">
                      <Button variant="ghost" onClick={() => go(step - 1)}>
                        Zurück
                      </Button>
                      <Button
                        variant="ghost"
                        className="ml-auto text-muted-foreground"
                        onClick={finish}
                      >
                        {last ? "Später verbinden" : "Überspringen"}
                      </Button>
                      {!last && <Button onClick={() => go(step + 1)}>Weiter</Button>}
                    </div>
                  </div>
                </motion.div>
              )}
            </>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
