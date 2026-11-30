import { useQuery } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { useConnectionsStore } from "@/lib/connections";
import {
  type Dataset,
  type DatasetSource,
  datasetForSource,
  useDashboardsStore,
} from "@/lib/dashboards";
import { useActiveDatabase, useDbSelectionStore } from "@/lib/db-selection";
import { prepareConnection } from "@/lib/prepare-connection";
import { SourceScope } from "../source-scope";
import { resolveSources, useChartSources } from "../use-chart-sources";
import { ChartStudio } from "./chart-studio";

export function ChartStudioHost(
  props: Omit<ComponentProps<typeof ChartStudio>, "sources" | "onSources">,
) {
  const { tab } = props;
  const { sources, origin } = useChartSources(tab.dashboardId, tab.dataset, true);
  const homeDatabase = useActiveDatabase();
  const moveTo = (dataset: Dataset, next: DatasetSource[] | undefined): Partial<Dataset> => {
    const homeId =
      useDashboardsStore.getState().dashboards.find((entry) => entry.id === tab.dashboardId)
        ?.connectionId ?? "";
    const target = resolveSources(
      [next?.length ? next[0] : { connectionId: homeId }],
      homeId,
      homeDatabase,
      useConnectionsStore.getState().connections,
      useDbSelectionStore.getState().databaseByConnection,
    )[0];
    const moved = datasetForSource(
      dataset,
      origin,
      target ? { schema: null, defaultSchema: target.schema ?? target.defaultSchema } : null,
    );
    const { schemaOrigin: _origin, ...simple } = moved.simple;
    return { sources: next, simple };
  };
  const foreign = origin && !origin.home && origin.connection ? origin.connectionId : null;
  const ready = useQuery({
    queryKey: ["dashboard-source-ready", foreign],
    queryFn: () => prepareConnection(foreign ?? "").then(() => true),
    enabled: Boolean(foreign),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  if (foreign && ready.isPending)
    return (
      <p role="status" className="grid h-full place-items-center text-xs text-muted-foreground">
        Verbindung wird vorbereitet…
      </p>
    );
  return (
    <SourceScope source={origin}>
      <ChartStudio {...props} sources={sources} onSources={moveTo} />
    </SourceScope>
  );
}
