import { AnimatePresence, motion } from "motion/react";
import { NewBadge } from "@/components/new-badge";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { presence } from "@/lib/motion-presets";
import type { PipelineProgress } from "@/lib/versioning/pipeline";
import { ledgerDetail } from "@/lib/versioning/workflow";

export function VersioningLedgerSummary({ progress }: { progress: PipelineProgress }) {
  const detail = ledgerDetail(progress);
  const feature = useNewFeatureVisibility<HTMLSpanElement>(
    detail ? "versioning.targets.ledger" : undefined,
  );
  return (
    <span ref={feature.ref} className="inline-flex items-center gap-1">
      {progress.label}
      <AnimatePresence initial={false}>
        {detail && (
          <motion.span key="presence" {...presence("fade")} className="text-muted-foreground">
            · {detail}
          </motion.span>
        )}
      </AnimatePresence>
      {feature.isNew && <NewBadge />}
    </span>
  );
}
