import type { ProblemStep } from "./context";

export const STEP_LIMIT = 8;
const STEP_CHARS = 160;
const steps: ProblemStep[] = [];

export function recordProblemStep(text: string, at = performance.now()) {
  const entry = text.slice(0, STEP_CHARS);
  if (steps.at(-1)?.text === entry) steps.pop();
  steps.push({ at, text: entry });
  if (steps.length > STEP_LIMIT) steps.shift();
}

export const problemSteps = (): ProblemStep[] => [...steps];

export function clearProblemSteps() {
  steps.length = 0;
}
