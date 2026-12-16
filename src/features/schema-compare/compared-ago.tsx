import { memo, useEffect, useState } from "react";

function formatComparedAgo(iso: string, now: number): string {
  const minutes = Math.floor((now - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return "Gerade verglichen";
  if (minutes < 60) return `Verglichen vor ${minutes} Min.`;
  return `Verglichen um ${new Date(iso).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}`;
}

export const ComparedAgo = memo(function ComparedAgo({ iso }: { iso: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <span className="truncate text-xs text-muted-foreground">{formatComparedAgo(iso, now)}</span>
  );
});
