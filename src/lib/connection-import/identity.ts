import type { NetworkProxy, SshConnection } from "@/lib/connections";
import type { DatabaseKind, EndpointIdentity } from "@/lib/db";

type SshIdentity = Pick<SshConnection, "host" | "port" | "user">;

function networkKey(ssh: SshIdentity | null | undefined, proxy: NetworkProxy | null | undefined) {
  const tunnel = ssh?.host ? `ssh:${ssh.host.toLowerCase()}:${ssh.port}:${ssh.user}` : "direct";
  const via = proxy?.host
    ? `proxy:${proxy.type}:${proxy.host.toLowerCase()}:${proxy.port}:${proxy.username ?? ""}`
    : "";
  return via ? `${tunnel}|${via}` : tunnel;
}

export function fileKey(path: string): string {
  return `file|${path.trim().replace(/^(sqlite|duckdb|file):(\/\/)?/i, "")}`;
}

const paramCollator = new Intl.Collator();

export function identityKey(
  kind: DatabaseKind,
  identity: EndpointIdentity,
  ssh?: SshIdentity | null,
  proxy?: NetworkProxy | null,
): string {
  const rawParams = identity.params;
  let params = "";
  if (rawParams.length === 1) {
    params = `${rawParams[0][0]}=${rawParams[0][1]}`;
  } else if (rawParams.length > 1) {
    const sorted = rawParams.slice().sort(([left], [right]) => paramCollator.compare(left, right));
    const parts = new Array<string>(sorted.length);
    for (let i = 0; i < sorted.length; i++) parts[i] = `${sorted[i][0]}=${sorted[i][1]}`;
    params = parts.join(",");
  }
  return `${kind}|${identity.transport}|${identity.host}|${identity.port ?? ""}|${identity.database}|${identity.schema}|${identity.user}|${networkKey(ssh, proxy)}|${params}`;
}
