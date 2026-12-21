import { matchSupabaseProjects } from "@/features/connections/connections-view/supabase-project-matches";
import type { SidebarObjectTab } from "@/features/sidebar/sidebar-object-tabs";
import { type SavedConnection, useConnectionsStore } from "@/lib/connections";
import type { SupabaseStudioCapabilities } from "@/lib/db";
import { BAAS_AS_DATABASE, type BaasProvider } from "./baas-providers";
import type { ConvexStudioDeployment } from "./convex-studio/convex-studio-sections";
import { CONVEX_STUDIO_SIDEBAR_TABS } from "./convex-studio/convex-studio-tabs";
import { convexConnectionString } from "./convex-studio/data/convex-data-utils";
import { supabaseStudioTabs } from "./supabase-studio/supabase-studio-tabs";
import type { BaasConnection } from "./use-baas-connections";

export interface BaasStudioTarget {
  provider: BaasProvider;
  id: string;
  project?: number;
  deployment?: string;
}

export function selfHostedConvexDeployment(item: BaasConnection): ConvexStudioDeployment | null {
  if (item.provider !== "convex" || !item.id || !item.url) return null;
  return {
    profileId: item.id,
    projectId: 0,
    deploymentName: "",
    title: item.url.replace(/^https?:\/\//, "").replace(/\/$/, ""),
    url: item.url,
    selfHosted: true,
  };
}

export function convexDatabase(deployment: ConvexStudioDeployment): SavedConnection {
  const store = useConnectionsStore.getState();
  const connectionString = convexConnectionString(deployment);
  return (
    store.connections.find(
      (entry) => entry.kind === "convex" && entry.connectionString === connectionString,
    ) ??
    store.addConnection({
      name: deployment.title,
      kind: "convex",
      connectionString,
      sslMode: "disable",
      ssh: null,
    })
  );
}

export function baasDatabaseRows(
  connections: SavedConnection[],
  baas: BaasConnection[],
): BaasConnection[] {
  const { databaseByProject } = matchSupabaseProjects(connections, baas);
  const convex = new Set<string>();
  for (const connection of connections)
    if (connection.kind === "convex") convex.add(connection.connectionString);
  return baas.filter((item) => {
    if (!BAAS_AS_DATABASE.some((entry) => entry.id === item.provider)) return false;
    if (databaseByProject.has(item)) return false;
    const deployment = selfHostedConvexDeployment(item);
    return !(deployment && convex.has(convexConnectionString(deployment)));
  });
}

export function baasStudioOf(
  connection: SavedConnection,
  baas: BaasConnection[],
): BaasStudioTarget | null {
  if (connection.kind === "convex") {
    let segments: string[];
    try {
      segments = connection.connectionString
        .slice("convex://".length)
        .split("/")
        .map(decodeURIComponent);
    } catch {
      return null;
    }
    const [id, project, deployment] = segments;
    if (!baas.some((item) => item.provider === "convex" && item.id === id)) return null;
    return deployment
      ? { provider: "convex", id, project: Number(project), deployment }
      : { provider: "convex", id };
  }
  if (connection.kind !== "postgres") return null;
  const [project] = matchSupabaseProjects([connection], baas).databaseByProject.keys();
  return project ? { provider: "supabase", id: project.id } : null;
}

export function baasWorkspaceTabs(
  provider: BaasProvider,
  capabilities: { data?: SupabaseStudioCapabilities; isError: boolean },
): SidebarObjectTab[] {
  const tabs =
    provider === "supabase"
      ? supabaseStudioTabs(capabilities).map((tab) =>
          tab.value === "tables" || tab.value === "sql" ? { ...tab, disabledReason: null } : tab,
        )
      : CONVEX_STUDIO_SIDEBAR_TABS;
  return tabs.filter((tab) => tab.value !== "overview");
}
