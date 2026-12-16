"use client";

import {
  cloneElement,
  isValidElement,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { HotkeyKbd } from "@/components/hotkey-kbd";
import { EASE_OUT_CSS } from "@/lib/ease";
import { useDismiss } from "@/lib/hooks/use-dismiss";
import { useHoverGesture } from "@/lib/hooks/use-hover-gesture";
import { useTapGesture } from "@/lib/hooks/use-tap-gesture";
import { cn } from "@/lib/utils";

type Side = "top" | "right" | "bottom" | "left";

export interface TooltipProps {
  content: ReactNode;
  children: ReactElement;
  side?: Side;
  delay?: number;
  className?: string;
  wrapperClassName?: string;
  hotkey?: string;
}

const GAP = 8;
const EDGE = 4;

const anchorTransform: Record<Side, string> = {
  top: "translate(-50%, -100%)",
  bottom: "translate(-50%, 0)",
  left: "translate(-100%, -50%)",
  right: "translate(0, -50%)",
};

const transformOrigin: Record<Side, string> = {
  top: "center bottom",
  bottom: "center top",
  left: "right center",
  right: "left center",
};

const offsetFrom: Record<Side, { x?: number; y?: number }> = {
  top: { y: 8 },
  bottom: { y: -8 },
  left: { x: 8 },
  right: { x: -8 },
};

function shiftTransform(side: Side, factor: number, scale: number): string {
  const offset = offsetFrom[side];
  return `translate(${(offset.x ?? 0) * factor}px, ${(offset.y ?? 0) * factor}px) scale(${scale})`;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

const WARM_WINDOW_MS = 300;
let lastHiddenAt = 0;

export function Tooltip({
  content,
  children,
  side = "top",
  delay = 120,
  className,
  wrapperClassName,
  hotkey,
}: TooltipProps) {
  const [open, setOpen] = useState(false);
  const [rendered, setRendered] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const id = useId();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const floatingRef = useRef<HTMLSpanElement>(null);
  const bubbleRef = useRef<HTMLSpanElement>(null);
  const animationRef = useRef<Animation | null>(null);
  const hover = useHoverGesture();

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
      animationRef.current?.cancel();
    };
  }, []);

  const place = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const point: Record<Side, { top: number; left: number }> = {
      top: { top: r.top - GAP, left: cx },
      bottom: { top: r.bottom + GAP, left: cx },
      left: { top: cy, left: r.left - GAP },
      right: { top: cy, left: r.right + GAP },
    };
    setCoords(point[side]);
  }, [side]);

  const show = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    const warm = Date.now() - lastHiddenAt < WARM_WINDOW_MS;
    timer.current = setTimeout(
      () => {
        place();
        setRendered(true);
        setOpen(true);
      },
      warm ? 0 : delay,
    );
  }, [delay, place]);

  const hide = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (open) lastHiddenAt = Date.now();
    setOpen(false);
  }, [open]);

  const tap = useTapGesture<boolean>();

  const toggleOnTap = useCallback(() => {
    const gesture = tap.take();
    if (!gesture || gesture.pointerType === "mouse") return;
    if (gesture.state) {
      hide();
      return;
    }
    if (timer.current) clearTimeout(timer.current);
    place();
    setRendered(true);
    setOpen(true);
  }, [hide, place, tap]);

  useDismiss(open, hide, anchorRef);

  useEffect(() => {
    if (!open) return;
    const onMove = () => place();
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => {
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
    };
  }, [open, place]);

  useLayoutEffect(() => {
    const el = floatingRef.current;
    if (!open || !coords || !el) return;
    const r = el.getBoundingClientRect();
    const dx = Math.max(0, EDGE - r.left) - Math.max(0, r.right - (window.innerWidth - EDGE));
    const dy = Math.max(0, EDGE - r.top) - Math.max(0, r.bottom - (window.innerHeight - EDGE));
    if (dx || dy) setCoords({ top: coords.top + dy, left: coords.left + dx });
  }, [open, coords]);

  useLayoutEffect(() => {
    if (!rendered) return;
    const el = bubbleRef.current;
    animationRef.current?.cancel();
    animationRef.current = null;
    if (!el || typeof el.animate !== "function") {
      if (!open) setRendered(false);
      return;
    }
    const reduced = prefersReducedMotion();
    if (open) {
      animationRef.current = el.animate(
        reduced
          ? [{ opacity: 0 }, { opacity: 1 }]
          : [
              { opacity: 0, transform: shiftTransform(side, 1, 0.9) },
              { opacity: 1, transform: "translate(0px, 0px) scale(1)" },
            ],
        { duration: reduced ? 140 : 180, easing: EASE_OUT_CSS },
      );
      return;
    }
    const exitAnim = el.animate(
      reduced
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [
            { opacity: 1, transform: "translate(0px, 0px) scale(1)" },
            { opacity: 0, transform: shiftTransform(side, 0.6, 0.94) },
          ],
      { duration: reduced ? 100 : 120, easing: EASE_OUT_CSS, fill: "forwards" },
    );
    animationRef.current = exitAnim;
    exitAnim.onfinish = () => {
      if (animationRef.current === exitAnim) {
        animationRef.current = null;
        setRendered(false);
      }
    };
  }, [open, rendered, side]);

  if (!isValidElement(children)) return children;

  const trigger = cloneElement(children as ReactElement<Record<string, unknown>>, {
    "aria-describedby": id,
  });

  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: tooltip anchor observes bubbling events from the trigger */}
      <span
        ref={anchorRef}
        className={cn("relative inline-flex align-middle", wrapperClassName)}
        onPointerEnter={(event: PointerEvent) => {
          if (hover.enter(event)) show();
        }}
        onPointerLeave={(event: PointerEvent) => {
          if (hover.leave(event)) hide();
        }}
        onFocus={show}
        onBlur={hide}
        onPointerDown={(event: PointerEvent) => tap.start(event, open)}
        onPointerCancel={tap.drop}
        onKeyDown={tap.drop}
        onClick={toggleOnTap}
      >
        {trigger}
      </span>
      {rendered && coords && typeof document !== "undefined"
        ? createPortal(
            <span
              ref={floatingRef}
              aria-hidden
              className="pointer-events-none fixed z-[9999]"
              style={{
                top: coords.top,
                left: coords.left,
                transform: anchorTransform[side],
              }}
            >
              <span
                ref={bubbleRef}
                id={id}
                role="tooltip"
                style={{ transformOrigin: transformOrigin[side] }}
                className={cn(
                  "block whitespace-nowrap rounded-xl border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground shadow-lg",
                  hotkey && "flex items-center gap-1.5 pr-1.5",
                  className,
                )}
              >
                {content}
                {hotkey ? <HotkeyKbd command={hotkey} /> : null}
              </span>
            </span>,
            document.body,
          )
        : null}
    </>
  );
}
