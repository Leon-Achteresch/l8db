import { useNavigate } from "@tanstack/react-router";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect } from "react";
import { create } from "zustand";
import { appRouter } from "@/lib/app-router";
import { flushAppStorage } from "@/lib/app-storage";
import { useConnectionsStore } from "@/lib/connections";
import { closeTabWindow, listTabWindows, openTabWindow, type TabWindow } from "@/lib/db/windows";
import { navigateToTab, tabLabel } from "@/lib/tab-navigation";
import {
  adoptStoredTab,
  flushTabs,
  keyForConnection,
  storedTabKeys,
  type Tab,
  tabKey,
  useTableTabs,
} from "@/lib/table-tabs";
import { useActiveWorkspaceTab } from "@/lib/use-active-workspace-tab";
import { popoutTabKey, windowConnectionId } from "@/lib/window-role";

export const useTabWindows = create<{ windows: TabWindow[] }>(() => ({ windows: [] }));

const activeConnection = () => useConnectionsStore.getState().activeId ?? null;

export function applyTabWindows(windows: TabWindow[]) {
  const before = useTabWindows.getState().windows;
  useTabWindows.setState({ windows });
  if (popoutTabKey !== null) return;
  const connection = activeConnection();
  for (const entry of before)
    if (entry.connection === connection && !isTabPoppedOut(windows, connection, entry.key))
      adoptStoredTab(entry.key);
}

if (isTauri()) {
  let announced = false;
  void listen<TabWindow[]>("tab-windows", ({ payload }) => {
    announced = true;
    applyTabWindows(payload);
  }).catch(() => undefined);
  void listTabWindows()
    .then((windows) => {
      if (!announced) applyTabWindows(windows);
    })
    .catch(() => undefined);
}

export function canPopOut(tab: Tab): boolean {
  const connection = activeConnection();
  return (
    popoutTabKey === null &&
    !(tab.kind === "tool" && tab.tool === "workbench") &&
    tab.kind !== "alter-table" &&
    !useConnectionsStore
      .getState()
      .connections.some((entry) => entry.id === connection && entry.temporary)
  );
}

export function isTabPoppedOut(
  windows: TabWindow[],
  connection: string | null,
  key: string | null,
): boolean {
  return windows.some((entry) => entry.key === key && entry.connection === connection);
}

export function useTabPoppedOut(key: string | null): boolean {
  const connection = useConnectionsStore((state) => state.activeId ?? null);
  return useTabWindows(
    (state) => popoutTabKey === null && isTabPoppedOut(state.windows, connection, key),
  );
}

export function tabWindowPath(tab: Tab, connection: string | null): string | null {
  const router = appRouter();
  if (!router) return null;
  const href = navigateToTab((options) => router.buildLocation(options as never).href, tab);
  if (typeof href !== "string") return null;
  const url = new URL(href, "http://l8db.local");
  url.searchParams.set("popout", tabKey(tab));
  if (connection) url.searchParams.set("connection", connection);
  return `${url.pathname}${url.search}`;
}

export async function popOutTab(tab: Tab): Promise<void> {
  const connection = activeConnection();
  const path = tabWindowPath(tab, connection);
  if (!path) return;
  flushTabs();
  await flushAppStorage();
  await openTabWindow(connection, tabKey(tab), path, tabLabel(tab));
}

export function returnTab(key: string): Promise<void> {
  return closeTabWindow(activeConnection(), key);
}

export function usePopoutTab(): Tab | undefined {
  const navigate = useNavigate();
  const ready = useConnectionsStore((state) => (state.activeId ?? null) === windowConnectionId);
  const tab = useTableTabs((state) => state.tabs.find((entry) => tabKey(entry) === popoutTabKey));
  const active = useActiveWorkspaceTab();
  const activeKey = active ? tabKey(active) : null;

  useEffect(() => {
    if (!ready || popoutTabKey === null) return;
    if (!tab) {
      if (isTauri()) void getCurrentWindow().close();
      return;
    }
    if (activeKey === popoutTabKey) return;
    if (activeKey && !storedTabKeys(windowConnectionId).has(activeKey))
      useTableTabs.getState().discardTabs(keyForConnection(windowConnectionId), [activeKey]);
    void navigateToTab(navigate, tab);
  }, [ready, tab, activeKey, navigate]);

  return tab;
}
