import { invoke } from "@tauri-apps/api/core";
import type { SavedConnection } from "@/lib/connections";
import { useConnectionsStore, usesTunnel } from "@/lib/connections";
import type { DatabaseKind } from "@/lib/db";
import { connectionEnvironment } from "@/lib/environments-core";
import type { MaskRule } from "@/lib/masking";
import { useOrganizationStore } from "@/lib/organization-state";
import { scrubUrlPassword } from "@/lib/secrets";

export type RedactRule = MaskRule;

export interface Redaction {
  columns: RedactRule[];
  values: RedactRule[];
  replacement: string;
}

export interface McpConnection {
  id: string;
  name: string;
  kind: DatabaseKind;
  connectionString: string;
  schemas: string[];
  ssh: boolean;
  exposed: boolean;
  readOnly: boolean;
  allowDdl: boolean;
  allowScripts: boolean;
  redactColumns: string[];
  maskRules: MaskRule[];
  environment: string | null;
  allowProductionWrites: boolean;
}

export interface McpConfig {
  enabled: boolean;
  maxRows: number;
  maxCellChars: number;
  maxChars: number;
  queryTimeout: number;
  redaction: Redaction;
  connections: McpConnection[];
  workflows: boolean;
  testViews: boolean;
  autoIssueReports: boolean;
  autoImprovementReports: boolean;
}

export interface McpClient {
  id: string;
  name: string;
  configPath: string;
  installed: boolean;
  registered: boolean;
  lastSeen: number | null;
}

export interface McpAuditEntry {
  ts: string;
  connection: string;
  tool: string;
  sql: string;
  ok: boolean;
  ms: number;
  error?: string | null;
}

export const MCP_SQL_KINDS: DatabaseKind[] = [
  "postgres",
  "mysql",
  "sqlite",
  "mssql",
  "clickhouse",
  "oracle",
  "cassandra",
  "duckdb",
  "odbc",
  "dynamodb",
  "athena",
  "bigquery",
  "snowflake",
  "mongodb",
  "redis",
  "sqlite_http",
  "elasticsearch",
  "influxdb",
  "s3",
];

export function mcpSupported(
  connection: Pick<SavedConnection, "kind" | "ssh" | "proxy" | "commandTunnel">,
): string | null {
  if (connection.commandTunnel?.command) return "Befehls-Tunnel werden vom MCP nicht unterstützt";
  if (connection.ssh?.host) return "SSH-Tunnel werden vom MCP nicht unterstützt";
  if (connection.proxy?.host) return "Proxy-Verbindungen werden vom MCP nicht unterstützt";
  if (!MCP_SQL_KINDS.includes(connection.kind))
    return "Datenbanktyp wird vom MCP nicht unterstützt";
  return null;
}

export function mcpConnectionUnsupported(connection: McpConnection): string | null {
  if (connection.ssh) return "SSH-Tunnel nicht unterstützt";
  if (!MCP_SQL_KINDS.includes(connection.kind))
    return "Datenbanktyp wird vom MCP nicht unterstützt";
  return null;
}

export function mergeMcpConnections(
  saved: SavedConnection[],
  existing: McpConnection[],
): McpConnection[] {
  const byId = new Map(existing.map((entry) => [entry.id, entry]));
  return saved.map((connection) => {
    const previous = byId.get(connection.id);
    return {
      id: connection.id,
      name: connection.name,
      kind: connection.kind,
      connectionString: scrubUrlPassword(connection.connectionString),
      schemas: connection.kind === "mongodb" ? [] : (connection.schemas ?? []),
      ssh: usesTunnel(connection),
      exposed: previous?.exposed ?? false,
      readOnly: connection.readOnly || (previous?.readOnly ?? true),
      allowDdl: previous?.allowDdl ?? false,
      allowScripts: previous?.allowScripts ?? false,
      redactColumns: previous?.redactColumns ?? [],
      maskRules: connection.maskRules ?? [],
      environment: connectionEnvironment(connection),
      allowProductionWrites: previous?.allowProductionWrites ?? false,
    };
  });
}

export function sameMcpConnections(a: McpConnection[], b: McpConnection[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function loadMcpConfig(): Promise<McpConfig> {
  return invoke("mcp_config");
}

export function saveMcpConfig(config: McpConfig): Promise<void> {
  return invoke("mcp_save_config", { config });
}

export function defaultRedaction(): Promise<Redaction> {
  return invoke("mcp_default_redaction");
}

export function listMcpClients(): Promise<McpClient[]> {
  return invoke("mcp_clients");
}

export function registerMcpClient(id: string, on: boolean): Promise<McpClient[]> {
  return invoke("mcp_register", { id, on });
}

export function mcpServerCommand(): Promise<string> {
  return invoke("mcp_server_command");
}

export function redactPreview(config: McpConfig, column: string, text: string): Promise<string> {
  return invoke("mcp_redact_preview", { config, column, text });
}

export function mcpAuditTail(lines = 50): Promise<McpAuditEntry[]> {
  return invoke("mcp_audit_tail", { lines });
}

export function onMcpAuditChanged(changed: () => void): () => void {
  let stopped = false;
  let unlisten: (() => void) | undefined;
  void import("@tauri-apps/api/event")
    .then(({ listen }) => listen("mcp-audit-changed", changed))
    .then((stop) => {
      if (stopped) stop();
      else unlisten = stop;
    })
    .catch(() => undefined);
  return () => {
    stopped = true;
    unlisten?.();
  };
}

export function clearMcpAudit(): Promise<void> {
  return invoke("mcp_clear_audit");
}

export async function syncMcpConfig(): Promise<McpConfig> {
  const config = await loadMcpConfig();
  const merged = mergeMcpConnections(
    useConnectionsStore.getState().connections,
    config.connections,
  );
  if (sameMcpConnections(merged, config.connections)) return config;
  const next = { ...config, connections: merged };
  await saveMcpConfig(next);
  return next;
}

export const MCP_SYNC_DEBOUNCE_MS = 500;

let syncing = false;

export function initMcpSync(): void {
  if (syncing) return;
  syncing = true;
  void syncMcpConfig().catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void syncMcpConfig().catch(() => undefined);
    }, MCP_SYNC_DEBOUNCE_MS);
  };
  let { connections: last, hostGroupRules: rules } = useConnectionsStore.getState();
  useConnectionsStore.subscribe((state) => {
    if (state.connections === last && state.hostGroupRules === rules) return;
    last = state.connections;
    rules = state.hostGroupRules;
    schedule();
  });
  let exempt = useOrganizationStore.getState().policy?.ignoreProduction;
  useOrganizationStore.subscribe((state) => {
    if (state.policy?.ignoreProduction === exempt) return;
    exempt = state.policy?.ignoreProduction;
    schedule();
  });
}
