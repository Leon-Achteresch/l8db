import { createContext, useContext } from "react";
import type { Period } from "@/lib/dashboards";

export interface DashboardInteraction {
  dashboardId: string;
  presenting: boolean;
  goToPage: (pageId: string) => void;
  setPeriod?: (period: Period | null) => void;
}

export const DashboardInteractionContext = createContext<DashboardInteraction | null>(null);

export function useDashboardInteraction(): DashboardInteraction | null {
  return useContext(DashboardInteractionContext);
}
