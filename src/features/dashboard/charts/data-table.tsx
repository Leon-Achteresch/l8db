import { ChevronRightIcon } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import {
  cellColor,
  cellNumber,
  columnFormat,
  columnTotal,
  combinable,
  combineTotal,
  DIM_KEY,
  DIM2_KEY,
  fmtCell,
  rowActionsOf,
  toLabel,
  toNumber,
} from "@/lib/dashboards";
import { useDashboardInteraction } from "../dashboard-interaction";
import {
  accent,
  type ChartProps,
  change,
  dimAttr,
  dimensionLabels,
  goodness,
  thresholdColor,
} from "./chart-utils";
import { DeltaBadge } from "./delta-badge";
import { RowActionButtons } from "./row-action-buttons";
import { TableCell } from "./table-cell";

const PAGE = 40;

export function DataTable({
  rows,
  shape,
  options,
  compare,
  totals: exact,
  interactive = false,
}: ChartProps) {
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  const interaction = useDashboardInteraction();
  const dashboardId = interaction?.dashboardId ?? null;
  const allActions = interaction?.actions;
  const actions = useMemo(
    () => rowActionsOf({ actions: allActions }, options.rowActions),
    [allActions, options.rowActions],
  );
  const dims = [
    ...(shape.dimension
      ? [
          {
            key: shape.dimension,
            label: shape.dimension === DIM_KEY ? "Aufteilung" : shape.dimension,
          },
        ]
      : []),
    ...(shape.dimension2
      ? [
          {
            key: shape.dimension2,
            label: shape.dimension2 === DIM2_KEY ? "Zweite Aufteilung" : shape.dimension2,
          },
        ]
      : []),
  ];
  const columns = options.columns && typeof options.columns === "object" ? options.columns : null;
  const formatOf = (key: string, label?: string) => columnFormat(columns, label, key);
  const metricFormat = (key: string, label: string) => ({
    unit: options.unit,
    decimals: options.decimals ?? undefined,
    prefix: options.prefix,
    ...formatOf(key, label),
  });
  const used = new Set([...dims.map((d) => d.key), ...shape.metrics.map((m) => m.key)]);
  const hidden = new Set(
    Object.entries(columns ?? {}).flatMap(([key, format]) => [
      ...(format?.hidden || format?.detail ? [key] : []),
      ...(format?.sub ? [format.sub] : []),
    ]),
  );
  const visible = (key: string, label?: string) =>
    !hidden.has(key) && !(label !== undefined && hidden.has(label));
  const shownDims = dims.filter((d) => visible(d.key, d.label));
  const metrics = shape.metrics;
  const shownMetrics = metrics.filter((m) => visible(m.key, m.label));
  const details = Object.entries(columns ?? {}).flatMap(([key, format]) =>
    format?.detail && rows.some((row) => Object.hasOwn(row, key)) ? [key] : [],
  );
  const raw =
    dims.length || shape.metrics.length
      ? columns
        ? Object.keys(rows[0] ?? {}).filter(
            (key) => !used.has(key) && Object.hasOwn(columns, key) && visible(key),
          )
        : []
      : Object.keys(rows[0] ?? {}).filter((key) => visible(key));
  const rowTone = (row: Record<string, unknown>) => {
    for (const [key, format] of Object.entries(columns ?? {}))
      if (format?.row) {
        const tone = cellColor(row[key], format);
        if (tone) return tone;
      }
    return undefined;
  };
  const rawNumeric = Object.fromEntries(
    raw.map((key) => {
      const format = formatOf(key);
      const sample = rows.find((row) => row[key] !== null && row[key] !== undefined)?.[key];
      return [
        key,
        typeof sample === "number" ||
          Boolean(format?.unit || format?.prefix || format?.decimals !== undefined) ||
          (cellNumber(sample) !== null && !format?.style),
      ];
    }),
  );
  const labels = Object.fromEntries(
    dims.map((d) => [d.key, dimensionLabels(rows.map((r) => toLabel(r[d.key]))).long]),
  );
  const focus = shape.metrics[0]?.key;
  const fill = accent(options);
  const peaks = Object.fromEntries(
    metrics.map((m) => [
      m.key,
      rows.reduce((peak, row) => Math.max(peak, Math.abs(toNumber(row[m.key]))), 1e-9),
    ]),
  );
  const queried = exact && !exact.complete ? exact : null;
  const ownTotal = (key: string, label?: string) => {
    const total = formatOf(key, label)?.total;
    return total
      ? columnTotal(
          rows.map((row) => row[key]),
          total,
        )
      : undefined;
  };
  const rawTotals = Object.fromEntries(
    raw.flatMap((key) => {
      const total = ownTotal(key);
      return total === undefined ? [] : [[key, total]];
    }),
  );
  const metricTotals = Object.fromEntries(
    shownMetrics.flatMap((m) => {
      const total = ownTotal(m.key, m.label);
      return total === undefined ? [] : [[m.key, total]];
    }),
  );
  const ownTotals = Object.keys(rawTotals).length + Object.keys(metricTotals).length > 0;
  const totals =
    options.totals && metrics.length && (queried || (rows.length > 1 && metrics.some(combinable)))
      ? Object.fromEntries(
          metrics.map((m) => [
            m.key,
            queried
              ? queried.grand && queried.grand[m.key] != null
                ? toNumber(queried.grand[m.key])
                : null
              : combineTotal(
                  m,
                  rows.map((row) => row[m.key]),
                ),
          ]),
        )
      : null;
  const totalLabel = exact
    ? "Gesamt"
    : metrics.every((m) => m.agg === undefined)
      ? "Summe geladener Zeilen"
      : "Gesamt geladener Zeilen";
  const totalHint = exact
    ? "Über alle Zeilen der Abfrage mit Filtern und Zeitraum berechnet"
    : "Aus den geladenen Zeilen berechnet (Zeilenlimit des Datensatzes)";
  const head = "border-b px-2.5 py-1.5 font-medium";
  const span =
    (details.length ? 1 : 0) +
    shownDims.length +
    shownMetrics.length +
    raw.length +
    (compare && focus ? 1 : 0) +
    (actions.length ? 1 : 0);
  const toggle = (index: number) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(index)) next.add(index);
      return next;
    });
  const labelFirst = !shownDims.length;
  return (
    <div
      className="h-full overflow-auto"
      onScroll={(event) => {
        const el = event.currentTarget;
        if (limit < rows.length && el.scrollTop + el.clientHeight * 2 > el.scrollHeight)
          setLimit((current) => current + PAGE);
      }}
    >
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-card">
          <tr className="text-muted-foreground">
            {details.length > 0 && <th className={`${head} w-6`} />}
            {shownDims.map((d) => (
              <th key={d.key} className={`${head} text-left`}>
                {formatOf(d.key, d.label)?.label ?? d.label}
              </th>
            ))}
            {shownMetrics.map((m) => (
              <th key={m.key} className={`${head} text-right`}>
                {formatOf(m.key, m.label)?.label ?? m.label}
              </th>
            ))}
            {raw.map((key) => (
              <th key={key} className={`${head} ${rawNumeric[key] ? "text-right" : "text-left"}`}>
                {formatOf(key)?.label ?? key}
              </th>
            ))}
            {compare && focus && <th className={`${head} text-right`}>ggü. {compare.short}</th>}
            {actions.length > 0 && <th className={head} aria-label="Aktionen" />}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, limit).map((row, i) => {
            const before = compare?.rows[i]?.[focus ?? ""];
            const delta =
              compare && focus && before !== undefined && before !== null
                ? change(toNumber(row[focus]), toNumber(before))
                : null;
            const tone = rowTone(row);
            const expanded = open.has(i);
            return (
              <Fragment key={String(i)}>
                <tr
                  data-dim={shape.dimension ? dimAttr(row[shape.dimension]) : undefined}
                  data-dim2={shape.dimension2 ? dimAttr(row[shape.dimension2]) : undefined}
                  tabIndex={interactive && shape.dimension ? 0 : undefined}
                  className="border-b border-border/50 last:border-0"
                  style={
                    tone
                      ? {
                          background: `color-mix(in oklab, ${tone} 9%, transparent)`,
                          boxShadow: `inset 2px 0 0 ${tone}`,
                        }
                      : undefined
                  }
                >
                  {details.length > 0 && (
                    <td className="w-6 px-1 py-1.5">
                      <button
                        type="button"
                        aria-label={expanded ? "Details schließen" : "Details zeigen"}
                        aria-expanded={expanded}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggle(i);
                        }}
                        className="dashboard-row-toggle grid size-5 cursor-pointer place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <ChevronRightIcon
                          className={`size-3.5 transition-transform ${expanded ? "rotate-90" : ""}`}
                        />
                      </button>
                    </td>
                  )}
                  {shownDims.map((d) => {
                    const format = formatOf(d.key, d.label);
                    return (
                      <TableCell
                        key={d.key}
                        value={row[d.key]}
                        text={
                          format?.unit || format?.prefix || format?.decimals !== undefined
                            ? fmtCell(row[d.key], format)
                            : (labels[d.key]?.[i] ?? toLabel(row[d.key]))
                        }
                        format={format}
                        row={row}
                        columns={columns}
                        numeric={false}
                      />
                    );
                  })}
                  {shownMetrics.map((m) => {
                    const empty = row[m.key] === null || row[m.key] === undefined;
                    const format = metricFormat(m.key, m.label);
                    return (
                      <TableCell
                        key={m.key}
                        value={row[m.key]}
                        text={empty ? "–" : fmtCell(row[m.key], format, true)}
                        format={format}
                        row={row}
                        columns={columns}
                        numeric
                        color={empty ? undefined : thresholdColor(options, toNumber(row[m.key]))}
                        style={
                          !empty && options.dataBars
                            ? {
                                background: `linear-gradient(to left, color-mix(in oklab, ${fill} 28%, transparent) ${Math.round((Math.abs(toNumber(row[m.key])) / peaks[m.key]) * 100)}%, transparent 0)`,
                              }
                            : undefined
                        }
                      />
                    );
                  })}
                  {raw.map((key) => {
                    const format = formatOf(key);
                    return (
                      <TableCell
                        key={key}
                        value={row[key]}
                        text={format ? fmtCell(row[key], format) : toLabel(row[key])}
                        format={format}
                        row={row}
                        columns={columns}
                        numeric={rawNumeric[key]}
                      />
                    );
                  })}
                  {compare && focus && (
                    <td className="px-2.5 py-1.5 text-right">
                      {delta !== null && (
                        <DeltaBadge delta={delta} good={goodness(delta, options.invertDelta)} />
                      )}
                    </td>
                  )}
                  {actions.length > 0 && dashboardId && (
                    <RowActionButtons dashboardId={dashboardId} actions={actions} row={row} />
                  )}
                </tr>
                {expanded && (
                  <tr className="dashboard-row-detail border-b border-border/50 bg-muted/40">
                    <td colSpan={span} className="px-3 py-2.5">
                      <dl className="grid gap-x-6 gap-y-1.5 sm:grid-cols-[max-content_1fr]">
                        {details.map((key) => {
                          const format = formatOf(key);
                          return (
                            <Fragment key={key}>
                              <dt className="text-muted-foreground">{format?.label ?? key}</dt>
                              <dd
                                className="whitespace-pre-wrap"
                                style={{ color: cellColor(row[key], format) }}
                              >
                                {fmtCell(row[key], format)}
                              </dd>
                            </Fragment>
                          );
                        })}
                      </dl>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
        {(totals || ownTotals) && (
          <tfoot className="sticky bottom-0 bg-card font-medium">
            <tr className="border-t">
              {details.length > 0 && (
                <td className="px-1 py-1.5" title={totals ? totalHint : undefined} />
              )}
              {shownDims.map((d, i) => (
                <td key={d.key} className="px-2.5 py-1.5" title={i === 0 ? totalHint : undefined}>
                  {i === 0 ? (totals ? totalLabel : "Gesamt") : ""}
                </td>
              ))}
              {shownMetrics.map((m, i) => {
                const format = metricFormat(m.key, m.label);
                const value = totals ? totals[m.key] : metricTotals[m.key];
                return (
                  <td key={m.key} className="px-2.5 py-1.5 text-right tabular-nums">
                    {totals && queried?.pending
                      ? "…"
                      : value === undefined
                        ? labelFirst && i === 0
                          ? "Gesamt"
                          : ""
                        : value === null
                          ? "–"
                          : fmtCell(value, format, true)}
                  </td>
                );
              })}
              {raw.map((key, i) => {
                const value = rawTotals[key];
                return (
                  <td
                    key={key}
                    className={`px-2.5 py-1.5 tabular-nums ${rawNumeric[key] ? "text-right" : ""}`}
                  >
                    {value === undefined
                      ? labelFirst && !shownMetrics.length && i === 0
                        ? "Gesamt"
                        : ""
                      : value === null
                        ? "–"
                        : fmtCell(value, formatOf(key), rawNumeric[key])}
                  </td>
                );
              })}
              {compare && focus && <td />}
              {actions.length > 0 && <td />}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );
}
