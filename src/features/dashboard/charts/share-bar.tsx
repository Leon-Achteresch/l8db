import { fmtShare, fmtValue } from "@/lib/dashboards";
import { CategoryRow } from "./category-row";
import { type ChartProps, categories, dimAttr, thresholdColor } from "./chart-utils";

export function ShareBar({ rows, shape, options, interactive = false }: ChartProps) {
  const items = categories(rows, shape, options).filter((item) => item.value > 0);
  const total = items.reduce((sum, item) => sum + item.value, 0);
  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex h-2.5 w-full shrink-0 gap-0.5 overflow-hidden rounded-full bg-muted">
        {items.map((item) => (
          <div
            key={item.name}
            className="h-full min-w-0.5 transition-[flex-grow] duration-500"
            style={{ flexGrow: item.value, flexBasis: 0, background: item.color }}
          />
        ))}
      </div>
      <div className="grid min-h-0 auto-rows-min grid-cols-[auto_1fr_auto_auto] content-start gap-x-3 gap-y-2 overflow-y-auto text-xs">
        {items.map((item) => (
          <CategoryRow
            key={item.name}
            interactive={interactive}
            dim={dimAttr(item.raw)}
            className="col-span-4 grid grid-cols-subgrid items-center"
            title={`${item.name}: ${fmtValue(item.value, options)}`}
          >
            <span className="size-2 rounded-[3px]" style={{ background: item.color }} />
            <span className="truncate text-muted-foreground">{item.name}</span>
            <span className="text-right text-muted-foreground tabular-nums">
              {options.showPercent ? fmtShare(item.value, total) : ""}
            </span>
            <span
              className="text-right font-medium tabular-nums"
              style={{ color: thresholdColor(options, item.value) }}
            >
              {fmtValue(item.value, options)}
            </span>
          </CategoryRow>
        ))}
      </div>
    </div>
  );
}
