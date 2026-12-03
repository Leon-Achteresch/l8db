import { type UseQueryResult, useQueries } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import {
  type ChartKind,
  type ComparePlan,
  comparePlan,
  type Dataset,
  type DatasetShape,
  datasetForSource,
  datasetShape,
  datasetSql,
  mergeSources,
  type Period,
} from "@/lib/dashboards";
import { tableDialect } from "@/lib/dashboards/sql-tables";
import type { QueryResult } from "@/lib/db";
import { useDashboardScope } from "./dashboard-scope";
import type { ResolvedSource } from "./use-chart-sources";
import { dashboardQueryOptions } from "./use-dataset-query";

export interface SourceFailure {
  label: string;
  error: unknown;
}

export interface SourcesQuery {
  active: boolean;
  plan: ComparePlan | null;
  shape: DatasetShape | null;
  query: UseQueryResult<QueryResult>;
  failures: SourceFailure[];
}

const NO_SOURCES: ResolvedSource[] = [];
const MISSING = new Error("Verbindung nicht gefunden");
const FIXED_SQL = new Error("Eigenes SQL lässt sich nicht auf ein anderes Schema umstellen");

function useStable<T>(values: T[]): T[] {
  const ref = useRef(values);
  if (
    ref.current.length !== values.length ||
    ref.current.some((value, index) => value !== values[index])
  )
    ref.current = values;
  return ref.current;
}

export function useSourcesQuery({
  dataset,
  chart,
  period,
  sources,
  origin = null,
  refreshMs = 0,
}: {
  dataset: Dataset | null;
  chart: ChartKind;
  period: Period;
  sources: ResolvedSource[];
  origin?: ResolvedSource | null;
  refreshMs?: number;
}): SourcesQuery {
  const scope = useDashboardScope();
  const active = sources.length > 1 && Boolean(dataset);
  const baseShape = useMemo(
    () => (active && dataset ? datasetShape(dataset) : null),
    [active, dataset],
  );
  const plan = useMemo(
    () => (baseShape ? comparePlan(chart, baseShape) : null),
    [baseShape, chart],
  );
  const targets = active && plan && !plan.problem ? sources : NO_SOURCES;
  const expert = dataset?.mode === "expert";
  const skipped = (source: ResolvedSource) =>
    source.connection ? (expert && source.schema ? FIXED_SQL : null) : MISSING;
  const bucket = dataset?.mode === "simple" ? dataset.simple.dimension?.bucket : undefined;
  const byDimension = dataset?.mode === "simple" ? dataset.simple.sort === "dimension" : undefined;
  const results = useQueries({
    queries: targets.map((source) =>
      dashboardQueryOptions(
        source.connection,
        source.database,
        dataset && source.connection && !skipped(source)
          ? datasetSql(
              datasetForSource(dataset, origin, source),
              tableDialect(source.connection.kind, source.connection.connectionString),
              period,
              scope,
            )
          : "",
        refreshMs,
      ),
    ),
  });
  const data = useStable(results.map((result) => result.data));
  const errors = useStable(
    results.map(
      (result, index) => skipped(targets[index]) ?? (result.isError ? result.error : null),
    ),
  );
  const pending = results.some((result, index) => !skipped(targets[index]) && result.isPending);
  const fetching = results.some((result) => result.isFetching);
  const merged = useMemo(() => {
    if (!baseShape || !plan || pending || !targets.length) return null;
    return mergeSources(
      baseShape,
      targets.map((source, index) => ({ label: source.label, rows: data[index]?.rows ?? null })),
      plan,
      bucket,
      byDimension,
    );
  }, [baseShape, plan, pending, targets, data, bucket, byDimension]);
  const failures = useMemo(
    () =>
      errors.flatMap((error, index) =>
        error ? [{ label: targets[index]?.label ?? "", error }] : [],
      ),
    [errors, targets],
  );
  const query = useMemo(() => {
    const failed = !pending && targets.length > 0 && failures.length === targets.length;
    const rows = merged?.rows ?? [];
    const columns = merged
      ? [
          ...new Set([
            ...[merged.shape.dimension, merged.shape.dimension2].filter((key) => key !== null),
            ...merged.shape.metrics.map((metric) => metric.key),
            ...(rows.length ? Object.keys(rows[0]) : []),
          ]),
        ]
      : [];
    return {
      data: merged
        ? {
            columns,
            rows,
            rows_affected: null,
            execution_time_ms: Math.max(0, ...data.map((part) => part?.execution_time_ms ?? 0)),
          }
        : undefined,
      error: failed ? failures[0].error : null,
      isError: failed,
      isPending: !failed && !merged,
      isSuccess: !failed && Boolean(merged),
      isFetching: fetching,
    } as UseQueryResult<QueryResult>;
  }, [merged, pending, targets, failures, data, fetching]);
  return {
    active,
    plan,
    shape: merged?.shape ?? null,
    query,
    failures: query.isError ? [] : failures,
  };
}
