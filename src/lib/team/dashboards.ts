import { type DashboardFile, parseDashboard, serializeDashboard } from "@/lib/dashboard-file";
import type { Dashboard } from "@/lib/dashboards";
import { teamServerGet, teamServerPut } from "@/lib/db/team-server";
import { teamServerAddress } from "./server";

export const TEAM_CONFLICT =
  "Jemand anderes hat dieses Dashboard inzwischen geändert. Nichts wurde überschrieben. Dupliziere dein Dashboard, bevor du die Team-Fassung öffnest.";

export async function loadTeamDashboard(
  id: string,
): Promise<DashboardFile & { teamId: string; teamRev: number }> {
  const entry = await teamServerGet(teamServerAddress(), "dashboards", id);
  return {
    ...parseDashboard(JSON.stringify(entry.data)),
    name: entry.name,
    teamId: entry.id,
    teamRev: entry.rev,
  };
}

export async function publishTeamDashboard(
  dashboard: Dashboard,
  createId: () => string,
): Promise<{ teamId: string; teamRev: number }> {
  const teamId = dashboard.teamId ?? createId();
  const send = (rev: number | null) =>
    teamServerPut(
      teamServerAddress(),
      "dashboards",
      teamId,
      dashboard.name,
      JSON.parse(serializeDashboard(dashboard)),
      rev,
    );
  const linked = dashboard.teamId ? (dashboard.teamRev ?? null) : null;
  let result = await send(linked);
  if (linked !== null && result.rev === undefined && result.conflict == null)
    result = await send(null);
  if (typeof result.rev !== "number") throw new Error(TEAM_CONFLICT);
  return { teamId, teamRev: result.rev };
}
