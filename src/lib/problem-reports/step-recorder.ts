import { router } from "@/router";
import { describeElement } from "./context";
import { INTERACTIVE } from "./dom";
import { useProblemReports } from "./settings";
import { clearProblemSteps, recordProblemStep } from "./steps";

export const problemRoute = () => String(router.state.matches.at(-1)?.routeId ?? "");

export function startProblemSteps(): () => void {
  const click = (event: MouseEvent) => {
    if (!event.isTrusted || event.detail === 0 || !(event.target instanceof Element)) return;
    const element = event.target.closest(INTERACTIVE);
    if (!element || element.closest(".monaco-editor")) return;
    recordProblemStep(`Klick ${describeElement(element, useProblemReports.getState().labels)}`);
  };
  window.addEventListener("click", click, { capture: true, passive: true });
  const unsubscribeRoute = router.subscribe("onResolved", () =>
    recordProblemStep(`Ansicht ${problemRoute()}`),
  );
  const unsubscribeSettings = useProblemReports.subscribe((settings, previous) => {
    if (settings.labels !== previous.labels) clearProblemSteps();
  });
  return () => {
    window.removeEventListener("click", click, { capture: true });
    unsubscribeRoute();
    unsubscribeSettings();
    clearProblemSteps();
  };
}
