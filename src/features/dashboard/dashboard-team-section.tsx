import { useQuery, useQueryClient } from "@tanstack/react-query";
import { UsersIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { toast } from "sonner";
import { PresenceButton } from "@/components/motion/presence-button";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import { confirmExpertSql } from "@/lib/dashboard-file";
import { createId, type Dashboard, useDashboardsStore } from "@/lib/dashboards";
import { teamServerList } from "@/lib/db/team-server";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { appear } from "@/lib/motion-presets";
import { loadTeamDashboard, publishTeamDashboard, teamLinked } from "@/lib/team/dashboards";
import { sameTeamServer } from "@/lib/team/same-server";
import { teamServerAddress, teamServerHost } from "@/lib/team/server";
import { useTeamStore } from "@/lib/team/store";

export function DashboardTeamSection({
  dashboard,
  connectionId,
  database,
  busy,
  task,
  onOpened,
}: {
  dashboard: Dashboard | null;
  connectionId: string;
  database: string | null;
  busy: boolean;
  task: (work: () => Promise<void>) => Promise<void>;
  onOpened: () => void;
}) {
  const status = useTeamStore((state) => state.serverStatus);
  const feature = useNewFeatureVisibility<HTMLElement>("dashboard.team-server");
  const queryClient = useQueryClient();
  const signedIn = status?.state === "signedIn";
  const url = status?.url ?? "";
  const queryKey = ["team-dashboards", url];
  const list = useQuery({
    queryKey,
    queryFn: () => teamServerList(url, "dashboards"),
    enabled: signedIn,
    staleTime: 30_000,
  });
  if (!signedIn || !status) return null;
  const canPublish = status.user?.role !== "viewer";

  return (
    <section ref={feature.ref} className="space-y-3 rounded-lg bg-muted/40 p-3">
      <div className="flex items-center gap-2">
        <UsersIcon className="size-4 text-muted-foreground" />
        <h3 className="text-sm font-semibold">Team</h3>
        {feature.isNew && <NewBadge />}
        <span className="ml-auto truncate text-xs text-muted-foreground">
          {status.organization || teamServerHost(url)}
        </span>
      </div>
      <AnimatePresence initial={false}>
        {canPublish && (
          <PresenceButton
            key="presence"
            exit={false}
            size="sm"
            disabled={!dashboard || busy}
            onClick={() =>
              void task(async () => {
                if (!dashboard) return;
                const link = await publishTeamDashboard(dashboard, createId);
                useDashboardsStore.getState().update(dashboard.id, link);
                await queryClient.invalidateQueries({ queryKey });
                toast.success("Im Team veröffentlicht");
              })
            }
          >
            {teamLinked(dashboard) ? "Team-Fassung aktualisieren" : "Im Team veröffentlichen"}
          </PresenceButton>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {list.isError && (
          <motion.p key="presence" {...appear("drop")} className="text-xs text-destructive">
            {String(list.error)}
          </motion.p>
        )}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {list.data?.items.length === 0 && (
          <motion.p key="presence" {...appear("rise")} className="text-xs text-muted-foreground">
            Noch keine Team-Dashboards.
          </motion.p>
        )}
      </AnimatePresence>
      <div className="space-y-1">
        {list.data?.items.map((entry) => (
          <div key={entry.id} className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate">{entry.name}</span>
            <span className="hidden truncate text-xs text-muted-foreground sm:inline">
              {entry.updatedBy}
            </span>
            <Button
              size="xs"
              disabled={busy}
              onClick={() =>
                void task(async () => {
                  const local = useDashboardsStore
                    .getState()
                    .dashboards.find(
                      (item) =>
                        item.connectionId === connectionId &&
                        item.teamId === entry.id &&
                        sameTeamServer(item.teamServer, teamServerAddress()) &&
                        item.database === database,
                    );
                  if (
                    local &&
                    !window.confirm(
                      `„${local.name}“ auf diesem Gerät durch die Team-Fassung ersetzen? Lokale Änderungen gehen verloren.`,
                    )
                  )
                    return;
                  const loaded = await loadTeamDashboard(entry.id);
                  if (!confirmExpertSql(loaded)) return;
                  useDashboardsStore
                    .getState()
                    .importDashboard({ ...loaded, locked: true }, connectionId, database);
                  onOpened();
                  toast.success("Team-Dashboard geöffnet");
                })
              }
            >
              Öffnen
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}
