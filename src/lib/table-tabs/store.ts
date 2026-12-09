import { create } from "zustand";
import { persist, type StorageValue } from "zustand/middleware";
import { createBufferedJsonStorage } from "@/lib/buffered-storage";
import { useConnectionsStore } from "@/lib/connections";
import {
  forgetSchemaCompare,
  LEGACY_SCHEMA_COMPARE_ID,
  schemaCompareIds,
} from "@/lib/schema-compare/persistence";
import { syncAcrossWindows } from "@/lib/window-sync";
import { createCloseActions } from "./close-actions";
import { createOpenActions } from "./open-actions";
import { createQueryActions } from "./query-actions";
import { withoutRepeatedSql } from "./query-tabs";
import { keyForConnection, readPersistedActiveConnectionId, tabKey } from "./tab-keys";
import type { Tab, TableTab, TabsState } from "./types";

type PersistedTabs = Partial<Pick<TabsState, "tabs" | "tabsByConnection" | "recentlyClosed">> & {
  origin?: string;
};

let flushed: Record<string, Tab[]> = {};
let shared: { key: string; tabs: Tab[] } | undefined;

const persistable = (tabs: Tab[]) =>
  tabs.filter((tab) => !(tab.kind === "tool" && tab.tool === "workbench")).map(withoutRepeatedSql);

export function mergeTabChange(theirs: Tab[], before: Tab[], mine: Tab[]): Tab[] {
  const was = new Map(before.map((tab) => [tabKey(tab), tab]));
  const now = new Map(mine.map((tab) => [tabKey(tab), tab]));
  const seen = new Set<string>();
  const merged: Tab[] = [];
  for (const tab of theirs) {
    const key = tabKey(tab);
    const own = now.get(key);
    seen.add(key);
    if (own) merged.push(own === was.get(key) ? tab : own);
    else if (!was.has(key)) merged.push(tab);
  }
  for (const [key, tab] of now) if (!seen.has(key) && tab !== was.get(key)) merged.push(tab);
  return merged;
}

function withSharedTabs(value: StorageValue<PersistedTabs>): StorageValue<PersistedTabs> {
  const current = useTableTabs.getState().tabsByConnection;
  const before = flushed;
  flushed = current;
  if (!shared) return value;
  const { key } = shared;
  shared.tabs = mergeTabChange(shared.tabs, before[key] ?? [], current[key] ?? []);
  if (shared.tabs.length === 0 && !(key in current)) return value;
  return {
    ...value,
    state: {
      ...value.state,
      tabsByConnection: { ...value.state.tabsByConnection, [key]: persistable(shared.tabs) },
    },
  };
}

const isSchemaCompare = (tab: Tab) => tab.kind === "tool" && tab.tool === "schema-compare";

function withSchemaCompareId<T extends Tab>(tab: T): T {
  return tab.kind === "tool" && tab.tool === "schema-compare" && !tab.id
    ? { ...tab, id: LEGACY_SCHEMA_COMPARE_ID }
    : tab;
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
      storage: createBufferedJsonStorage<PersistedTabs>(
        () => window.localStorage,
        250,
        withSharedTabs,
      ),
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
      partialize: (state): PersistedTabs => ({
        tabsByConnection: Object.fromEntries(
          Object.entries(state.tabsByConnection).map(([key, tabs]) => [key, persistable(tabs)]),
        ),
        recentlyClosed: state.recentlyClosed.map(withoutRepeatedSql),
        origin: keyForConnection(useConnectionsStore.getState().activeId),
      }),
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

useConnectionsStore.subscribe((state, previous) => {
  if (state.activeId === previous.activeId) return;
  const current = useTableTabs.getState();
  const key = keyForConnection(state.activeId);
  const next = current.tabsByConnection[key] ?? [];
  const carried = current.tabs.filter(isSchemaCompare);
  if (carried.length === 0) {
    useTableTabs.setState({ tabs: next });
    return;
  }
  const keys = new Set(next.map(tabKey));
  const tabs = [...next, ...carried.filter((tab) => !keys.has(tabKey(tab)))];
  useTableTabs.setState({
    tabs,
    tabsByConnection: {
      ...current.tabsByConnection,
      [keyForConnection(previous.activeId)]: current.tabs.filter((tab) => !isSchemaCompare(tab)),
      [key]: tabs,
    },
  });
});

let syncing = false;

useTableTabs.subscribe((state, previous) => {
  if (
    syncing ||
    (state.tabsByConnection === previous.tabsByConnection &&
      state.recentlyClosed === previous.recentlyClosed &&
      state.tabs === previous.tabs)
  )
    return;
  const all = (value: TabsState) => [
    value.tabs,
    value.recentlyClosed,
    ...Object.values(value.tabsByConnection),
  ];
  const kept = schemaCompareIds(all(state));
  for (const id of schemaCompareIds(all(previous))) if (!kept.has(id)) void forgetSchemaCompare(id);
});

export function mergeWindowTabs(
  stored: Record<string, Tab[]>,
  current: Record<string, Tab[]>,
  key: string,
): Record<string, Tab[]> {
  return current[key] ? { ...stored, [key]: current[key] } : stored;
}

syncAcrossWindows("l8db.table-tabs", (value) => {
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
  if (state?.origin === key) {
    shared = { key, tabs: stored[key] ?? [] };
    if (!current[key]) delete next[key];
  } else if (shared && shared.key !== key) shared = undefined;
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  syncing = true;
  try {
    useTableTabs.setState({ tabsByConnection: next });
  } finally {
    syncing = false;
  }
});
