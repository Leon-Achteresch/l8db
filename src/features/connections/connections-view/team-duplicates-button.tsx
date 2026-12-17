import { Users } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { useMemo, useState } from "react";
import { PresenceButton } from "@/components/motion/presence-button";
import { NewBadge } from "@/components/new-badge";
import { useConnectionsStore } from "@/lib/connections";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { findTeamDuplicates } from "@/lib/team/duplicates";
import { TeamDuplicatesDialog } from "./team-duplicates-dialog";

export function TeamDuplicatesButton() {
  const connections = useConnectionsStore((state) => state.connections);
  const pairs = useMemo(() => findTeamDuplicates(connections), [connections]);
  const [open, setOpen] = useState(false);
  const feature = useNewFeatureVisibility<HTMLButtonElement>(
    pairs.length ? "connections.team.replace" : undefined,
  );
  return (
    <>
      <AnimatePresence initial={false}>
        {pairs.length > 0 && (
          <PresenceButton
            key="presence"
            ref={feature.ref}
            variant="outline"
            size="sm"
            onClick={() => setOpen(true)}
          >
            <Users className="size-4" />
            <span className="hidden sm:inline">Durch Team ersetzen</span>
            <span className="tabular-nums text-muted-foreground">{pairs.length}</span>
            {feature.isNew && <NewBadge />}
          </PresenceButton>
        )}
      </AnimatePresence>
      {pairs.length > 0 && (
        <TeamDuplicatesDialog pairs={pairs} open={open} onOpenChange={setOpen} />
      )}
    </>
  );
}
