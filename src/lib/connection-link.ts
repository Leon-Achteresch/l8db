import { CONNECTION_LINK_PREFIX } from "@/lib/connection-link-request";
import type { KubernetesTunnel } from "@/lib/db/admin";
import { decodeLinkBody } from "@/lib/shared-tabs";

export interface ConnectionLink {
  name: string;
  kind: "postgres";
  database: string;
  user: string;
  kubernetes: KubernetesTunnel;
}

type Value = Record<string, unknown>;

const isObject = (value: unknown): value is Value =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function text(value: Value, key: string, max = 200): string {
  const entry = value[key];
  if (typeof entry !== "string" || !entry.trim() || entry.length > max) throw new Error(key);
  return entry;
}

export async function parseConnectionLink(link: string): Promise<ConnectionLink | null> {
  if (!link.startsWith(CONNECTION_LINK_PREFIX)) return null;
  try {
    const value = await decodeLinkBody(link.slice(CONNECTION_LINK_PREFIX.length));
    if (!isObject(value) || value.v !== 1 || value.kind !== "postgres") return null;
    const target = value.kubernetes;
    if (!isObject(target) || !Number.isInteger(target.port)) return null;
    return {
      name: text(value, "name"),
      kind: value.kind,
      database: text(value, "database"),
      user: text(value, "user"),
      kubernetes: {
        cluster: text(target, "cluster"),
        server: text(target, "server", 500),
        ...(target.ca === undefined ? {} : { ca: text(target, "ca", 16_000) }),
        issuer: text(target, "issuer", 500),
        clientId: text(target, "clientId"),
        namespace: text(target, "namespace"),
        service: text(target, "service"),
        port: Number(target.port),
      },
    };
  } catch {
    return null;
  }
}
