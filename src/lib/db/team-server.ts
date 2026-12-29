import { invoke } from "./core";

export type TeamServerRole = "viewer" | "editor" | "admin";

export interface TeamServerUser {
  id: number;
  email: string;
  name: string;
  role: TeamServerRole;
}

export interface TeamServerStatus {
  url: string;
  state: "off" | "signedOut" | "signedIn" | "expired";
  organization: string;
  user: TeamServerUser | null;
  expires: number | null;
  error?: string;
  unknown?: boolean;
}

export function teamServerStatus(server: string): Promise<TeamServerStatus> {
  return invoke("team_server_status", { server });
}

export function teamServerSignIn(server: string): Promise<TeamServerStatus> {
  return invoke("team_server_sign_in", { server });
}

export function teamServerCancelSignIn(): Promise<void> {
  return invoke("team_server_cancel_sign_in");
}

export function teamServerSignOut(server: string): Promise<TeamServerStatus> {
  return invoke("team_server_sign_out", { server });
}

export interface TeamServerEntry {
  id: string;
  rev: number;
  name: string;
  updated: number;
  updatedBy: string;
  data?: unknown;
}

export function teamServerList(
  server: string,
  kind: "dashboards",
): Promise<{ rev: number; items: TeamServerEntry[] }> {
  return invoke("team_server_list", { server, kind });
}

export function teamServerGet(
  server: string,
  kind: "dashboards",
  id: string,
): Promise<TeamServerEntry> {
  return invoke("team_server_get", { server, kind, id });
}

export function teamServerPut(
  server: string,
  kind: "dashboards",
  id: string,
  name: string,
  data: unknown,
  rev: number | null,
): Promise<{ rev?: number; conflict?: number | null }> {
  return invoke("team_server_put", { server, kind, id, name, data, rev });
}

export function teamServerPutHostGroups(
  server: string,
  rules: unknown[],
  rev: number,
): Promise<{ rev?: number; conflict?: number | null }> {
  return invoke("team_server_put_host_groups", { server, rules, rev });
}

export interface TeamServerAuditEntry {
  id: number;
  at: number;
  user: number | null;
  actor: string | null;
  action: string;
  kind: string | null;
  item: string | null;
  detail: string | null;
}

export interface TeamServerMember {
  id: number;
  email: string;
  name: string;
  role: TeamServerRole;
  lastLogin: number | null;
  sessions: number;
}

export function teamServerAudit(
  server: string,
  before: number | null,
): Promise<{ entries: TeamServerAuditEntry[] }> {
  return invoke("team_server_audit", { server, before });
}

export interface TeamServerFound {
  url: string;
  organization: string;
}

export function teamServerDiscover(): Promise<TeamServerFound[]> {
  return invoke("team_server_discover");
}

export function teamServerUsers(server: string): Promise<{ users: TeamServerMember[] }> {
  return invoke("team_server_users", { server });
}

export function teamServerEndSessions(server: string, id: number): Promise<{ ended: number }> {
  return invoke("team_server_end_sessions", { server, id });
}
