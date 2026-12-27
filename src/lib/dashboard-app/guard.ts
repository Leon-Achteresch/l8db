import { flushAppStorage } from "@/lib/app-storage";

const KEY = "l8db.dashboard-app.running";

function read(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((entry) => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

function write(list: string[]): void {
  if (list.length) localStorage.setItem(KEY, JSON.stringify(list));
  else localStorage.removeItem(KEY);
}

const stuck = new Set(read());

export function codeKey(code: string): string {
  let hash = 2166136261;
  for (let i = 0; i < code.length; i++) hash = Math.imul(hash ^ code.charCodeAt(i), 16777619);
  return `${(hash >>> 0).toString(36)}-${code.length}`;
}

export function isStuck(key: string): boolean {
  return stuck.has(key) && read().includes(key);
}

export function release(key: string): void {
  stuck.delete(key);
  write(read().filter((entry) => entry !== key));
}

export async function arm(key: string): Promise<void> {
  write([...new Set([...read(), key])]);
  await flushAppStorage(500);
}
