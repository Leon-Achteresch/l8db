import type {
  CloudAuth,
  ConnectionEnvironment,
  ConnectionTag,
  NetworkProxy,
  SshAuth,
  SshJumpHost,
} from "@/lib/connections";
import type { DatabaseKind, SslMode } from "@/lib/db";
import type { MaskRule } from "@/lib/masking";

export const CONNECTION_EXPORT_FORMAT = "l8db-connections";

export const CONNECTION_EXPORT_VERSION = 1;

const KIND_SET: Record<DatabaseKind, true> = {
  jdbc: true,
  workspace: true,
  spacetimedb: true,
  convex: true,
  postgres: true,
  mysql: true,
  sqlite: true,
  mssql: true,
  clickhouse: true,
  mongodb: true,
  redis: true,
  oracle: true,
  cassandra: true,
  duckdb: true,
  odbc: true,
  elasticsearch: true,
  influxdb: true,
  sqlite_http: true,
  dynamodb: true,
  athena: true,
  bigquery: true,
  snowflake: true,
  s3: true,
};

export const KINDS = Object.keys(KIND_SET) as DatabaseKind[];

export const SSL_MODES: SslMode[] = ["disable", "prefer", "require", "verify-ca", "verify-full"];

export const ENVIRONMENTS: ConnectionEnvironment[] = [
  "development",
  "test",
  "staging",
  "production",
];

export const SECRET_PARAM =
  /^(password|passwd|pwd|pass|token|secret|api[_-]?key|api[_-]?token|access[_-]?key|secret[_-]?key|auth[_-]?token|credential[s]?|sslpassword|ssl[_-]?key[_-]?password|passphrase)$/i;

export const TEXT_FIELDS = ["description", "owner", "contact", "runbook"] as const;

export interface ExportedSsh {
  host: string;
  port: number;
  user: string;
  auth: SshAuth;
  keyFile: string;
  agentSocket?: string;
  jumpHosts?: SshJumpHost[];
  remoteHost: string;
  remotePort: number;
}

export interface ExportedConnection {
  id: string;
  name: string;
  kind: DatabaseKind;
  connectionString: string;
  sslMode: SslMode;
  ssh: ExportedSsh | null;
  proxy?: NetworkProxy | null;
  tags: ConnectionTag[];
  favorite: boolean;
  color: string | null;
  schemas: string[] | null;
  showSingleSchemaSwitcher: boolean;
  environment?: ConnectionEnvironment | null;
  readOnly?: boolean;
  maskRules?: MaskRule[];
  cloudAuth?: CloudAuth | null;
  proxyUser?: string;
  dateFormat?: "de";
  description?: string;
  owner?: string;
  contact?: string;
  runbook?: string;
  commandTunnelOmitted?: boolean;
}

export interface ConnectionExportFile {
  format: typeof CONNECTION_EXPORT_FORMAT;
  version: number;
  exportedAt: string;
  connections: ExportedConnection[];
}
