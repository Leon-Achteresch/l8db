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
