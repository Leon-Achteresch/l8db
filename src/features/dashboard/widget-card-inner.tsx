import { GripVerticalIcon, SettingsIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { PanelErrorBoundary } from "@/components/error-boundary/panel-error-boundary";
import { IconButton } from "@/components/icon-button";
import { Skeleton } from "@/components/ui/skeleton";
import { queryErrorMessage } from "@/lib/connection-url";
import {
  autoSubtitle,
  CHARTS,
  type Dataset,
  datasetForSource,
  type Widget,
  widgetOptions,
} from "@/lib/dashboards";
import { appear, presence } from "@/lib/motion-presets";
import { ChartInteractionArea } from "./chart-interaction-area";
import { ChartPointMenu } from "./chart-point-menu";
import { CHART_RENDERERS, ChartHeadline, ChartLegend } from "./charts";
import { SourceCompare } from "./charts/source-compare";
import { useDashboardPeriod } from "./dashboard-period";
import { PeriodPicker } from "./period-picker";
import { SourceBadge } from "./source-badge";
import { useChartSlot } from "./use-chart-slot";
import type { ResolvedSource } from "./use-chart-sources";
import { useDatasetSql, useSqlQuery } from "./use-dataset-query";
import { useSourcesQuery } from "./use-sources-query";
import { useWidgetData } from "./use-widget-data";
import { useWidgetInteractions } from "./use-widget-interactions";
import { WidgetMenu } from "./widget-menu";

const HOME: ResolvedSource[] = [];

export function WidgetCardInner({
  widget,
  dataset: stored,
  sources = HOME,
  origin = null,
  refreshSec,
  locked,
  onChange,
  onRemove,
  onEdit,
}: {
  widget: Widget;
  dataset: Dataset | null;
  sources?: ResolvedSource[];
  origin?: ResolvedSource | null;
  refreshSec: number;
  locked: boolean;
  onChange: (patch: Partial<Widget>) => void;
  onRemove: () => void;
  onEdit?: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const first = sources[0] ?? null;
  const dataset = useMemo(
    () => (stored ? datasetForSource(stored, origin, first) : null),
    [stored, origin, first],
  );
  const [viewPeriod, setViewPeriod] = useState(widget.period);
  useEffect(() => setViewPeriod(widget.period), [widget.period]);
  const sharedPeriod = useDashboardPeriod();
  const period = sharedPeriod ?? (locked ? viewPeriod : widget.period);
  const comparing = sources.length > 1;
  const baseOptions = useMemo(
    () => (comparing ? { ...widgetOptions(widget), drill: false } : widgetOptions(widget)),
    [widget, comparing],
  );
  const title = widget.title || dataset?.name || CHARTS[widget.chart].label;
  const interact = useWidgetInteractions({
    widget,
    dataset,
    options: baseOptions,
    period,
    title,
  });
  const effective = interact.effective;
  const multi = useSourcesQuery({
    dataset: effective,
    chart: widget.chart,
    period,
    sources,
    origin: dataset === stored ? origin : first,
    refreshMs: refreshSec * 1000,
  });
  const blocked =
    sources.length === 1 && stored?.mode === "expert" ? (sources[0].schema ?? null) : null;
  const sql = useDatasetSql(multi.active || blocked ? null : effective, period);
  const single = useSqlQuery(sql, refreshSec * 1000);
  const query = multi.active ? multi.query : single;
  const lost = sources.length === 1 && !sources[0].connection ? sources[0].label : null;
  const {
    options,
    shape,
    rows,
    problem,
    chartPending,
    chartError,
    compare,
    summary,
    legend,
    bucket,
    summaryPending,
    margin,
  } = useWidgetData({
    widget,
    dataset: effective,
    period,
    query,
    refreshMs: refreshSec * 1000,
    sources: multi.active && multi.plan ? { plan: multi.plan, shape: multi.shape } : null,
  });
  const chart = multi.plan?.chart ?? widget.chart;
  const Renderer = chart === "sources" ? SourceCompare : CHART_RENDERERS[chart];
  const badge = !multi.active && sources.length === 1 && !sources[0].home ? sources[0] : null;
  const chartReady = useChartSlot(
    Boolean(shape) && !problem && query.isSuccess && rows.length > 0,
    rootRef,
  );
  const periodPicker = Boolean(shape?.hasDate && options.showPeriod && !sharedPeriod);
  const plain = widget.chart === "stat" || widget.chart === "card";
  const subtitle =
    widget.subtitle ??
    (plain
      ? undefined
      : autoSubtitle(
          bucket,
          shape?.hasDate && !periodPicker && !sharedPeriod ? period : null,
          options.unit,
        ));
  const figure =
    options.showValue &&
    CHARTS[widget.chart].options.includes("showValue") &&
    !problem &&
    !query.isError &&
    (query.isPending || summaryPending || summary?.value != null || Boolean(summary?.text));

  return (
    <div
      ref={rootRef}
      data-cross-scope={interact.scopeId}
      className="dashboard-widget relative flex h-full flex-col overflow-hidden rounded-2xl border border-border/50 bg-card p-4 shadow-[0_1px_2px_rgb(0_0_0/0.04),0_6px_20px_-8px_rgb(0_0_0/0.08)]"
      style={
        options.transparent
          ? {
              background: "transparent",
              borderColor: "transparent",
              boxShadow: "none",
              backdropFilter: "none",
            }
          : options.background
            ? { background: options.background }
            : undefined
      }
    >
      {interact.highlightCss && <style>{interact.highlightCss}</style>}
      <ChartPointMenu
        point={interact.point}
        onClose={interact.closePoint}
        onFilter={interact.filterPoint}
        onDetails={interact.detailsPoint}
      />
      <div className="dashboard-widget-header mb-3 flex shrink-0 flex-col gap-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1 text-sm font-medium text-foreground">
              {!locked && (
                <GripVerticalIcon
                  data-l8-handle
                  className="widget-drag-handle size-3.5 shrink-0 cursor-grab text-muted-foreground active:cursor-grabbing"
                />
              )}
              {!options.hideTitle && (
                <span className="dashboard-widget-title truncate" title={title}>
                  {title}
                </span>
              )}
            </div>
            {(subtitle || badge) && !options.hideTitle && (
              <div
                data-auto={(!badge && widget.subtitle === undefined) || undefined}
                className="dashboard-widget-subtitle mt-0.5 flex items-center gap-1.5 truncate text-xs text-muted-foreground"
                title={subtitle}
              >
                {badge && <SourceBadge source={badge} />}
                <AnimatePresence initial={false}>
                  {subtitle && (
                    <motion.span key="presence" {...presence("fade")} className="truncate">
                      {subtitle}
                    </motion.span>
                  )}
                </AnimatePresence>
              </div>
            )}
          </div>
          <div className="dashboard-widget-actions flex shrink-0 items-center gap-1">
            <AnimatePresence initial={false}>
              {multi.failures.length > 0 && (
                <motion.span
                  key="presence"
                  {...appear("rise")}
                  role="img"
                  aria-label="Nicht alle Datenbanken geladen"
                  title={multi.failures
                    .map((failure) => `${failure.label}: ${queryErrorMessage(failure.error)}`)
                    .join("\n")}
                  className="grid size-6 place-items-center text-amber-600 dark:text-amber-400"
                >
                  <TriangleAlertIcon className="size-3.5" />
                </motion.span>
              )}
            </AnimatePresence>
            {periodPicker && (
              <PeriodPicker
                value={locked ? viewPeriod : widget.period}
                onChange={(next) =>
                  locked ? setViewPeriod(next ?? "all") : onChange({ period: next ?? "all" })
                }
                hideLabel={widget.w < 4}
                align="end"
                className="max-w-48 border-transparent bg-transparent px-1.5 text-muted-foreground shadow-none hover:bg-muted dark:bg-transparent"
              />
            )}
            {interact.interactive && (
              <WidgetMenu
                onDetails={interact.openAllDetails}
                onExport={
                  query.data && !multi.active
                    ? () => void interact.exportCsv(query.data)
                    : undefined
                }
                onCopy={
                  query.data && !multi.active
                    ? () => void interact.exportCsv(query.data, true)
                    : undefined
                }
                onClearFilter={interact.clearOwnFilter}
              />
            )}
            {!locked && onEdit && (
              <IconButton
                variant="ghost"
                size="icon-xs"
                aria-label="Chart bearbeiten"
                onClick={onEdit}
              >
                <SettingsIcon />
              </IconButton>
            )}
            {!locked && (
              <IconButton
                variant="ghost"
                size="icon-xs"
                aria-label="Chart löschen"
                onClick={() => {
                  if (window.confirm(`Chart „${title}“ löschen?`)) onRemove();
                }}
              >
                <Trash2Icon />
              </IconButton>
            )}
          </div>
        </div>
        {(figure || legend.length > 0) && (
          <div className="dashboard-widget-summary flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
            {figure &&
              (query.isPending || summaryPending || !summary ? (
                <Skeleton className="h-8 w-28" />
              ) : (
                <ChartHeadline summary={summary} options={options} />
              ))}
            <ChartLegend items={legend} className={figure ? "ml-auto justify-end" : undefined} />
          </div>
        )}
      </div>
      <ChartInteractionArea
        enabled={interact.pointer}
        label={`${title}: Datenpunkt anklicken oder fokussieren und mit Enter filtern oder Details öffnen`}
        className="dashboard-widget-content min-h-0 flex-1 overflow-hidden"
        onClick={interact.onContentClick}
        onKeyDown={interact.onContentKeyDown}
      >
        {problem || lost || blocked ? (
          <div className="grid h-full place-items-center text-center text-xs text-muted-foreground">
            {lost
              ? `Verbindung „${lost}“ nicht gefunden`
              : blocked
                ? `Eigenes SQL lässt sich nicht auf das Schema „${blocked}“ umstellen`
                : problem}
          </div>
        ) : query.isError || chartError ? (
          <p role="alert" className="text-xs text-destructive">
            {queryErrorMessage(query.error ?? chartError)}
          </p>
        ) : query.isPending || !shape || chartPending || (rows.length > 0 && !chartReady) ? (
          <Skeleton className="h-full w-full rounded-md" />
        ) : rows.length === 0 ? (
          <div className="grid h-full place-items-center text-xs text-muted-foreground">
            Keine Daten
          </div>
        ) : (
          <PanelErrorBoundary
            label="Der Chart"
            source="dashboard-widget"
            compact
            resetKeys={[rows, shape, options, chart, compare]}
          >
            <Renderer
              rows={rows}
              shape={shape}
              options={options}
              compare={compare}
              period={shape.hasDate ? period : undefined}
              totals={margin}
              interactive={interact.pointer}
            />
          </PanelErrorBoundary>
        )}
      </ChartInteractionArea>
    </div>
  );
}
