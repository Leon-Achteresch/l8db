import {
  AutoScroller,
  type DragEndEvent,
  defaultPreset,
  Feedback,
  PointerActivationConstraints,
} from "@dnd-kit/dom";
import { DragDropProvider, PointerSensor } from "@dnd-kit/react";
import { isSortable } from "@dnd-kit/react/sortable";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { Suspense, useEffect, useRef, useSyncExternalStore } from "react";
import { ChangeSurface } from "@/components/motion/change-surface";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { DeferredOutlet } from "@/features/shell/deferred-outlet";
import { MasterSelectionScope } from "@/features/shell/master-selection-scope";
import { PoppedOutTabView } from "@/features/shell/popped-out-tab-view";
import { NewPaneDropZone } from "@/features/shell/split-workspace/new-pane-drop-zone";
import { TableTabs } from "@/features/shell/table-tabs";
import { WorkspacePendingView } from "@/features/shell/workspace-pending-view";
import { isEasyModeTabVisible } from "@/lib/easy-mode";
import { useFkDrawerStack } from "@/lib/fk-drawer-stack";
import { useDebounced } from "@/lib/hooks/use-debounced";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { useRouterSelect } from "@/lib/hooks/use-router-select";
import { useWriteModeExpiry } from "@/lib/hooks/use-write-mode-expiry";
import { lazy } from "@/lib/lazy";
import { usePaneSourceKey } from "@/lib/master-detail";
import { useSettingsStore } from "@/lib/settings";
import {
  hiddenTabLists,
  isBoundToSplit,
  placeOpenTab,
  standaloneTabs,
  useSplitShown,
  useSplitView,
} from "@/lib/split-view";
import {
  type DropSource,
  type DropTarget,
  resolveDrop,
  showDropPreview,
  tabDragData,
} from "@/lib/tab-drop";
import { navigateToTab, tabLabel } from "@/lib/tab-navigation";
import { useTabPoppedOut } from "@/lib/tab-windows";
import { tabKey, useTableTabs } from "@/lib/table-tabs";
import { toolIdForPath } from "@/lib/tool-tabs";
import { useActiveWorkspaceTab } from "@/lib/use-active-workspace-tab";
import { useTabContentFocus } from "@/lib/use-tab-content-focus";
import { popoutTabKey } from "@/lib/window-role";

const SplitWorkspace = lazy(
  () => import("./split-workspace").then(({ SplitWorkspace }) => ({ default: SplitWorkspace })),
  <WorkspacePendingView label="Geteilte Ansicht" />,
);

const FkDrawerStack = lazy(() =>
  import("@/features/table/fk-drawer-stack").then((module) => ({ default: module.FkDrawerStack })),
);
const SqlIntellisenseSync = lazy(() => import("@/features/shell/sql-intellisense-sync"));

function subscribeMonacoReady(notify: () => void) {
  window.addEventListener("l8db:monaco-ready", notify);
  return () => window.removeEventListener("l8db:monaco-ready", notify);
}

function isMonacoReady() {
  return "MonacoEnvironment" in self;
}

type Operation = DragEndEvent["operation"];

function dropSource(operation: Operation): DropSource | null {
  const { source } = operation;
  if (!source) return null;
  if (source.type === "pane") return { type: "pane", index: Number(source.data?.index) };
  const tab = tabDragData(source.data);
  return tab ? { type: "tab", key: tab.key } : null;
}

function dropTarget(operation: Operation, point: { x: number; y: number }): DropTarget | null {
  const { source } = operation;
  for (const element of document.querySelectorAll<HTMLElement>("[data-drop-zone]")) {
    const rect = element.getBoundingClientRect();
    if (point.x < rect.left || point.x > rect.right || point.y < rect.top || point.y > rect.bottom)
      continue;
    const id = element.dataset.dropZone ?? "";
    if (id === "master" || id.startsWith("strip:")) {
      const pane = id === "master" ? "master" : Number(id.slice(6));
      const tab = source?.type === "tab" ? tabDragData(source.data) : null;
      if (!tab || tab.group === (pane === "master" ? "main" : `pane-${pane}`)) return null;
      if (pane === "master" && isBoundToSplit(useSplitView.getState(), tab.key)) return null;
      return {
        type: "strip",
        pane,
        left: rect.left,
        tabs: [...element.querySelectorAll<HTMLElement>("[data-tab-key]")].map((tab) => {
          const box = tab.getBoundingClientRect();
          return { left: box.left, right: box.right };
        }),
      };
    }
    const pane = id.slice(5);
    return { type: "pane", pane: pane === "single" ? "single" : Number(pane), rect };
  }
  return null;
}

const sensors = [
  PointerSensor.configure({
    activationConstraints: () => [new PointerActivationConstraints.Distance({ value: 5 })],
    preventActivation: () => false,
  }),
];

const plugins = defaultPreset.plugins
  .filter((plugin) => plugin !== AutoScroller)
  .map((plugin) => (plugin === Feedback ? Feedback.configure({ dropAnimation: null }) : plugin));

const tableTabs = <TableTabs />;

export function WorkspaceLayout() {
  const { ref: motionRef } = useNewFeatureVisibility<HTMLDivElement>("workspace.motion");
  const pathname = useRouterSelect((state) => state.location.pathname);
  const easyMode = useSettingsStore((state) => state.easyMode);
  const tool = useRouterSelect((state) => toolIdForPath(state.location.pathname));
  const openToolTab = useTableTabs((state) => state.openToolTab);

  useEffect(() => {
    if (tool && tool !== "compare" && tool !== "schema-compare" && tool !== "workbench")
      openToolTab(tool);
  }, [tool, openToolTab]);

  const activeTab = useActiveWorkspaceTab();
  const pendingTab = useActiveWorkspaceTab(true);
  const switchingTab = pendingTab && (!activeTab || tabKey(pendingTab) !== tabKey(activeTab));
  const slowSwitch = useDebounced(Boolean(switchingTab), 150);
  const navigate = useNavigate();
  const router = useRouter();
  const split = useSplitView((state) => state.panes.length > 1);
  const routeKey = activeTab ? tabKey(activeTab) : "";
  const shown = useSplitShown(routeKey || null);
  const splitActive = !easyMode && shown && popoutTabKey === null;
  const poppedOut = useTabPoppedOut(routeKey || null);
  useWriteModeExpiry();
  const hasFkDrawer = useFkDrawerStack((state) => state.stack.length > 0);
  const fkDrawerUsed = useRef(false);
  if (hasFkDrawer) fkDrawerUsed.current = true;
  const monacoReady = useSyncExternalStore(subscribeMonacoReady, isMonacoReady);
  const reveal = useSplitView((state) => state.reveal);
  const selectionKey = usePaneSourceKey(routeKey || null);
  const previousKey = useRef("");
  const dropped = useRef(false);
  const beforePress = useRef<{
    route: string;
    href: string;
    split: Pick<ReturnType<typeof useSplitView.getState>, "panes" | "focusedPane" | "away">;
  } | null>(null);
  const previewFrame = useRef<number | null>(null);
  const pendingPreview = useRef<{ operation: Operation; to?: { x: number; y: number } } | null>(
    null,
  );
  useTabContentFocus(routeKey, !switchingTab);

  useEffect(() => {
    if (!easyMode && popoutTabKey === null && routeKey && previousKey.current !== routeKey)
      reveal(routeKey);
    previousKey.current = routeKey;
  }, [routeKey, reveal, easyMode]);

  const resolve = (operation: Operation, to?: { x: number; y: number }) => {
    const source = dropSource(operation);
    const point = to ?? operation.position.current;
    if (easyMode || !source || !point) return null;
    const state = useSplitView.getState();
    return resolveDrop(source, dropTarget(operation, point), point, {
      paneTabs: state.panes.length > 1 ? state.paneTabs : [],
      single: useTableTabs.getState().tabs.map(tabKey),
      active: routeKey || null,
    });
  };
  const cancelScheduledPreview = () => {
    if (previewFrame.current !== null) {
      cancelAnimationFrame(previewFrame.current);
      previewFrame.current = null;
    }
    pendingPreview.current = null;
  };
  const preview = (operation: Operation, to?: { x: number; y: number }) => {
    pendingPreview.current = { operation, to };
    if (previewFrame.current !== null) return;
    previewFrame.current = requestAnimationFrame(() => {
      previewFrame.current = null;
      const next = pendingPreview.current;
      pendingPreview.current = null;
      if (!next || dropped.current) return;
      showDropPreview(resolve(next.operation, next.to)?.preview ?? null);
    });
  };
  const masterKeys = () =>
    standaloneTabs(
      useTableTabs.getState().tabs.filter((tab) => isEasyModeTabVisible(tab, easyMode)),
      easyMode ? [] : hiddenTabLists(useSplitView.getState()),
    ).map(tabKey);
  const followFocus = (fallback: string | null, standalone = false) => {
    const state = useSplitView.getState();
    if (standalone && fallback) state.reveal(fallback);
    const key = !standalone && state.panes.length > 1 ? state.panes[state.focusedPane] : fallback;
    const tab = useTableTabs.getState().tabs.find((entry) => tabKey(entry) === key);
    if (tab && key !== routeKey) navigateToTab(navigate, tab);
  };

  return (
    <DragDropProvider
      sensors={sensors}
      plugins={plugins}
      onDragStart={({ operation }) => {
        dropped.current = false;
        cancelScheduledPreview();
        const key = tabDragData(operation.source?.data)?.key;
        const last = beforePress.current;
        if (!key || !last || last.route === key) return;
        const tab = useTableTabs.getState().tabs.find((entry) => tabKey(entry) === last.route);
        useSplitView.setState(last.split);
        if (tab) navigateToTab(navigate, tab);
        else void navigate({ href: last.href });
      }}
      onDragOver={(event) => {
        if (dropped.current) event.preventDefault();
        else preview(event.operation);
      }}
      onDragMove={({ operation, to }) => preview(operation, to)}
      onDragEnd={({ operation, canceled, nativeEvent }, manager) => {
        dropped.current = true;
        cancelScheduledPreview();
        const point =
          nativeEvent instanceof MouseEvent
            ? { x: nativeEvent.clientX, y: nativeEvent.clientY }
            : undefined;
        const result = canceled ? null : resolve(operation, point);
        showDropPreview(null);
        const { source } = operation;
        if (canceled || !source) return;
        void manager.renderer.rendering.then(() => {
          const key = tabDragData(source.data)?.key ?? null;
          const sorted = isSortable(source) && source.initialIndex !== source.index;
          const group = isSortable(source) ? String(source.group ?? "") : "";
          if (key && sorted) {
            if (group === "main")
              placeOpenTab(
                key,
                masterKeys().filter((entry) => entry !== key)[source.index] ?? null,
              );
            else if (group.startsWith("pane-"))
              useSplitView.getState().moveTab(key, Number(group.slice(5)), source.index);
          }
          const action = easyMode ? null : result?.action;
          const store = useSplitView.getState();
          if (action?.type === "swap") store.swapPanes(action.from, action.to);
          else if (action?.type === "move") store.moveTab(action.key, action.pane, action.at);
          else if (action?.type === "detach")
            store.detach(action.key, masterKeys()[action.at] ?? null);
          else if (action?.type === "split")
            store.split({
              activeKey: routeKey || null,
              key: action.key,
              target: action.pane === "single" ? undefined : action.pane,
              edge: action.edge,
            });
          if (action || (key && sorted))
            followFocus(key, action?.type === "detach" || (!action && group === "main"));
        });
      }}
    >
      {monacoReady && (
        <Suspense fallback={null}>
          <SqlIntellisenseSync />
        </Suspense>
      )}
      <div
        onPointerDownCapture={() => {
          const { panes, focusedPane, away } = useSplitView.getState();
          const route = pendingTab ? tabKey(pendingTab) : routeKey;
          const { href } = router.state.location;
          beforePress.current = { route, href, split: { panes, focusedPane, away } };
        }}
        className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        {popoutTabKey === null && (
          <header
            data-startup=""
            data-focus-region="tabs"
            className="flex h-9 shrink-0 items-center gap-1.5 border-b border-border/70 bg-primary/[0.035] px-1.5"
          >
            <SidebarTrigger className="size-7 rounded-full" />
            {tableTabs}
          </header>
        )}
        <div
          ref={motionRef}
          className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          <div
            data-focus-region="content"
            inert={Boolean(switchingTab)}
            className="absolute inset-0 flex flex-col overflow-hidden"
          >
            {splitActive ? (
              <SplitWorkspace />
            ) : poppedOut && activeTab ? (
              <PoppedOutTabView tab={activeTab} />
            ) : (
              <>
                <DeferredOutlet>
                  {(outlet) => (
                    <ChangeSurface
                      changeKey={routeKey || pathname}
                      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
                    >
                      <MasterSelectionScope selectionKey={selectionKey}>
                        {outlet}
                      </MasterSelectionScope>
                    </ChangeSurface>
                  )}
                </DeferredOutlet>
                {!easyMode && activeTab && !split && popoutTabKey === null && <NewPaneDropZone />}
              </>
            )}
          </div>
          {switchingTab && slowSwitch && <WorkspacePendingView label={tabLabel(pendingTab)} />}
          {fkDrawerUsed.current && (
            <Suspense fallback={null}>
              <FkDrawerStack />
            </Suspense>
          )}
        </div>
      </div>
    </DragDropProvider>
  );
}
