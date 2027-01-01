import { Suspense, useContext } from "react";
import { SidebarTreeContext } from "@/features/sidebar/sidebar-tree-context";
import { useActiveCapabilities } from "@/lib/db-selection";
import { lazy } from "@/lib/lazy";
import { SidebarEntityList } from "./sidebar-entity-list";
import type { SidebarTabValue } from "./sidebar-tab";
import type { SidebarObjectQueries } from "./use-sidebar-object-queries";

const SidebarBucketList = lazy(() =>
  import("@/features/storage/sidebar-bucket-list").then(({ SidebarBucketList }) => ({
    default: SidebarBucketList,
  })),
);
const SidebarPackageList = lazy(() =>
  import("@/features/sidebar/sidebar-package-list").then(({ SidebarPackageList }) => ({
    default: SidebarPackageList,
  })),
);
const SidebarProcedureList = lazy(() =>
  import("@/features/sidebar/sidebar-procedure-list").then(({ SidebarProcedureList }) => ({
    default: SidebarProcedureList,
  })),
);
const SidebarSynonymList = lazy(() =>
  import("@/features/sidebar/sidebar-synonym-list").then(({ SidebarSynonymList }) => ({
    default: SidebarSynonymList,
  })),
);
const SavedQueriesList = lazy(() =>
  import("./saved-queries-list").then(({ SavedQueriesList }) => ({
    default: SavedQueriesList,
  })),
);
const SidebarExtensionList = lazy(() =>
  import("./sidebar-extension-list").then(({ SidebarExtensionList }) => ({
    default: SidebarExtensionList,
  })),
);
const SidebarFunctionList = lazy(() =>
  import("./sidebar-function-list").then(({ SidebarFunctionList }) => ({
    default: SidebarFunctionList,
  })),
);
const SidebarMatviewList = lazy(() =>
  import("./sidebar-matview-list").then(({ SidebarMatviewList }) => ({
    default: SidebarMatviewList,
  })),
);
const SidebarPrincipalList = lazy(() =>
  import("./sidebar-principal-list").then(({ SidebarPrincipalList }) => ({
    default: SidebarPrincipalList,
  })),
);
const SidebarRoleList = lazy(() =>
  import("./sidebar-role-list").then(({ SidebarRoleList }) => ({
    default: SidebarRoleList,
  })),
);
const SidebarSequenceList = lazy(() =>
  import("./sidebar-sequence-list").then(({ SidebarSequenceList }) => ({
    default: SidebarSequenceList,
  })),
);

interface SidebarTabContentProps {
  hasConnection: boolean;
  objectStorage?: boolean;
  sidebarTab: SidebarTabValue;
  q: SidebarObjectQueries;
  packages: SidebarObjectQueries["functions"];
  plainFunctions: SidebarObjectQueries["functions"];
}

export function SidebarTabContent({
  hasConnection,
  objectStorage = false,
  sidebarTab,
  q,
  packages,
  plainFunctions,
}: SidebarTabContentProps) {
  const { principals, materialized_views } = useActiveCapabilities();
  const searching = useContext(SidebarTreeContext) === "search";
  return (
    <>
      {!hasConnection ? (
        <p className="py-1 text-sm text-muted-foreground">Keine Verbindung aktiv.</p>
      ) : sidebarTab === "tables" && objectStorage ? (
        <Suspense fallback={null}>
          <SidebarBucketList />
        </Suspense>
      ) : sidebarTab === "tables" ? (
        <SidebarEntityList
          items={q.tables}
          isLoading={q.tablesLoading}
          isError={q.tablesError}
          error={q.tablesErrorValue}
          emptyMessage="Keine Tabellen gefunden."
          type="table"
        />
      ) : sidebarTab === "views" ? (
        <>
          <SidebarEntityList
            items={q.views}
            isLoading={q.viewsLoading}
            isError={q.viewsError}
            error={q.viewsErrorValue}
            emptyMessage="Keine Views gefunden."
            type="view"
          />
          {materialized_views && !(searching && q.matviews?.length === 0) && (
            <Suspense fallback={null}>
              <SidebarMatviewList items={q.matviews} />
            </Suspense>
          )}
        </>
      ) : (
        <Suspense fallback={null}>
          {sidebarTab === "functions" ? (
            <SidebarFunctionList
              items={plainFunctions}
              isLoading={q.functionsLoading}
              isError={q.functionsError}
              error={q.functionsErrorValue}
            />
          ) : sidebarTab === "procedures" ? (
            <SidebarProcedureList
              items={q.procedures}
              isLoading={q.proceduresLoading}
              isError={q.proceduresError}
              error={q.proceduresErrorValue}
            />
          ) : sidebarTab === "packages" ? (
            <SidebarPackageList
              items={packages}
              isLoading={q.functionsLoading}
              isError={q.functionsError}
              error={q.functionsErrorValue}
            />
          ) : sidebarTab === "synonyms" ? (
            <SidebarSynonymList
              items={q.synonyms}
              isLoading={q.synonymsLoading}
              isError={q.synonymsError}
              error={q.synonymsErrorValue}
            />
          ) : sidebarTab === "extensions" ? (
            <SidebarExtensionList
              items={q.extensions}
              isLoading={q.extensionsLoading}
              isError={q.extensionsError}
              error={q.extensionsErrorValue}
            />
          ) : sidebarTab === "roles" && principals ? (
            <SidebarPrincipalList />
          ) : sidebarTab === "roles" ? (
            <SidebarRoleList
              items={q.roles}
              isLoading={q.rolesLoading}
              isError={q.rolesError}
              error={q.rolesErrorValue}
            />
          ) : sidebarTab === "sequences" ? (
            <SidebarSequenceList
              items={q.sequences}
              isLoading={q.sequencesLoading}
              isError={q.sequencesError}
              error={q.sequencesErrorValue}
            />
          ) : (
            <SavedQueriesList />
          )}
        </Suspense>
      )}
    </>
  );
}
