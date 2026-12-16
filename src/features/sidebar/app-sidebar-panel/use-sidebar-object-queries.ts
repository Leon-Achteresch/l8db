import { useActiveCapabilities } from "@/lib/db-selection";
import {
  useExtensionsQuery,
  useFunctionsQuery,
  useProceduresQuery,
  useRolesQuery,
} from "@/lib/queries/routine-queries";
import { useMaterializedViewsQuery, useSynonymsQuery } from "@/lib/queries/schema-extra-queries";
import { useTablesQuery, useViewsQuery } from "@/lib/queries/schema-queries";
import { useSequencesQuery } from "@/lib/queries/table-meta-queries";
import type { SidebarTabValue } from "./sidebar-tab";

export function useSidebarObjectQueries(selectedTab: SidebarTabValue) {
  const caps = useActiveCapabilities();
  const {
    data: tables,
    isLoading: tablesLoading,
    isError: tablesError,
    error: tablesErrorValue,
  } = useTablesQuery();
  const {
    data: views,
    isLoading: viewsLoading,
    isError: viewsError,
    error: viewsErrorValue,
  } = useViewsQuery(selectedTab === "views");
  const {
    data: functions,
    isLoading: functionsLoading,
    isError: functionsError,
    error: functionsErrorValue,
  } = useFunctionsQuery(
    selectedTab === "functions" || selectedTab === "packages" || caps.compile_objects,
  );
  const {
    data: procedures,
    isLoading: proceduresLoading,
    isError: proceduresError,
    error: proceduresErrorValue,
  } = useProceduresQuery(selectedTab === "procedures");
  const {
    data: synonyms,
    isLoading: synonymsLoading,
    isError: synonymsError,
    error: synonymsErrorValue,
  } = useSynonymsQuery(undefined, selectedTab === "synonyms");
  const {
    data: extensions,
    isLoading: extensionsLoading,
    isError: extensionsError,
    error: extensionsErrorValue,
  } = useExtensionsQuery(selectedTab === "extensions");
  const {
    data: roles,
    isLoading: rolesLoading,
    isError: rolesError,
    error: rolesErrorValue,
  } = useRolesQuery(selectedTab === "roles");

  const {
    data: sequences,
    isLoading: sequencesLoading,
    isError: sequencesError,
    error: sequencesErrorValue,
  } = useSequencesQuery(selectedTab === "sequences");

  const { data: matviews } = useMaterializedViewsQuery(undefined, selectedTab === "views");

  return {
    tables,
    tablesLoading,
    tablesError,
    tablesErrorValue,
    views,
    viewsLoading,
    viewsError,
    viewsErrorValue,
    functions,
    functionsLoading,
    functionsError,
    functionsErrorValue,
    procedures,
    proceduresLoading,
    proceduresError,
    proceduresErrorValue,
    synonyms,
    synonymsLoading,
    synonymsError,
    synonymsErrorValue,
    extensions,
    extensionsLoading,
    extensionsError,
    extensionsErrorValue,
    roles,
    rolesLoading,
    rolesError,
    rolesErrorValue,
    sequences,
    sequencesLoading,
    sequencesError,
    sequencesErrorValue,
    matviews,
  };
}

export type SidebarObjectQueries = ReturnType<typeof useSidebarObjectQueries>;
