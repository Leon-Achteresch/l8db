import { useEffect, useMemo, useRef } from "react";
import { queryErrorMessage } from "@/lib/connection-url";
import type { AppData } from "@/lib/dashboard-app/protocol";
import {
  appRows,
  type Dataset,
  datasetForSource,
  MAX_APP_ROWS,
  type Period,
} from "@/lib/dashboards";
import type { ResolvedSource } from "../use-chart-sources";
import { useDatasetSql, useSqlQuery } from "../use-dataset-query";

const EMPTY: Pick<AppData, "columns" | "rows"> = { columns: [], rows: [] };

export function AppSourceQuery({
  name,
  dataset,
  source,
  origin,
  period,
  refreshMs,
  onData,
}: {
  name: string;
  dataset: Dataset;
  source: ResolvedSource | null;
  origin: ResolvedSource | null;
  period: Period;
  refreshMs: number;
  onData: (name: string, data: AppData) => void;
}) {
  const resolved = useMemo(
    () => datasetForSource(dataset, origin, source),
    [dataset, origin, source],
  );
  const sql = useDatasetSql(resolved, period);
  const { data, error, isPending } = useSqlQuery(sql, refreshMs);
  const last = useRef(EMPTY);
  const text = useRef(new Set<string>());
  const problem = !sql.trim()
    ? "Die Abfrage ist leer."
    : source && !source.connection
      ? `Verbindung „${source.label}“ fehlt.`
      : null;
  useEffect(() => {
    if (data) last.current = appRows(resolved, data, text.current);
    onData(name, {
      ...last.current,
      loading: isPending && !error && !problem,
      error: error ? queryErrorMessage(error) : problem,
      truncated: Boolean(data?.truncated || (data?.rows.length ?? 0) > MAX_APP_ROWS),
    });
  }, [data, error, isPending, name, onData, resolved, problem]);
  return null;
}
