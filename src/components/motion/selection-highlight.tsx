import { useLayoutEffect, useRef } from "react";
import { EASE_OUT_CSS } from "@/lib/ease";

const previous = new Map<string, DOMRect>();

export function SelectionHighlight({ id, className }: { id: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const from = previous.get(id);
    previous.delete(id);
    if (from && typeof element.animate === "function") {
      const to = element.getBoundingClientRect();
      const moved = from.left !== to.left || from.top !== to.top || from.width !== to.width;
      if (
        moved &&
        to.width > 0 &&
        to.height > 0 &&
        !window.matchMedia("(prefers-reduced-motion: reduce)").matches
      )
        element.animate(
          [
            {
              transformOrigin: "0 0",
              transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`,
            },
            { transformOrigin: "0 0", transform: "none" },
          ],
          { duration: 240, easing: EASE_OUT_CSS },
        );
    }
    return () => {
      previous.set(id, element.getBoundingClientRect());
      queueMicrotask(() => previous.delete(id));
    };
  }, [id]);

  return <span ref={ref} aria-hidden="true" data-motion-highlight className={className} />;
}
