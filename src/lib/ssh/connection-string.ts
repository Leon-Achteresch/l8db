import { isProfileConnection, parseProfileConnection } from "@/lib/connection-url/profile-pointer";
import {
  cloudAuthConnectionString,
  isReadOnlyConnection,
  type SavedConnection,
  useConnectionsStore,
  usesTunnel,
} from "@/lib/connections";
import { releaseConnectionPools } from "@/lib/db/admin";
import { registerReadOnlyResolver } from "@/lib/db/core";
import type { DatabaseKind } from "@/lib/db/providers";
import { isProductionLocked } from "@/lib/environments-core";
import { capabilitiesFor } from "@/lib/providers";
import { extractUrlPassword, injectUrlPassword, peekSecret } from "@/lib/secrets";

export function sshSecretAccount(connectionId: string): string {
  return `${connectionId}:ssh`;
}

export function rewriteHostPort(url: string, host: string, port: number): string {
  const scheme = url.indexOf("://");
  if (scheme < 0) return url;
  const prefix = url.slice(0, scheme + 3);
  const rest = url.slice(scheme + 3);
  const authEnd = rest.search(/[/?#]/);
  const end = authEnd < 0 ? rest.length : authEnd;
  const authority = rest.slice(0, end);
  const tail = rest.slice(end);
  const at = authority.lastIndexOf("@");
  const userinfo = at < 0 ? "" : `${authority.slice(0, at)}@`;
  return `${prefix}${userinfo}${host}:${port}${tail}`;
}

export function tunneledConnectionString(
  value: string,
  port: number,
  kind: DatabaseKind = "postgres",
): string {
  if (kind === "mongodb") {
    const rewritten = rewriteHostPort(value, "127.0.0.1", port);
    if (/[?&]directConnection=/i.test(rewritten)) return rewritten;
    const separator = rewritten.includes("?")
      ? "&"
      : /^[^:]+:\/\/[^/]*$/.test(rewritten)
        ? "/?"
        : "?";
    return `${rewritten}${separator}directConnection=true`;
  }
  if (kind !== "postgres") return rewriteHostPort(value, "127.0.0.1", port);
  const url = new URL(value);
  url.port = String(port);
  const params = url.search
    .slice(1)
    .split("&")
    .filter(
      (part) => part && !["hostaddr", "port"].includes(decodeURIComponent(part.split("=")[0])),
    );
  params.push("hostaddr=127.0.0.1");
  url.search = params.join("&");
  return url.toString();
}

export const READ_ONLY_OPTION = "-c default_transaction_read_only=on";

const READ_ONLY_PARAMS: Partial<Record<DatabaseKind, string>> = {
  mysql: "read_only=true",
  sqlite: "mode=ro",
  s3: "read_only=true",
  convex: "read_only=true",
};

export function readOnlyConnectionString(value: string, kind: DatabaseKind = "postgres"): string {
  const param = READ_ONLY_PARAMS[kind];
  if (param) {
    if (value.split(/[?&]/).includes(param)) return value;
    const params = kind === "sqlite" ? /\?[a-z_]+=[^?]*$/.test(value) : value.includes("?");
    return `${value}${params ? "&" : "?"}${param}`;
  }
  if (kind !== "postgres") return value;
  const query = value.indexOf("?");
  const base = query < 0 ? value : value.slice(0, query);
  const params: string[] = [];
  let options = "";
  for (const part of (query < 0 ? "" : value.slice(query + 1)).split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    if (decodeURIComponent(eq < 0 ? part : part.slice(0, eq)) !== "options") params.push(part);
    else if (eq >= 0)
      options = `${options} ${decodeURIComponent(part.slice(eq + 1).replace(/\+/g, " "))}`.trim();
  }
  if (!options.endsWith(READ_ONLY_OPTION)) options = `${options} ${READ_ONLY_OPTION}`.trim();
  params.push(`options=${encodeURIComponent(options)}`);
  return `${base}?${params.join("&")}`;
}

export function proxyUserConnectionString(
  value: string,
  connection: Pick<SavedConnection, "kind" | "proxyUser">,
): string {
  const user = connection.proxyUser?.trim();
  if (!user && !value.includes("proxy_user=")) return value;
  if (!capabilitiesFor(connection.kind).proxy_user) return value;
  const query = value.indexOf("?");
  const params = (query < 0 ? "" : value.slice(query + 1))
    .split("&")
    .filter((part) => part && decodeURIComponent(part.split("=")[0]) !== "proxy_user");
  if (user) params.push(`proxy_user=${encodeURIComponent(user)}`);
  const base = query < 0 ? value : value.slice(0, query);
  return params.length ? `${base}?${params.join("&")}` : base;
}

registerReadOnlyResolver((connectionString) => {
  const { connections, activeId } = useConnectionsStore.getState();
  if (typeof connectionString === "string") {
    const matches = connections.filter((entry) => {
      try {
        return effectiveConnectionString(entry) === connectionString;
      } catch {
        return false;
      }
    });
    if (matches.length) return matches.some(isReadOnlyConnection);
  }
  return isReadOnlyConnection(connections.find((entry) => entry.id === activeId));
});

const used = new WeakMap<SavedConnection, string>();

function stillUsed(value: string, keep: (entry: SavedConnection) => boolean): boolean {
  return useConnectionsStore.getState().connections.some((entry) => {
    if (!keep(entry)) return false;
    try {
      return resolveConnectionString(entry) === value;
    } catch {
      return false;
    }
  });
}

function release(value: string, keep: (entry: SavedConnection) => boolean = () => true) {
  if (stillUsed(value, keep)) return Promise.resolve();
  return releaseConnectionPools(value).catch(() => undefined);
}

export function effectiveConnectionString(connection: SavedConnection): string {
  const value = resolveConnectionString(connection);
  const previous = used.get(connection);
  if (previous !== value) {
    used.set(connection, value);
    if (previous !== undefined) void release(previous);
  }
  return value;
}

function resolvesTo(connection: SavedConnection, value: string): boolean {
  try {
    return effectiveConnectionString(connection) === value;
  } catch {
    return false;
  }
}

useConnectionsStore.subscribe((state, before) => {
  if (state.connections === before.connections) return;
  const current = new Map(state.connections.map((entry) => [entry.id, entry]));
  for (const old of before.connections) {
    const value = used.get(old);
    const next = current.get(old.id);
    if (value === undefined || next === old) continue;
    if (usesTunnel(old) && next?.tunnelPort !== old.tunnelPort) continue;
    if (!next || !resolvesTo(next, value)) void release(value);
  }
});

export async function releaseTemporaryConnections(): Promise<void> {
  const values = new Set(
    useConnectionsStore.getState().connections.flatMap((entry) => {
      const value = entry.temporary ? used.get(entry) : undefined;
      return value === undefined ? [] : [value];
    }),
  );
  await Promise.all([...values].map((value) => release(value, (entry) => !entry.temporary)));
}

function resolveConnectionString(connection: SavedConnection): string {
  if (isProfileConnection(connection.kind)) {
    const pointer = connection.connectionString.trim();
    parseProfileConnection(pointer, connection.kind);
    if (usesTunnel(connection))
      throw new Error("Netzwerkzugang für diese Verbindung wird im Profil verwaltet.");
    return pointer;
  }
  const cached = peekSecret(connection.id);
  const raw =
    cached && extractUrlPassword(connection.connectionString) === null
      ? injectUrlPassword(connection.connectionString, cached)
      : connection.connectionString;
  const serverReadOnly =
    capabilitiesFor(connection.kind).read_only_mode &&
    (isReadOnlyConnection(connection) || isProductionLocked(connection));
  const base = cloudAuthConnectionString(
    proxyUserConnectionString(
      serverReadOnly ? readOnlyConnectionString(raw, connection.kind) : raw,
      connection,
    ),
    connection,
  );
  if (!usesTunnel(connection)) return base;
  if (!connection.tunnelPort)
    throw new Error(
      connection.commandTunnel?.command
        ? "Befehls-Tunnel ist nicht verbunden. Bitte erneut verbinden."
        : connection.ssh?.host
          ? "SSH-Tunnel ist nicht verbunden. Bitte erneut verbinden."
          : "Proxy-Tunnel ist nicht verbunden. Bitte erneut verbinden.",
    );
  return tunneledConnectionString(base, connection.tunnelPort, connection.kind);
}
