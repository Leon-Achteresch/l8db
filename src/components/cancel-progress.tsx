import { useElapsed } from "@/lib/hooks/use-elapsed";
import { RUNTIME_VISIBLE_AFTER_MS } from "@/lib/running-query";

interface CancelProgressProps {
  since: number;
  forceAt?: number;
}

export function CancelProgress({ since, forceAt }: CancelProgressProps) {
  const elapsed = useElapsed(since);
  if (!forceAt || elapsed < RUNTIME_VISIBLE_AFTER_MS) return "Wird abgebrochen";
  const seconds = Math.ceil((forceAt - since - elapsed) / 1000);
  return seconds > 0 ? `Sitzung endet in ${seconds} s` : "Sitzung wird beendet";
}
