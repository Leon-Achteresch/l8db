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

export class FolderGrants {
  private grants: Map<string, string[]>;
  constructor(private readonly persist = true) {
    this.grants = new Map(this.read());
  }
  private read(): [string, string[]][] {
    if (!this.persist) return [];
    try {
      const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
      const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      return Object.entries(parsed)
        .filter(
          (entry): entry is [string, string[]] =>
            Array.isArray(entry[1]) && entry[1].every((path) => typeof path === "string"),
        )
        .map(([id, paths]) => [id, paths.slice(0, MAX_FOLDERS)]);
    } catch {
      return [];
    }
  }
  private write() {
    if (!this.persist) return;
    try {
      globalThis.localStorage?.setItem(
        STORAGE_KEY,
        JSON.stringify(Object.fromEntries(this.grants)),
      );
    } catch {
      return;
    }
  }
  list(id: string) {
    return [...(this.grants.get(id) ?? [])];
  }
  allow(id: string, folder: string) {
    const current = this.grants.get(id) ?? [];
    if (current.some((existing) => normalize(existing) === normalize(folder))) return;
    if (current.length >= MAX_FOLDERS)
      throw new ExtensionError("ProtocolError", "Too many folder grants");
    this.grants.set(id, [...current, folder]);
    this.write();
  }
  revoke(id: string, folder: string) {
    const remaining = (this.grants.get(id) ?? []).filter(
      (existing) => normalize(existing) !== normalize(folder),
    );
    if (remaining.length) this.grants.set(id, remaining);
    else this.grants.delete(id);
    this.write();
  }
  clear(id: string) {
    if (!this.grants.delete(id)) return;
    this.write();
  }
  require(id: string, path: string) {
    if (!(this.grants.get(id) ?? []).some((folder) => isInsideFolder(path, folder)))
      throw new ExtensionError("PermissionDeniedError", "Path requires a folder grant");
  }
}
