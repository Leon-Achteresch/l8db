import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { BracesIcon } from "lucide-react";
import { Suspense, useCallback, useMemo, useState } from "react";
import { toast } from "sonner";
import { NewBadge } from "@/components/new-badge";
import { SidebarSearchInput } from "@/components/sidebar-search-input";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Spinner } from "@/components/ui/spinner";
import { Toggle } from "@/components/ui/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useCompileObject } from "@/features/functions/use-compile-object";
import { useInSidebarTree } from "@/features/sidebar/sidebar-tree-context";
import { lazy } from "@/lib/lazy";

const CopyToSchemaDialog = lazy(() =>
  import("@/features/schema-copy/copy-to-schema-dialog").then((m) => ({
    default: m.CopyToSchemaDialog,
  })),
);

import { SidebarQueryError } from "@/features/sidebar/sidebar-query-error";
import { SidebarWindow } from "@/features/sidebar/sidebar-window";
import { useActiveConnection } from "@/lib/connections";
import type { SchemaCopyObjectType } from "@/lib/db/admin";
import { executeQuery } from "@/lib/db/rows";
import { useActiveCapabilities, useActiveDatabase } from "@/lib/db-selection";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { buildInvalidSet, isPackageInvalid } from "@/lib/invalid-objects";
import { usePaneTabTarget } from "@/lib/pane-tab-target";
import { type PackagePart, packageOid } from "@/lib/plsql";
import { useInvalidObjectsQuery } from "@/lib/queries/routine-queries";
import { effectiveConnectionString } from "@/lib/ssh";
import { useTableTabs } from "@/lib/table-tabs";

import { type DropKind, PackageNode } from "./sidebar-package-list/package-node";
import { usePackageFilter } from "./sidebar-package-list/use-package-filter";

interface SidebarPackageListProps {
  items: { schema: string; name: string }[] | undefined;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
}

interface DropTarget {
  schema: string;
  name: string;
  kind: DropKind;
}

export function SidebarPackageList({ items, isLoading, isError, error }: SidebarPackageListProps) {
  const inTree = useInSidebarTree();
  const {
    search,
    setSearch,
    searchIncludePackageMembers,
    setSearchIncludePackageMembers,
    regexEnabled,
    setRegexEnabled,
    regexError,
    filtered,
    measured,
    isMembersLoading,
    membersError,
  } = usePackageFilter(items);
  const feature = useNewFeatureVisibility<HTMLButtonElement>("sidebar.packages.member-search");
  const capabilities = useActiveCapabilities();
  const connection = useActiveConnection();
  const database = useActiveDatabase();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const target = usePaneTabTarget();
  const closeTab = useTableTabs((state) => state.closeTab);
  const { compile } = useCompileObject();
  const { data: invalidObjects } = useInvalidObjectsQuery();
  const invalidSet = useMemo(() => buildInvalidSet(invalidObjects), [invalidObjects]);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const [dropping, setDropping] = useState(false);
  const [copyTarget, setCopyTarget] = useState<{
    schema: string;
    name: string;
    objectType: SchemaCopyObjectType;
  } | null>(null);

  const handleOpen = useCallback(
    (schema: string, name: string, part?: PackagePart) => {
      if (target) {
        target.open({ kind: "package", schema, name });
        return;
      }
      useTableTabs.getState().openPackageTab({ schema, name });
      void navigate({
        to: "/packages/$schema/$name",
        params: { schema, name },
        search: { part },
      });
    },
    [navigate, target],
  );

  const handleOpenBackground = useCallback((schema: string, name: string) => {
    useTableTabs.getState().openPackageTab({ schema, name });
  }, []);

  const handleOpenInEditor = useCallback(
    (schema: string, name: string) => {
      const label = `${schema}.${name}`;
      const id = useTableTabs.getState().openQueryTabWithSql(`BEGIN\n  ${label}.;\nEND;`, label);
      void navigate({ to: "/query/$id", params: { id } });
    },
    [navigate],
  );

  const handleCopy = useCallback((schema: string, name: string) => {
    setCopyTarget({ schema, name, objectType: "package" });
  }, []);

  const handleCompile = useCallback(
    (schema: string, name: string, part: PackagePart) =>
      void compile(
        packageOid(schema, name, part),
        part === "spec" ? "package_spec" : "package_body",
        `${schema}.${name}`,
      ),
    [compile],
  );

  const handleRequestDrop = useCallback((schema: string, name: string, kind: DropKind) => {
    setDropTarget({ schema, name, kind });
  }, []);

  const handleDrop = async () => {
    if (!dropTarget || !connection) return;
    const { schema, name, kind } = dropTarget;
    const label = `${schema}.${name}`;
    setDropping(true);
    try {
      await executeQuery(
        connection.kind,
        effectiveConnectionString(connection),
        `DROP PACKAGE ${kind === "body" ? "BODY " : ""}"${schema}"."${name}"`,
        database ?? undefined,
      );
      toast.success(kind === "body" ? `Body von ${label} gelöscht` : `${label} gelöscht`);
      if (kind === "package") closeTab(`package:${schema}.${name}`);
      await queryClient.invalidateQueries({ queryKey: ["functions"] });
      await queryClient.invalidateQueries({ queryKey: ["package-members"] });
      await queryClient.invalidateQueries({ queryKey: ["function-definition"] });
      await queryClient.invalidateQueries({ queryKey: ["invalid-objects"] });
      await queryClient.invalidateQueries({ queryKey: ["compile-errors"] });
    } catch (e) {
      toast.error(`${label} konnte nicht gelöscht werden`, { description: String(e) });
    } finally {
      setDropping(false);
      setDropTarget(null);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 py-1 text-sm text-muted-foreground">
        <Spinner />
        Lade Packages…
      </div>
    );
  }
  if (isError) {
    return <SidebarQueryError error={error} />;
  }
  if (!items || items.length === 0) {
    return <p className="py-1 text-sm text-muted-foreground">Keine Packages gefunden.</p>;
  }
  return (
    <div className="flex flex-col gap-2">
      {inTree ? null : (
        <div className="sticky top-0 z-10 flex items-center gap-1 bg-sidebar py-1">
          <SidebarSearchInput
            placeholder={searchIncludePackageMembers ? "Packages & Funktionen…" : "Packages…"}
            value={search}
            onChange={setSearch}
            regexEnabled={regexEnabled}
            onRegexEnabledChange={(enabled) => setRegexEnabled("sidebar", enabled)}
            regexError={regexError}
          />
          <Tooltip>
            <TooltipTrigger asChild>
              <Toggle
                ref={feature.ref}
                size="sm"
                variant="outline"
                pressed={searchIncludePackageMembers}
                onPressedChange={setSearchIncludePackageMembers}
                aria-label="Funktionen und Prozeduren in Suche einbeziehen"
                className="relative h-7 shrink-0 px-1.5"
              >
                <BracesIcon className="size-3.5" />
                {feature.isNew ? (
                  <NewBadge className="absolute -right-1 -top-2 px-1 text-[8px]" />
                ) : null}
              </Toggle>
            </TooltipTrigger>
            <TooltipContent side="top">
              {searchIncludePackageMembers
                ? "Funktionssuche deaktivieren"
                : "Funktionssuche aktivieren"}
            </TooltipContent>
          </Tooltip>
        </div>
      )}
      {isMembersLoading ? (
        <div className="flex items-center gap-2 py-1 text-sm text-muted-foreground">
          <Spinner />
          Lade Funktionsnamen…
        </div>
      ) : null}
      {membersError ? <SidebarQueryError error={membersError} /> : null}
      {!filtered || filtered.length === 0 ? (
        !isMembersLoading && !membersError ? (
          <p className="py-1 text-sm text-muted-foreground">Keine Treffer.</p>
        ) : null
      ) : (
        <SidebarWindow
          count={filtered.length}
          label={(index) => filtered[index].name}
          measured={measured}
        >
          {(index) => {
            const item = filtered[index];
            return (
              <PackageNode
                key={`${item.schema}.${item.name}`}
                schema={item.schema}
                name={item.name}
                matchingMembers={item.matchingMembers}
                invalid={isPackageInvalid(invalidSet, item.schema, item.name)}
                canCopy={Boolean(capabilities.schema_object_copy)}
                canCompile={Boolean(capabilities.compile_objects)}
                hasTarget={Boolean(target)}
                onOpen={handleOpen}
                onOpenBackground={handleOpenBackground}
                onOpenInEditor={handleOpenInEditor}
                onCopy={handleCopy}
                onCompile={handleCompile}
                onDrop={handleRequestDrop}
              />
            );
          }}
        </SidebarWindow>
      )}
      {copyTarget && (
        <Suspense fallback={null}>
          <CopyToSchemaDialog target={copyTarget} onClose={() => setCopyTarget(null)} />
        </Suspense>
      )}
      {dropTarget && (
        <AlertDialog open onOpenChange={(open) => !open && setDropTarget(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {dropTarget.kind === "body"
                  ? `Body von "${dropTarget.name}" löschen?`
                  : `Package "${dropTarget.name}" löschen?`}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {dropTarget.kind === "body"
                  ? "Der Package Body wird unwiderruflich gelöscht (DROP PACKAGE BODY). Die Spec bleibt erhalten."
                  : "Spec und Body werden unwiderruflich gelöscht (DROP PACKAGE). Abhängige Objekte werden INVALID."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={dropping}>Abbrechen</AlertDialogCancel>
              <AlertDialogAction onClick={handleDrop} disabled={dropping}>
                {dropping ? <Spinner className="size-4" /> : null}
                {dropTarget.kind === "body" ? "Drop Body" : "Drop Package"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}
