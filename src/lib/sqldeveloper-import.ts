import { type ExportedConnection, stripConnectionSecrets } from "@/lib/connection-export";
import { oracleKeyValueToUrl } from "@/lib/connection-url";
import { createConnectionId } from "@/lib/connections";

interface Entry {
  name?: unknown;
  info?: Record<string, unknown>;
}

function entries(raw: unknown): Entry[] | null {
  const list = (raw as { connections?: unknown } | null)?.connections;
  if (!Array.isArray(list) || (raw as { format?: unknown }).format !== undefined) return null;
  return list.every((entry) => entry && typeof entry.info === "object" && entry.info !== null)
    ? list
    : null;
}

export function isSqlDeveloperExport(raw: unknown): boolean {
  return Boolean(entries(raw)?.length);
}

export function parseSqlDeveloperExport(raw: unknown): Array<ExportedConnection | string> {
  return (entries(raw) ?? []).map(({ name, info = {} }) => {
    const text = (key: string) => (typeof info[key] === "string" ? (info[key] as string) : "");
    const label = typeof name === "string" && name ? name : text("ConnName") || "?";
    const port = String(info.port ?? "") || "1521";
    const host = text("hostname");
    const service = text("serviceName");
    const sid = text("sid");
    const alias = /tns/i.test(text("OracleConnectionType")) ? text("customUrl") : "";
    const user = text("user");
    if (!user) return `${label}: Benutzer fehlt.`;
    if (!alias && !(host && (service || sid))) return `${label}: Adresse fehlt.`;
    try {
      const source = alias || `${host}:${port}/${service || sid}`;
      const url = new URL(oracleKeyValueToUrl(`User Id=${user};Data Source=${source}`));
      if (!alias && !service) {
        url.pathname = "/";
        url.searchParams.set("sid", sid);
      }
      const role = text("role").toUpperCase();
      if (role.startsWith("SYS")) url.searchParams.set("privilege", role);
      return {
        id: createConnectionId(),
        name: label,
        kind: "oracle",
        connectionString: stripConnectionSecrets(url.toString()),
        sslMode: "prefer",
        ssh: null,
        tags: [],
        favorite: false,
        color: null,
        schemas: null,
        showSingleSchemaSwitcher: true,
      };
    } catch (caught) {
      return `${label}: ${caught instanceof Error ? caught.message : String(caught)}`;
    }
  });
}
