import { useMemo } from "react";
import {
  type Dashboard,
  dashboardPages,
  datasetShape,
  datasetTrendSql,
  fmtValueCompact,
  timelineMonths,
  timelineSource,
  timelineValues,
  widgetOptions,
  widgetsOnPage,
} from "@/lib/dashboards";
import { useDashboardScope } from "./dashboard-scope";
import { useSqlQuery } from "./use-dataset-query";
import { useSqlDialect } from "./use-sql-dialect";

export function useDashboardTimeline(dashboard: Dashboard, pageId: string) {
  const dialect = useSqlDialect();
  const scope = useDashboardScope();
  const today = new Date().toDateString();
  const months = useMemo(() => timelineMonths(new Date(today)), [today]);
  const source = useMemo(
    () =>
      timelineSource(
        dashboard,
        widgetsOnPage(dashboard.widgets, dashboardPages(dashboard), pageId),
      ),
    [dashboard, pageId],
  );
  const sql = source
    ? datasetTrendSql(source.dataset, dialect, "all", scope, { start: months[0].start, end: null })
    : "";
  const query = useSqlQuery(sql, dashboard.refreshSec * 1000);
  const bars = useMemo(() => {
    const metric = source ? datasetShape(source.dataset).metrics[0]?.key : undefined;
    const values = timelineValues(months, query.data?.rows ?? [], metric ?? "");
    const peak = Math.max(0, ...values.map((value) => value ?? 0));
    return months.map((month, index) => {
      const value = values[index];
      return {
        ...month,
        height: peak > 0 && value ? Math.max(0, value / peak) : 0,
        value: source && value !== null ? fmtValueCompact(value, widgetOptions(source.widget)) : "",
      };
    });
  }, [months, query.data, source]);
  const visible = Boolean(sql) && (query.isPending || bars.some((bar) => bar.height > 0));
  return { months, bars, visible };
}
