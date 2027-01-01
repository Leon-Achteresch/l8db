import { useNavigate } from "@tanstack/react-router";
import { FileCodeIcon, TrashIcon } from "lucide-react";
import { useMemo } from "react";
import { useShallow } from "zustand/shallow";
import { FeatureEmptyState } from "@/components/feature-empty-state/feature-empty-state";
import { SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { SavedQueryOriginLabel } from "@/features/query/saved-query-origin-label";
import { SidebarWindow } from "@/features/sidebar/sidebar-window";
import { useConnectionsStore } from "@/lib/connections";
import { onPress } from "@/lib/press";
import { useSavedQueriesStore } from "@/lib/saved-queries";
import { savedQueryConnectionNames, savedQueryOriginInfo } from "@/lib/saved-query-origin";
import { type Tab, useTableTabs } from "@/lib/table-tabs";

export const openQueryIds = (state: { tabs: Tab[] }) =>
  state.tabs.flatMap((tab) => (tab.kind === "query" ? [tab.id] : []));

export function SavedQueriesList() {
  const queries = useSavedQueriesStore((state) => state.queries);
  const connections = useConnectionsStore((state) => state.connections);
  const originNames = useMemo(() => savedQueryConnectionNames(connections), [connections]);
  const deleteQuery = useSavedQueriesStore((state) => state.deleteQuery);
  const navigate = useNavigate();
  const openIds = useTableTabs(useShallow(openQueryIds));
  const open = useMemo(() => new Set(openIds), [openIds]);
  const openSavedQueryTab = useTableTabs((state) => state.openSavedQueryTab);

  if (queries.length === 0) {
    return (
      <FeatureEmptyState
        icon={FileCodeIcon}
        title="Keine gespeicherten Abfragen."
        featureId="query.snippets"
        action={{ label: "Editor öffnen", onClick: () => void navigate({ to: "/query" }) }}
        className="py-4"
      />
    );
  }

  return (
    <SidebarWindow count={queries.length} label={(index) => queries[index].name}>
      {(index) => {
        const query = queries[index];
        const existingTab = open.has(query.id);
        return (
          <SidebarMenuItem key={query.id}>
            <SidebarMenuButton
              isActive={existingTab}
              {...onPress(() => {
                if (!existingTab) {
                  openSavedQueryTab({ id: query.id, title: query.name, sql: query.sql });
                }
                navigate({ to: "/query/$id", params: { id: query.id } });
              })}
            >
              <FileCodeIcon className="text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">{query.name}</span>
              <SavedQueryOriginLabel info={savedQueryOriginInfo(query.origin, originNames)} />
            </SidebarMenuButton>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                deleteQuery(query.id);
              }}
              className="absolute right-1 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground opacity-0 hover:text-destructive menu-item-hover:opacity-100"
            >
              <TrashIcon className="size-3.5" />
            </button>
          </SidebarMenuItem>
        );
      }}
    </SidebarWindow>
  );
}
