import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import { presence } from "@/lib/motion-presets";

export function CloudField({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-xs font-medium">
        {label}
      </label>
      {children}
      <AnimatePresence initial={false}>
        {hint && (
          <motion.p key="presence" {...presence("rise")} className="text-xs text-muted-foreground">
            {hint}
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}
