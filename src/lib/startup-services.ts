import { MotionGlobalConfig } from "motion/react";
import { startupPainted } from "@/lib/db/windows";
import { capturingStart, releaseHeldPress } from "@/lib/startup-view";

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
  document.documentElement.removeAttribute("data-startup-wait");
  MotionGlobalConfig.skipAnimations = false;
  const uncover = () => void startupPainted().catch(() => undefined);
  if (window.__L8DB_STARTUP__?.through) requestAnimationFrame(() => requestAnimationFrame(uncover));
  else uncover();
  announce();
}

export function holdStartupView() {
  const startup = window.__L8DB_STARTUP__;
  MotionGlobalConfig.skipAnimations = capturingStart || Boolean(startup?.covered);
  if (startup) setTimeout(revealStartupView, REVEAL_LIMIT_MS);
  else if (!capturingStart) announce();
}

export function revealWhenSettled() {
  const startup = window.__L8DB_STARTUP__;
  if (!startup) return;
  let framesLeft = startup.covered ? MAX_HOLD_FRAMES : 0;
  const busy = () =>
    document.querySelector('#root [aria-busy="true"]') !== null ||
    (startup.through && document.fonts.status === "loading");
  const settle = () =>
    requestAnimationFrame(() => {
      if (framesLeft-- > 0 && busy()) settle();
      else requestAnimationFrame(revealStartupView);
    });
  settle();
}
