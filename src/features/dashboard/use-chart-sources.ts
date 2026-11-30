import { useMemo } from "react";
import { type SavedConnection, useConnectionsStore } from "@/lib/connections";
import {
  chartSources,
  type Dataset,
  type DatasetSource,
  sourceKey,
  sourceLabels,
  useDashboardsStore,
} from "@/lib/dashboards";
import type { DatabaseKind } from "@/lib/db";
import {
  databaseFromConnectionString,
  useActiveDatabase,
  useDbSelectionStore,
} from "@/lib/db-selection";
import { capabilitiesFor } from "@/lib/providers";
import { oracleLoginSchema } from "@/lib/schema-selection";

export interface ResolvedSource {
  key: string;
  label: string;
  connectionId: string;
  connection: SavedConnection | null;
  database: string | null;
  schema: string | null;
  defaultSchema: string | null;
  home: boolean;
}

const FIXED_DEFAULTS: Partial<Record<DatabaseKind, string>> = {
  postgres: "public",
  mssql: "dbo",
  sqlite: "main",
  sqlite_http: "main",
  duckdb: "main",
};

export function knownDefaultSchema(
  connection: Pick<SavedConnection, "kind" | "connectionString">,
  database: string | null,
): string | null {
  if (capabilitiesFor(connection.kind).database_is_schema) return database;
  if (connection.kind === "oracle") return oracleLoginSchema(connection.connectionString);
  return FIXED_DEFAULTS[connection.kind] ?? null;
}

export function resolveSources(
  sources: DatasetSource[],
  homeId: string,
  homeDatabase: string | null,
  connections: SavedConnection[],
  selected: Record<string, string>,
): ResolvedSource[] {
  const resolved = sources.map((source) => {
    const connection =
      connections.find((entry) => entry.id === source.connectionId) ??
      (source.name ? connections.find((entry) => entry.name === source.name) : undefined) ??
      null;
    const home = source.connectionId === homeId && !source.database && !source.schema;
    const database = home
      ? homeDatabase
      : (source.database ??
        (source.connectionId === homeId
          ? homeDatabase
          : connection
            ? (selected[connection.id] ?? databaseFromConnectionString(connection.connectionString))
            : null));
    return {
      key: sourceKey(source),
      connectionId: connection?.id ?? source.connectionId,
      name: connection?.name ?? source.name ?? "Unbekannte Verbindung",
      connection,
      home,
      database,
      schema: source.schema ?? null,
      defaultSchema: connection ? knownDefaultSchema(connection, database) : null,
    };
  });
  const labels = sourceLabels(resolved);
  return resolved.map(({ name: _name, ...source }, index) => ({ ...source, label: labels[index] }));
}

export function useResolvedSources(homeId: string, sources: DatasetSource[]): ResolvedSource[] {
  const homeDatabase = useActiveDatabase();
  const connections = useConnectionsStore((state) => state.connections);
  const selected = useDbSelectionStore((state) => state.databaseByConnection);
  return useMemo(
    () => resolveSources(sources, homeId, homeDatabase, connections, selected),
    [sources, homeId, homeDatabase, connections, selected],
  );
}

export interface ChartSources {
  sources: ResolvedSource[];
  origin: ResolvedSource | null;
}

export function useChartSources(
  dashboardId: string | null,
  dataset: Pick<Dataset, "sources"> | null,
  all = false,
): ChartSources {
  const homeId = useDashboardsStore(
    (state) => state.dashboards.find((entry) => entry.id === dashboardId)?.connectionId ?? "",
  );
  const compare = useDashboardsStore(
    (state) => state.dashboards.find((entry) => entry.id === dashboardId)?.compare,
  );
  const compareOff = useDashboardsStore((state) =>
    all ? undefined : state.dashboards.find((entry) => entry.id === dashboardId)?.compareOff,
  );
  const own = dataset?.sources;
  const sources = useMemo(
    () =>
      chartSources({ connectionId: homeId, compare, compareOff }, own ? { sources: own } : null),
    [homeId, compare, compareOff, own],
  );
  const originOf = useMemo(() => [own?.length ? own[0] : { connectionId: homeId }], [own, homeId]);
  const resolved = useResolvedSources(homeId, sources);
  const origin = useResolvedSources(homeId, originOf)[0] ?? null;
  return useMemo(() => ({ sources: resolved, origin }), [resolved, origin]);
}
