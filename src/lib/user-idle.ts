const IDLE_MS = 30_000;
const INPUT = ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"] as const;

export function startUserIdle(root: HTMLElement = document.documentElement, idleMs = IDLE_MS) {
  let last = performance.now();
  let timer: number | undefined;
  const check = () => {
    const left = last + idleMs - performance.now();
    if (left > 0) {
      timer = window.setTimeout(check, left);
      return;
    }
    timer = undefined;
    root.setAttribute("data-user-idle", "");
  };
  const input = () => {
    last = performance.now();
    if (timer !== undefined) return;
    root.removeAttribute("data-user-idle");
    timer = window.setTimeout(check, idleMs);
  };
  for (const type of INPUT) window.addEventListener(type, input, { capture: true, passive: true });
  timer = window.setTimeout(check, idleMs);
  return () => {
    window.clearTimeout(timer);
    for (const type of INPUT) window.removeEventListener(type, input, { capture: true });
    root.removeAttribute("data-user-idle");
  };
}
