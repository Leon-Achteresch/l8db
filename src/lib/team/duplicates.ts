import { oracleConnectString, parseConnectionUrl } from "@/lib/connection-url";
import { multiHostUrl } from "@/lib/connection-url/parse";
import type { SavedConnection } from "@/lib/connections/types";
import { providerForKind } from "@/lib/providers";
import { withoutPassword } from "./merge";

export interface TeamDuplicate {
  own: SavedConnection;
  team: SavedConnection;
}

const TARGET_PARAMS = new Set([
  "database",
  "dbname",
  "db",
  "initialcatalog",
  "catalog",
  "schema",
  "service",
  "servicename",
  "sid",
  "warehouse",
  "role",
  "account",
  "project",
  "projectid",
  "dataset",
  "region",
  "keyspace",
  "authsource",
  "replicaset",
  "instance",
  "instancename",
  "workgroup",
]);

const lower = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase() : null);

function endpoint(host: string, port: number | null): string {
  const text = host.trim().toLowerCase().replace(/\.$/, "");
  return /:\d+$/.test(text) && !/^\[[^\]]*\]$/.test(text) ? text : `${text}:${port ?? ""}`;
}

function hop(value: unknown): unknown {
  if (!value || typeof value !== "object") return null;
  const entry = value as Record<string, unknown>;
  return [lower(entry.host), entry.port ?? null, entry.user ?? null];
}

function network(connection: SavedConnection): unknown {
  const ssh = connection.ssh;
  const proxy = connection.proxy;
  return [
    ssh ? [hop(ssh), lower(ssh.remoteHost), ssh.remotePort, (ssh.jumpHosts ?? []).map(hop)] : null,
    proxy ? [proxy.type, lower(proxy.host), proxy.port] : null,
    connection.commandTunnel?.command?.trim() || null,
    connection.proxyUser?.trim() || null,
    connection.cloudAuth?.mode ?? null,
  ];
}

export function teamTargetKey(connection: SavedConnection): string {
  const port = providerForKind(connection.kind)?.default_port ?? null;
  let target: unknown;
  try {
    const url = parseConnectionUrl(connection.connectionString, connection.kind);
    const hosts = multiHostUrl(connection.connectionString)?.hosts ?? [url.host];
    const params = [...url.searchParams]
      .map(([key, value]) => [key.toLowerCase().replace(/[\s_-]/g, ""), value] as const)
      .filter(([key]) => TARGET_PARAMS.has(key))
      .sort(([a], [b]) => a.localeCompare(b));
    target = [
      url.protocol.toLowerCase().includes("+srv"),
      hosts.map((host) => endpoint(host, port)),
      decodeURIComponent(url.username),
      decodeURIComponent(url.pathname.replace(/^\/+|\/+$/g, "")),
      connection.kind === "oracle" ? oracleConnectString(url) : null,
      params,
    ];
  } catch {
    target = withoutPassword(connection.connectionString).trim();
  }
  return JSON.stringify([connection.kind, target, network(connection)]);
}

export function findTeamDuplicates(connections: SavedConnection[]): TeamDuplicate[] {
  const own = connections.filter(
    (connection) => !connection.team && !connection.temporary && !connection.vault,
  );
  if (own.length === connections.length || !own.length) return [];
  const teams = new Map<string, SavedConnection | null>();
  for (const connection of connections) {
    if (!connection.team) continue;
    const key = teamTargetKey(connection);
    teams.set(key, teams.has(key) ? null : connection);
  }
  const duplicates: TeamDuplicate[] = [];
  for (const connection of own) {
    const team = teams.get(teamTargetKey(connection));
    if (team && (!connection.readOnly || team.readOnly)) duplicates.push({ own: connection, team });
  }
  return duplicates;
}
