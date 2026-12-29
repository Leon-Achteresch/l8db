import { connectionSummary } from "@/lib/connection-url";
import type { ConnectionEnvironment, SavedConnection } from "@/lib/connections";
import type { DatabaseKind } from "@/lib/db";

export type Groupable = Pick<SavedConnection, "connectionString" | "kind">;

export interface ServerGroup<T extends Groupable = SavedConnection> {
  key: string;
  label: string;
  kind: DatabaseKind;
  connections: T[];
  ruleId?: string;
}

export interface HostGroupRule {
  id: string;
  name: string;
  pattern: string;
  environment?: ConnectionEnvironment | null;
  team?: boolean;
  mine?: HostGroupRule;
}

type Endpoint = ReturnType<typeof connectionSummary>;

interface CompiledHostPatterns {
  source: string;
  patterns: { glob: string; includeLabel: boolean }[];
}

const compiledHostPatterns = new WeakMap<HostGroupRule, CompiledHostPatterns>();

function patternsFor(rule: HostGroupRule) {
  const cached = compiledHostPatterns.get(rule);
  if (cached?.source === rule.pattern) return cached.patterns;
  const patterns = rule.pattern
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => ({ glob: part.toLowerCase(), includeLabel: /[:/]/.test(part) }));
  compiledHostPatterns.set(rule, { source: rule.pattern, patterns });
  return patterns;
}

function matchesGlob(text: string, glob: string): boolean {
  let index = 0;
  let star = -1;
  let resume = 0;
  for (let at = 0; at < text.length; ) {
    if (glob[index] === "*") {
      star = index++;
      resume = at;
    } else if (glob[index] === "?" || glob[index] === text[at]) {
      index++;
      at++;
    } else if (star >= 0) {
      index = star + 1;
      at = ++resume;
    } else return false;
  }
  while (glob[index] === "*") index++;
  return index === glob.length;
}

function endpointLabel(endpoint: Endpoint) {
  const host = endpoint.port ? `${endpoint.host}:${endpoint.port}` : endpoint.host;
  return endpoint.database && endpoint.database !== endpoint.host
    ? `${host}/${endpoint.database}`
    : host;
}

function firstHostRule(endpointHost: string, endpointName: string, rules: HostGroupRule[]) {
  const host = endpointHost.toLowerCase();
  const label = endpointName.toLowerCase();
  const bare = host.replace(/^\[|\]$/g, "");
  return rules.find((rule) =>
    patternsFor(rule).some(
      ({ glob, includeLabel }) =>
        matchesGlob(host, glob) ||
        (bare !== host && matchesGlob(bare, glob)) ||
        (includeLabel && matchesGlob(label, glob)),
    ),
  );
}

export function matchingHostRule(connection: Groupable, rules: HostGroupRule[]) {
  if (!rules.length) return undefined;
  const endpoint = connectionSummary(connection.connectionString, connection.kind);
  return firstHostRule(endpoint.host, endpointLabel(endpoint), rules);
}

export function countHostRuleMatches(connections: Groupable[], rules: HostGroupRule[]) {
  const counts = new Map<string, number>();
  if (!rules.length) return counts;
  for (const connection of connections) {
    const rule = matchingHostRule(connection, rules);
    if (rule) counts.set(rule.id, (counts.get(rule.id) ?? 0) + 1);
  }
  return counts;
}

export function suggestHostPattern(connection: Pick<SavedConnection, "connectionString" | "kind">) {
  const host = connectionSummary(connection.connectionString, connection.kind).host;
  const prefix = (host.split(".")[0] ?? host).replace(/[\d_-]+$/, "");
  return `${prefix || host}*`;
}

function serverGroup(connection: Groupable, rules: HostGroupRule[]) {
  const endpoint = connectionSummary(connection.connectionString, connection.kind);
  const label = endpointLabel(endpoint);
  const rule = firstHostRule(endpoint.host, label, rules);
  return {
    key: rule ? `rule|${rule.id}` : `${connection.kind}|${label.toLowerCase()}`,
    label: rule ? rule.name.trim() || rule.pattern : label,
    ruleId: rule?.id,
  };
}

export function groupKey(connection: Groupable, rules: HostGroupRule[]) {
  return serverGroup(connection, rules).key;
}

export function sortServerGroups(
  groups: ServerGroup[],
  favoriteKeys: string[],
  order: string[],
): ServerGroup[] {
  const favorites = new Set(favoriteKeys);
  const positions = new Map(order.map((key, index) => [key, index]));
  return [...groups].sort((a, b) => {
    const favoriteDifference = Number(favorites.has(b.key)) - Number(favorites.has(a.key));
    if (favoriteDifference !== 0) return favoriteDifference;
    const positionA = positions.get(a.key) ?? Number.POSITIVE_INFINITY;
    const positionB = positions.get(b.key) ?? Number.POSITIVE_INFINITY;
    if (positionA !== positionB) return positionA - positionB;
    return a.label.localeCompare(b.label);
  });
}

export function connectionUser(connection: Pick<SavedConnection, "connectionString" | "kind">) {
  return connectionSummary(connection.connectionString, connection.kind).user;
}

export function connectionSearchText(connection: SavedConnection) {
  const endpoint = connectionSummary(connection.connectionString, connection.kind);
  return [
    connection.name,
    connection.kind,
    endpoint.host,
    endpoint.port,
    endpoint.user,
    endpoint.database,
    ...(connection.tags?.map((tag) => tag.name) ?? []),
    ...(connection.schemas ?? []),
  ]
    .join("\0")
    .toLowerCase();
}

export function matchesConnectionQuery(connection: SavedConnection, query: string) {
  const needle = query.trim().toLowerCase();
  return !needle || connectionSearchText(connection).includes(needle);
}

export function serverLabel(connection: Pick<SavedConnection, "connectionString" | "kind">) {
  return endpointLabel(connectionSummary(connection.connectionString, connection.kind));
}

export function serverKey(connection: Pick<SavedConnection, "connectionString" | "kind">) {
  return `${connection.kind}|${serverLabel(connection).toLowerCase()}`;
}

export function groupByServer<T extends Groupable = SavedConnection>(
  connections: T[],
  rules: HostGroupRule[] = [],
): ServerGroup<T>[] {
  const groups = new Map<string, ServerGroup<T>>();
  for (const connection of connections) {
    const host = serverGroup(connection, rules);
    const group = groups.get(host.key);
    if (group) group.connections.push(connection);
    else groups.set(host.key, { ...host, kind: connection.kind, connections: [connection] });
  }
  return [...groups.values()];
}

export function siblingConnections(
  connections: SavedConnection[],
  active: SavedConnection | null | undefined,
): SavedConnection[] {
  if (!active) return [];
  const key = serverKey(active);
  return connections.filter((entry) => entry.id !== active.id && serverKey(entry) === key);
}

export function plainRule({ team, mine, ...rule }: HostGroupRule): HostGroupRule {
  return rule;
}

export function ownRules(rules: HostGroupRule[]): HostGroupRule[] {
  return rules.flatMap((rule) => (rule.team ? (rule.mine ?? []) : plainRule(rule)));
}

export function withTeamRules(rules: HostGroupRule[], team: HostGroupRule[]): HostGroupRule[] {
  const own = new Map(ownRules(rules).map((rule) => [rule.id, rule]));
  const shared = team.map((rule) => {
    const mine = own.get(rule.id);
    own.delete(rule.id);
    return { ...plainRule(rule), team: true, ...(mine ? { mine } : {}) };
  });
  return [...own.values(), ...shared];
}
