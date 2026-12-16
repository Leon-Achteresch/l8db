import { create } from "zustand";
import { persist, type StorageValue } from "zustand/middleware";
import { createBufferedJsonStorage } from "@/lib/buffered-storage";
import { useConnectionsStore } from "@/lib/connections";
import {
  forgetSchemaCompare,
  LEGACY_SCHEMA_COMPARE_ID,
  schemaCompareIds,
} from "@/lib/schema-compare/persistence";
import { popoutTabKey } from "@/lib/window-role";
import { mergeOwnChanges, syncAcrossWindows } from "@/lib/window-sync";
import { createCloseActions } from "./close-actions";
import { MAX_RECENTLY_CLOSED } from "./helpers";
import { createOpenActions } from "./open-actions";
import { createQueryActions } from "./query-actions";
import { withoutRepeatedSql } from "./query-tabs";
import { keyForConnection, readPersistedActiveConnectionId, tabKey } from "./tab-keys";
import type { ClosedTab, Tab, TableTab, TabsState } from "./types";

type PersistedTabs = Partial<Pick<TabsState, "tabs" | "tabsByConnection" | "recentlyClosed">>;

let flushed: Record<string, Tab[]> = {};
let flushedClosed: ClosedTab[] = [];
let shared: { key: string; tabs: Tab[] } | undefined;
let sharedClosed: ClosedTab[] | undefined;
let remoteTabs: string | null | undefined;
let remoteTimer: ReturnType<typeof setTimeout> | undefined;

const persistable = (tabs: Tab[]) =>
  tabs.filter((tab) => !(tab.kind === "tool" && tab.tool === "workbench")).map(withoutRepeatedSql);

const mergeTabs = (theirs: Tab[], before: Tab[], mine: Tab[]) =>
  mergeOwnChanges(theirs, before, mine, tabKey, true);

const closedId = (tab: ClosedTab) => tab.recoveryId ?? tabKey(tab);

function mergeClosed(theirs: ClosedTab[], before: ClosedTab[], mine: ClosedTab[]): ClosedTab[] {
  const known = new Set(before.map(closedId));
  const fresh = mine.filter((tab) => !known.has(closedId(tab)));
  const ids = new Set(fresh.map(closedId));
  return [
    ...fresh,
    ...mergeOwnChanges(theirs, before, mine, closedId).filter((tab) => !ids.has(closedId(tab))),
  ].slice(0, MAX_RECENTLY_CLOSED);
}

function persistedTabs(state: TabsState): PersistedTabs {
  return {
    tabsByConnection: Object.fromEntries(
      Object.entries(state.tabsByConnection).map(([key, tabs]) => [key, persistable(tabs)]),
    ),
    recentlyClosed: state.recentlyClosed.map(withoutRepeatedSql),
  };
}

function withSharedTabs(latest: StorageValue<PersistedTabs>): StorageValue<PersistedTabs> {
  let value = latest;
  if (remoteTabs !== undefined) {
    applyRemoteTabs();
    value = { ...value, state: persistedTabs(useTableTabs.getState()) };
  }
  const current = useTableTabs.getState();
  const before = flushed;
  const beforeClosed = flushedClosed;
  flushed = current.tabsByConnection;
  flushedClosed = current.recentlyClosed;
  let state = value.state;
  if (sharedClosed) {
    sharedClosed = mergeClosed(sharedClosed, beforeClosed, current.recentlyClosed);
    state = { ...state, recentlyClosed: sharedClosed.map(withoutRepeatedSql) };
  }
  if (shared) {
    const { key } = shared;
    shared.tabs = mergeTabs(shared.tabs, before[key] ?? [], current.tabsByConnection[key] ?? []);
    if (shared.tabs.length > 0 || key in current.tabsByConnection)
      state = {
        ...state,
        tabsByConnection: { ...state.tabsByConnection, [key]: persistable(shared.tabs) },
      };
  }
  return state === value.state ? value : { ...value, state };
}

const isSchemaCompare = (tab: Tab) => tab.kind === "tool" && tab.tool === "schema-compare";

function withSchemaCompareId<T extends Tab>(tab: T): T {
  return tab.kind === "tool" && tab.tool === "schema-compare" && !tab.id
    ? { ...tab, id: LEGACY_SCHEMA_COMPARE_ID }
    : tab;
}

const tabsStorage = createBufferedJsonStorage<PersistedTabs>(
  () => window.localStorage,
  250,
  withSharedTabs,
);

export function flushTabs() {
  tabsStorage.flush();
}

export const useTableTabs = create<TabsState>()(
  persist(
    (set, get) => ({
      tabs: [],
      tabsByConnection: {},
      recentlyClosed: [],

      ...createOpenActions(set, get),
      ...createCloseActions(set, get),
      ...createQueryActions(set, get),
    }),
    {
      name: "l8db.table-tabs",
      storage: tabsStorage,
      version: 4,
      migrate: (persistedState: unknown, version: number) => {
        if (version === 0) {
          const old = persistedState as { tabs: { schema: string; table: string }[] };
          const tabs: Tab[] = (old.tabs ?? []).map((t) => ({
            kind: "table" as const,
            ...t,
            entityType: "table" as const,
          }));
          const activeId = readPersistedActiveConnectionId();
          return {
            tabs,
            tabsByConnection: activeId ? { [activeId]: tabs } : {},
          };
        }
        if (version === 1) {
          const old = persistedState as { tabs: TableTab[] };
          const tabs: Tab[] = (old.tabs ?? []).map((t) =>
            t.kind === "table" ? { ...t, entityType: t.entityType ?? "table" } : t,
          );
          const activeId = readPersistedActiveConnectionId();
          return {
            tabs,
            tabsByConnection: activeId ? { [activeId]: tabs } : {},
          };
        }
        if (version === 2) {
          const old = persistedState as { tabs: Tab[] };
          const tabs = old.tabs ?? [];
          const activeId = readPersistedActiveConnectionId();
          return {
            tabs,
            tabsByConnection: activeId ? { [activeId]: tabs } : {},
          };
        }
        return persistedState as PersistedTabs;
      },
      partialize: persistedTabs,
      merge: (persistedState, currentState) => {
        const stored = persistedState as Partial<TabsState> | undefined;
        const tabsByConnection = Object.fromEntries(
          Object.entries(stored?.tabsByConnection ?? {}).map(([key, tabs]) => [
            key,
            tabs.map(withSchemaCompareId),
          ]),
        );
        const key = keyForConnection(useConnectionsStore.getState().activeId);
        return {
          ...currentState,
          recentlyClosed: (stored?.recentlyClosed ?? []).map(withSchemaCompareId),
          tabsByConnection,
          tabs: tabsByConnection[key] ?? [],
        };
      },
    },
  ),
);

flushed = useTableTabs.getState().tabsByConnection;
flushedClosed = useTableTabs.getState().recentlyClosed;

useConnectionsStore.subscribe((state, previous) => {
  if (state.activeId === previous.activeId) return;
  const current = useTableTabs.getState();
  const key = keyForConnection(state.activeId);
  const left = keyForConnection(previous.activeId);
  const next = current.tabsByConnection[key] ?? [];
  const carried = current.tabs.filter(isSchemaCompare);
  let leftTabs =
    carried.length === 0
      ? current.tabsByConnection[left]
      : current.tabs.filter((tab) => !isSchemaCompare(tab));
  if (shared?.key === left) leftTabs = mergeTabs(shared.tabs, flushed[left] ?? [], leftTabs ?? []);
  shared = undefined;
  const byConnection =
    leftTabs === current.tabsByConnection[left] || leftTabs === undefined
      ? current.tabsByConnection
      : { ...current.tabsByConnection, [left]: leftTabs };
  if (carried.length === 0) {
    useTableTabs.setState({ tabs: next, tabsByConnection: byConnection });
    return;
  }
  const keys = new Set(next.map(tabKey));
  const tabs = [...next, ...carried.filter((tab) => !keys.has(tabKey(tab)))];
  useTableTabs.setState({ tabs, tabsByConnection: { ...byConnection, [key]: tabs } });
});

let syncing = false;

function hasSchemaCompareTab(tabs: readonly Tab[]): boolean {
  for (let i = 0; i < tabs.length; i++) {
    if (isSchemaCompare(tabs[i])) return true;
  }
  return false;
}

function isPureAppend(previous: readonly Tab[], current: readonly Tab[]): boolean {
  if (current.length < previous.length) return false;
  for (let i = 0; i < previous.length; i++) {
    if (previous[i] !== current[i]) return false;
  }
  return true;
}

useTableTabs.subscribe((state, previous) => {
  if (
    syncing ||
    (state.tabsByConnection === previous.tabsByConnection &&
      state.recentlyClosed === previous.recentlyClosed &&
      state.tabs === previous.tabs)
  )
    return;
  if (state.recentlyClosed === previous.recentlyClosed) {
    let maybeRemoved = false;
    if (state.tabs !== previous.tabs && !isPureAppend(previous.tabs, state.tabs)) {
      if (state.tabs.length === previous.tabs.length) {
        for (let i = 0; i < previous.tabs.length; i++) {
          if (previous.tabs[i] !== state.tabs[i] && isSchemaCompare(previous.tabs[i])) {
            maybeRemoved = true;
            break;
          }
        }
      } else if (hasSchemaCompareTab(previous.tabs)) {
        maybeRemoved = true;
      }
    }
    if (!maybeRemoved && state.tabsByConnection !== previous.tabsByConnection) {
      for (const [key, prevList] of Object.entries(previous.tabsByConnection)) {
        const nextList = state.tabsByConnection[key];
        if (nextList === prevList) continue;
        if (nextList && isPureAppend(prevList, nextList)) continue;
        if (nextList && nextList.length === prevList.length) {
          for (let i = 0; i < prevList.length; i++) {
            if (prevList[i] !== nextList[i] && isSchemaCompare(prevList[i])) {
              maybeRemoved = true;
              break;
            }
          }
          if (maybeRemoved) break;
        } else if (hasSchemaCompareTab(prevList)) {
          maybeRemoved = true;
          break;
        }
      }
    }
    if (!maybeRemoved) return;
  }
  const all = (value: TabsState) => [
    value.tabs,
    value.recentlyClosed,
    ...Object.values(value.tabsByConnection),
  ];
  const kept = schemaCompareIds(all(state));
  for (const id of schemaCompareIds(all(previous))) if (!kept.has(id)) void forgetSchemaCompare(id);
});

export function popoutWindowTabs(stored: Tab[], current: Tab[], own: string): Tab[] {
  const mine = current.find((tab) => tabKey(tab) === own);
  return mine ? stored.map((tab) => (tabKey(tab) === own ? mine : tab)) : stored;
}

export function storedTabKeys(connectionId: string | null): Set<string> {
  try {
    const raw = window.localStorage.getItem("l8db.table-tabs");
    const state = (JSON.parse(raw ?? "null") as { state?: PersistedTabs } | null)?.state;
    return new Set((state?.tabsByConnection?.[keyForConnection(connectionId)] ?? []).map(tabKey));
  } catch {
    return new Set();
  }
}

const returning = new Map<string, Tab | undefined>();

function adoptShared(own: string): Tab | undefined {
  const key = keyForConnection(useConnectionsStore.getState().activeId);
  const theirs = shared?.key === key ? shared.tabs.find((tab) => tabKey(tab) === own) : undefined;
  const { tabs, tabsByConnection } = useTableTabs.getState();
  const mine = tabs.find((tab) => tabKey(tab) === own);
  if (!theirs || !mine || JSON.stringify(theirs) === JSON.stringify(mine)) return mine;
  const swap = (list: Tab[]) => list.map((tab) => (tabKey(tab) === own ? theirs : tab));
  useTableTabs.setState({
    tabs: swap(tabs),
    tabsByConnection: { ...tabsByConnection, [key]: swap(tabsByConnection[key] ?? tabs) },
  });
  return theirs;
}

export function adoptStoredTab(own: string) {
  returning.set(own, adoptShared(own));
  setTimeout(() => returning.delete(own), 10_000);
}

function adoptReturningTabs() {
  for (const [own, seen] of returning) {
    const mine = useTableTabs.getState().tabs.find((tab) => tabKey(tab) === own);
    if (mine !== seen) returning.delete(own);
    else returning.set(own, adoptShared(own));
  }
}

export function mergeWindowTabs(
  stored: Record<string, Tab[]>,
  current: Record<string, Tab[]>,
  key: string,
): Record<string, Tab[]> {
  return current[key] ? { ...stored, [key]: current[key] } : stored;
}

const serializedTabs = new WeakMap<Tab[], string>();

function serializeTabs(tabs: Tab[]): string {
  let json = serializedTabs.get(tabs);
  if (json === undefined) {
    json = JSON.stringify(tabs);
    serializedTabs.set(tabs, json);
  }
  return json;
}

export function reuseUnchangedTabs(
  next: Record<string, Tab[]>,
  current: Record<string, Tab[]>,
): boolean {
  let changed = Object.keys(current).some((key) => !(key in next));
  for (const key of Object.keys(next)) {
    const mine = current[key];
    const theirs = next[key];
    if (theirs === mine) continue;
    const json = JSON.stringify(theirs);
    if (mine !== undefined && json === serializeTabs(mine)) next[key] = mine;
    else {
      serializedTabs.set(theirs, json);
      changed = true;
    }
  }
  return changed;
}

export const REMOTE_TABS_COALESCE_MS = 1000;

function applyRemoteTabs() {
  clearTimeout(remoteTimer);
  remoteTimer = undefined;
  window.removeEventListener("focus", applyRemoteTabs);
  if (remoteTabs === undefined) return;
  const value = remoteTabs;
  remoteTabs = undefined;
  adoptRemoteTabs(value);
}

function adoptRemoteTabs(value: string | null) {
  let state: Partial<PersistedTabs> | undefined;
  try {
    state = (JSON.parse(value ?? "null") as { state?: Partial<PersistedTabs> } | null)?.state;
  } catch {
    return;
  }
  const stored = state?.tabsByConnection;
  if (!stored) return;
  const current = useTableTabs.getState().tabsByConnection;
  const key = keyForConnection(useConnectionsStore.getState().activeId);
  const next = mergeWindowTabs(stored, current, key);
  shared = { key, tabs: stored[key] ?? [] };
  if (!current[key]) delete next[key];
  else if (popoutTabKey !== null && stored[key])
    next[key] = popoutWindowTabs(stored[key], current[key], popoutTabKey);
  if (Array.isArray(state?.recentlyClosed)) sharedClosed = state.recentlyClosed;
  if (reuseUnchangedTabs(next, current)) {
    syncing = true;
    try {
      useTableTabs.setState(
        popoutTabKey !== null && next[key]
          ? { tabsByConnection: next, tabs: next[key] }
          : { tabsByConnection: next },
      );
    } finally {
      syncing = false;
    }
  }
  if (popoutTabKey === null) adoptReturningTabs();
}

syncAcrossWindows("l8db.table-tabs", (value) => {
  if (popoutTabKey !== null || typeof document === "undefined" || document.hasFocus()) {
    remoteTabs = undefined;
    applyRemoteTabs();
    adoptRemoteTabs(value);
    return;
  }
  remoteTabs = value;
  if (remoteTimer !== undefined) return;
  remoteTimer = setTimeout(applyRemoteTabs, REMOTE_TABS_COALESCE_MS);
  window.addEventListener("focus", applyRemoteTabs);
});
