import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { type PlsqlWarningRules, useSettingsStore } from "@/lib/settings";
import { requestSqlConfirmation } from "@/lib/sql-confirmation";
import {
  finishTask,
  isTaskActive,
  type StuckReason,
  startTask,
  updateTask,
  useTasksStore,
} from "@/lib/tasks";
import {
  recordDatabaseOperation,
  traceCommand,
  USAGE_COMMANDS,
  usageOutcome,
} from "@/lib/telemetry";
import type { TableExportProgress, TableExportRequest } from "./columns";
import type { DatabaseKind } from "./providers";

export interface QueryExecutionOptions {
  jobId?: string;
  onJob?: (id: string) => void;
  confirmed?: boolean;
  track?: boolean;
  session?: string;
  pooled?: boolean;
  queryTimeout?: number;
  noTimeLimit?: boolean;
  germanFormat?: true;
  maxRows?: number;
  connectionId?: string;
}

const SQL_COMMANDS = new Set([
  "execute_query",
  "execute_query_with_params",
  "execute_in_transaction",
  "execute_in_transaction_with_params",
  "execute_script",
  "execute_with_binds",
]);
const CONFIGURED_COMMANDS = new Set([
  ...SQL_COMMANDS,
  "explain_query",
  "preview_dml",
  "test_connection_string",
  "list_databases",
  "list_schemas",
  "list_tables",
  "list_views",
  "list_functions",
  "list_procedures",
  "search_columns",
  "search_source",
  "fetch_table_rows",
  "count_table_rows",
  "count_table_rows_capped",
  "begin_transaction",
  "preview_row_changes",
  "open_ssh_tunnel",
  "open_proxy_tunnel",
  "csv_import",
  "copy_table_to_connection",
  "run_transfer",
  "datagen_run",
]);

const WRITE_COMMANDS = new Set([
  "branching_run",
  "branching_update",
  "versioning_run",
  "versioning_run_fleet",
  "versioning_run_seed",
  "debug_launch",
  "debug_action",
  "add_column",
  "apply_row_changes_in_transaction",
  "alter_column",
  "alter_role",
  "alter_sequence",
  "apply_constraint_change",
  "apply_principal_change",
  "attach_partition",
  "begin_transaction",
  "cancel_session",
  "compile_object",
  "compile_invalid_objects",
  "create_materialized_view",
  "create_policy",
  "create_publication",
  "create_role",
  "create_schema",
  "create_subscription",
  "create_table",
  "csv_import",
  "datagen_run",
  "delete_row_in_transaction",
  "detach_partition",
  "drop_column",
  "drop_materialized_view",
  "drop_policy",
  "drop_publication",
  "drop_role",
  "drop_schema",
  "drop_subscription",
  "drop_table",
  "duplicate_row_in_transaction",
  "execute_in_transaction",
  "copy_schema_table_data",
  "copy_table_to_connection",
  "run_transfer",
  "execute_object_ddl",
  "execute_schema_object_copy",
  "execute_in_transaction_with_params",
  "insert_row_in_transaction",
  "install_extension",
  "modify_privilege",
  "refresh_materialized_view",
  "run_restore",
  "run_scheduler_job",
  "set_scheduler_job_enabled",
  "set_table_rls",
  "terminate_session",
  "truncate_table",
  "uninstall_extension",
  "update_row",
  "update_row_in_transaction",
  "update_view_definition",
  "s3_create_bucket",
  "s3_delete_bucket",
  "s3_put_object_text",
  "s3_create_folder",
  "s3_delete_objects",
  "s3_delete_prefix",
  "s3_copy_objects",
  "s3_rename_object",
  "s3_restore_version",
  "s3_update_object_properties",
  "s3_put_config",
  "s3_delete_config",
  "s3_abort_multipart_upload",
  "s3_upload",
]);

export const READ_ONLY_MESSAGE =
  "Lesemodus: Diese Verbindung ist schreibgeschützt. Modus in den Verbindungseinstellungen ändern und neu verbinden.";

let readOnlyResolver: (connectionString?: unknown) => boolean = () => false;

export function registerReadOnlyResolver(
  resolver: (connectionString?: unknown) => boolean,
): (connectionString?: unknown) => boolean {
  const previous = readOnlyResolver;
  readOnlyResolver = resolver;
  return previous;
}

export function isReadOnlyActive(connectionString?: unknown): boolean {
  try {
    return readOnlyResolver(connectionString);
  } catch {
    return false;
  }
}

function runsSql(command: string, args?: Record<string, unknown>): boolean {
  return SQL_COMMANDS.has(command) || (command === "explain_query" && args?.analyze === true);
}

const TASK_TITLES: Record<string, string> = {
  export_table_csv: "CSV-Export",
  install_driver: "Treiberinstallation",
  repair_driver: "Treiberreparatur",
  execute_schema_object_copy: "Schema-Struktur kopieren",
  copy_schema_table_data: "Tabellendaten kopieren",
};

let opCtxMod: typeof import("@/lib/operation-context") | undefined;
let connectionsMod: typeof import("@/lib/connections") | undefined;
let connectionsStoreMod: typeof import("@/lib/connections/store") | undefined;
let environmentsMod: typeof import("@/lib/environments") | undefined;
let providersMod: typeof import("@/lib/providers") | undefined;
let sqlSafetyMod: typeof import("@/lib/sql-safety") | undefined;

function loadOpCtx() {
  return opCtxMod ? opCtxMod : import("@/lib/operation-context").then((m) => (opCtxMod = m));
}
function loadConnections() {
  return connectionsMod
    ? connectionsMod
    : import("@/lib/connections").then((m) => (connectionsMod = m));
}
function loadConnectionsStore() {
  return connectionsStoreMod
    ? connectionsStoreMod
    : import("@/lib/connections/store").then((m) => (connectionsStoreMod = m));
}
function loadEnvironments() {
  return environmentsMod
    ? environmentsMod
    : import("@/lib/environments").then((m) => (environmentsMod = m));
}
function loadProviders() {
  return providersMod ? providersMod : import("@/lib/providers").then((m) => (providersMod = m));
}
function loadSqlSafety() {
  return sqlSafetyMod ? sqlSafetyMod : import("@/lib/sql-safety").then((m) => (sqlSafetyMod = m));
}

function nestedConnectionString(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const connection = (value as { connection?: { connectionString?: unknown } }).connection;
  return typeof connection?.connectionString === "string" ? connection.connectionString : undefined;
}

function guardTargets(args: Record<string, unknown>): Record<string, unknown>[] {
  if (!args.request && !args.requests) return [args];
  const nested = [
    nestedConnectionString(args.request),
    ...(Array.isArray(args.requests) ? args.requests.map(nestedConnectionString) : []),
  ].filter((value): value is string => Boolean(value) && value !== args.connectionString);
  return nested.length === 0
    ? [args]
    : [args, ...nested.map((connectionString) => ({ ...args, connectionString }))];
}

async function readOnlyGuard(args: Record<string, unknown>): Promise<void> {
  const { operationConnections } = opCtxMod ?? (await loadOpCtx());
  const { isReadOnlyConnection } = connectionsMod ?? (await loadConnections());
  if (!args.request && !args.requests) {
    if (operationConnections(args, "exact").some(isReadOnlyConnection)) {
      throw new Error(READ_ONLY_MESSAGE);
    }
    return;
  }
  const targets = guardTargets(args);
  if (
    targets.some(
      (target) =>
        (target !== args && isReadOnlyActive(target.connectionString)) ||
        operationConnections(target, "exact").some(isReadOnlyConnection),
    )
  )
    throw new Error(READ_ONLY_MESSAGE);
}

async function productionGuard(command: string, args: Record<string, unknown>): Promise<void> {
  const sqlCommand = runsSql(command, args);
  const { operationConnections } = opCtxMod ?? (await loadOpCtx());
  const { productionWriteBlock } = environmentsMod ?? (await loadEnvironments());
  const sql = sqlCommand ? String(args.sql ?? "") : null;
  if (!args.request && !args.requests) {
    const connections = operationConnections(args);
    for (let i = 0; i < connections.length; i++) {
      const message = productionWriteBlock(connections[i], sql);
      if (message) throw new Error(message);
    }
    return;
  }
  for (const target of guardTargets(args)) {
    for (const connection of operationConnections(target)) {
      const message = productionWriteBlock(connection, sql);
      if (message) throw new Error(message);
    }
  }
}

export async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!Object.hasOwn(USAGE_COMMANDS, command)) return invokeCommand<T>(command, args);
  const started = performance.now();
  let failure: unknown;
  let failed = false;
  try {
    return await invokeCommand<T>(command, args);
  } catch (error) {
    failed = true;
    failure = error;
    throw error;
  } finally {
    recordDatabaseOperation(
      command,
      args?.kind,
      failed ? usageOutcome(failure ?? "unknown") : "ok",
      performance.now() - started,
    );
  }
}

async function invokeCommand<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const isWrite = WRITE_COMMANDS.has(command);
  if (isWrite && isReadOnlyActive(args?.connectionString)) throw new Error(READ_ONLY_MESSAGE);
  const isSql = runsSql(command, args);
  if (isSql) {
    const { operationConnections } = opCtxMod ?? (await loadOpCtx());
    const { isReadOnlyConnection } = connectionsMod ?? (await loadConnections());
    const connection = operationConnections(args ?? {}, "exact").find(isReadOnlyConnection);
    if (connection || isReadOnlyActive(args?.connectionString)) {
      const kind = connection?.kind ?? args?.kind;
      const sql = String(args?.sql ?? "");
      const { writesData } = sqlSafetyMod ?? (await loadSqlSafety());
      if (writesData(sql, String(kind))) throw new Error(READ_ONLY_MESSAGE);
      await tauriInvoke("validate_read_query", { kind, sql });
    }
  }
  if (isWrite) {
    if (isReadOnlyActive(args?.connectionString)) throw new Error(READ_ONLY_MESSAGE);
    await readOnlyGuard(args ?? {});
  }
  if (isSql || (isWrite && command !== "begin_transaction")) {
    await productionGuard(command, args ?? {});
  }
  const configured = CONFIGURED_COMMANDS.has(command);
  const options = (args?.options ?? {}) as QueryExecutionOptions;
  let taskId: string | undefined;
  let backendOptions: Record<string, unknown> | undefined;
  if (configured) {
    const settings = useSettingsStore.getState();
    backendOptions = {
      queryTimeout: options.queryTimeout ?? settings.queryTimeout,
      connectionTimeout: settings.connectionTimeout,
      ...(options.jobId ? { jobId: options.jobId } : {}),
      ...(options.maxRows ? { maxRows: options.maxRows } : {}),
      ...(options.noTimeLimit ? { noTimeLimit: true } : {}),
      ...(options.germanFormat ? { germanFormat: true } : {}),
    };
  }
  if (isSql) {
    const needsContext = !options.confirmed || options.track !== false;
    const context = needsContext
      ? (opCtxMod ?? (await loadOpCtx())).operationContext(args ?? {})
      : undefined;
    if (!options.confirmed && context)
      await confirmSqlExecution(
        context.kind as DatabaseKind,
        String(args?.connectionString ?? ""),
        String(args?.sql ?? ""),
        context.database ?? undefined,
        context.connectionName,
        options.connectionId,
      );
    const jobId = options.jobId ?? crypto.randomUUID();
    if (backendOptions) backendOptions.jobId = jobId;
    if (options.track !== false && context) {
      const { capabilitiesFor } = providersMod ?? (await loadProviders());
      const cancellable = context.kind
        ? capabilitiesFor(context.kind as DatabaseKind).query_cancel
        : false;
      taskId = startTask(
        {
          id: jobId,
          title:
            command === "execute_script"
              ? "SQL-Skript"
              : command === "explain_query"
                ? "EXPLAIN ANALYZE"
                : "SQL-Abfrage",
          ...context,
        },
        cancellable
          ? async () => {
              const accepted = await cancelExecution(jobId);
              const task = useTasksStore.getState().tasks.find((entry) => entry.id === jobId);
              if (!accepted && task && isTaskActive(task))
                finishTask(
                  jobId,
                  undefined,
                  new Error(
                    "Der Server führt diese Abfrage nicht mehr aus; das Ergebnis ist nicht angekommen.",
                  ),
                );
              if (accepted && context.kind === "oracle")
                followCancellation(jobId, jobId, Boolean(args?.txId));
              return accepted;
            }
          : undefined,
      );
    }
    options.onJob?.(jobId);
  }
  let unlisten: (() => void) | undefined;
  const taskTitle = TASK_TITLES[command];
  if (taskTitle) {
    const { operationContext } = opCtxMod ?? (await loadOpCtx());
    const request = args?.request as TableExportRequest | undefined;
    taskId = startTask(
      {
        id: request?.jobId,
        title:
          command === "export_table_csv" && request?.format && request.format !== "csv"
            ? `${request.format.toUpperCase()}-Export`
            : taskTitle,
        ...operationContext(args ?? {}),
      },
      request?.jobId
        ? () =>
            import("./columns").then(({ cancelTableExport }) => cancelTableExport(request.jobId))
        : undefined,
    );
    if (request?.jobId) {
      const { listen } = await import("@tauri-apps/api/event");
      unlisten = await listen<TableExportProgress>("table-export-progress", ({ payload }) => {
        if (payload.jobId === request.jobId && taskId)
          updateTask(taskId, { progress: payload.rows });
      }).catch(() => undefined);
    }
  }
  const kind = typeof args?.kind === "string" ? args.kind : "unknown";
  try {
    const result = await traceCommand(command, { kind }, () =>
      tauriInvoke<T>(command, configured ? { ...args, options: backendOptions } : args),
    );
    unlisten?.();
    if (taskId) finishTask(taskId, result);
    return result;
  } catch (error) {
    unlisten?.();
    if (taskId) finishTask(taskId, undefined, error);
    throw error;
  }
}

export async function confirmSqlExecution(
  kind: DatabaseKind,
  connectionString: string,
  sql: string,
  database?: string,
  connectionName?: string,
  connectionId?: string,
): Promise<void> {
  const opCtx = opCtxMod ?? (await loadOpCtx());
  const { useConnectionsStore } = connectionsStoreMod ?? (await loadConnectionsStore());
  const environments = environmentsMod ?? (await loadEnvironments());
  const { isReadOnlyConnection } = connectionsMod ?? (await loadConnections());
  const { destructiveStatements, writesData } = sqlSafetyMod ?? (await loadSqlSafety());
  const context = opCtx.operationContext({
    kind,
    connectionString,
    database,
    ...(connectionId ? { options: { connectionId } } : {}),
  });
  if (
    (opCtx.operationConnections({ kind, connectionString }, "exact").some(isReadOnlyConnection) ||
      isReadOnlyActive(connectionString)) &&
    writesData(sql, kind)
  )
    throw new Error(READ_ONLY_MESSAGE);
  const connection = useConnectionsStore
    .getState()
    .connections.find((entry) => entry.id === context.connectionId);
  const own = connectionId
    ? useConnectionsStore.getState().connections.find((entry) => entry.id === connectionId)
    : undefined;
  const ownName =
    own && connection && own.id !== connection.id
      ? `${own.name} · gleiche Adresse wie ${connection.name}`
      : own?.name;
  const production = environments.isProduction(connection);
  if (!production && !useSettingsStore.getState().confirmDestructiveQueries) return;
  const findings = destructiveStatements(sql, kind, { strict: production });
  if (!findings.length) return;
  const accepted = await requestSqlConfirmation({
    connection: ownName ?? connectionName ?? context.connectionName,
    database: database ?? context.database,
    statements: findings,
    confirmTexts: production
      ? environments.productionConfirmTexts(connection, database ?? context.database)
      : undefined,
  });
  if (!accepted) throw new Error("Ausführung vom Benutzer abgebrochen.");
}

export async function configureExecutionDefaults(
  queryTimeout: number,
  connectionTimeout: number,
  plsqlWarnings?: Partial<PlsqlWarningRules>,
): Promise<void> {
  return invoke("configure_execution_defaults", {
    queryTimeout,
    connectionTimeout,
    plsqlWarnings,
  });
}

export async function cancelExecution(jobId: string): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    if (await invoke<boolean>("cancel_execution", { jobId })) return true;
    if (attempt < 4) await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return false;
}

const STUCK_POLL_MS = 1000;

export function followCancellation(jobId: string, taskId: string, inTransaction: boolean): void {
  const cancelling = () =>
    useTasksStore
      .getState()
      .tasks.some((task) => task.id === taskId && task.status === "cancelling" && !task.stuck);
  if (!cancelling()) return;
  if (!inTransaction)
    updateTask(taskId, {
      forceAt: Date.now() + useSettingsStore.getState().connectionTimeout * 1000,
    });
  const poll = async () => {
    if (!cancelling()) return;
    const stuck = await invoke<StuckReason | null>("cancel_state", { jobId }).catch(() => null);
    if (!cancelling()) return;
    if (stuck) updateTask(taskId, { stuck, forceAt: undefined });
    else setTimeout(() => void poll(), STUCK_POLL_MS);
  };
  setTimeout(() => void poll(), STUCK_POLL_MS);
}
