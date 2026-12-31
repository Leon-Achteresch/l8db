import { invoke } from "@tauri-apps/api/core";
import type { Dashboard } from "@/lib/dashboards/model";

export interface McpDashboardFile
  extends Omit<
    Pick<
      Dashboard,
      | "name"
      | "datasets"
      | "widgets"
      | "refreshSec"
      | "variables"
      | "design"
      | "pages"
      | "theme"
      | "compare"
    >,
    "design"
  > {
  design?: Dashboard["design"] | null;
  id: string;
  connectionId: string;
  stamp: string;
  trusted?: boolean;
  own?: boolean;
  deleted?: boolean;
}

export type McpDashboardEntry = McpDashboardFile | { id: string; stamp: string };

export function loadDashboardFiles(known: Record<string, string>): Promise<McpDashboardEntry[]> {
  return invoke("mcp_dashboards", { known });
}

export function saveDashboardFile(dashboard: Dashboard): Promise<string> {
  const id = dashboard.mcpId ?? dashboard.id;
  return invoke("mcp_dashboard_save", {
    dashboard: {
      id,
      connectionId: dashboard.connectionId,
      name: dashboard.name,
      datasets: dashboard.datasets,
      widgets: dashboard.widgets,
      ...(dashboard.variables?.length ? { variables: dashboard.variables } : {}),
      refreshSec: dashboard.refreshSec,
      ...(dashboard.design ? { design: dashboard.design } : {}),
      ...(dashboard.pages?.length ? { pages: dashboard.pages } : {}),
      ...(dashboard.theme ? { theme: dashboard.theme } : {}),
      ...(dashboard.compare?.length ? { compare: dashboard.compare } : {}),
      ...(id === dashboard.id
        ? {
            own: true,
            createdAt: dashboard.createdAt,
            ...(dashboard.database ? { database: dashboard.database } : {}),
          }
        : {}),
    },
  });
}

export function deleteDashboardFile(id: string): Promise<void> {
  return invoke("mcp_dashboard_delete", { id });
}
