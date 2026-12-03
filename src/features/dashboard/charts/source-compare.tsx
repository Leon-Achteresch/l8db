import { fmtValue } from "@/lib/dashboards";
import { type ChartProps, categories } from "./chart-utils";
import { DeltaBadge } from "./delta-badge";

export function SourceCompare({ rows, shape, options }: ChartProps) {
  const items = categories(rows, shape, options);
  const base = items[0]?.value ?? 0;
  return (
    <div className="flex h-full flex-col justify-center gap-2 overflow-y-auto">
      {items.map((item, index) => {
        const delta = index > 0 && base !== 0 ? ((item.value - base) / Math.abs(base)) * 100 : null;
        return (
          <div key={item.name} className="flex items-baseline gap-2">
            <span
              aria-hidden="true"
              className="size-2 shrink-0 self-center rounded-full"
              style={{ background: item.color }}
            />
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
              {item.name}
            </span>
            {delta !== null && (
              <DeltaBadge delta={delta} good={null} chip className="text-[11px]" />
            )}
            <span className="text-xl font-semibold tabular-nums tracking-tight">
              {fmtValue(item.value, options)}
            </span>
          </div>
        );
      })}
    </div>
  );
}
