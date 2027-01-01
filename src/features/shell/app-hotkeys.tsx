import { useNavigate, useRouter } from "@tanstack/react-router";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AppHotkeyBindings } from "@/features/shell/app-hotkey-bindings";
import { useOpenCommands } from "@/features/shell/use-open-commands";
import { aiEnabled } from "@/lib/ai/access";
import { useAiStore } from "@/lib/ai/store";
import { useActiveConnection } from "@/lib/connections";
import { openAppWindow } from "@/lib/db/windows";
import { isEasyModeTabVisible } from "@/lib/easy-mode";
import { openSqlFileAsTab } from "@/lib/hooks/use-query-file";
import { useRouterSelect } from "@/lib/hooks/use-router-select";
import { emitHotkeyAction, onHotkeyAction, useHotkeysStore } from "@/lib/hotkeys";
import { cycleFocusRegion, focusRegionByName, installFocusRescue } from "@/lib/keyboard-nav";
import { isLive } from "@/lib/open-layers";
import { IS_MAC } from "@/lib/platform";
import { useRefreshConnection } from "@/lib/queries/schema-queries";
import { UI_SCALE_MAX, UI_SCALE_MIN, UI_SCALE_STEP, useSettingsStore } from "@/lib/settings";
import {
  hiddenTabLists,
  isSplitShown,
  standaloneTabs,
  tabAfterClose,
  useSplitView,
} from "@/lib/split-view";
import { navigateToTab } from "@/lib/tab-navigation";
import { queryNeedsCloseConfirmation, tabKey, useTableTabs } from "@/lib/table-tabs";
import { checkUpdatesFromMenu } from "@/lib/updater";
import { useActiveWorkspaceTab } from "@/lib/use-active-workspace-tab";

interface Definition {
  id: string;
  action: () => void;
  possible?: () => boolean;
  relay?: boolean;
  requiresConnection?: boolean;
}

export function AppHotkeys() {
  const easyMode = useSettingsStore((state) => state.easyMode);
  const navigate = useNavigate();
  const router = useRouter();
  const inQueryRoute = useRouterSelect((state) => state.location.pathname.startsWith("/query"));
  const activeTab = useActiveWorkspaceTab();
  const connection = useActiveConnection();
  const { refresh } = useRefreshConnection();
  const overrides = useHotkeysStore((state) => state.overrides);

  const activeKey = activeTab ? tabKey(activeTab) : null;

  const focusedPaneTabs = useCallback(() => {
    const split = useSplitView.getState();
    if (easyMode || !isSplitShown(split, activeKey)) return null;
    return {
      keys: split.paneTabs[split.focusedPane] ?? [],
      active: split.panes[split.focusedPane],
    };
  }, [easyMode, activeKey]);

  const masterTabs = useCallback(() => {
    const visible = useTableTabs
      .getState()
      .tabs.filter((tab) => isEasyModeTabVisible(tab, easyMode));
    const split = useSplitView.getState();
    if (easyMode) return visible;
    const key = tabAfterClose(new Set());
    const entry = visible.find((tab) => tabKey(tab) === key);
    const tabs = standaloneTabs(visible, hiddenTabLists(split));
    return entry ? [entry, ...tabs] : tabs;
  }, [easyMode]);

  const showKey = useCallback(
    (key: string | undefined) => {
      if (!key) return;
      const tab = useTableTabs.getState().tabs.find((entry) => tabKey(entry) === key);
      if (tab) navigateToTab(navigate, tab);
      else useSplitView.getState().reveal(key);
    },
    [navigate],
  );

  const goToTabIndex = useCallback(
    (index: number, last = false) => {
      const pane = focusedPaneTabs();
      if (pane) {
        showKey(last ? pane.keys.at(-1) : pane.keys[index]);
        return;
      }
      const tabs = masterTabs();
      if (tabs.length === 0) return;
      const target = last ? tabs[tabs.length - 1] : tabs[index];
      if (target) navigateToTab(navigate, target);
    },
    [navigate, masterTabs, focusedPaneTabs, showKey],
  );

  const stepTab = useCallback(
    (direction: 1 | -1) => {
      const pane = focusedPaneTabs();
      if (pane) {
        if (pane.keys.length < 2) return;
        const current = pane.active ? pane.keys.indexOf(pane.active) : -1;
        showKey(
          pane.keys[
            current === -1 ? 0 : (current + direction + pane.keys.length) % pane.keys.length
          ],
        );
        return;
      }
      const tabs = masterTabs();
      if (tabs.length < 2) return;
      const current = activeKey ? tabs.findIndex((tab) => tabKey(tab) === activeKey) : -1;
      const next = current === -1 ? 0 : (current + direction + tabs.length) % tabs.length;
      const target = tabs[next];
      if (target) navigateToTab(navigate, target);
    },
    [activeKey, navigate, masterTabs, focusedPaneTabs, showKey],
  );

  const closeActiveTab = useCallback(() => {
    const pane = focusedPaneTabs();
    if (pane) {
      if (pane.active)
        window.dispatchEvent(new CustomEvent("l8db:request-close-tab", { detail: pane.active }));
      return;
    }
    if (!easyMode && useSplitView.getState().panes.length > 1) {
      if (activeKey)
        window.dispatchEvent(new CustomEvent("l8db:request-close-tab", { detail: activeKey }));
      return;
    }
    const tabs = useTableTabs.getState().tabs.filter((tab) => isEasyModeTabVisible(tab, easyMode));
    if (tabs.length === 0) {
      if (IS_MAC && isTauri()) void getCurrentWindow().close();
      return;
    }
    const key = activeKey ?? (tabs.length > 0 ? tabKey(tabs[tabs.length - 1]) : null);
    if (!key) return;
    const index = tabs.findIndex((tab) => tabKey(tab) === key);
    const tab = useTableTabs.getState().tabs.find((entry) => tabKey(entry) === key);
    if (tab?.kind === "query" && queryNeedsCloseConfirmation(tab)) {
      window.dispatchEvent(new CustomEvent("l8db:request-close-tab", { detail: key }));
      return;
    }
    const close = () => useTableTabs.getState().closeTab(key);
    const next = tabs[index + 1] ?? tabs[index - 1];
    if (!next) {
      void navigate({ to: "/" }).finally(close);
      return;
    }
    if (tabKey(next) === key) {
      close();
      return;
    }
    void Promise.resolve(navigateToTab(navigate, next)).finally(close);
  }, [activeKey, navigate, easyMode, focusedPaneTabs]);

  const reopenTab = useCallback(() => {
    const restored = useTableTabs.getState().reopenLastTab();
    if (restored) navigateToTab(navigate, restored);
  }, [navigate]);

  const newQueryTab = useCallback(() => {
    const id = useTableTabs.getState().openQueryTab();
    void navigate({ to: "/query/$id", params: { id } });
  }, [navigate]);

  const openFileAsTab = useCallback(async () => {
    const id = await openSqlFileAsTab();
    if (id) void navigate({ to: "/query/$id", params: { id } });
  }, [navigate]);

  const handleRefresh = useCallback(() => {
    void refresh();
  }, [refresh]);

  const zoom = useCallback((delta: number | null) => {
    const { uiScale, setUiScale } = useSettingsStore.getState();
    setUiScale(delta === null ? 100 : uiScale + delta);
  }, []);

  const canStepTab = () => (focusedPaneTabs()?.keys ?? masterTabs()).length > 1;
  const canCloseTab = () => {
    const pane = focusedPaneTabs();
    if (pane) return Boolean(pane.active);
    return !easyMode && useSplitView.getState().panes.length > 1
      ? activeKey !== null
      : masterTabs().length > 0;
  };
  const canReopenTab = () =>
    useTableTabs
      .getState()
      .recentlyClosed.some((tab) => (tab.closedConnectionId ?? null) === (connection?.id ?? null));
  const uiScale = () => useSettingsStore.getState().uiScale;

  const lastHistoryIndex = useRef(router.history.location.state.__TSR_index);
  useEffect(
    () =>
      router.history.subscribe(({ location, action }) => {
        const index = location.state.__TSR_index;
        lastHistoryIndex.current =
          action.type === "PUSH" ? index : Math.max(index, lastHistoryIndex.current);
      }),
    [router],
  );

  useOpenCommands();

  const definitions: Definition[] = [
    { id: "tab.newQuery", action: newQueryTab },
    { id: "tab.close", action: closeActiveTab, possible: canCloseTab },
    { id: "tab.reopen", action: reopenTab, possible: canReopenTab },
    { id: "tab.next", action: () => stepTab(1), possible: canStepTab },
    { id: "tab.prev", action: () => stepTab(-1), possible: canStepTab },
    { id: "tab.jump1", action: () => goToTabIndex(0) },
    { id: "tab.jump2", action: () => goToTabIndex(1) },
    { id: "tab.jump3", action: () => goToTabIndex(2) },
    { id: "tab.jump4", action: () => goToTabIndex(3) },
    { id: "tab.jump5", action: () => goToTabIndex(4) },
    { id: "tab.jump6", action: () => goToTabIndex(5) },
    { id: "tab.jump7", action: () => goToTabIndex(6) },
    { id: "tab.jump8", action: () => goToTabIndex(7) },
    { id: "tab.last", action: () => goToTabIndex(0, true) },
    { id: "app.refresh", action: handleRefresh, possible: () => connection !== null },
    { id: "go.home", action: () => void navigate({ to: "/" }) },
    {
      id: "go.back",
      action: () => router.history.back(),
      possible: () => router.history.canGoBack(),
    },
    {
      id: "go.forward",
      action: () => router.history.forward(),
      possible: () => router.history.location.state.__TSR_index < lastHistoryIndex.current,
    },
    { id: "go.connections", action: () => void navigate({ to: "/connections" }) },
    { id: "go.mcp", action: () => void navigate({ to: "/mcp" }) },
    { id: "settings.open", action: () => void navigate({ to: "/settings" }) },
    {
      id: "ai.toggle",
      action: () => {
        if (!aiEnabled()) return;
        const ai = useAiStore.getState();
        ai.setOpen(!ai.open);
      },
    },
    {
      id: "window.new",
      action: () =>
        void openAppWindow().catch((error) =>
          toast.error(`Fenster konnte nicht geöffnet werden: ${String(error)}`),
        ),
    },
    { id: "focus.nextRegion", action: () => cycleFocusRegion(1) },
    { id: "focus.prevRegion", action: () => cycleFocusRegion(-1) },
    { id: "focus.sidebar", relay: true, action: () => emitHotkeyAction("focus.sidebar") },
    { id: "focus.content", action: () => focusRegionByName("content") },
    {
      id: "view.zoomIn",
      action: () => zoom(UI_SCALE_STEP),
      possible: () => uiScale() < UI_SCALE_MAX,
    },
    {
      id: "view.zoomOut",
      action: () => zoom(-UI_SCALE_STEP),
      possible: () => uiScale() > UI_SCALE_MIN,
    },
    { id: "view.zoomReset", action: () => zoom(null), possible: () => uiScale() !== 100 },
    { id: "menu.about", action: () => void navigate({ to: "/about" }) },
    { id: "menu.docs", action: () => void navigate({ to: "/docs" }) },
    { id: "menu.releaseNotes", action: () => void navigate({ to: "/release-notes" }) },
    { id: "menu.discover", action: () => void navigate({ to: "/discover" }) },
    { id: "menu.updates", action: () => void checkUpdatesFromMenu() },
    {
      id: "view.split",
      relay: true,
      action: () => {
        if (!easyMode) emitHotkeyAction("view.split");
      },
    },
    {
      id: "objects.search",
      relay: true,
      action: () => emitHotkeyAction("objects.search"),
      requiresConnection: true,
    },
    {
      id: "query.openFile",
      action: () => void openFileAsTab(),
    },
    {
      id: "query.saveAs",
      relay: true,
      action: () => emitHotkeyAction("query.saveAs"),
    },
    {
      id: "app.focusSearch",
      relay: true,
      action: () => emitHotkeyAction("app.focusSearch"),
    },
  ];

  const definitionsRef = useRef(definitions);
  definitionsRef.current = definitions;
  const [bindings] = useState(() =>
    definitions.map(({ id, requiresConnection }) => ({ id, requiresConnection })),
  );
  const definition = useCallback(
    (id: string) => definitionsRef.current.find((entry) => entry.id === id),
    [],
  );
  const run = useCallback((id: string) => definition(id)?.action(), [definition]);

  useEffect(() => {
    const stops = definitionsRef.current.flatMap(({ id, relay }) =>
      relay
        ? []
        : onHotkeyAction(
            id,
            () => run(id),
            () => definition(id)?.possible?.() ?? true,
          ),
    );
    return () => {
      for (const stop of stops) stop();
    };
  }, [run, definition]);

  useEffect(installFocusRescue, []);

  useEffect(() => {
    const unlisten = Promise.resolve()
      .then(() =>
        getCurrentWindow().listen<string>("menu-action", ({ payload }) => {
          if (isLive(payload)) emitHotkeyAction(payload);
        }),
      )
      .catch(() => null);
    return () => {
      void unlisten.then((stop) => stop?.());
    };
  }, []);

  return (
    <AppHotkeyBindings
      bindings={bindings}
      easyMode={easyMode}
      connected={connection !== null}
      overrides={overrides}
      inQueryRoute={inQueryRoute}
      run={run}
    />
  );
}
