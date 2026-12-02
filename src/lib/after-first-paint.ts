const FRAMELESS_FALLBACK_MS = 10_000;

export function afterFirstPaint(run: () => void) {
  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    clearTimeout(fallback);
    document.removeEventListener("visibilitychange", whenHidden);
    run();
  };
  const whenHidden = () => {
    if (document.hidden) start();
  };
  const fallback = setTimeout(start, FRAMELESS_FALLBACK_MS);
  document.addEventListener("visibilitychange", whenHidden);
  requestAnimationFrame(() => requestAnimationFrame(start));
  whenHidden();
}
