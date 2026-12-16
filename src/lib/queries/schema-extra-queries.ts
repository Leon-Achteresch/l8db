import { useQuery } from "@tanstack/react-query";
import { useActiveConnection } from "@/lib/connections";
import { listSynonyms } from "@/lib/db/catalog";
import { listMaterializedViews } from "@/lib/db/schema-objects";
import { useActiveDatabase } from "@/lib/db-selection";
import { supports } from "@/lib/providers";
import { effectiveConnectionString } from "@/lib/ssh";

export function useMaterializedViewsQuery(schema?: string, enabled = true) {
  const connection = useActiveConnection();
  const database = useActiveDatabase();
  return useQuery({
    queryKey: ["matviews", connection?.id, database, schema ?? ""],
    queryFn: () => {
      if (!connection) return [];
      return listMaterializedViews(
        connection.kind,
        effectiveConnectionString(connection),
        database ?? undefined,
        schema,
      );
    },
    enabled: enabled && supports(connection, "materialized_views"),
  });
}

export function useSynonymsQuery(schema?: string, enabled = true) {
  const connection = useActiveConnection();
  const database = useActiveDatabase();
  return useQuery({
    queryKey: ["synonyms", connection?.id, database, schema ?? ""],
    queryFn: () => {
      if (!connection) return [];
      return listSynonyms(
        connection.kind,
        effectiveConnectionString(connection),
        database ?? undefined,
        schema,
      );
    },
    enabled: enabled && supports(connection, "synonyms"),
  });
}
