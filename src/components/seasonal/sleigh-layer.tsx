import { useReducedMotion } from "motion/react";
import { lazy, Suspense, useEffect, useState } from "react";
import { useActiveConnectionId, useConnectionsStore } from "@/lib/connections";
import { isProduction } from "@/lib/environments-core";
import { claimSleigh, SLEIGH_DELAY_MS, sleighDue, useSeasonalStore } from "@/lib/seasonal";
import { useSettingsStore } from "@/lib/settings";

const SantaSleigh = lazy(() =>
  import("@/components/seasonal/santa-sleigh").then(({ SantaSleigh }) => ({
    default: SantaSleigh,
  })),
);

export function SleighLayer() {
  const enabled = useSettingsStore((state) => state.seasonalAccents);
  const reduced = useReducedMotion();
  const connectionId = useActiveConnectionId();
  const [flying, setFlying] = useState(false);
  useEffect(() => {
    if (!enabled || reduced || !sleighDue()) return;
    let timer = 0;
    const onFocus = () => {
      timer = window.setTimeout(launch, 1500);
    };
    const launch = () => {
      if (document.visibilityState !== "visible" || !document.hasFocus()) {
        window.addEventListener("focus", onFocus, { once: true });
        return;
      }
      if (useSeasonalStore.getState().visit) {
        timer = window.setTimeout(launch, 2000);
        return;
      }
      const { connections } = useConnectionsStore.getState();
      if (isProduction(connections.find((connection) => connection.id === connectionId))) return;
      if (claimSleigh()) setFlying(true);
    };
    timer = window.setTimeout(launch, SLEIGH_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [enabled, reduced, connectionId]);
  if (!flying || !enabled) return null;
  return (
    <Suspense fallback={null}>
      <SantaSleigh onDone={() => setFlying(false)} />
    </Suspense>
  );
}
