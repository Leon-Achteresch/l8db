import { useContext, useMemo } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createSafeJsonStorage } from "@/lib/buffered-storage";
import { detectProvider } from "@/lib/connection-url";
import { type SavedConnection, useActiveConnection, useConnectionsStore } from "@/lib/connections";
import type { Capabilities } from "@/lib/db/providers";
import { useCapabilities, useProvidersStore } from "@/lib/providers";
import { useSchemasQuery } from "@/lib/queries/schema-queries";
import { oracleLoginSchema } from "@/lib/schema-selection";
import { useServerProducts } from "@/lib/server-products";
import { ownKeys } from "@/lib/window-sync";
import { WorkbenchDatabaseContext } from "@/lib/workbench-context";

interface DbSelectionState {
  databaseByConnection: Record<string, string>;
  schemaByConnection: Record<string, string>;
  setDatabase: (connectionId: string, database: string) => void;
  setSchema: (connectionId: string, schema: string) => void;
}

const own = ownKeys<DbSelectionState>(["databaseByConnection", "schemaByConnection"], {
  track: false,
  pinned: () => {
    const id = useConnectionsStore.getState().activeId;
    return id ? [id] : [];
  },
});

export const useDbSelectionStore = create<DbSelectionState>()(
  persist(
    (set) => ({
      databaseByConnection: {},
      schemaByConnection: {},
      setDatabase: (connectionId, database) =>
        set((state) => {
          const schemaByConnection = { ...state.schemaByConnection };
          delete schemaByConnection[connectionId];
          return {
            databaseByConnection: {
              ...state.databaseByConnection,
              [connectionId]: database,
            },
            schemaByConnection,
          };
        }),
      setSchema: (connectionId, schema) =>
        set((state) => ({
          schemaByConnection: {
            ...state.schemaByConnection,
            [connectionId]: schema,
          },
        })),
    }),
    {
      name: "l8db.db-selection",
      storage: createSafeJsonStorage(),
      merge: own.merge,
      partialize: (state) => ({
        databaseByConnection: state.databaseByConnection,
        schemaByConnection: state.schemaByConnection,
      }),
    },
  ),
);

own.sync("l8db.db-selection", useDbSelectionStore);

export function databaseFromConnectionString(connectionString: string): string | null {
  try {
    const url = new URL(connectionString);
    if (!url.host) return null;
    const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
    return database || null;
  } catch {
    return null;
  }
}

export function useActiveDatabase(): string | null {
  const scope = useContext(WorkbenchDatabaseContext);
  const connection = useActiveConnection();
  const capabilities = useCapabilities(connection?.kind);
  const selected = useDbSelectionStore((state) =>
    connection ? (state.databaseByConnection[connection.id] ?? null) : null,
  );
  if (scope) return scope.database;
  if (!connection) {
    return null;
  }
  return (
    selected ??
    databaseFromConnectionString(connection.connectionString) ??
    (capabilities.query_language === "redis" ? "0" : null)
  );
}

export function useActiveSchema(): string {
  const connection = useActiveConnection();
  const database = useActiveDatabase();
  const capabilities = useCapabilities(connection?.kind);
  const schemas = useSchemasQuery().data;
  const selected = useDbSelectionStore((state) =>
    connection ? (state.schemaByConnection[connection.id] ?? null) : null,
  );
  return defaultSchema(connection, capabilities, database, schemas, selected);
}

export function defaultSchema(
  connection:
    | (Pick<SavedConnection, "kind" | "connectionString"> &
        Pick<Partial<SavedConnection>, "schemas">)
    | null
    | undefined,
  capabilities: Pick<Capabilities, "query_language" | "database_is_schema">,
  database: string | null,
  schemas: string[] | undefined,
  selected: string | null,
): string {
  if (capabilities.query_language === "redis") return "keys";
  if ((capabilities.query_language === "json" || capabilities.database_is_schema) && database)
    return database;
  if (selected && (!schemas || schemas.includes(selected))) return selected;
  if (connection?.kind === "oracle" && (schemas || !connection.schemas?.length)) {
    const login = oracleLoginSchema(connection.connectionString, schemas);
    if (login) return login;
  }
  if (database && schemas?.includes(database)) return database;
  if (!schemas?.length || schemas.includes("public")) return "public";
  return schemas[0];
}

export function useActiveCapabilities(): Capabilities {
  const connection = useActiveConnection();
  const fallback = useCapabilities(connection?.kind);
  const product = useServerProducts((state) =>
    connection ? state.products[connection.connectionString] : undefined,
  );
  const url = connection?.connectionString;
  const kind = connection?.kind;
  const detected = useMemo(
    () => (url && kind ? detectProvider(url, kind) : undefined),
    [url, kind],
  );
  const id = product ?? detected;
  return (
    useProvidersStore(
      (state) =>
        state.providers.find((provider) => provider.id === id && provider.kind === kind)
          ?.capabilities,
    ) ?? fallback
  );
}
