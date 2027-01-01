import { useNavigate, useRouter } from "@tanstack/react-router";
import { memo, Suspense, useCallback, useMemo, useState } from "react";
import { ObjectTimesMenuFooter } from "@/components/object-times-menu-footer";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu";
import { SidebarMenuItem } from "@/components/ui/sidebar";
import { ObjectRenameInput } from "@/features/object-admin/object-rename-input";
import { SidebarWindow } from "@/features/sidebar/sidebar-window";
import { copyNameActions } from "@/lib/clipboard";
import { useActiveConnection } from "@/lib/connections";
import type { SchemaCopyObjectType } from "@/lib/db/admin";
import { useActiveSchema } from "@/lib/db-selection";
import { menuKeyHandler } from "@/lib/hotkeys";
import { buildInvalidSet, isViewInvalid } from "@/lib/invalid-objects";
import { lazy } from "@/lib/lazy";
import { middleClick } from "@/lib/middle-click";
import { TABLE_TYPES, VIEW_TYPES } from "@/lib/object-times";
import { useInvalidObjectsQuery } from "@/lib/queries/routine-queries";
import { useSidebarExpansion } from "@/lib/sidebar-expansion";
import { EntityColumns } from "./entity-columns";
import { EntityConfirmDialog } from "./entity-confirm-dialog";
import { EntityMatchingColumns } from "./entity-matching-columns";
import { EntityMenuItems } from "./entity-menu-items";
import { SidebarEntityButton } from "./sidebar-entity-button";
import { useSidebarEntityActions } from "./use-sidebar-entity-actions";
import { matchingColumnsWindow, type SidebarEntityMatch } from "./use-sidebar-entity-filter";

const ObjectDropDialog = lazy(() =>
  import("@/features/object-admin/object-drop-dialog").then(({ ObjectDropDialog }) => ({
    default: ObjectDropDialog,
  })),
);

const CopyToSchemaDialog = lazy(() =>
  import("@/features/schema-copy/copy-to-schema-dialog").then(({ CopyToSchemaDialog }) => ({
    default: CopyToSchemaDialog,
  })),
);

const CopyTableDialog = lazy(() =>
  import("@/features/table-copy/copy-table-dialog").then(({ CopyTableDialog }) => ({
    default: CopyTableDialog,
  })),
);

export const SidebarEntityResults = memo(function SidebarEntityResults({
  filtered,
  type,
}: {
  filtered: SidebarEntityMatch[];
  type: "table" | "view";
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const [renameTarget, setRenameTarget] = useState<{ schema: string; name: string } | null>(null);
  const [copyTarget, setCopyTarget] = useState<{
    schema: string;
    name: string;
    objectType: SchemaCopyObjectType;
  } | null>(null);
  const [tableCopySource, setTableCopySource] = useState<{ schema: string; name: string } | null>(
    null,
  );
  const [dropTarget, setDropTarget] = useState<{ schema: string; name: string } | null>(null);
  const actions = useSidebarEntityActions(type);
  const { confirmAction, setConfirmAction, actionLoading, caps, activeDatabase, openView } =
    actions;
  const activeSchema = useActiveSchema();
  const { data: invalidObjects } = useInvalidObjectsQuery();
  const invalidSet = useMemo(() => buildInvalidSet(invalidObjects), [invalidObjects]);
  const connectionId = useActiveConnection()?.id;
  const expandable = caps.query_language !== "redis" && !caps.object_storage;
  const expanded = useSidebarExpansion((state) => state.open);
  const toggleExpanded = useSidebarExpansion((state) => state.toggle);
  const expansionKey = useCallback(
    (item: { schema: string; name: string }) =>
      JSON.stringify([connectionId, activeDatabase, item.schema, item.name]),
    [connectionId, activeDatabase],
  );
  const isExpanded = (item: { schema: string; name: string }) =>
    expandable && expanded.has(expansionKey(item));
  const measured = useMemo(
    () => matchingColumnsWindow(filtered, (item) => expanded.has(expansionKey(item))),
    [filtered, expanded, expansionKey],
  );
  const toggleRow = (item: { schema: string; name: string }) => {
    toggleExpanded(expansionKey(item));
    const refocus = () => {
      if (document.activeElement && document.activeElement !== document.body) return;
      document
        .querySelector<HTMLElement>(
          `[data-sidebar=menu-button][data-schema="${CSS.escape(item.schema)}"][data-name="${CSS.escape(item.name)}"]`,
        )
        ?.focus({ preventScroll: true });
    };
    requestAnimationFrame(refocus);
  };
  const isOpen = (item: { schema: string; name: string }) => {
    const params = router.state.matches.at(-1)?.params as
      | { schema?: string; table?: string; view?: string }
      | undefined;
    return params?.schema === item.schema && (params.table ?? params.view) === item.name;
  };

  return (
    <>
      {copyTarget && (
        <Suspense fallback={null}>
          <CopyToSchemaDialog target={copyTarget} onClose={() => setCopyTarget(null)} />
        </Suspense>
      )}
      {tableCopySource && (
        <Suspense fallback={null}>
          <CopyTableDialog source={tableCopySource} onClose={() => setTableCopySource(null)} />
        </Suspense>
      )}
      <EntityConfirmDialog
        confirmAction={confirmAction}
        actionLoading={actionLoading}
        isRedis={caps.query_language === "redis"}
        terms={caps.terms}
        activeDatabase={activeDatabase}
        onClose={() => setConfirmAction(null)}
        onConfirm={actions.handleConfirmAction}
      />
      {dropTarget && (
        <Suspense fallback={null}>
          <ObjectDropDialog
            open
            onOpenChange={(open) => {
              if (!open) setDropTarget(null);
            }}
            schema={dropTarget.schema}
            name={dropTarget.name}
            objectType={type}
            onDropped={() => {
              if (isOpen(dropTarget)) void navigate({ to: "/" });
            }}
          />
        </Suspense>
      )}
      {filtered.length === 0 ? (
        <p className="py-1 text-sm text-muted-foreground">Keine Treffer.</p>
      ) : (
        <SidebarWindow
          count={filtered.length}
          label={(index) => filtered[index].name}
          measured={measured}
        >
          {(index) => {
            const item = filtered[index];
            const rename = caps.object_admin ? () => setRenameTarget(item) : undefined;
            const drop = caps.object_admin
              ? () => setDropTarget(item)
              : type === "view" || caps.query_language === "redis"
                ? undefined
                : () => setConfirmAction({ kind: "drop", schema: item.schema, name: item.name });

            const onMenuKey = menuKeyHandler({
              openInNewTab: () => actions.openInNewTab(item.schema, item.name),
              newQuery: () => actions.handleOpenInEditor(item.schema, item.name),
              ...copyNameActions(item.name, actions.qualifiedName(item.schema, item.name)),
              rename,
              drop,
            });

            return (
              <SidebarMenuItem key={`${item.schema}.${item.name}`}>
                {renameTarget?.schema === item.schema && renameTarget.name === item.name ? (
                  <ObjectRenameInput
                    schema={item.schema}
                    name={item.name}
                    objectType={type}
                    onClose={() => setRenameTarget(null)}
                    onRenamed={(next) => {
                      if (!isOpen(item)) return;
                      if (type === "table")
                        void navigate({
                          to: "/tables/$schema/$table",
                          params: { schema: item.schema, table: next },
                          search: { type: "table" },
                        });
                      else
                        void navigate({
                          to: "/view-editor/$schema/$view",
                          params: { schema: item.schema, view: next },
                        });
                    }}
                  />
                ) : (
                  <ContextMenu>
                    <ContextMenuTrigger asChild>
                      <SidebarEntityButton
                        entity={type}
                        schema={item.schema}
                        name={item.name}
                        first={index === 0 && type === "table"}
                        pinned={Boolean(item.pinned)}
                        schemaLabel={item.schema === activeSchema ? undefined : item.schema}
                        expanded={isExpanded(item)}
                        onToggleExpanded={expandable ? () => toggleRow(item) : undefined}
                        onTogglePin={() => actions.toggleFavoriteObject(item.schema, item.name)}
                        invalid={
                          type === "view" && isViewInvalid(invalidSet, item.schema, item.name)
                        }
                        onKeyDown={(event) => {
                          if (
                            expandable &&
                            event.key === (isExpanded(item) ? "ArrowLeft" : "ArrowRight")
                          ) {
                            event.preventDefault();
                            toggleRow(item);
                          } else onMenuKey(event);
                        }}
                        onOpenView={() => openView(item.schema, item.name)}
                        {...middleClick(() => actions.openInNewTab(item.schema, item.name))}
                      />
                    </ContextMenuTrigger>
                    <ContextMenuContent>
                      <EntityMenuItems
                        type={type}
                        schema={item.schema}
                        name={item.name}
                        actions={actions}
                        onRename={rename}
                        onDrop={drop}
                        onCopyToSchema={() =>
                          setCopyTarget({ schema: item.schema, name: item.name, objectType: type })
                        }
                        onCopyToConnection={() =>
                          setTableCopySource({ schema: item.schema, name: item.name })
                        }
                      />
                      <ObjectTimesMenuFooter
                        schema={item.schema}
                        name={item.name}
                        types={type === "view" ? VIEW_TYPES : TABLE_TYPES}
                      />
                    </ContextMenuContent>
                  </ContextMenu>
                )}
                {isExpanded(item) ? (
                  <EntityColumns schema={item.schema} name={item.name} entity={type} />
                ) : (
                  <EntityMatchingColumns
                    item={item}
                    type={type}
                    onOpenView={() => openView(item.schema, item.name)}
                  />
                )}
              </SidebarMenuItem>
            );
          }}
        </SidebarWindow>
      )}
    </>
  );
});
