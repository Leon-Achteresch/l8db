import { Suspense, useEffect } from "react";
import { watchQuiet } from "@/lib/blog-suggestions/quiet";
import { FEATURE_CATALOG, featureAvailable } from "@/lib/discovery/catalog";
import { requestSurface } from "@/lib/discovery/coordinator";
import { decideSpotlight } from "@/lib/discovery/spotlight/model";
import {
  refreshSeenVersion,
  SPOTLIGHT_SURFACE_ID,
  useSpotlightStore,
} from "@/lib/discovery/spotlight/store";
import { lazy } from "@/lib/lazy";
import { useSettingsStore } from "@/lib/settings";
import { getAppVersion } from "@/lib/updater";

const SpotlightDialog = lazy(() =>
  import("@/features/discovery/spotlight/spotlight-dialog").then(({ SpotlightDialog }) => ({
    default: SpotlightDialog,
  })),
);

export function SpotlightHost() {
  const open = useSpotlightStore((state) => state.open);

  useEffect(() => {
    let alive = true;
    let stop: (() => void) | undefined;
    const store = useSpotlightStore;
    store.getState().touch();
    const lastActive = store.getState().previousActive ?? null;
    const touch = () => store.getState().touch();
    window.addEventListener("focus", touch);

    void getAppVersion().then((current) => {
      if (!alive) return;
      const decide = () => {
        const settings = useSettingsStore.getState();
        const state = store.getState();
        return decideSpotlight({
          current,
          seen: state.seenVersion,
          lastActive,
          now: Date.now(),
          onboardingDone: settings.onboardingDone,
          entries: FEATURE_CATALOG.filter((entry) =>
            featureAvailable(entry, { easyMode: settings.easyMode }),
          ),
          dev: import.meta.env.DEV,
          sessionShown: state.sessionShown,
        });
      };
      const attempt = () => {
        refreshSeenVersion();
        const decision = decide();
        if (decision.action === "remember") store.getState().markSeen(decision.version);
        if (decision.action !== "show") {
          stop?.();
          return;
        }
        if (
          !requestSurface({
            channel: decision.content.kind,
            id: SPOTLIGHT_SURFACE_ID,
            priority: 90,
          })
        )
          return;
        stop?.();
        store.getState().markSeen(decision.version);
        store.getState().show(decision.content, false);
      };
      if (decide().action === "show") stop = watchQuiet(attempt);
      attempt();
    });

    return () => {
      alive = false;
      stop?.();
      window.removeEventListener("focus", touch);
    };
  }, []);

  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <SpotlightDialog content={open} />
    </Suspense>
  );
}
