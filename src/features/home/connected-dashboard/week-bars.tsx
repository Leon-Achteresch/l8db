import { NewBadge } from "@/components/new-badge";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { cn } from "@/lib/utils";
import type { Activity } from "../activity";

export function WeekBars({ activity }: { activity: Activity }) {
  const feature = useNewFeatureVisibility<HTMLElement>("home.activity");
  const { days, total, peak } = activity;
  const errors = days.reduce(
    (sum, day) => sum + day.slots.reduce((failed, slot) => failed + slot.errors, 0),
    0,
  );
  return (
    <figure
      ref={feature.ref}
      aria-label={`${total.toLocaleString("de-DE")} Abfragen in den letzten 7 Tagen, davon ${errors.toLocaleString("de-DE")} fehlgeschlagen`}
      className="relative mb-2 grid shrink-0 grid-cols-7 gap-2 px-2.5"
    >
      {feature.isNew && <NewBadge className="absolute -top-1 right-2.5 z-10" />}
      {days.map((day) => {
        const count = day.slots.reduce((sum, slot) => sum + slot.count, 0);
        return (
          <div
            key={day.start}
            title={`${day.label}: ${count.toLocaleString("de-DE")} ${count === 1 ? "Abfrage" : "Abfragen"}`}
          >
            <div className="flex h-9 items-end gap-0.5">
              {day.slots.map((slot) => (
                <span
                  key={slot.start}
                  className={cn(
                    "flex-1 rounded-[2px]",
                    slot.errors ? "bg-destructive" : slot.count ? "bg-chart-1" : "bg-foreground/10",
                  )}
                  style={{ height: slot.count ? `${20 + (slot.count / peak) * 80}%` : 2 }}
                />
              ))}
            </div>
            <span className="mt-1.5 block text-[10px] text-muted-foreground">{day.label}</span>
          </div>
        );
      })}
    </figure>
  );
}
