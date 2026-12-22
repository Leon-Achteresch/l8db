import type { ServerMessage } from "./admin";
import { invoke, type QueryExecutionOptions } from "./core";
import type { DatabaseKind } from "./providers";
import type { ExtensionInfo, FunctionInfo, PackageMemberInfo, QueryResult } from "./types";

export async function beginTransaction(
  kind: DatabaseKind,
  connectionString: string,
  database?: string,
  editorSession?: boolean,
): Promise<string> {
  return invoke("begin_transaction", { kind, connectionString, database, editorSession });
}

export async function executeInTransaction(
  txId: string,
  sql: string,
  options?: QueryExecutionOptions,
): Promise<QueryResult> {
  return invoke("execute_in_transaction", { txId, sql, options });
}

export async function executeInTransactionWithParams(
  txId: string,
  sql: string,
  params: (string | null)[],
  options?: QueryExecutionOptions,
): Promise<QueryResult> {
  return invoke("execute_in_transaction_with_params", { txId, sql, params, options });
}

export interface TransactionTableChanges {
  schema: string;
  table: string;
  key_columns: string[];
  added: Record<string, unknown>[];
  removed: Record<string, unknown>[];
  note: string | null;
}

export async function transactionDatabaseChanges(txId: string): Promise<TransactionTableChanges[]> {
  return invoke("transaction_database_changes", { txId });
}

export async function transactionServerOutput(txId: string): Promise<ServerMessage[]> {
  return invoke("transaction_server_output", { txId });
}

export async function updateRowInTransaction(
  txId: string,
  schema: string,
  table: string,
  ctid: string,
  updates: Record<string, string | null>,
): Promise<string> {
  return invoke("update_row_in_transaction", { txId, schema, table, ctid, updates });
}

export async function insertRowInTransaction(
  txId: string,
  schema: string,
  table: string,
  values: Record<string, string | null>,
): Promise<Record<string, unknown>> {
  return invoke("insert_row_in_transaction", { txId, schema, table, values });
}

export async function duplicateRowInTransaction(
  txId: string,
  schema: string,
  table: string,
  ctid: string,
): Promise<Record<string, unknown>> {
  return invoke("duplicate_row_in_transaction", { txId, schema, table, ctid });
}

export async function deleteRowInTransaction(
  txId: string,
  schema: string,
  table: string,
  ctid: string,
): Promise<void> {
  await invoke("delete_row_in_transaction", { txId, schema, table, ctid });
}

export type RowChange =
  | { type: "update"; ctid: string; updates: Record<string, string | null> }
  | { type: "insert"; values: Record<string, string | null> }
  | { type: "delete"; ctid: string };

export interface RowChangeSql {
  index: number;
  sql: string;
  params: string[];
}

export interface RowChangesOutcome {
  applied: number;
  failed: number | null;
  error: string | null;
}

export async function previewRowChanges(
  kind: DatabaseKind,
  connectionString: string,
  database: string | undefined,
  schema: string,
  table: string,
  changes: RowChange[],
): Promise<RowChangeSql[]> {
  return invoke("preview_row_changes", {
    kind,
    connectionString,
    database,
    schema,
    table,
    changes,
  });
}

export async function applyRowChangesInTransaction(
  txId: string,
  schema: string,
  table: string,
  changes: RowChange[],
): Promise<RowChangesOutcome> {
  return invoke("apply_row_changes_in_transaction", { txId, schema, table, changes });
}

export async function commitTransaction(txId: string): Promise<void> {
  await invoke("commit_transaction", { txId });
}

export async function rollbackTransaction(txId: string): Promise<void> {
  await invoke("rollback_transaction", { txId });
}

export async function listTransactions(): Promise<string[]> {
  return invoke("list_transactions");
}

export async function listFunctions(
  kind: DatabaseKind,
  connectionString: string,
  database?: string,
  schema?: string,
  options?: QueryExecutionOptions,
): Promise<FunctionInfo[]> {
  return invoke("list_functions", { kind, connectionString, database, schema, options });
}

export async function listPackageMembers(
  kind: DatabaseKind,
  connectionString: string,
  database?: string,
  schema?: string,
): Promise<PackageMemberInfo[]> {
  return invoke("list_package_members", { kind, connectionString, database, schema });
}

export async function getFunctionDefinition(
  kind: DatabaseKind,
  connectionString: string,
  oid: string,
  database?: string,
): Promise<string> {
  return invoke("get_function_definition", {
    kind,
    connectionString,
    database,
    oid,
  });
}

export interface CompileResult {
  status: string;
  message: string | null;
  line: number | null;
  position: number | null;
}

export interface InvalidObjectInfo {
  schema: string;
  name: string;
  object_type: string;
  status: string;
  oid: string;
}

export interface CompileErrorInfo {
  schema: string;
  name: string;
  object_type: string;
  line: number | null;
  position: number | null;
  message: string;
  severity?: string;
}

export interface InvalidCompileOutcome {
  schema: string;
  name: string;
  object_type: string;
  oid: string;
  status: string;
  message: string | null;
  line: number | null;
  position: number | null;
}

export async function listProcedures(
  kind: DatabaseKind,
  connectionString: string,
  database?: string,
  schema?: string,
  options?: QueryExecutionOptions,
): Promise<FunctionInfo[]> {
  return invoke("list_procedures", { kind, connectionString, database, schema, options });
}

export async function compileObject(
  kind: DatabaseKind,
  connectionString: string,
  oid: string,
  objectType: string,
  database?: string,
): Promise<CompileResult> {
  return invoke("compile_object", { kind, connectionString, database, oid, objectType });
}

export async function listInvalidObjects(
  kind: DatabaseKind,
  connectionString: string,
  database?: string,
  schema?: string,
  includeDebug?: boolean,
): Promise<InvalidObjectInfo[]> {
  return invoke("list_invalid_objects", {
    kind,
    connectionString,
    database,
    schema,
    includeDebug,
  });
}

export interface ObjectTimes {
  object_type: string;
  created: string;
  last_ddl: string;
  status: string;
}

export async function getObjectTimes(
  kind: DatabaseKind,
  connectionString: string,
  schema: string,
  name: string,
  database?: string,
): Promise<ObjectTimes[]> {
  return invoke("object_times", { kind, connectionString, database, schema, name });
}

export async function listCompileErrors(
  kind: DatabaseKind,
  connectionString: string,
  database?: string,
  schema?: string,
): Promise<CompileErrorInfo[]> {
  return invoke("list_compile_errors", { kind, connectionString, database, schema });
}

export async function compileInvalidObjects(
  kind: DatabaseKind,
  connectionString: string,
  database?: string,
  schema?: string,
): Promise<InvalidCompileOutcome[]> {
  return invoke("compile_invalid_objects", { kind, connectionString, database, schema });
}

export async function listExtensions(
  kind: DatabaseKind,
  connectionString: string,
  database?: string,
): Promise<ExtensionInfo[]> {
  return invoke("list_extensions", { kind, connectionString, database });
}

export async function validateSql(
  kind: DatabaseKind,
  connectionString: string,
  sql: string,
  database?: string,
): Promise<void> {
  await invoke("validate_sql", { kind, connectionString, database, sql });
}
