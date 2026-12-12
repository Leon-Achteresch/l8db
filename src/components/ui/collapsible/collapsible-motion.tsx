"use client";

import { AnimatePresence, motion } from "motion/react";
import type { Collapsible as CollapsiblePrimitive } from "radix-ui";
import { EASE_IN, EASE_OUT } from "@/lib/ease";

type ContentProps = React.ComponentProps<typeof CollapsiblePrimitive.CollapsibleContent>;

export function CollapsibleMotion({
  className,
  children,
  hidden: _hidden,
  onDrag: _onDrag,
  onDragStart: _onDragStart,
  onDragEnd: _onDragEnd,
  onAnimationStart: _onAnimationStart,
  ...props
}: ContentProps & { "data-state"?: string }) {
  return (
    <AnimatePresence initial={false}>
      {props["data-state"] === "open" && (
        <motion.div
          {...props}
          key="content"
          data-slot="collapsible-content"
          className="flow-root"
          initial={{ height: 0, opacity: 0, overflow: "hidden" }}
          animate={{
            height: "auto",
            opacity: 1,
            overflow: "hidden",
            transition: { duration: 0.24, ease: EASE_OUT },
            transitionEnd: { overflow: "visible" },
          }}
          exit={{
            height: 0,
            opacity: 0,
            overflow: "hidden",
            transition: { duration: 0.16, ease: EASE_IN },
          }}
        >
          <div className={className}>{children}</div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
