import { createContext, useContext } from "react";
import type { DashboardAction } from "@/lib/dashboards";

export interface DashboardInteraction {
  dashboardId: string;
  presenting: boolean;
  goToPage: (pageId: string) => void;
  actions?: DashboardAction[];
}

export const DashboardInteractionContext = createContext<DashboardInteraction | null>(null);

export function useDashboardInteraction(): DashboardInteraction | null {
  return useContext(DashboardInteractionContext);
}
