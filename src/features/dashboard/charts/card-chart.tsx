import { Markdown } from "@/components/markdown";
import { fillTemplate, type TemplateMark, variableText } from "@/lib/dashboards";
import { useDashboardScope } from "../dashboard-scope";
import type { ChartProps } from "./chart-utils";

export function CardChart({ rows, options }: ChartProps) {
  const scope = useDashboardScope();
  const marks: TemplateMark[] = [];
  const text = fillTemplate(
    options.template,
    rows[0],
    options.columns,
    true,
    (name) => variableText(scope.variables, scope.values, name),
    marks,
  );
  return (
    <div
      className="dashboard-card-text h-full overflow-auto"
      style={{ textAlign: options.align === "left" ? undefined : options.align }}
    >
      <Markdown
        source={text}
        marks={marks}
        className="text-sm text-foreground [&_h1]:text-2xl [&_h1]:font-bold [&_h2]:text-lg [&_p]:text-muted-foreground"
      />
    </div>
  );
}
