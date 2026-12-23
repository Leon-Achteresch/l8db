import { duration } from "@/lib/ai/duration";
import { useNow } from "@/lib/automation/use-now";

export function AiStepTime({
  start,
  end,
  running,
}: {
  start?: number;
  end?: number;
  running: boolean;
}) {
  const ticking = running && start !== undefined && end === undefined;
  const now = useNow(1000, ticking);
  if (start === undefined || (end === undefined && !ticking)) return null;
  const ms = Math.max(0, (end ?? now) - start);
  if (ticking && ms < 1000) return null;
  return (
    <span className="shrink-0 pl-2 text-[11.5px] tabular-nums text-muted-foreground/70">
      {ms < 1000 ? "<1 s" : ticking && ms < 60_000 ? `${Math.floor(ms / 1000)} s` : duration(ms)}
    </span>
  );
}
