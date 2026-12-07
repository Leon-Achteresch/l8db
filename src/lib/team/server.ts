import {
  type TeamServerStatus,
  teamServerSignIn,
  teamServerSignOut,
  teamServerStatus,
} from "@/lib/db/team-server";
import { useOrganizationStore } from "@/lib/organization-state";
import { useTeamStore } from "./store";

export const TEAM_ROLES = { viewer: "Lesen", editor: "Bearbeiten", admin: "Admin" } as const;

export function managedTeamServer(): string {
  return useOrganizationStore.getState().policy?.teamServer ?? "";
}

export function teamServerAddress(): string {
  return managedTeamServer() || useTeamStore.getState().server;
}

export function teamServerHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function remember(serverStatus: TeamServerStatus): TeamServerStatus {
  useTeamStore.setState({ serverStatus });
  return serverStatus;
}

export async function signInTeamServer(found?: string): Promise<TeamServerStatus> {
  const status = await teamServerSignIn(found ?? teamServerAddress());
  return found ? setTeamServer(found) : remember(status);
}

export async function signOutTeamServer(): Promise<TeamServerStatus> {
  return remember(await teamServerSignOut(teamServerAddress()));
}

export async function setTeamServer(server: string): Promise<TeamServerStatus> {
  const next = server.trim();
  const checked = await teamServerStatus(next);
  const { server: previous, serverStatus } = useTeamStore.getState();
  const left = serverStatus?.url && serverStatus.url !== checked.url;
  if (previous && left && serverStatus.state !== "signedOut")
    await teamServerSignOut(previous).catch(() => undefined);
  useTeamStore.setState({ server: next });
  return remember(checked);
}
