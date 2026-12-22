import { isProfileConnection, parseProfileConnection } from "@/lib/connection-url/profile-pointer";
import {
  type CloudAuth,
  createConnectionId,
  type NetworkProxy,
  type SavedConnection,
  type SshAuth,
  type SshJumpHost,
} from "@/lib/connections";
import type { DatabaseKind, SslMode } from "@/lib/db";
import { MASK_MODES, type MaskRule } from "@/lib/masking";
import { isSqlDeveloperExport, parseSqlDeveloperExport } from "@/lib/sqldeveloper-import";
import { isToadExport, parseToadExport } from "@/lib/toad-import";
import { stripConnectionSecrets } from "./export";
import { toCandidate } from "./resolve";
import {
  CONNECTION_EXPORT_FORMAT,
  CONNECTION_EXPORT_VERSION,
  ENVIRONMENTS,
  type ExportedConnection,
  type ExportedSsh,
  KINDS,
  SSL_MODES,
  TEXT_FIELDS,
} from "./types";

export type DuplicateStrategy = "skip" | "copy";

export interface ImportCandidate {
  index: number;
  profile: ExportedConnection | null;
  label: string;
  error: string | null;
  duplicateOf: SavedConnection | null;
}

export interface ParsedConnectionImport {
  candidates: ImportCandidate[];
  error: string | null;
  source: "l8db" | "toad" | "sqldeveloper";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSsh(value: unknown): ExportedSsh | null | string {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return "SSH-Konfiguration ist kein Objekt.";
  const host = typeof value.host === "string" ? value.host : "";
  if (!host) return null;
  const port = Number(value.port ?? 22);
  const remotePort = Number(value.remotePort ?? 0);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return "SSH-Port ist ungültig.";
  if (!Number.isInteger(remotePort) || remotePort <= 0 || remotePort > 65535)
    return "SSH-Zielport ist ungültig.";
  const jumpHosts: SshJumpHost[] = [];
  for (const entry of Array.isArray(value.jumpHosts) ? value.jumpHosts : []) {
    const jump = parseJumpHost(entry);
    if (typeof jump === "string") return jump;
    jumpHosts.push(jump);
  }
  return {
    host,
    port,
    user: typeof value.user === "string" ? value.user : "",
    ...parseAuth(value),
    ...(jumpHosts.length ? { jumpHosts } : {}),
    remoteHost: typeof value.remoteHost === "string" ? value.remoteHost : "",
    remotePort,
  };
}

function parseAuth(value: Record<string, unknown>) {
  const auth: SshAuth =
    value.auth === "password" ? "password" : value.auth === "agent" ? "agent" : "key";
  const agentSocket = typeof value.agentSocket === "string" ? value.agentSocket : "";
  return {
    auth,
    keyFile: typeof value.keyFile === "string" ? value.keyFile : "",
    ...(auth === "agent" && agentSocket ? { agentSocket } : {}),
  };
}

function validPort(value: unknown, fallback: number): number | null {
  const port = Number(value ?? fallback);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}

function parseJumpHost(value: unknown): SshJumpHost | string {
  if (!isRecord(value) || typeof value.host !== "string" || !value.host)
    return "Sprung-Host ist ungültig.";
  const port = validPort(value.port, 22);
  if (port === null) return "Port eines Sprung-Hosts ist ungültig.";
  return {
    host: value.host,
    port,
    user: typeof value.user === "string" ? value.user : "",
    ...parseAuth(value),
  };
}

function parseProxy(value: unknown): NetworkProxy | null | string {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return "Proxy-Konfiguration ist kein Objekt.";
  const host = typeof value.host === "string" ? value.host : "";
  if (!host) return null;
  const port = validPort(value.port, 1080);
  if (port === null) return "Proxy-Port ist ungültig.";
  const username = typeof value.username === "string" ? value.username : "";
  return {
    type: value.type === "http" ? "http" : "socks5",
    host,
    port,
    ...(username ? { username } : {}),
  };
}

function parseMaskRules(value: unknown[]): MaskRule[] {
  return value
    .filter(isRecord)
    .filter(
      (rule) =>
        typeof rule.name === "string" &&
        typeof rule.pattern === "string" &&
        rule.pattern.trim().length > 0,
    )
    .map((rule) => ({
      name: String(rule.name),
      pattern: String(rule.pattern),
      enabled: rule.enabled !== false,
      mask: MASK_MODES.find((mode) => mode.value === rule.mask)?.value ?? null,
    }));
}

function parseSafety(value: Record<string, unknown>): Partial<ExportedConnection> {
  return {
    ...(Object.hasOwn(value, "environment")
      ? {
          environment:
            ENVIRONMENTS.find((environment) => environment === value.environment) ?? null,
        }
      : {}),
    ...(typeof value.readOnly === "boolean" ? { readOnly: value.readOnly } : {}),
    ...(Array.isArray(value.maskRules) ? { maskRules: parseMaskRules(value.maskRules) } : {}),
  };
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

function optionalText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function parseCloudAuth(value: unknown): CloudAuth | null {
  if (
    !isRecord(value) ||
    (value.mode !== "aws_iam" && value.mode !== "entra" && value.mode !== "supabase")
  )
    return null;
  return {
    mode: value.mode,
    awsProfile: optionalText(value.awsProfile),
    awsRegion: optionalText(value.awsRegion),
    tenant: optionalText(value.tenant),
  };
}

function parseDetails(value: Record<string, unknown>): Partial<ExportedConnection> {
  const cloudAuth = parseCloudAuth(value.cloudAuth);
  const proxyUser = optionalText(value.proxyUser);
  const details: Partial<ExportedConnection> = {
    ...(cloudAuth ? { cloudAuth } : {}),
    ...(proxyUser ? { proxyUser } : {}),
    ...(value.dateFormat === "de" ? { dateFormat: "de" } : {}),
    ...(value.commandTunnelOmitted === true ? { commandTunnelOmitted: true } : {}),
  };
  for (const key of TEXT_FIELDS) {
    const text = optionalText(value[key]);
    if (text) details[key] = text;
  }
  return details;
}

function parseProfile(value: unknown): ExportedConnection | string {
  if (!isRecord(value)) return "Eintrag ist kein Objekt.";
  const name = typeof value.name === "string" ? value.name.trim() : "";
  if (!name) return "Name fehlt.";
  const kind = value.kind;
  if (typeof kind !== "string" || !KINDS.includes(kind as DatabaseKind))
    return `Unbekannter Datenbanktyp „${String(kind)}“.`;
  const connectionString =
    typeof value.connectionString === "string" ? value.connectionString.trim() : "";
  if (!connectionString) return "Verbindungsparameter fehlen.";
  if (isProfileConnection(kind as DatabaseKind)) {
    try {
      parseProfileConnection(connectionString, kind as DatabaseKind);
    } catch (error) {
      return error instanceof Error ? error.message : "Ungültiger Profilverweis.";
    }
    if (
      value.ssh ||
      value.proxy ||
      value.cloudAuth ||
      value.proxyUser ||
      value.commandTunnelOmitted
    )
      return "Profilverbindungen verwalten Netzwerk und Zugangsdaten in ihrem Profil.";
  }
  const sslMode =
    typeof value.sslMode === "string" && SSL_MODES.includes(value.sslMode as SslMode)
      ? (value.sslMode as SslMode)
      : "prefer";
  const ssh = parseSsh(value.ssh);
  if (typeof ssh === "string") return ssh;
  const proxy = parseProxy(value.proxy);
  if (typeof proxy === "string") return proxy;
  const tags = Array.isArray(value.tags)
    ? value.tags
        .filter(isRecord)
        .filter((tag) => typeof tag.name === "string" && tag.name.trim().length > 0)
        .map((tag) => ({
          name: String(tag.name).trim(),
          color: typeof tag.color === "string" ? tag.color : "#64748b",
        }))
    : [];
  return {
    id: typeof value.id === "string" && SAFE_ID.test(value.id) ? value.id : createConnectionId(),
    name,
    kind: kind as DatabaseKind,
    connectionString: stripConnectionSecrets(connectionString),
    sslMode,
    ssh,
    ...(proxy ? { proxy } : {}),
    tags,
    favorite: value.favorite === true,
    color: typeof value.color === "string" && value.color ? value.color : null,
    schemas: Array.isArray(value.schemas)
      ? value.schemas.filter((entry): entry is string => typeof entry === "string" && entry !== "")
      : null,
    showSingleSchemaSwitcher: value.showSingleSchemaSwitcher !== false,
    ...parseSafety(value),
    ...(kind === "spacetimedb" ? { readOnly: true } : {}),
    ...parseDetails(value),
  };
}

export function findDuplicate(
  profile: ExportedConnection,
  existing: SavedConnection[],
): SavedConnection | null {
  return (
    existing.find((connection) => connection.id === profile.id) ??
    existing.find(
      (connection) =>
        connection.name === profile.name &&
        connection.kind === profile.kind &&
        stripConnectionSecrets(connection.connectionString) === profile.connectionString,
    ) ??
    null
  );
}

export function parseConnectionImport(
  text: string,
  existing: SavedConnection[],
): ParsedConnectionImport {
  if (isToadExport(text)) {
    const candidates = parseToadExport(text).map((parsed, index) =>
      toCandidate(parsed, index, `Eintrag ${index + 1}`, existing),
    );
    return { candidates, error: null, source: "toad" };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {
      candidates: [],
      error: "Die Datei enthält weder gültiges JSON noch einen Toad-Export.",
      source: "l8db",
    };
  }
  if (isSqlDeveloperExport(raw)) {
    const candidates = parseSqlDeveloperExport(raw).map((parsed, index) =>
      toCandidate(parsed, index, `Eintrag ${index + 1}`, existing),
    );
    return { candidates, error: null, source: "sqldeveloper" };
  }
  if (!isRecord(raw))
    return { candidates: [], error: "Die Datei hat kein bekanntes Format.", source: "l8db" };
  if (raw.format !== CONNECTION_EXPORT_FORMAT)
    return {
      candidates: [],
      error: "Die Datei ist kein l8db-Verbindungsexport.",
      source: "l8db",
    };
  if (typeof raw.version !== "number" || raw.version > CONNECTION_EXPORT_VERSION)
    return {
      candidates: [],
      error: `Exportversion ${String(raw.version)} wird nicht unterstützt (maximal ${CONNECTION_EXPORT_VERSION}).`,
      source: "l8db",
    };
  if (!Array.isArray(raw.connections))
    return { candidates: [], error: "Die Datei enthält keine Verbindungsliste.", source: "l8db" };
  const seen = new Set<string>();
  const candidates: ImportCandidate[] = raw.connections.map((entry, index) => {
    const parsed = parseProfile(entry);
    if (typeof parsed !== "string") {
      if (seen.has(parsed.id)) parsed.id = createConnectionId();
      seen.add(parsed.id);
    }
    return toCandidate(
      parsed,
      index,
      isRecord(entry) && typeof entry.name === "string" && entry.name
        ? entry.name
        : `Eintrag ${index + 1}`,
      existing,
    );
  });
  return { candidates, error: null, source: "l8db" };
}
