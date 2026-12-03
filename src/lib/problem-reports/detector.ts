export type ProblemKind = "error" | "dead-click" | "rage-click";

export interface ProblemSignal<Target = unknown> {
  kind: ProblemKind;
  count: number;
  spanMs: number;
  reacted: boolean;
  target: Target | null;
}

export const DEAD_CLICKS = 3;
export const DEAD_WINDOW_MS = 6000;
export const RAGE_CLICKS = 8;
export const RAGE_WINDOW_MS = 3000;
export const REACTION_MS = 700;

export function createProblemDetector<Target>(emit: (signal: ProblemSignal<Target>) => void) {
  let target: Target | null = null;
  let clicks: number[] = [];
  let dead: number[] = [];
  let reactedAt = Number.NEGATIVE_INFINITY;

  return {
    get retained() {
      return clicks.length + dead.length;
    },
    click(element: Target, at: number) {
      if (element !== target) {
        target = element;
        clicks = [];
        dead = [];
      }
      clicks = clicks.filter((time) => at - time < RAGE_WINDOW_MS);
      clicks.push(at);
      if (clicks.length < RAGE_CLICKS) return;
      const spanMs = at - clicks[0];
      const reacted = reactedAt >= clicks[0];
      clicks = [];
      emit({ kind: "rage-click", count: RAGE_CLICKS, spanMs, reacted, target });
    },
    reaction(at: number) {
      reactedAt = at;
    },
    settle(element: Target, clickedAt: number) {
      if (element !== target) return;
      if (reactedAt >= clickedAt) {
        dead = [];
        return;
      }
      dead = dead.filter((time) => clickedAt - time < DEAD_WINDOW_MS);
      dead.push(clickedAt);
      if (dead.length < DEAD_CLICKS) return;
      const spanMs = clickedAt - dead[0];
      dead = [];
      clicks = [];
      emit({ kind: "dead-click", count: DEAD_CLICKS, spanMs, reacted: false, target });
    },
    reset() {
      target = null;
      clicks = [];
      dead = [];
    },
  };
}
