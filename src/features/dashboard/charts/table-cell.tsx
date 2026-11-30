import type { CSSProperties, ReactNode } from "react";
import { type ColumnFormat, cellColor, columnFormat, fmtCell } from "@/lib/dashboards";
import { cn } from "@/lib/utils";

export function TableCell({
  value,
  text,
  format,
  row,
  columns,
  color,
  numeric,
  style,
}: {
  value: unknown;
  text: string;
  format: ColumnFormat | undefined;
  row: Record<string, unknown>;
  columns: Record<string, ColumnFormat> | null;
  color?: string;
  numeric: boolean;
  style?: CSSProperties;
}) {
  const tone = cellColor(value, format) ?? color;
  let content: ReactNode = text;
  if (tone && format?.style === "badge")
    content = (
      <span
        className="inline-flex rounded-md px-1.5 py-0.5 font-medium"
        style={{ color: tone, background: `color-mix(in oklab, ${tone} 14%, transparent)` }}
      >
        {text}
      </span>
    );
  else if (tone && format?.style === "dot")
    content = (
      <span className="inline-flex items-center gap-1.5" style={{ color: tone }}>
        <span className="size-1.5 shrink-0 rounded-full" style={{ background: tone }} />
        {text}
      </span>
    );
  const subKey = format?.sub;
  const subFormat = subKey ? columnFormat(columns, subKey) : undefined;
  return (
    <td
      className={cn("max-w-64 px-2.5 py-1.5 tabular-nums", numeric && "text-right")}
      style={{ ...style, color: format?.style && format.style !== "text" ? undefined : tone }}
    >
      <div className="truncate">{content}</div>
      {subKey && Object.hasOwn(row, subKey) && (
        <div
          className="truncate text-[11px] text-muted-foreground"
          style={{ color: cellColor(row[subKey], subFormat) }}
        >
          {fmtCell(row[subKey], subFormat)}
        </div>
      )}
    </td>
  );
}
