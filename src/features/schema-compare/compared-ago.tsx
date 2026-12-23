import { memo, useEffect, useState } from "react";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export function nextComparedAgoDelayMs(isoMs: number, now: number): number | null {
  if (!Number.isFinite(isoMs)) return null;
  const elapsed = now - isoMs;
  if (elapsed >= HOUR_MS) return null;
  if (elapsed < 0) return Math.min(MINUTE_MS, -elapsed + 1000);
  const remainder = elapsed % MINUTE_MS;
  return Math.max(1000, MINUTE_MS - remainder);
}

function formatComparedAgo(isoMs: number, now: number): string {
  const minutes = Math.floor((now - isoMs) / MINUTE_MS);
  if (minutes < 1) return "Gerade verglichen";
  if (minutes < 60) return `Verglichen vor ${minutes} Min.`;
  return `Verglichen um ${new Date(isoMs).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}`;
}

export const ComparedAgo = memo(function ComparedAgo({ iso }: { iso: string }) {
  const isoMs = Date.parse(iso);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stop = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };
    const schedule = () => {
      stop();
      if (typeof document !== "undefined" && document.hidden) return;
      const delay = nextComparedAgoDelayMs(isoMs, Date.now());
      if (delay === null) return;
      timer = setTimeout(() => {
        timer = null;
        setNow(Date.now());
        schedule();
      }, delay);
    };
    const onVisibility = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        setNow(Date.now());
        schedule();
      } else {
        stop();
      }
    };
    schedule();
    if (typeof document !== "undefined")
      document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      if (typeof document !== "undefined")
        document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [isoMs]);
  return (
    <span className="truncate text-xs text-muted-foreground">{formatComparedAgo(isoMs, now)}</span>
  );
});
