import {
  cellNumber,
  columnFormat,
  fillTemplate,
  fmtCell,
  fmtValue,
  variableText,
} from "@/lib/dashboards";
import { cn } from "@/lib/utils";
import { useDashboardScope } from "../dashboard-scope";
import { type ChartProps, thresholdColor } from "./chart-utils";

export function Stat({ rows, shape, options }: ChartProps) {
  const row = rows[0];
  const [main, extra] = shape.metrics;
  const scope = useDashboardScope();
  const value = row && main ? cellNumber(row[main.key]) : null;
  const caption = fillTemplate(options.template, row, options.columns, false, (name) =>
    variableText(scope.variables, scope.values, name),
  );
  const align = options.align;
  return (
    <div
      className={cn(
        "dashboard-stat flex h-full min-w-0 flex-col gap-1",
        align === "center" && "items-center justify-center text-center",
        align === "right" && "items-end text-right",
      )}
    >
      <div className="flex min-w-0 max-w-full items-baseline gap-2">
        <span
          className="dashboard-stat-value truncate text-3xl font-semibold tracking-tight tabular-nums"
          style={{ color: thresholdColor(options, value) }}
        >
          {value === null ? "–" : fmtValue(value, options)}
        </span>
        {extra && row && (
          <span className="dashboard-stat-extra truncate text-sm text-muted-foreground tabular-nums">
            {fmtCell(row[extra.key], columnFormat(options.columns, extra.label, extra.key))}
          </span>
        )}
      </div>
      {caption && (
        <p
          className="dashboard-stat-caption truncate text-xs text-muted-foreground"
          title={caption}
        >
          {caption}
        </p>
      )}
    </div>
  );
}
