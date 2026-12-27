import type { AppData } from "@/lib/dashboard-app/protocol";
import type { Dataset, Period } from "@/lib/dashboards";
import { SourceScope } from "../source-scope";
import { useChartSources } from "../use-chart-sources";
import { AppSourceQuery } from "./app-source-query";

export function AppSource({
  dashboardId,
  name,
  dataset,
  period,
  refreshMs,
  onData,
}: {
  dashboardId: string;
  name: string;
  dataset: Dataset;
  period: Period;
  refreshMs: number;
  onData: (name: string, data: AppData) => void;
}) {
  const { sources, origin } = useChartSources(dashboardId, dataset);
  const source = sources[0] ?? null;
  return (
    <SourceScope source={source}>
      <AppSourceQuery
        name={name}
        dataset={dataset}
        source={source}
        origin={origin}
        period={period}
        refreshMs={refreshMs}
        onData={onData}
      />
    </SourceScope>
  );
}
