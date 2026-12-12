import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import { toast } from "sonner";
import { aiEnabled } from "@/lib/ai/access";
import { mergeAiUsage, summarizeAiUsage } from "@/lib/ai/usage";
import { type AiProfile, aiComplete, aiCompleteCancel } from "@/lib/db/ai";
import { reportDetectedIssue } from "@/lib/db/issues";
import { collectSystemInfo } from "@/lib/diagnostics";
import { onDiagnosticError, recentDiagnosticErrors } from "@/lib/diagnostics/errors";
import { useSplitView } from "@/lib/split-view";
import { describeElement, describeSplit, isDatabaseError, scrubProblemError } from "./context";
import { installProblemDetector } from "./dom";
import { problemReportProfile } from "./profile";
import { createProblemReporter, PROBLEM_COOLDOWN_MS, type ProblemCompletion } from "./reporter";
import { useProblemReports } from "./settings";
import { problemRoute } from "./step-recorder";
import { problemSteps } from "./steps";

const IGNORED_ERROR_SOURCES = new Set(["updater"]);
const ISSUE_URL = /https:\/\/github\.com\/\S+/;
const reportable = (error: { source: string; message: string }) =>
  !IGNORED_ERROR_SOURCES.has(error.source) && !isDatabaseError(error.message);

export function collectProblemContext(version: string) {
  const system = collectSystemInfo();
  return {
    route: problemRoute(),
    split: describeSplit(useSplitView.getState()),
    steps: problemSteps(),
    errors: recentDiagnosticErrors()
      .filter(reportable)
      .slice(0, 5)
      .map((error) => `${error.source}: ${scrubProblemError(error.message)}`),
    system: `l8db ${version || "unbekannt"} · ${system.os || "unbekannt"} · Fenster ${window.innerWidth}x${window.innerHeight}`,
  };
}

export async function completeProblemPrompt(
  profile: AiProfile,
  system: string,
  payload: string,
  maxTokens: number,
  signal: AbortSignal,
): Promise<ProblemCompletion> {
  const runId = crypto.randomUUID();
  let usage: Record<string, unknown> = {};
  let model = profile.model;
  const abort = () => void aiCompleteCancel(runId).catch(() => undefined);
  signal.addEventListener("abort", abort, { once: true });
  try {
    const result = await aiComplete(
      {
        runId,
        profile,
        cached: "",
        system,
        messages: [{ role: "user", text: payload }],
        maxTokens,
      },
      (event) => {
        if (event.kind === "usage") usage = mergeAiUsage(usage, event.data);
        else if (event.kind === "metadata" && typeof event.data.model === "string")
          model = event.data.model;
      },
    );
    const summary = summarizeAiUsage(usage, profile, { model: result.model || model }, [
      { role: "user", text: payload },
      { role: "assistant", text: result.text },
    ]);
    return {
      text: result.text,
      model: result.model || model,
      input: summary.input,
      output: summary.output,
    };
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export function startProblemReports(): () => void {
  const route = problemRoute;
  const labels = () => useProblemReports.getState().labels;
  let version = "";
  void getVersion()
    .then((value) => {
      version = value;
    })
    .catch(() => undefined);

  const reporter = createProblemReporter({
    now: () => performance.now(),
    id: () => crypto.randomUUID(),
    enabled: (kind) => {
      const settings = useProblemReports.getState();
      const recent = Date.now() - (settings.history[0]?.at ?? 0) < PROBLEM_COOLDOWN_MS;
      return settings.enabled && settings.signals[kind] && aiEnabled() && !recent;
    },
    profile: problemReportProfile,
    context: () => collectProblemContext(version),
    complete: completeProblemPrompt,
    submit: reportDetectedIssue,
    record: (entry) => {
      useProblemReports.getState().record(entry);
      const url = entry.outcome === "reported" ? entry.detail.match(ISSUE_URL)?.[0] : undefined;
      if (url)
        toast.success("Fehlerbericht erstellt", {
          action: { label: "Öffnen", onClick: () => void openUrl(url).catch(() => undefined) },
        });
    },
  });

  const uninstall = installProblemDetector(
    (signal) => {
      const target = signal.target ? describeElement(signal.target, labels()) : null;
      const signature = `${route()}|${signal.target ? describeElement(signal.target, false) : ""}`;
      void reporter.handle({ ...signal, target }, signature);
    },
    () => undefined,
  );
  const unsubscribeErrors = onDiagnosticError((error) => {
    if (!reportable(error)) return;
    void reporter.handle(
      { kind: "error", count: 1, spanMs: 0, reacted: false, target: null },
      error.message.slice(0, 80),
    );
  });
  const unsubscribeSettings = useProblemReports.subscribe((settings) => {
    if (!settings.enabled) reporter.cancel();
  });

  return () => {
    uninstall();
    unsubscribeErrors();
    unsubscribeSettings();
    reporter.cancel();
  };
}
