import type { QueryHistoryEntry } from "@/lib/query-history";

export const ACTIVITY_DAYS = 7;
export const DAY_SLOTS = 6;
export const RECENT_LIMIT = 20;

const SLOT_MS = (24 * 60 * 60 * 1000) / DAY_SLOTS;
const weekdayFormatter = new Intl.DateTimeFormat("de-DE", { weekday: "short" });

export interface ActivitySlot {
  start: number;
  count: number;
  errors: number;
}

export interface ActivityDay {
  start: number;
  label: string;
  slots: ActivitySlot[];
}

export interface Activity {
  recent: QueryHistoryEntry[];
  days: ActivityDay[];
  total: number;
  peak: number;
}

export function selectActivity(
  history: QueryHistoryEntry[],
  connectionId: string,
  database: string | null,
  now: number,
): Activity {
  const days = Array.from({ length: ACTIVITY_DAYS }, (_, index): ActivityDay => {
    const date = new Date(now);
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() - (ACTIVITY_DAYS - 1 - index));
    const start = date.getTime();
    return {
      start,
      label: weekdayFormatter.format(date),
      slots: Array.from({ length: DAY_SLOTS }, (_, slot) => ({
        start: start + slot * SLOT_MS,
        count: 0,
        errors: 0,
      })),
    };
  });
  const cutoff = days[0].start;
  const recent: QueryHistoryEntry[] = [];
  let total = 0;
  let peak = 0;
  for (const entry of history) {
    if (entry.connectionId !== connectionId || entry.database !== database) continue;
    if (recent.length < RECENT_LIMIT) recent.push(entry);
    else if (entry.ranAt < cutoff) break;
    if (entry.ranAt < cutoff || entry.ranAt > now) continue;
    let day = days.length - 1;
    while (entry.ranAt < days[day].start) day--;
    const { start, slots } = days[day];
    const slot = slots[Math.min(DAY_SLOTS - 1, Math.floor((entry.ranAt - start) / SLOT_MS))];
    slot.count++;
    if (entry.error) slot.errors++;
    total++;
    peak = Math.max(peak, slot.count);
  }
  return { recent, days, total, peak };
}
