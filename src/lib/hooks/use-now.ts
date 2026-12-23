import { useNow as useSharedNow } from "@/lib/automation/use-now";

export const HOUR_MS = 60 * 60_000;

export function useNow(interval = 60_000, enabled = true): number {
  return useSharedNow(interval, enabled);
}
