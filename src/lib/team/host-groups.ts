import { type HostGroupRule, withTeamRules } from "@/lib/connection-groups";
import { useConnectionsStore } from "@/lib/connections";
import type { TeamFile } from "@/lib/db/team";
import { teamServerPutHostGroups } from "@/lib/db/team-server";
import { teamServerAddress } from "./server";
import { useTeamStore } from "./store";

const MAX_RULES = 200;
const MAX_WILDCARDS = 5;
const ENVIRONMENTS = ["development", "test", "staging", "production"];

export const HOST_GROUPS_CONFLICT =
  "Jemand anderes hat die Team-Regeln inzwischen geändert. Nichts wurde überschrieben. Bitte den Dialog neu öffnen.";

export function parseTeamRules(value: unknown): HostGroupRule[] {
  if (!Array.isArray(value)) return [];
  const rules = new Map<string, HostGroupRule>();
  for (const entry of value.slice(0, MAX_RULES)) {
    const { id, name, pattern, environment } = (entry ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || rules.has(id)) continue;
    if (typeof name !== "string" || name.length > 200) continue;
    if (typeof pattern !== "string" || !pattern.trim() || pattern.length > 500) continue;
    if (pattern.split(",").some((part) => part.split("*").length > MAX_WILDCARDS + 1)) continue;
    rules.set(id, {
      id,
      name,
      pattern,
      ...(ENVIRONMENTS.includes(environment as string)
        ? { environment: environment as HostGroupRule["environment"] }
        : {}),
      team: true,
    });
  }
  return [...rules.values()];
}

export function applyTeamHostGroups(shared: TeamFile["hostGroups"]): void {
  const current = useConnectionsStore.getState().hostGroupRules;
  const next = withTeamRules(current, parseTeamRules(shared?.rules));
  if (JSON.stringify(next) !== JSON.stringify(current))
    useConnectionsStore.setState({ hostGroupRules: next });
  const rev = typeof shared?.rev === "number" ? shared.rev : null;
  if (useTeamStore.getState().hostGroupsRev !== rev) useTeamStore.setState({ hostGroupsRev: rev });
}

export async function publishTeamHostGroups(rules: HostGroupRule[], rev: number): Promise<void> {
  const shared = rules.map(({ id, name, pattern, environment }) => ({
    id,
    name: name.trim(),
    pattern: pattern.trim(),
    ...(environment ? { environment } : {}),
  }));
  const result = await teamServerPutHostGroups(teamServerAddress(), shared, rev);
  if (typeof result.rev !== "number") throw new Error(HOST_GROUPS_CONFLICT);
  applyTeamHostGroups({ rev: result.rev, rules: shared });
}
