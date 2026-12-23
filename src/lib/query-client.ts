import { QueryClient } from "@tanstack/react-query";
import { isAuthFailure, isInterruptedQuery } from "@/lib/connection-url";
import {
  enforceQueryCacheBudget,
  estimatedCatalogBytes,
  INACTIVE_METADATA_MAX_BYTES,
} from "@/lib/query-cache-budget";

export const METADATA_QUERY_ROOTS = [
  "databases",
  "schemas",
  "tables",
  "views",
  "matviews",
  "columns",
  "columns-detailed",
  "view-definition",
  "functions",
  "package-members",
  "procedures",
  "function-definition",
  "extensions",
  "available-extensions",
  "roles",
  "principals",
  "principal-options",
  "role-privileges",
  "foreign-keys",
  "triggers",
  "er-schema",
  "schema-map",
  "all-tables",
  "all-views",
  "all-matviews",
  "all-columns",
  "all-objects",
  "sequences",
  "indexes",
  "constraints",
  "rls",
  "partitions",
  "publications",
  "subscriptions",
  "enums",
  "used-by",
  "synonyms",
] as const;

const connectionQueryRoots = new Set<string>([
  ...METADATA_QUERY_ROOTS,
  "rows",
  "count",
  "sessions",
  "locks",
  "overview",
  "table-comment",
  "scheduler-jobs",
  "column-search",
  "source-search",
  "s3",
  "principal-detail",
  "grantable-objects",
]);

export function isConnectionQuery(queryKey: readonly unknown[], connectionId: string) {
  return (
    typeof queryKey[0] === "string" &&
    connectionQueryRoots.has(queryKey[0]) &&
    queryKey[1] === connectionId
  );
}

export function sameTableSource(previous: readonly unknown[], next: readonly unknown[]) {
  return (
    previous[0] === "rows" &&
    next[0] === "rows" &&
    [1, 2, 3, 4, 8, 12].every((index) => previous[index] === next[index])
  );
}

const SCHEMA_CHANGE = /\b(?:create|alter|drop|rename|comment\s+on|grant|revoke)\b/i;

export function invalidateConnectionQueries(client: QueryClient, connectionId: string) {
  return client.invalidateQueries({
    predicate: (query) => isConnectionQuery(query.queryKey, connectionId),
  });
}

export function forgetTableCommentMetadata(
  client: QueryClient,
  connectionId: string,
  database: string | null,
  schema: string,
  ...tables: string[]
) {
  for (const table of tables) {
    for (const root of ["table-comment", "columns-detailed"]) {
      client.removeQueries({
        queryKey: [root, connectionId, database, schema, table],
        exact: true,
      });
    }
  }
}

export function invalidateAfterSql(
  client: QueryClient,
  connectionId: string,
  database: string | null | undefined,
  sql: string,
) {
  return SCHEMA_CHANGE.test(sql)
    ? invalidateConnectionQueries(client, connectionId)
    : invalidateTableReads(client, connectionId, database);
}

export function invalidateTableReads(
  client: QueryClient,
  connectionId: string,
  database: string | null | undefined,
) {
  return client.invalidateQueries({
    predicate: (query) =>
      (query.queryKey[0] === "rows" || query.queryKey[0] === "count") &&
      query.queryKey[1] === connectionId &&
      (query.queryKey[2] ?? null) === (database ?? null),
  });
}

const INVALID_INPUT =
  /muss gültiges JSON sein|muss ein JSON-Objekt sein|Filter abgelehnt|ORA-009\d\d|syntax error|Syntaxfehler|Incorrect syntax near| 1064:/i;

export function createAppQueryClient(activeConnectionId: () => string | null = () => null) {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        refetchOnWindowFocus: false,
        retry: (failureCount, error) =>
          !isAuthFailure(error) &&
          !isInterruptedQuery(error) &&
          !INVALID_INPUT.test(String(error)) &&
          failureCount < 3,
      },
    },
  });
  for (const root of METADATA_QUERY_ROOTS) {
    client.setQueryDefaults([root], { staleTime: 60_000 });
  }
  client.setQueryDefaults(["rows"], { gcTime: 60_000 });
  client.setQueryDefaults(["column-search"], { gcTime: 30_000 });
  client.setQueryDefaults(["source-search"], { gcTime: 30_000 });
  enforceQueryCacheBudget(client.getQueryCache());
  enforceQueryCacheBudget(client.getQueryCache(), {
    roots: new Set<string>(METADATA_QUERY_ROOTS),
    maxEntries: Number.POSITIVE_INFINITY,
    maxBytes: INACTIVE_METADATA_MAX_BYTES,
    measure: estimatedCatalogBytes,
    pinned: (query) => query.queryKey[1] === activeConnectionId(),
  });
  return client;
}
