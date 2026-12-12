import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import { presence } from "@/lib/motion-presets";

const TAGS = { p: motion.p, span: motion.span, div: motion.div } as const;

interface Props {
  as?: keyof typeof TAGS;
  id?: string;
  className?: string;
  children?: ReactNode;
}

export function InlineError({ as = "p", id, className, children }: Props) {
  const Tag = TAGS[as];
  return (
    <AnimatePresence initial={false}>
      {children ? (
        <Tag key="error" id={id} role="alert" className={className} {...presence("drop")}>
          {children}
        </Tag>
      ) : null}
    </AnimatePresence>
  );
}
