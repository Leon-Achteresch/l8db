import { readAppStorageValue, updateAppStorageValue, usesIndexedDb } from "@/lib/app-storage";
import { syncAcrossWindows } from "@/lib/window-sync";
import { ExtensionError } from "./contracts";

const STORAGE_KEY = "l8db.extensions.folderGrants";
const MAX_FOLDERS = 64;

function normalize(path: string) {
  const unified = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[a-zA-Z]:|^\/\//.test(unified) ? unified.toLowerCase() : unified;
}

export function isInsideFolder(path: string, folder: string) {
  if (!path || path.includes("\0")) return false;
  const target = normalize(path);
  if (target.split("/").some((part) => part === "..")) return false;
  const root = normalize(folder);
  return target === root || target.startsWith(`${root}/`);
}

function parseGrants(raw: string | null): Map<string, string[]> {
  try {
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    return new Map(
      Object.entries(parsed)
        .filter(
          (entry): entry is [string, string[]] =>
            Array.isArray(entry[1]) && entry[1].every((path) => typeof path === "string"),
        )
        .map(([id, paths]) => [id, paths.slice(0, MAX_FOLDERS)]),
    );
  } catch {
    return new Map();
  }
}

let cached = { raw: null as string | null, grants: new Map<string, string[]>() };
function readGrants(raw: string | null) {
  if (raw !== cached.raw) cached = { raw, grants: parseGrants(raw) };
  return cached.grants;
}
syncAcrossWindows(STORAGE_KEY, readGrants);

export class FolderGrants {
  private readonly memory = new Map<string, string[]>();
  constructor(private readonly persist = true) {}

  private get persistent() {
    return this.persist && (usesIndexedDb() || typeof localStorage !== "undefined");
  }

  private async update(id: string, change: (paths: string[]) => string[]) {
    const apply = (grants: Map<string, string[]>) => {
      const current = grants.get(id) ?? [];
      const next = change(current);
      if (next === current || (!next.length && !grants.has(id))) return false;
      if (next.length) grants.set(id, next);
      else grants.delete(id);
      return true;
    };
    if (!this.persistent) {
      apply(this.memory);
      return;
    }
    await updateAppStorageValue(STORAGE_KEY, (raw) => {
      const grants = new Map(readGrants(raw));
      if (!apply(grants)) return raw;
      return grants.size ? JSON.stringify(Object.fromEntries(grants)) : null;
    });
  }

  async list(id: string) {
    const grants = this.persistent
      ? readGrants(await readAppStorageValue(STORAGE_KEY))
      : this.memory;
    return [...(grants.get(id) ?? [])];
  }

  allow(id: string, folder: string) {
    return this.update(id, (current) => {
      if (current.some((existing) => normalize(existing) === normalize(folder))) return current;
      if (current.length >= MAX_FOLDERS)
        throw new ExtensionError("ProtocolError", "Too many folder grants");
      return [...current, folder];
    });
  }

  revoke(id: string, folder: string) {
    return this.update(id, (current) =>
      current.filter((existing) => normalize(existing) !== normalize(folder)),
    );
  }

  clear(id: string) {
    return this.update(id, () => []);
  }

  async require(id: string, path: string, missingGrant?: unknown) {
    const granted = await this.list(id);
    if (!granted.length && missingGrant !== undefined) throw missingGrant;
    const folders = granted.filter((folder) => isInsideFolder(path, folder));
    if (!folders.length)
      throw new ExtensionError("PermissionDeniedError", "Path requires a folder grant");
    return folders;
  }
}
