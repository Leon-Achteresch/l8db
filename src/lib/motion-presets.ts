import { EASE_IN, EASE_OUT } from "@/lib/ease";

const ENTER = { duration: 0.22, ease: EASE_OUT } as const;
const LEAVE = { duration: 0.13, ease: EASE_IN } as const;
const REST = { transform: "none" } as const;

const PRESETS = {
  fade: {
    initial: { opacity: 0 },
    animate: { opacity: 1, transition: ENTER },
    exit: { opacity: 0, pointerEvents: "none", transition: LEAVE },
  },
  rise: {
    initial: { opacity: 0, transform: "translateY(6px)" },
    animate: { opacity: 1, transform: "translateY(0px)", transition: ENTER, transitionEnd: REST },
    exit: { opacity: 0, transform: "translateY(3px)", pointerEvents: "none", transition: LEAVE },
  },
  drop: {
    initial: { opacity: 0, transform: "translateY(-4px)" },
    animate: { opacity: 1, transform: "translateY(0px)", transition: ENTER, transitionEnd: REST },
    exit: { opacity: 0, transform: "translateY(-2px)", pointerEvents: "none", transition: LEAVE },
  },
  pop: {
    initial: { opacity: 0, transform: "scale(0.9)" },
    animate: {
      opacity: 1,
      transform: "scale(1)",
      transition: { type: "spring", visualDuration: 0.24, bounce: 0.28 },
    },
    exit: { opacity: 0, transform: "scale(0.94)", pointerEvents: "none", transition: LEAVE },
  },
} as const;

export type PresenceKind = keyof typeof PRESETS;

const reducedMotion =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : null;

export function presence(kind: PresenceKind) {
  return reducedMotion?.matches ? PRESETS.fade : PRESETS[kind];
}

export function appear(kind: PresenceKind) {
  const { initial, animate } = presence(kind);
  return { initial, animate };
}
