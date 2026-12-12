import { type DashboardFile, parseDashboard, serializeDashboard } from "@/lib/dashboard-file";
import type { Dashboard } from "@/lib/dashboards";
import { teamServerGet, teamServerPut } from "@/lib/db/team-server";
import { sameTeamServer } from "./same-server";
import { teamServerAddress } from "./server";

type TeamLink = { teamId: string; teamRev: number; teamServer: string };

export function teamLinked(dashboard: Dashboard | null, server = teamServerAddress()): boolean {
  return Boolean(dashboard?.teamId) && sameTeamServer(dashboard?.teamServer, server);
}

export const TEAM_CONFLICT =
  "Jemand anderes hat dieses Dashboard inzwischen geändert. Nichts wurde überschrieben. Dupliziere dein Dashboard, bevor du die Team-Fassung öffnest.";

export async function loadTeamDashboard(id: string): Promise<DashboardFile & TeamLink> {
  const teamServer = teamServerAddress();
  const entry = await teamServerGet(teamServer, "dashboards", id);
  return {
    ...parseDashboard(JSON.stringify(entry.data)),
    name: entry.name,
    teamId: entry.id,
    teamRev: entry.rev,
    teamServer,
  };
}

export async function publishTeamDashboard(
  dashboard: Dashboard,
  createId: () => string,
): Promise<TeamLink> {
  const teamServer = teamServerAddress();
  const linked = teamLinked(dashboard, teamServer);
  const teamId = linked ? (dashboard.teamId as string) : createId();
  const send = (rev: number | null) =>
    teamServerPut(
      teamServer,
      "dashboards",
      teamId,
      dashboard.name,
      JSON.parse(serializeDashboard(dashboard)),
      rev,
    );
  const rev = linked ? (dashboard.teamRev ?? null) : null;
  let result = await send(rev);
  if (rev !== null && result.rev === undefined && result.conflict == null)
    result = await send(null);
  if (typeof result.rev !== "number") throw new Error(TEAM_CONFLICT);
  return { teamId, teamRev: result.rev, teamServer };
}
