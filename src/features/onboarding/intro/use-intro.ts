import { useReducedMotion } from "motion/react";
import { useLayoutEffect, useRef, useState } from "react";
import { useSettingsStore } from "@/lib/settings";
import { playIntro } from "./play-intro";
import { createStage } from "./score";

const openStage = () => createStage(window.innerWidth, window.innerHeight);

export function useIntro() {
  const reduced = useReducedMotion();
  const root = useRef<HTMLDivElement>(null);
  const player = useRef<ReturnType<typeof playIntro>>(null);
  const [stage, setStage] = useState(() => (reduced ? null : openStage()));

  useLayoutEffect(() => {
    if (!stage || !root.current) return;
    const close = () => {
      if (!useSettingsStore.getState().onboardingDone) setStage(null);
    };
    const resize = () => {
      if (window.innerWidth !== stage.width || window.innerHeight !== stage.height) close();
    };
    const intro = playIntro(root.current, stage, close);
    const hurry = () => intro.hurry();
    player.current = intro;
    window.addEventListener("resize", resize);
    window.addEventListener("pointerdown", hurry);
    window.addEventListener("keydown", hurry);
    return () => {
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointerdown", hurry);
      window.removeEventListener("keydown", hurry);
      player.current = null;
      intro.end();
    };
  }, [stage]);

  return {
    root,
    stage,
    leave: () => player.current?.leave(),
    stop: () => setStage(null),
    replay: () => setStage(reduced ? null : openStage()),
  };
}
