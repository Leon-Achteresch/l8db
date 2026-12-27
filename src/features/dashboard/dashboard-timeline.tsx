import { type KeyboardEvent, type PointerEvent, useRef, useState } from "react";
import {
  type Dashboard,
  type Period,
  type TimelineRange,
  timelinePeriod,
  timelineSelection,
  timelineStep,
} from "@/lib/dashboards";
import { cn } from "@/lib/utils";
import { useDashboardTimeline } from "./use-dashboard-timeline";

export function DashboardTimeline({
  dashboard,
  pageId,
  period,
  onPeriod,
}: {
  dashboard: Dashboard;
  pageId: string;
  period: Period | null;
  onPeriod: (period: Period | null) => void;
}) {
  const { months, bars, visible } = useDashboardTimeline(dashboard, pageId);
  const track = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<TimelineRange | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  if (!visible) return null;
  const chosen = timelineSelection(months, period);
  const selection = drag
    ? { from: Math.min(drag.from, drag.to), to: Math.max(drag.from, drag.to) }
    : chosen;
  const last = months.length - 1;
  const at = (event: PointerEvent) => {
    const box = track.current?.getBoundingClientRect();
    if (!box?.width) return 0;
    const index = Math.floor(((event.clientX - box.left) / box.width) * months.length);
    return Math.max(0, Math.min(last, index));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && chosen) {
      event.preventDefault();
      onPeriod(null);
      return;
    }
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : null;
    if (!step) return;
    event.preventDefault();
    const next = timelineStep(chosen, step, event.shiftKey);
    onPeriod(timelinePeriod(months, next.from, next.to));
  };
  const finish = () => {
    if (!drag) return;
    const same = drag.from === drag.to && chosen?.from === drag.from && chosen.to === drag.to;
    onPeriod(same ? null : timelinePeriod(months, drag.from, drag.to));
    setDrag(null);
  };
  const shown = hover === null ? null : bars[hover];
  return (
    <div className="dashboard-timeline shrink-0 px-6 pt-2 pb-1">
      <div
        ref={track}
        role="slider"
        tabIndex={0}
        aria-label="Zeitraum für alle Charts"
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={selection?.to ?? last}
        aria-valuetext={
          selection
            ? `${months[selection.from].long} bis ${months[selection.to].long}`
            : "Zeitraum je Chart"
        }
        onKeyDown={onKeyDown}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          const index = at(event);
          setDrag({ from: index, to: index });
        }}
        onPointerMove={(event) => {
          const index = at(event);
          setHover(index);
          setDrag((current) => current && { ...current, to: index });
        }}
        onPointerLeave={() => setHover(null)}
        onPointerUp={finish}
        onPointerCancel={() => setDrag(null)}
        className="relative flex h-8 cursor-crosshair touch-none items-end gap-[3px] rounded-sm outline-none select-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {bars.map((bar, index) => {
          const active = selection && index >= selection.from && index <= selection.to;
          return (
            <span
              key={bar.key}
              data-month={bar.key}
              data-active={active || undefined}
              className={cn(
                "min-w-0 flex-1 rounded-[2px] transition-colors",
                active
                  ? "bg-(--dash-accent)"
                  : hover === index
                    ? "bg-foreground/40"
                    : "bg-foreground/20",
              )}
              style={{ height: `${Math.max(6, bar.height * 100)}%` }}
            />
          );
        })}
        {shown && (
          <span
            className="pointer-events-none absolute bottom-full z-20 mb-1 -translate-x-1/2 rounded-md bg-popover px-2 py-1 text-[11px] whitespace-nowrap tabular-nums shadow-lg ring-1 ring-border"
            style={{
              left: `${Math.min(92, Math.max(8, (((hover ?? 0) + 0.5) / bars.length) * 100))}%`,
            }}
          >
            <span className="text-muted-foreground">{shown.long}</span>
            {shown.value && <span className="ml-2 font-medium">{shown.value}</span>}
          </span>
        )}
      </div>
      <div aria-hidden="true" className="mt-1 flex h-4 gap-[3px]">
        {months.map((month) => (
          <span
            key={month.key}
            className="flex min-w-0 flex-1 justify-center font-mono text-[10px] whitespace-nowrap text-muted-foreground uppercase"
          >
            {month.label}
          </span>
        ))}
      </div>
    </div>
  );
}
