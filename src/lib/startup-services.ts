import { MotionGlobalConfig } from "motion/react";
import { startupPainted } from "@/lib/db/windows";
import { capturingStart, releaseHeldPress, STARTUP_VIEW_ID } from "@/lib/startup-view";

const MAX_HOLD_FRAMES = 60;
const REVEAL_LIMIT_MS = 3000;

let revealed = false;
let announce = () => {};

export const startRevealed = new Promise<void>((resolve) => {
  announce = resolve;
});

export function revealStartupView() {
  if (revealed) return;
  revealed = true;
  releaseHeldPress();
  delete window.__L8DB_PRESS__;
  document.getElementById(STARTUP_VIEW_ID)?.remove();
  MotionGlobalConfig.skipAnimations = false;
  void startupPainted().catch(() => undefined);
  announce();
}

export function holdStartupView() {
  const startup = window.__L8DB_STARTUP__;
  MotionGlobalConfig.skipAnimations = capturingStart || Boolean(startup?.covered);
  if (startup) setTimeout(revealStartupView, REVEAL_LIMIT_MS);
  else if (!capturingStart) announce();
}

export function revealWhenSettled() {
  if (!window.__L8DB_STARTUP__) return;
  let framesLeft = window.__L8DB_STARTUP__.covered ? MAX_HOLD_FRAMES : 0;
  const settle = () =>
    requestAnimationFrame(() => {
      const unfinished =
        document.fonts.status === "loading" || document.querySelector('#root [aria-busy="true"]');
      if (framesLeft-- > 0 && unfinished) settle();
      else requestAnimationFrame(revealStartupView);
    });
  settle();
}
