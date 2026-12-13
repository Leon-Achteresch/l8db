import { AnimatePresence, motion } from "motion/react";
import { presence } from "@/lib/motion-presets";
export function SupabaseSectionTitle({ section, part }: { section: string; part?: string }) {
  return (
    <>
      {section}
      <AnimatePresence initial={false}>
        {part && (
          <motion.span
            key="presence"
            {...presence("fade")}
            className="font-normal text-muted-foreground"
          >
            / {part}
          </motion.span>
        )}
      </AnimatePresence>
    </>
  );
}
