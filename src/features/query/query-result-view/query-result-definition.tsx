import { CopyIcon, EyeIcon } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { PresenceButton } from "@/components/motion/presence-button";
import { Button } from "@/components/ui/button";
import { SqlEditor } from "@/features/table/sql-editor";
import { copyText } from "@/lib/clipboard";
import { showCopiedMessage } from "@/lib/workspace-status";

export function QueryResultDefinition({
  text,
  onCreateView,
}: {
  text: string;
  onCreateView?: () => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b px-3 py-1.5">
        <span className="text-xs text-muted-foreground">
          Temporäre View aus der ausgeführten Abfrage
        </span>
        <div className="ml-auto flex items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            className="h-7 gap-1.5 text-xs"
            onClick={() => void copyText(text).then(() => showCopiedMessage("Definition kopiert"))}
          >
            <CopyIcon className="size-3.5" />
            Kopieren
          </Button>
          <AnimatePresence initial={false}>
            {onCreateView && (
              <PresenceButton
                key="presence"
                size="sm"
                variant="outline"
                className="h-7 gap-1.5 text-xs"
                onClick={onCreateView}
              >
                <EyeIcon className="size-3.5" />
                Als View speichern…
              </PresenceButton>
            )}
          </AnimatePresence>
        </div>
      </div>
      <SqlEditor value={text} readOnly className="min-h-0 flex-1" />
    </div>
  );
}
