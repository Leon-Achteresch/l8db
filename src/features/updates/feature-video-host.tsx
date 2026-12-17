import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { FeatureVideoCard } from "@/features/updates/feature-video-card";
import { useFeatureVideoStore } from "@/lib/feature-videos/store";
import { useFeatureVideos } from "@/lib/feature-videos/use-feature-videos";
import { useSettingsStore } from "@/lib/settings";
import { useTourStore } from "@/lib/tour/store";

interface FeatureVideoEnvironment {
  blocked: boolean;
  idle: boolean;
  ready: boolean;
  urgent: boolean;
}

export interface FeatureVideoWatch {
  setShowing: (showing: boolean) => void;
  stop: () => void;
}

const IDLE_MS = 2500;
const READY_MS = 10_000;
const RECHECK_MS = 500;
const INPUT_EVENTS = ["keydown", "pointerdown", "wheel", "touchstart"] as const;

export function watchFeatureVideoEnvironment(
  update: (environment: FeatureVideoEnvironment) => void,
): FeatureVideoWatch {
  const start = Date.now();
  let lastInput = start;
  let showing = false;
  let environment: FeatureVideoEnvironment = {
    blocked: true,
    idle: false,
    ready: false,
    urgent: false,
  };
  let timer: ReturnType<typeof setTimeout> | null = null;
  let recheck: ReturnType<typeof setTimeout> | null = null;
  let observer: MutationObserver | null = null;
  const due = () => Math.max(start + READY_MS, lastInput + IDLE_MS);
  const arm = () => {
    if (timer !== null) return;
    const wait = due() - Date.now();
    if (wait > 0) timer = setTimeout(tick, wait);
  };
  const tick = () => {
    timer = null;
    if (Date.now() < due()) arm();
    else inspect();
  };
  const scheduleRecheck = () => {
    if (recheck === null)
      recheck = setTimeout(() => {
        recheck = null;
        inspect();
      }, RECHECK_MS);
  };
  const inspect = () => {
    const now = Date.now();
    const dialogs = [
      ...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [data-tour-ui]'),
    ];
    environment = {
      blocked:
        document.hidden ||
        !document.hasFocus() ||
        dialogs.some((node) => node.getClientRects().length > 0),
      idle:
        now - lastInput >= IDLE_MS &&
        !document.activeElement?.matches('input, textarea, [contenteditable="true"]'),
      ready: now - start >= READY_MS,
      urgent: toast
        .getToasts()
        .some((entry) => "type" in entry && (entry.type === "error" || entry.type === "warning")),
    };
    update(environment);
    const waiting =
      showing ||
      environment.blocked ||
      environment.urgent ||
      (environment.idle && environment.ready);
    if (waiting && !observer && typeof MutationObserver === "function") {
      observer = new MutationObserver(scheduleRecheck);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["hidden", "open", "data-state"],
      });
    } else if (!waiting && observer) {
      observer.disconnect();
      observer = null;
    }
    arm();
  };
  const input = () => {
    lastInput = Date.now();
    if (environment.idle) {
      environment = { ...environment, idle: false };
      update(environment);
    }
    arm();
  };
  for (const name of INPUT_EVENTS)
    document.addEventListener(name, input, { capture: true, passive: true });
  document.addEventListener("visibilitychange", inspect);
  window.addEventListener("focus", inspect);
  window.addEventListener("blur", inspect);
  inspect();
  return {
    setShowing: (next) => {
      if (next === showing) return;
      showing = next;
      inspect();
    },
    stop: () => {
      if (timer !== null) clearTimeout(timer);
      if (recheck !== null) clearTimeout(recheck);
      timer = null;
      recheck = null;
      observer?.disconnect();
      observer = null;
      for (const name of INPUT_EVENTS) document.removeEventListener(name, input, { capture: true });
      document.removeEventListener("visibilitychange", inspect);
      window.removeEventListener("focus", inspect);
      window.removeEventListener("blur", inspect);
    },
  };
}

export function FeatureVideoHost() {
  const { items, version } = useFeatureVideos();
  const { activeId, manual, sessionUsed, history, open, close } = useFeatureVideoStore();
  const enabled = useSettingsStore((s) => s.autoFeatureVideos);
  const onboardingDone = useSettingsStore((s) => s.onboardingDone);
  const tourActive = useTourStore((s) => s.active || s.offerOpen);
  const [environment, setEnvironment] = useState({
    blocked: true,
    idle: false,
    ready: false,
    urgent: false,
  });
  const watching =
    Boolean(activeId) ||
    (enabled &&
      !sessionUsed &&
      !import.meta.env.DEV &&
      items.slice(0, 3).some((item) => !history[item.id]));

  const watch = useRef<FeatureVideoWatch | null>(null);
  useEffect(() => {
    if (!watching) return;
    const current = watchFeatureVideoEnvironment((next) =>
      setEnvironment((previous) =>
        previous.blocked === next.blocked &&
        previous.idle === next.idle &&
        previous.ready === next.ready &&
        previous.urgent === next.urgent
          ? previous
          : next,
      ),
    );
    current.setShowing(Boolean(useFeatureVideoStore.getState().activeId));
    watch.current = current;
    return () => {
      current.stop();
      watch.current = null;
    };
  }, [watching]);
  useEffect(() => {
    watch.current?.setShowing(Boolean(activeId));
  }, [activeId]);

  const suspended = environment.blocked || !onboardingDone || tourActive || environment.urgent;
  useEffect(() => {
    if (!enabled && activeId && !manual) close();
    if (
      activeId ||
      sessionUsed ||
      !enabled ||
      import.meta.env.DEV ||
      suspended ||
      !environment.ready ||
      !environment.idle
    )
      return;
    const candidate = items.slice(0, 3).find((item) => !history[item.id]);
    if (candidate) open(candidate.id);
  }, [activeId, manual, sessionUsed, enabled, suspended, environment, history, items, open, close]);

  const index = items.findIndex((item) => item.id === activeId);
  const item = items[index];
  useEffect(() => {
    if (activeId && !item && version !== null) close();
  }, [activeId, item, version, close]);
  if (!item) return null;
  return (
    <FeatureVideoCard
      key={`${item.id}:${item.revision}`}
      item={item}
      suspended={suspended}
      next={items[index + 1]}
    />
  );
}
