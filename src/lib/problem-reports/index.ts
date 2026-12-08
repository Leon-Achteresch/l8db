import { aiEnabled, useAiAccess } from "@/lib/ai/access";
import { issueReportsAvailable } from "@/lib/db/issues";
import { useProblemReports } from "./settings";

export function initProblemReports() {
  let stop: (() => void) | null = null;
  let token = 0;
  let available = false;
  const apply = () => {
    const wanted = available && useProblemReports.getState().enabled && aiEnabled();
    if (wanted === (stop !== null)) return;
    if (!wanted) {
      token++;
      stop?.();
      stop = null;
      return;
    }
    const mine = ++token;
    stop = () => undefined;
    void import("./runtime")
      .then(({ startProblemReports }) => {
        if (mine === token) stop = startProblemReports();
      })
      .catch(() => {
        if (mine === token) stop = null;
      });
  };
  useProblemReports.subscribe(apply);
  useAiAccess.subscribe(apply);
  void issueReportsAvailable()
    .then((ready) => {
      available = ready;
      apply();
      if (ready)
        void import("./step-recorder").then(({ startProblemSteps }) => startProblemSteps());
    })
    .catch(() => undefined);
}
