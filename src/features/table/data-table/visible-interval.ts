export function startVisibleInterval(ms: number, run: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = Date.now() + ms;
  const schedule = () => {
    clearTimeout(timer);
    timer =
      document.visibilityState === "hidden"
        ? undefined
        : setTimeout(tick, Math.max(0, due - Date.now()));
  };
  const tick = () => {
    due = Date.now() + ms;
    schedule();
    run();
  };
  schedule();
  document.addEventListener("visibilitychange", schedule);
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", schedule);
  };
}
