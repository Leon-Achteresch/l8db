import { create } from "zustand";
import { type PersistStorage, persist, type StorageValue } from "zustand/middleware";
import { splitSecretParams, withSecretParams } from "@/lib/connection-export/export";
import { type HostGroupRule, matchingHostRule } from "@/lib/connection-groups";
import { closeSshTunnel, loadSecret as readKeychainSecret } from "@/lib/db/admin";
import { clearTableSnapshots } from "@/lib/db/table-snapshots";
import { connectionInOtherWindow } from "@/lib/db/windows";
import { isMaskingLocked } from "@/lib/organization-state";
import {
  deleteSecret,
  extractUrlPassword,
  injectUrlPassword,
  loadSecret,
  peekSecret,
  rememberSecret,
  scrubUrlPassword,
  storeSecret,
} from "@/lib/secrets";
import { enforceTeamConnection } from "@/lib/team/merge";
import { isMainWindow, windowConnectionId } from "@/lib/window-role";
import { syncAcrossWindows } from "@/lib/window-sync";
import type { ConnectionInput, SavedConnection } from "./types";

interface ConnectionsState {
  connections: SavedConnection[];
  activeId: string | null;
  recentIds: string[];
  favoriteServerKeys: string[];
  serverOrder: string[];
  collapsedServerKeys: string[];
  hostGroupRules: HostGroupRule[];
  setHostGroupRules: (rules: HostGroupRule[]) => void;
  addConnection: (input: ConnectionInput) => SavedConnection;
  addTemporaryConnection: (input: ConnectionInput) => SavedConnection;
  saveTemporaryConnection: (id: string) => void;
  updateConnection: (id: string, input: ConnectionInput) => void;
  removeConnection: (id: string) => void;
  duplicateConnection: (id: string) => SavedConnection | null;
  toggleFavorite: (id: string) => void;
  addImported: (connections: SavedConnection[]) => void;
  setActiveId: (id: string | null) => void;
  toggleServerFavorite: (key: string) => void;
  setServerOrder: (keys: string[]) => void;
  setServerCollapsed: (key: string, collapsed: boolean) => void;
}

export function createConnectionId(): string {
  return createId();
}

export { isMainWindow, windowConnectionId };

export const RECENT_CONNECTION_LIMIT = 10;

export const QUERY_SECRET_SUFFIX = ":params";

export const NETWORK_SECRET_SUFFIXES = [":ssh", ":ssh-jumps", ":proxy", QUERY_SECRET_SUFFIX];

const storedQuerySecrets = new Map<string, string | null>();

const resolvedQuerySecrets = new Set<string>();

export function persistedConnectionString(value: string): string {
  return splitSecretParams(scrubUrlPassword(value)).value;
}

export async function loadQuerySecret(
  connection: Pick<SavedConnection, "id" | "vault">,
): Promise<string | null> {
  const account = `${connection.id}${QUERY_SECRET_SUFFIX}`;
  if (connection.vault) return peekSecret(account);
  try {
    const secrets = await readKeychainSecret(account);
    storedQuerySecrets.set(connection.id, secrets);
    return secrets;
  } catch {
    storedQuerySecrets.delete(connection.id);
    return peekSecret(account);
  }
}

function querySecretKnown(connection: Pick<SavedConnection, "id" | "vault" | "connectionString">) {
  return (
    splitSecretParams(connection.connectionString).secrets !== null ||
    connection.vault === true ||
    storedQuerySecrets.has(connection.id)
  );
}

export function markQuerySecretResolved(
  connection: Pick<SavedConnection, "id" | "vault" | "connectionString">,
): void {
  if (querySecretKnown(connection)) resolvedQuerySecrets.add(connection.id);
}

const pendingQuerySecrets = new Map<string, string>();

function querySecretInKeychain(connection: SavedConnection, secrets: string | null): boolean {
  const account = `${connection.id}${QUERY_SECRET_SUFFIX}`;
  const stored = storedQuerySecrets.get(connection.id);
  if (secrets === null) {
    pendingQuerySecrets.delete(connection.id);
    if (!resolvedQuerySecrets.has(connection.id) || stored === null) return true;
    storedQuerySecrets.set(connection.id, null);
    void deleteSecret(account).catch(() => {
      if (stored === undefined) storedQuerySecrets.delete(connection.id);
      else storedQuerySecrets.set(connection.id, stored);
    });
    return true;
  }
  resolvedQuerySecrets.add(connection.id);
  if (stored === secrets) return true;
  if (connection.vault) {
    storedQuerySecrets.set(connection.id, secrets);
    void rememberSecret(account, secrets).catch(() => undefined);
    return true;
  }
  if (pendingQuerySecrets.get(connection.id) === secrets) return false;
  pendingQuerySecrets.set(connection.id, secrets);
  void storeSecret(account, secrets).then(
    () => {
      if (pendingQuerySecrets.get(connection.id) !== secrets) return;
      pendingQuerySecrets.delete(connection.id);
      storedQuerySecrets.set(connection.id, secrets);
      useConnectionsStore.setState({});
    },
    () => {
      if (pendingQuerySecrets.get(connection.id) === secrets)
        pendingQuerySecrets.delete(connection.id);
    },
  );
  return false;
}

function readStoredActiveId(): string | null {
  try {
    const raw = window.localStorage.getItem("l8db.connections");
    if (!raw) return null;
    return (JSON.parse(raw) as { state?: { activeId?: string | null } }).state?.activeId ?? null;
  } catch {
    return null;
  }
}

export function restorableActiveId(
  state: Pick<ConnectionsState, "activeId" | "connections" | "hostGroupRules">,
): string | null {
  const active = state.connections.find((connection) => connection.id === state.activeId);
  if (!active || active.temporary || active.environment === "production") return null;
  if (active.environment) return active.id;
  try {
    const rule = matchingHostRule(
      active,
      state.hostGroupRules.filter((entry) => entry.environment),
    );
    if (rule?.environment === "production") return null;
  } catch {
    return null;
  }
  return active.id;
}

export function mergeWindowSync(
  saved: Pick<ConnectionsState, "connections">,
  current: Pick<ConnectionsState, "connections" | "activeId">,
): Pick<ConnectionsState, "connections" | "activeId"> {
  const live = new Map(current.connections.map((connection) => [connection.id, connection]));
  const connections = [
    ...saved.connections.map((connection) => {
      const known = live.get(connection.id);
      return known &&
        persistedConnectionString(known.connectionString) === connection.connectionString
        ? { ...connection, connectionString: known.connectionString, tunnelPort: known.tunnelPort }
        : connection;
    }),
    ...current.connections.filter(
      (connection) =>
        connection.temporary && !saved.connections.some((entry) => entry.id === connection.id),
    ),
  ];
  return {
    connections,
    activeId: connections.some((connection) => connection.id === current.activeId)
      ? current.activeId
      : null,
  };
}

let syncingWindows = false;

function createId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2);
}

type PersistedConnections = {
  connections: SavedConnection[];
  activeId: string | null;
  recentIds: string[];
  favoriteServerKeys: string[];
  serverOrder: string[];
  collapsedServerKeys: string[];
  hostGroupRules: HostGroupRule[];
};

const scrubbingStorage: PersistStorage<PersistedConnections> = {
  getItem: (key) => {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as StorageValue<PersistedConnections>;
    } catch {
      return null;
    }
  },
  setItem: (key, value) => {
    try {
      const connections = value?.state?.connections;
      const scrubbedState = Array.isArray(connections)
        ? {
            ...value.state,
            connections: connections.map((connection) => {
              let nextString = connection.connectionString;
              if (typeof nextString === "string") {
                const scrubbed = scrubUrlPassword(nextString);
                const split = splitSecretParams(scrubbed);
                querySecretInKeychain(connection, split.secrets);
                nextString = split.value;
              }
              if (nextString === connection.connectionString && !("tunnelPort" in connection))
                return connection;
              const copy = { ...connection, connectionString: nextString };
              if ("tunnelPort" in copy) copy.tunnelPort = null;
              return copy;
            }),
          }
        : value.state;
      window.localStorage.setItem(key, JSON.stringify({ ...value, state: scrubbedState }));
    } catch {
      throw new Error("Verbindungen konnten nicht sicher gespeichert werden.");
    }
  },
  removeItem: (key) => window.localStorage.removeItem(key),
};

export const useConnectionsStore = create<ConnectionsState>()(
  persist(
    (set, get) => ({
      connections: [],
      activeId: null,
      recentIds: [],
      favoriteServerKeys: [],
      serverOrder: [],
      collapsedServerKeys: [],
      hostGroupRules: [],
      setHostGroupRules: (rules) => set({ hostGroupRules: rules }),
      addConnection: (input) => {
        const connection: SavedConnection = { ...input, id: createId() };
        set((state) => ({
          connections: [...state.connections, connection],
        }));
        return connection;
      },
      addTemporaryConnection: (input) => {
        const existing = get().connections.find(
          (connection) =>
            connection.kind === input.kind &&
            connection.connectionString === input.connectionString,
        );
        if (existing) return existing;
        const connection: SavedConnection = { ...input, id: createId(), temporary: true };
        set((state) => ({ connections: [...state.connections, connection] }));
        return connection;
      },
      saveTemporaryConnection: (id) =>
        set((state) => ({
          connections: state.connections.map((connection) =>
            connection.id === id ? { ...connection, temporary: false } : connection,
          ),
        })),
      updateConnection: (id, input) =>
        set((state) => ({
          connections: state.connections.map((connection) => {
            if (connection.id !== id) return connection;
            const next = isMaskingLocked() ? { ...input, maskRules: connection.maskRules } : input;
            return connection.temporary
              ? { temporary: true, ...next, id }
              : enforceTeamConnection({ ...next, id, team: connection.team });
          }),
        })),
      removeConnection: (id) => {
        storedQuerySecrets.delete(id);
        pendingQuerySecrets.delete(id);
        resolvedQuerySecrets.delete(id);
        void deleteSecret(id).catch(() => undefined);
        void clearTableSnapshots(id).catch(() => undefined);
        for (const suffix of NETWORK_SECRET_SUFFIXES) {
          void deleteSecret(`${id}${suffix}`).catch(() => undefined);
        }
        void connectionInOtherWindow(id)
          .catch(() => false)
          .then((shared) => (shared ? undefined : closeSshTunnel(id)))
          .catch(() => undefined);
        set((state) => ({
          connections: state.connections.filter((connection) => connection.id !== id),
          activeId: state.activeId === id ? null : state.activeId,
        }));
      },
      duplicateConnection: (id) => {
        const source = get().connections.find((connection) => connection.id === id);
        if (!source) return null;
        const copy: SavedConnection = {
          ...source,
          id: createId(),
          name: `${source.name} (Kopie)`,
          favorite: false,
          vault: false,
          team: null,
        };
        for (const suffix of ["", ...NETWORK_SECRET_SUFFIXES]) {
          void loadSecret(`${id}${suffix}`)
            .then((secret) => (secret ? storeSecret(`${copy.id}${suffix}`, secret) : undefined))
            .catch(() => undefined);
        }
        set((state) => ({ connections: [...state.connections, copy] }));
        return copy;
      },
      toggleFavorite: (id) =>
        set((state) => ({
          connections: state.connections.map((connection) =>
            connection.id === id ? { ...connection, favorite: !connection.favorite } : connection,
          ),
        })),
      addImported: (imported) =>
        set((state) => {
          const known = new Set(state.connections.map((connection) => connection.id));
          const fresh = imported.filter((connection) => {
            if (known.has(connection.id)) return false;
            known.add(connection.id);
            return true;
          });
          return { connections: [...state.connections, ...fresh] };
        }),
      setActiveId: (id) =>
        set((state) => ({
          activeId: id,
          recentIds: id
            ? [id, ...state.recentIds.filter((entry) => entry !== id)].slice(
                0,
                RECENT_CONNECTION_LIMIT,
              )
            : state.recentIds,
        })),
      toggleServerFavorite: (key) =>
        set((state) => ({
          favoriteServerKeys: state.favoriteServerKeys.includes(key)
            ? state.favoriteServerKeys.filter((entry) => entry !== key)
            : [...state.favoriteServerKeys, key],
        })),
      setServerOrder: (keys) => set({ serverOrder: keys }),
      setServerCollapsed: (key, collapsed) =>
        set((state) => ({
          collapsedServerKeys: collapsed
            ? [...new Set([...state.collapsedServerKeys, key])]
            : state.collapsedServerKeys.filter((entry) => entry !== key),
        })),
    }),
    {
      name: "l8db.connections",
      storage: scrubbingStorage,
      partialize: (state) => ({
        connections: state.connections.filter((connection) => !connection.temporary),
        activeId: isMainWindow ? restorableActiveId(state) : readStoredActiveId(),
        recentIds: state.recentIds,
        favoriteServerKeys: state.favoriteServerKeys,
        serverOrder: state.serverOrder,
        collapsedServerKeys: state.collapsedServerKeys,
        hostGroupRules: state.hostGroupRules,
      }),
      merge: (persisted, current) => {
        const saved = persisted as Partial<ConnectionsState> | undefined;
        const merged = { ...current, ...saved };
        if (syncingWindows) return { ...merged, ...mergeWindowSync(merged, current) };
        return {
          ...merged,
          activeId: isMainWindow ? restorableActiveId(merged) : null,
        };
      },
    },
  ),
);

async function loadSyncedSecrets(previous: SavedConnection[]): Promise<void> {
  const known = new Map(previous.map((connection) => [connection.id, connection.connectionString]));
  const changed = useConnectionsStore
    .getState()
    .connections.filter((connection) => known.get(connection.id) !== connection.connectionString);
  for (const connection of changed) {
    const secret =
      extractUrlPassword(connection.connectionString) === null
        ? await loadSecret(connection.id).catch(() => null)
        : null;
    const params =
      splitSecretParams(connection.connectionString).secrets === null
        ? await loadQuerySecret(connection)
        : null;
    const next = withSecretParams(
      secret ? injectUrlPassword(connection.connectionString, secret) : connection.connectionString,
      params,
    );
    if (next !== connection.connectionString)
      useConnectionsStore.setState((state) => ({
        connections: state.connections.map((entry) =>
          entry.id === connection.id && entry.connectionString === connection.connectionString
            ? { ...entry, connectionString: next }
            : entry,
        ),
      }));
    if (
      querySecretKnown(connection) &&
      useConnectionsStore
        .getState()
        .connections.some((entry) => entry.id === connection.id && entry.connectionString === next)
    )
      resolvedQuerySecrets.add(connection.id);
  }
}

export function syncConnectionsFromStorage(): void {
  const previous = useConnectionsStore.getState().connections;
  syncingWindows = true;
  let rehydrated: Promise<void> | void;
  try {
    rehydrated = useConnectionsStore.persist.rehydrate();
  } finally {
    syncingWindows = false;
  }
  const known = new Map(previous.map((connection) => [connection.id, connection.connectionString]));
  for (const connection of useConnectionsStore.getState().connections) {
    if (known.get(connection.id) === connection.connectionString) continue;
    storedQuerySecrets.delete(connection.id);
    if (splitSecretParams(connection.connectionString).secrets === null)
      resolvedQuerySecrets.delete(connection.id);
    else resolvedQuerySecrets.add(connection.id);
  }
  void Promise.resolve(rehydrated).then(() => loadSyncedSecrets(previous));
}

syncAcrossWindows("l8db.connections", syncConnectionsFromStorage);
