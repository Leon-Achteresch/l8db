import { invoke, type QueryExecutionOptions } from "./core";
import type { DatabaseKind } from "./providers";

export interface TableSnapshotColumn {
  name: string;
  dataType: string;
  generated: boolean;
  identityAlways: boolean;
}

export interface TableSnapshotScope {
  connectionId: string;
  database: string | null;
  schema: string;
  table: string;
}

export interface TableSnapshotMeta extends TableSnapshotScope {
  format: number;
  id: string;
  name: string;
  partitioned: boolean;
  columns: TableSnapshotColumn[];
  keyColumns: string[];
  createdAt: string;
  rows: number;
  bytes: number;
  temporary: boolean;
}

export interface TableSnapshotList {
  snapshots: TableSnapshotMeta[];
  maxRows: number;
  maxBytes: number;
}

export type TableDiffKind = "added" | "removed" | "changed";

export interface TableDiffColumn {
  name: string;
  dataType: string;
  key: boolean;
}

export interface TableDiffRow {
  kind: TableDiffKind;
  cells: (string | null)[];
  before: [number, string | null][];
}

export interface TableSnapshotDiff {
  columns: TableDiffColumn[];
  counts: Record<TableDiffKind | "equal", number>;
  rows: TableDiffRow[];
  truncated: boolean;
  notes: string[];
}

export interface TableSnapshotProgress {
  jobId: string | null;
  rows: number;
}

type JobOptions = Pick<QueryExecutionOptions, "jobId">;

export async function listTableSnapshots(scope: TableSnapshotScope): Promise<TableSnapshotList> {
  return invoke("table_snapshot_list", { scope });
}

export async function createTableSnapshot(
  kind: DatabaseKind,
  connectionString: string,
  request: { scope: TableSnapshotScope; name: string; temporary: boolean; server: string },
  options: JobOptions,
): Promise<TableSnapshotMeta> {
  return invoke("table_snapshot_create", {
    kind,
    connectionString,
    request,
    options: { ...options, noTimeLimit: true },
  });
}

export async function deleteTableSnapshot(id: string): Promise<void> {
  return invoke("table_snapshot_delete", { id });
}

export async function compareTableSnapshots(
  older: string,
  newer: string,
  options: JobOptions,
): Promise<TableSnapshotDiff> {
  return invoke("table_snapshot_compare", { older, newer, options });
}

export async function tableSnapshotRestoreSql(
  older: string,
  newer: string,
): Promise<{ sql: string; notes: string[] }> {
  return invoke("table_snapshot_restore_sql", { older, newer });
}

export async function tableSnapshotUsage(): Promise<{ count: number; bytes: number }> {
  return invoke("table_snapshot_usage");
}

export async function clearTableSnapshots(connectionId?: string): Promise<void> {
  return invoke("table_snapshot_clear", { connectionId });
}
