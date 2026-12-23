import { heapStats } from "bun:jsc";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { readAiSessions, writeAiSessions } from "@/lib/ai/session-db";
import type { AiSession } from "@/lib/ai/store";
import { reportScenario } from "../scripts/performance-report";

type Store = typeof import("@/lib/ai/store");

const { get, getAll } = IDBObjectStore.prototype;
const originals = ["localStorage", "window"].map(
  (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
);
const realSetTimeout = globalThis.setTimeout;
const stored = new Map<string, string>();
const listeners: ((event: { key: string; newValue: string | null }) => void)[] = [];
let reads = 0;
let release: (() => void) | undefined;

function chat(index: number, extra: Partial<AiSession> = {}): AiSession {
  return {
    id: `lazy-${index}`,
    title: `Chat ${index}`,
    profileId: "codex",
    nativeId: null,
    cwd: "/tmp",
    connectionIds: [],
    updatedAt: 1_000 + index,
    messages: Array.from({ length: 10 }, (_, message) => ({
      id: `m${message}`,
      parentId: message ? `m${message - 1}` : null,
      role: message % 2 ? ("assistant" as const) : ("user" as const),
      text: `Antwort ${index}/${message} ${"wort ".repeat(120)}`,
      ...(message % 2 && {
        rich: Array.from({ length: 4 }, (_, tool) => ({
          type: "tool" as const,
          id: `t${tool}`,
          name: "query",
          status: "success",
          output: `${index}/${message}/${tool} ${"row ".repeat(550)}`,
        })),
      }),
    })),
    ...extra,
  };
}

async function seed(from: number, to: number) {
  for (let start = from; start < to; start += 50)
    await writeAiSessions(
      Array.from({ length: Math.min(50, to - start) }, (_, index) => chat(start + index)),
    );
}

async function heapMb() {
  for (let run = 0; run < 4; run++) {
    Bun.gc(true);
    await Bun.sleep(20);
  }
  return heapStats().heapSize / 1024 / 1024;
}

const openWindow = (name: string) => import(`@/lib/ai/store?lazy-${name}`) as Promise<Store>;
const ids = (store: Store) => store.useAiStore.getState().sessions.map((session) => session.id);
const broadcast = (key: string, newValue: string) => {
  for (const listener of listeners) listener({ key, newValue });
};
async function until(done: () => boolean) {
  const deadline = performance.now() + 5_000;
  while (!done() && performance.now() < deadline) await Bun.sleep(5);
}
async function releaseNow() {
  release?.();
  await Bun.sleep(5);
}

beforeEach(async () => {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase("l8db.ai");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
  stored.clear();
  listeners.length = 0;
  release = undefined;
  const localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  };
  const window = {
    localStorage,
    addEventListener: (type: string, listener: (typeof listeners)[number]) => {
      if (type === "storage") listeners.push(listener);
    },
    removeEventListener: () => undefined,
  };
  for (const [name, value] of Object.entries({ localStorage, window }))
    Object.defineProperty(globalThis, name, { configurable: true, value });
  IDBObjectStore.prototype.getAll = function (...args: Parameters<IDBObjectStore["getAll"]>) {
    reads++;
    return getAll.apply(this, args);
  };
  IDBObjectStore.prototype.get = function (...args: Parameters<IDBObjectStore["get"]>) {
    reads++;
    return get.apply(this, args);
  };
  globalThis.setTimeout = ((callback: () => void, delay?: number, ...args: unknown[]) => {
    if (delay !== 60_000) return realSetTimeout(callback, delay, ...args);
    release = callback;
    return realSetTimeout(() => undefined, 0);
  }) as typeof setTimeout;
});

afterEach(() => {
  Object.assign(IDBObjectStore.prototype, { get, getAll });
  globalThis.setTimeout = realSetTimeout;
  for (const [name, descriptor] of originals)
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
});

test("a window without AI reads and retains no chats until they are needed", async () => {
  let seeded = 0;
  for (const count of [200, 800]) {
    await seed(seeded, count);
    seeded = count;
    listeners.length = 0;
    const warm = await openWindow(`warm-${count}`);
    expect(ids(warm)).toEqual([]);
    listeners.length = 0;
    const base = await heapMb();
    reads = 0;
    const store = await openWindow(`startup-${count}`);
    await Bun.sleep(250);
    const startup = { reads, retained: ids(store).length, heapMb: (await heapMb()) - base };
    expect(startup.reads).toBe(0);
    expect(startup.retained).toBe(0);
    expect(store.useAiStore.getState().profiles.length).toBeGreaterThan(0);

    for (let index = 0; index < 50; index++)
      broadcast("l8db.ai.sessions", JSON.stringify({ ids: [`lazy-${index}`], at: index }));
    broadcast("l8db.ai", JSON.stringify({ profiles: [], servers: [], sessions: [chat(1)] }));
    await Bun.sleep(50);
    expect(reads).toBe(0);
    expect(ids(store)).toEqual([]);

    const drop = store.holdAiSessions();
    const start = performance.now();
    await Promise.all([store.ensureAiSessionsLoaded(), store.ensureAiSessionsLoaded()]);
    const hydrateMs = performance.now() - start;
    expect(reads).toBe(1);
    expect(ids(store)).toHaveLength(count);
    expect(store.useAiStore.getState().sessions.find(({ id }) => id === "lazy-7")).toEqual(chat(7));
    const loadedMb = (await heapMb()) - base;

    store.useAiStore.getState().selectSession("lazy-7");
    drop();
    await releaseNow();
    expect(ids(store)).toEqual(["lazy-7"]);
    let releasedMb = (await heapMb()) - base;
    for (let attempt = 0; attempt < 8 && releasedMb >= 3; attempt++) {
      await Bun.sleep(100);
      const again = store.holdAiSessions();
      await store.ensureAiSessionsLoaded();
      again();
      await releaseNow();
      releasedMb = (await heapMb()) - base;
    }
    const reopen = performance.now();
    await store.ensureAiSessionsLoaded();
    const reopenMs = performance.now() - reopen;
    expect(ids(store)).toHaveLength(count);
    await reportScenario(`ai-lazy-sessions-${count}`, {
      sessions: count,
      startupReads: startup.reads,
      startupRetained: startup.retained,
      startupMb: Number(startup.heapMb.toFixed(1)),
      loadedMb: Number(loadedMb.toFixed(1)),
      releasedMb: Number(releasedMb.toFixed(1)),
      hydrateMs: Number(hydrateMs.toFixed(1)),
      reopenMs: Number(reopenMs.toFixed(1)),
    });
    expect(startup.heapMb).toBeLessThan(3);
    expect(releasedMb).toBeLessThan(3);
    expect(loadedMb).toBeGreaterThan(count / 40);
    expect(hydrateMs).toBeLessThan(1_500);
  }
}, 60_000);

test("every AI entry point loads the chats", async () => {
  await seed(0, 3);
  const item = { id: "tab", kind: "tab", label: "Editor" } as const;
  const entries: [string, (store: Store) => unknown][] = [
    ["open", (store) => store.useAiStore.getState().setOpen(true)],
    ["ask", (store) => store.useAiStore.getState().ask("Frage")],
    ["draft", (store) => store.useAiStore.getState().draft("Entwurf")],
    ["attach", (store) => store.useAiStore.getState().attach(item)],
    ["select", (store) => store.useAiStore.getState().selectSession("lazy-1")],
    ["save", (store) => store.useAiStore.getState().saveSession(chat(2))],
    ["hold", (store) => store.holdAiSessions()],
    ["uploads", (store) => store.aiUploadIds()],
  ];
  for (const [name, enter] of entries) {
    const store = await openWindow(name);
    store.useAiStore.getState().setOpen(false);
    store.useAiStore.getState().selectSession(null);
    await Bun.sleep(5);
    expect(ids(store)).toEqual([]);
    enter(store);
    await until(() => ids(store).length === 3);
    expect(ids(store)).toEqual(["lazy-0", "lazy-1", "lazy-2"]);
  }
  await Bun.sleep(300);
});

test("releasing keeps unsaved and held chats and never drops uploads", async () => {
  await seed(0, 2);
  const image = { id: "image-1.png", mime: "image/png", size: 1, name: "a.png" };
  await writeAiSessions([
    chat(5, { messages: [{ id: "m0", role: "user", text: "Bild", images: [image] }] }),
  ]);
  const store = await openWindow("release");
  const first = store.holdAiSessions();
  const second = store.holdAiSessions();
  await store.ensureAiSessionsLoaded();
  first();
  await releaseNow();
  expect(ids(store)).toHaveLength(3);
  second();
  const reopened = store.holdAiSessions();
  await releaseNow();
  expect(ids(store)).toHaveLength(3);
  store.useAiStore.getState().saveSession(chat(9, { title: "Ungespeichert" }));
  reopened();
  await releaseNow();
  expect(ids(store)).toEqual(["lazy-9"]);
  await until(() => stored.has("l8db.ai.sessions"));
  expect((await readAiSessions(["lazy-9"]))[0]?.title).toBe("Ungespeichert");
  await writeAiSessions([chat(0, { title: "Anderes Fenster", updatedAt: Date.now() })]);
  expect(await store.aiUploadIds()).toEqual(["image-1.png"]);
  expect(ids(store)).toHaveLength(4);
  expect(store.useAiStore.getState().sessions[0].title).toBe("Anderes Fenster");
});

test("chats left by a closed window are stored at startup without loading the history", async () => {
  await seed(0, 3);
  stored.set("l8db.ai.pending", JSON.stringify({ sessions: [chat(7)] }));
  const store = await openWindow("pending");
  await until(() => !stored.has("l8db.ai.pending"));
  expect(stored.has("l8db.ai.pending")).toBe(false);
  expect(ids(store)).toEqual([]);
  expect(await readAiSessions(["lazy-7"])).toHaveLength(1);
});

test("the last used provider stays known without loading the chats", async () => {
  await writeAiSessions([chat(1), chat(2, { profileId: "claude" })]);
  const fresh = await openWindow("recent-first");
  expect(fresh.recentAiProfileId()).toBeUndefined();
  await fresh.ensureAiSessionsLoaded();
  expect(fresh.recentAiProfileId()).toBe("claude");
  const next = await openWindow("recent-next");
  reads = 0;
  expect(next.recentAiProfileId()).toBe("claude");
  await Bun.sleep(20);
  expect(reads).toBe(0);
  expect(ids(next)).toEqual([]);
});
