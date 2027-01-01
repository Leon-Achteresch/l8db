import { useNavigate } from "@tanstack/react-router";
import { FilterIcon } from "lucide-react";
import { Suspense, startTransition, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/shallow";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
} from "@/components/ui/sidebar";
import { ExtensionSidebarViews } from "@/features/extensions/extension-sidebar-views";
import { SidebarObjectSelect } from "@/features/sidebar/sidebar-object-select";
import { SidebarObjectTabs } from "@/features/sidebar/sidebar-object-tabs";
import { SidebarTreeContext } from "@/features/sidebar/sidebar-tree-context";
import { siblingConnections } from "@/lib/connection-groups";
import { useActiveConnection, useConnectionsStore } from "@/lib/connections";
import { useActiveCapabilities } from "@/lib/db-selection";
import { INVALID_GROUP_TYPES } from "@/lib/invalid-objects";
import { lazy } from "@/lib/lazy";
import { useSettingsStore } from "@/lib/settings";
import { useSidebarExpansion } from "@/lib/sidebar-expansion";
import { isTreeSearch, useSidebarSearch } from "@/lib/sidebar-search";
import { activateConnectionWithToast, useConnectionSwitch } from "@/lib/ssh";

import { SidebarConnectionPicker } from "./app-sidebar-panel/sidebar-connection-picker";
import { SidebarFooterActions } from "./app-sidebar-panel/sidebar-footer-actions";
import { SidebarScopeSelects } from "./app-sidebar-panel/sidebar-scope-selects";
import { type SidebarTabValue, sidebarTabLabel } from "./app-sidebar-panel/sidebar-tab";
import { SidebarTabContent } from "./app-sidebar-panel/sidebar-tab-content";
import { SidebarTree } from "./app-sidebar-panel/sidebar-tree";
import { useSidebarObjectQueries } from "./app-sidebar-panel/use-sidebar-object-queries";
import { useSidebarScope } from "./app-sidebar-panel/use-sidebar-scope";
import { useSidebarTabs } from "./app-sidebar-panel/use-sidebar-tabs";

const BaasWorkspaceTabs = lazy(() =>
  import("@/features/baas/baas-workspace-tabs").then((module) => ({
    default: module.BaasWorkspaceTabs,
  })),
);
const CompileInvalidButton = lazy(() =>
  import("@/features/sidebar/compile-invalid-button").then((module) => ({
    default: module.CompileInvalidButton,
  })),
);
const SchemaManagerDialog = lazy(() =>
  import("./app-sidebar-panel/schema-manager-dialog").then((module) => ({
    default: module.SchemaManagerDialog,
  })),
);
const TableSearchModal = lazy(() =>
  import("@/features/sidebar/table-search-modal").then((module) => ({
    default: module.TableSearchModal,
  })),
);

export function AppSidebarPanel() {
  const activeConnection = useActiveConnection();
  const isSwitching = useConnectionSwitch((state) => state.isSwitching);
  const switchTargetId = useConnectionSwitch((state) => state.targetId);
  const switchTarget = useConnectionsStore((state) =>
    state.connections.find((connection) => connection.id === switchTargetId),
  );
  const siblings = useConnectionsStore(
    useShallow((state) => siblingConnections(state.connections, activeConnection)),
  );
  const navigate = useNavigate();
  const scope = useSidebarScope(siblings, activeConnection);
  const [selectedTab, setSidebarTab] = useState<SidebarTabValue>("tables");
  const objectNav = useSettingsStore((state) => state.sidebarObjectNav);
  const caps = useActiveCapabilities();
  const layout = useSettingsStore((state) => state.sidebarLayout);
  const tree = layout === "tree" && !caps.object_storage;
  const searching = isTreeSearch(useSidebarSearch("tree")[0]);
  const openFolders = useSidebarExpansion((state) => state.open);
  const q = useSidebarObjectQueries((tab) =>
    tree ? searching || openFolders.has(`folder:${tab}`) : tab === selectedTab,
  );

  const { packages, plainFunctions } = useMemo(() => {
    if (!q.functions) return { packages: undefined, plainFunctions: undefined };
    const pkgs: typeof q.functions = [];
    const plain: typeof q.functions = [];
    for (const fn of q.functions) {
      if (fn.return_type === "PACKAGE") pkgs.push(fn);
      else plain.push(fn);
    }
    return { packages: pkgs, plainFunctions: plain };
  }, [q.functions]);
  const hasPackages = Boolean(packages?.length);
  const sidebarTabs = useSidebarTabs(hasPackages);
  useEffect(() => {
    if (!hasPackages) return;
    const preload = () => void import("@/features/sidebar/sidebar-package-list").catch(() => {});
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(preload, { timeout: 1500 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = window.setTimeout(preload, 200);
    return () => window.clearTimeout(timer);
  }, [hasPackages]);
  const sidebarTab = sidebarTabs.some((tab) => tab.value === selectedTab) ? selectedTab : "tables";
  const [schemaDialogOpen, setSchemaDialogOpen] = useState(false);
  const [searchModalOpen, setSearchModalOpen] = useState(false);
  const [searchModalMounted, setSearchModalMounted] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const changeTab = (value: string) => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
    startTransition(() => setSidebarTab(value as typeof sidebarTab));
  };

  const openSearch = () =>
    startTransition(() => {
      setSearchModalMounted(true);
      setSearchModalOpen(true);
    });
  const canSearch = caps.query_language !== "redis" && !caps.object_storage;

  return (
    <Sidebar
      collapsible="none"
      style={{ width: "var(--sidebar-width)" }}
      className="hidden min-h-0 min-w-0 shrink-0 overflow-hidden md:flex"
    >
      <SidebarHeader data-startup="" className="gap-3.5 border-b p-2">
        <SidebarConnectionPicker
          activeConnection={activeConnection}
          busyId={isSwitching ? switchTargetId : null}
          isSwitching={isSwitching}
          switchTarget={switchTarget}
          onSelect={(id) => {
            if (useConnectionSwitch.getState().isSwitching) return;
            if (id === activeConnection?.id) return;
            void activateConnectionWithToast(id).then((ok) => {
              if (ok) void navigate({ to: "/" });
            });
          }}
        />
        {activeConnection ? (
          <SidebarScopeSelects
            activeConnection={activeConnection}
            caps={caps}
            isSwitching={isSwitching}
            scope={scope}
            onManageSchemas={() => setSchemaDialogOpen(true)}
          />
        ) : null}
      </SidebarHeader>
      {activeConnection?.kind === "postgres" || activeConnection?.kind === "convex" ? (
        <Suspense fallback={null}>
          <BaasWorkspaceTabs
            connection={activeConnection}
            className={objectNav === "tabs" && !tree ? "pt-2" : "border-b py-2"}
          />
        </Suspense>
      ) : null}
      {activeConnection && objectNav === "tabs" && !tree ? (
        <div data-startup="" className="shrink-0 border-b px-2 py-2" data-tour="sidebar-tabs">
          <SidebarObjectTabs tabs={sidebarTabs} value={sidebarTab} onValueChange={changeTab} />
        </div>
      ) : null}
      <SidebarContent ref={contentRef} className="scroll-pt-[72px]">
        {tree && activeConnection ? (
          <SidebarGroup data-startup="" className="pt-0">
            <SidebarTreeContext value={searching ? "search" : "browse"}>
              <SidebarTree
                tabs={sidebarTabs}
                q={q}
                packages={packages}
                plainFunctions={plainFunctions}
                onSearch={canSearch ? openSearch : undefined}
              />
            </SidebarTreeContext>
          </SidebarGroup>
        ) : (
          <SidebarGroup data-startup="">
            <div
              className={
                sidebarTab === "views" ? "flex items-center gap-1 pr-7" : "flex items-center gap-1"
              }
            >
              {activeConnection && objectNav === "select" ? (
                <div className="flex min-w-0 flex-1" data-tour="sidebar-tabs">
                  <SidebarObjectSelect
                    tabs={sidebarTabs}
                    value={sidebarTab}
                    onValueChange={changeTab}
                  />
                </div>
              ) : (
                <SidebarGroupLabel className="flex-1">
                  {sidebarTabLabel(sidebarTab, caps.terms)}
                </SidebarGroupLabel>
              )}
              {caps.invalid_objects &&
              (sidebarTab === "functions" ||
                sidebarTab === "procedures" ||
                sidebarTab === "packages" ||
                sidebarTab === "views") ? (
                <Suspense fallback={null}>
                  <CompileInvalidButton types={INVALID_GROUP_TYPES[sidebarTab] ?? []} />
                </Suspense>
              ) : null}
            </div>
            {canSearch && (sidebarTab === "tables" || sidebarTab === "views") ? (
              <SidebarGroupAction
                onClick={openSearch}
                aria-label="Erweiterte Suche"
                title="Erweiterte Suche mit Regex & SQL WHERE"
              >
                <FilterIcon />
              </SidebarGroupAction>
            ) : null}
            <SidebarGroupContent>
              <SidebarTabContent
                hasConnection={Boolean(activeConnection)}
                objectStorage={caps.object_storage}
                sidebarTab={sidebarTab}
                q={q}
                packages={packages}
                plainFunctions={plainFunctions}
              />
            </SidebarGroupContent>
          </SidebarGroup>
        )}
        <ExtensionSidebarViews />
        {searchModalMounted && (
          <Suspense fallback={null}>
            <TableSearchModal open={searchModalOpen} onOpenChange={setSearchModalOpen} />
          </Suspense>
        )}
      </SidebarContent>
      {activeConnection ? <SidebarFooterActions caps={caps} /> : null}
      {schemaDialogOpen && (
        <Suspense fallback={null}>
          <SchemaManagerDialog open={schemaDialogOpen} onOpenChange={setSchemaDialogOpen} />
        </Suspense>
      )}
    </Sidebar>
  );
}
