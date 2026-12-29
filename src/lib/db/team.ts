import { invoke } from "./core";
import type { OrganizationPolicy } from "./organization";
import type { TeamServerStatus } from "./team-server";

export interface TeamFile {
  warnings?: string[];
  path: string;
  exists: boolean;
  unreadable?: boolean;
  missing?: boolean;
  connections: unknown[];
  tips?: unknown[];
  organization?: OrganizationPolicy;
  server?: TeamServerStatus;
  hostGroups?: { rev: number; rules: unknown } | null;
}

export function teamConnections(server: string, cached: boolean): Promise<TeamFile> {
  return invoke<TeamFile>("team_connections", { server, cached });
}
