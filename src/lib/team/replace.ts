import { commitStorageAndReload, STORAGE_BACKUP_PREFIX, storageEntries } from "@/lib/app-storage";
import { NETWORK_SECRET_SUFFIXES, useConnectionsStore } from "@/lib/connections/store";
import { listAutomationTasks, saveAutomationTask } from "@/lib/db/automation";
import { deleteSecret, loadSecret, storeSecret } from "@/lib/secrets";
import type { TeamDuplicate } from "./duplicates";

const CONNECTIONS_KEY = "l8db.connections";

export type IdMap = Map<string, string>;

const TOKEN = /[A-Za-z0-9-]{8,}/g;

export function idRemapper(ids: IdMap): (value: string) => string {
  const long = [...ids.keys()].some((id) => id.length >= 8);
  return (value) => {
    const exact = ids.get(value);
    if (exact !== undefined) return exact;
    if (!long || value.length < 8) return value;
    return value.replace(TOKEN, (token) => {
      const next = ids.get(token);
      return next !== undefined && token.length >= 8 ? next : token;
    });
  };
}

function combine(kept: unknown, moved: unknown): unknown {
  if (Array.isArray(kept) && Array.isArray(moved)) return [...kept, ...moved];
  if (
    kept &&
    moved &&
    typeof kept === "object" &&
    typeof moved === "object" &&
    !Array.isArray(kept) &&
    !Array.isArray(moved)
  )
    return { ...moved, ...kept };
  return kept;
}

export function remapIds(node: unknown, remap: (value: string) => string): unknown {
  if (typeof node === "string") return remap(node);
  if (Array.isArray(node)) {
    let changed = false;
    const items = node.map((item) => {
      const next = remapIds(item, remap);
      if (next !== item) changed = true;
      return next;
    });
    if (!changed) return node;
    const seen = new Set<string>();
    return items.filter((item, index) => {
      if (typeof item !== "string" || item === node[index]) return true;
      if (seen.has(item) || node.includes(item)) return false;
      seen.add(item);
      return true;
    });
  }
  if (!node || typeof node !== "object") return node;
  const source = node as Record<string, unknown>;
  let changed = false;
  const kept: Record<string, unknown> = {};
  const moved: [string, unknown][] = [];
  for (const key in source) {
    const child = source[key];
    const nextKey = remap(key);
    const nextChild = remapIds(child, remap);
    if (nextKey !== key || nextChild !== child) changed = true;
    if (nextKey === key) kept[key] = nextChild;
    else moved.push([nextKey, nextChild]);
  }
  if (!changed) return source;
  for (const [key, child] of moved) kept[key] = key in kept ? combine(kept[key], child) : child;
  return kept;
}

function remapConnections(value: string, pairs: TeamDuplicate[], ids: IdMap): string | null {
  const parsed = JSON.parse(value) as {
    state?: { connections?: { id: string; favorite?: boolean; maskRules?: unknown[] }[] };
  };
  const list = parsed.state?.connections;
  if (!Array.isArray(list)) return null;
  const carried = new Map<string, { favorite?: boolean; maskRules?: unknown[] }>();
  for (const { own, team } of pairs) {
    const entry = carried.get(team.id) ?? {};
    if (own.favorite) entry.favorite = true;
    if (own.maskRules?.length) entry.maskRules = [...(entry.maskRules ?? []), ...own.maskRules];
    carried.set(team.id, entry);
  }
  const state = {
    ...parsed.state,
    connections: list
      .filter((connection) => !ids.has(connection.id))
      .map((connection) => {
        const entry = carried.get(connection.id);
        if (!entry) return connection;
        return {
          ...connection,
          ...(entry.favorite ? { favorite: true } : {}),
          ...(entry.maskRules && !connection.maskRules?.length
            ? { maskRules: entry.maskRules }
            : {}),
        };
      }),
  };
  return JSON.stringify(remapIds({ ...parsed, state }, idRemapper(ids)));
}

export function remappedStorage(
  entries: [string, string][],
  pairs: TeamDuplicate[],
): Record<string, string> {
  const ids: IdMap = new Map(pairs.map((pair) => [pair.own.id, pair.team.id]));
  const remap = idRemapper(ids);
  const changes: Record<string, string> = {};
  for (const [key, value] of entries) {
    if (key.startsWith(STORAGE_BACKUP_PREFIX)) continue;
    try {
      if (key === CONNECTIONS_KEY) {
        const next = remapConnections(value, pairs, ids);
        if (next !== null && next !== value) changes[key] = next;
        continue;
      }
      const parsed = JSON.parse(value) as unknown;
      const next = remapIds(parsed, remap);
      if (next !== parsed) changes[key] = JSON.stringify(next);
    } catch {
      const next = remap(value);
      if (next !== value) changes[key] = next;
    }
  }
  return changes;
}

async function moveSecrets(pairs: TeamDuplicate[]): Promise<void> {
  for (const { own, team } of pairs)
    for (const suffix of ["", ...NETWORK_SECRET_SUFFIXES]) {
      const secret = await loadSecret(`${own.id}${suffix}`).catch(() => null);
      if (!secret) continue;
      const existing = await loadSecret(`${team.id}${suffix}`).catch(() => null);
      if (!existing) await storeSecret(`${team.id}${suffix}`, secret);
    }
}

async function remapTasks(pairs: TeamDuplicate[], allNames: string[]): Promise<void> {
  const remap = idRemapper(new Map(pairs.map((pair) => [pair.own.id, pair.team.id])));
  const counts = new Map<string, number>();
  for (const name of allNames) counts.set(name, (counts.get(name) ?? 0) + 1);
  const names = new Map(
    pairs
      .filter((pair) => counts.get(pair.own.name) === 1)
      .map((pair) => [pair.own.name, pair.team.name]),
  );
  const byName = (value: string) => names.get(value) ?? remap(value);
  const walk = (node: unknown, key?: string): unknown => {
    if (typeof node === "string")
      return key === "connection" || key === "connections" ? byName(node) : remap(node);
    if (Array.isArray(node)) return node.map((item) => walk(item, key));
    if (!node || typeof node !== "object") return node;
    return Object.fromEntries(
      Object.entries(node as Record<string, unknown>).map(([name, child]) => [
        name,
        walk(child, name),
      ]),
    );
  };
  for (const { task } of await listAutomationTasks()) {
    const text = JSON.stringify(task);
    const next = walk(task) as typeof task;
    if (JSON.stringify(next) !== text)
      await saveAutomationTask(next, task.revision).catch(() => undefined);
  }
}

export async function replaceWithTeam(
  pairs: TeamDuplicate[],
  allNames: string[] = useConnectionsStore.getState().connections.map(({ name }) => name),
): Promise<void> {
  if (!pairs.length) return;
  await moveSecrets(pairs);
  const changes = remappedStorage(storageEntries(), pairs);
  await commitStorageAndReload(changes, async () => {
    await remapTasks(pairs, allNames).catch(() => undefined);
    for (const { own } of pairs)
      for (const suffix of ["", ...NETWORK_SECRET_SUFFIXES])
        await deleteSecret(`${own.id}${suffix}`).catch(() => undefined);
  });
}
