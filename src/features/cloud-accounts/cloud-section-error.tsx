import { AlertTriangle } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { PresenceButton } from "@/components/motion/presence-button";
import { cloudErrorText } from "./add-cloud-connection";

export function CloudSectionError({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
      <p className="flex-1 break-words">{cloudErrorText(error)}</p>
      <AnimatePresence initial={false}>
        {onRetry && (
          <PresenceButton key="presence" variant="ghost" size="sm" onClick={onRetry}>
            Erneut
          </PresenceButton>
        )}
      </AnimatePresence>
    </div>
  );
}
