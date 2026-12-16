import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink, RefreshCw } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { PresenceButton } from "@/components/motion/presence-button";
import { Button } from "@/components/ui/button";
import { convexDataTables } from "@/lib/db/convex-studio-data";
import { convexStudioSettingsStats } from "@/lib/db/convex-studio-settings";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { BaasHomeAtlas } from "../../baas-home-atlas";
import { BaasHomeHeader } from "../../baas-home-header";
import type { ConvexStudioSectionId, ConvexStudioSectionProps } from "../convex-studio-sections";
import { dataKey } from "../data/convex-data-utils";
import {
  convexDashboardUrl,
  convexSettingsKey,
  useConvexSettingsInfo,
} from "../settings/use-convex-settings-info";
import { useConvexWorkspace } from "../use-convex-workspace";
import { ConvexOverviewErrors } from "./convex-overview-errors";

const route = getRouteApi("/baas");

export function ConvexOverviewSection({ deployment }: ConvexStudioSectionProps) {
  const feature = useNewFeatureVisibility<HTMLHeadingElement>("baas.convex.studio.overview");
  const search = route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const info = useConvexSettingsInfo(deployment);
  const workspace = useConvexWorkspace(deployment);
  const dashboard = convexDashboardUrl(deployment);
  const stats = useQuery({
    queryKey: convexSettingsKey(deployment, "stats"),
    queryFn: () => convexStudioSettingsStats(deployment),
  });
  const tables = useQuery({
    queryKey: [...dataKey(deployment), "tables"],
    queryFn: () => convexDataTables(deployment),
    staleTime: 30_000,
  });
  const state = info.data?.state;
  const data = stats.data;
  const go = (studio: ConvexStudioSectionId) => () =>
    void navigate({ to: "/baas", search: { ...search, studio } });
  const fetching = info.isFetching || stats.isFetching || tables.isFetching;
  const errors = [
    ...(info.isError ? [String(info.error)] : []),
    ...(stats.isError ? [String(stats.error)] : []),
    ...(data?.errors ?? []),
  ];

  return (
    <div>
      <BaasHomeHeader
        provider="Convex"
        host={`${info.data?.url ?? deployment.url ?? deployment.deploymentName}${info.data?.version ? ` · v${info.data.version}` : ""}`}
        status={
          info.isError
            ? { tone: "danger", label: "Verbindung prüfen" }
            : !state
              ? { tone: "loading", label: "Lädt" }
              : state === "running"
                ? { tone: "success", label: "Läuft" }
                : { tone: "warning", label: state === "paused" ? "Pausiert" : state }
        }
        title={deployment.title}
        titleRef={feature.ref}
        isNew={feature.isNew}
        pending={stats.isPending}
        counts={[
          {
            label: "Tabellen",
            value: data?.tableCount,
            onClick: () => void workspace.open("home"),
          },
          {
            label: "Dokumente",
            value: data?.documentCount,
            onClick: () => void workspace.open("home"),
          },
          { label: "Funktionen", value: data?.functionCount, onClick: go("functions") },
          { label: "HTTP-Routen", value: data?.httpRouteCount, onClick: go("functions") },
          { label: "Dateien", value: data?.fileCount, onClick: go("files") },
          {
            label: "Geplant",
            value: data?.scheduledPending,
            more: data?.scheduledHasMore,
            onClick: go("schedules"),
          },
          { label: "Cronjobs", value: data?.cronCount, onClick: go("schedules") },
        ]}
        actions={
          <>
            <AnimatePresence initial={false}>
              {dashboard && (
                <PresenceButton
                  key="presence"
                  variant="outline"
                  size="sm"
                  onClick={() => void openUrl(dashboard)}
                >
                  Convex-Dashboard <ExternalLink className="size-3.5" />
                </PresenceButton>
              )}
            </AnimatePresence>
            <Button
              variant="outline"
              size="sm"
              aria-label="Übersicht aktualisieren"
              disabled={fetching}
              onClick={() =>
                void Promise.all([
                  queryClient.invalidateQueries({
                    queryKey: convexSettingsKey(deployment, "info"),
                  }),
                  stats.refetch(),
                  tables.refetch(),
                ])
              }
            >
              <RefreshCw className={`size-3.5 ${fetching ? "animate-spin" : ""}`} />
            </Button>
          </>
        }
      />
      {errors.map((error) => (
        <p key={error} role="alert" className="mb-3 text-xs text-destructive">
          {error}
        </p>
      ))}
      <BaasHomeAtlas
        tables={tables.data?.tables.map((table) => ({
          schema: "",
          name: table.name,
          rows: table.documents,
          bytes: null,
          comment: null,
          links: 0,
        }))}
        pending={tables.isPending}
        error={tables.error}
        onOpen={(table) => void workspace.open({ name: table.name })}
      />
      <div className="mt-10">
        <ConvexOverviewErrors deployment={deployment} />
      </div>
    </div>
  );
}
