import { splitSecretParams, withSecretParams } from "@/lib/connection-export/export";
import { isProfileConnection, sslModeFromUrl } from "@/lib/connection-url";
import { extractUrlPassword, injectUrlPassword, loadSecret, storeSecret } from "@/lib/secrets";
import { loadQuerySecret, markQuerySecretResolved, useConnectionsStore } from "./store";
import type { SavedConnection } from "./types";

export const SECRET_LOOKUP_CONCURRENCY = 8;

const resolvedSecretIds = new Set<string>();
let secretsInitialized = false;

async function resolveConnectionSecrets(targets: SavedConnection[]): Promise<void> {
  if (targets.length === 0) return;
  let changed = false;
  let plaintextParams = false;
  const resolveOne = async (connection: SavedConnection): Promise<SavedConnection> => {
    if (isProfileConnection(connection.kind)) return connection;
    const inlineParams = splitSecretParams(connection.connectionString).secrets;
    if (inlineParams) plaintextParams = true;
    const params = inlineParams ? null : await loadQuerySecret(connection);
    if (params) changed = true;
    const withDefaults: SavedConnection = {
      ssh: null,
      ...connection,
      connectionString: withSecretParams(connection.connectionString, params),
      sslMode: connection.sslMode ?? sslModeFromUrl(connection.connectionString),
    };
    if (withDefaults.sslMode !== connection.sslMode || withDefaults.ssh !== connection.ssh) {
      changed = true;
    }
    const inline = extractUrlPassword(withDefaults.connectionString);
    if (inline) {
      changed = true;
      try {
        await storeSecret(withDefaults.id, inline);
      } catch {
        return withDefaults;
      }
      return withDefaults;
    }
    try {
      const saved = await loadSecret(withDefaults.id);
      if (saved) {
        changed = true;
        return {
          ...withDefaults,
          connectionString: injectUrlPassword(withDefaults.connectionString, saved),
        };
      }
    } catch {
      return withDefaults;
    }
    return withDefaults;
  };
  const next: SavedConnection[] = [];
  for (let index = 0; index < targets.length; index += SECRET_LOOKUP_CONCURRENCY)
    next.push(
      ...(await Promise.all(
        targets.slice(index, index + SECRET_LOOKUP_CONCURRENCY).map(resolveOne),
      )),
    );
  if (changed) {
    const originals = new Map(targets.map((connection) => [connection.id, connection]));
    const initialized = new Map(next.map((connection) => [connection.id, connection]));
    useConnectionsStore.setState((state) => {
      let hasUpdates = false;
      const connections = state.connections.map((connection) => {
        const original = originals.get(connection.id);
        const restored = initialized.get(connection.id);
        if (!original || !restored) return connection;
        const sslMode = connection.sslMode ?? restored.sslMode;
        const ssh = connection.ssh ?? restored.ssh;
        const connectionString =
          connection.connectionString === original.connectionString
            ? restored.connectionString
            : connection.connectionString;
        if (
          sslMode === connection.sslMode &&
          ssh === connection.ssh &&
          connectionString === connection.connectionString
        )
          return connection;
        hasUpdates = true;
        return { ...connection, sslMode, ssh, connectionString };
      });
      return hasUpdates ? { connections } : state;
    });
  }
  const restored = new Map(next.map((connection) => [connection.id, connection.connectionString]));
  for (const connection of useConnectionsStore.getState().connections) {
    if (restored.has(connection.id)) {
      resolvedSecretIds.add(connection.id);
      if (restored.get(connection.id) === connection.connectionString)
        markQuerySecretResolved(connection);
    }
  }
  if (plaintextParams) useConnectionsStore.setState({});
}

export async function initActiveConnectionSecret(targetId?: string | null): Promise<void> {
  const { connections, activeId } = useConnectionsStore.getState();
  const id = targetId ?? activeId;
  if (!id || resolvedSecretIds.has(id)) return;
  const target = connections.find((connection) => connection.id === id);
  if (!target) return;
  await resolveConnectionSecrets([target]);
}

export async function initConnectionSecrets(): Promise<void> {
  if (secretsInitialized) return;
  secretsInitialized = true;
  const { connections } = useConnectionsStore.getState();
  const remaining = connections.filter((connection) => !resolvedSecretIds.has(connection.id));
  await resolveConnectionSecrets(remaining);
}

export function isReadOnlyConnection(
  connection: Pick<SavedConnection, "kind" | "readOnly"> | null | undefined,
): boolean {
  return connection?.kind === "spacetimedb" || connection?.readOnly === true;
}
