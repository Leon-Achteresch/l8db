import { expect, spyOn, test } from "bun:test";
import { toast } from "sonner";
import {
  appStorage,
  flushAppStorage,
  initAppStorage,
  STORAGE_CHANGED_KEY,
} from "../src/lib/app-storage";

const listeners = new Map<string, (event: unknown) => void>();
(globalThis as { StorageEvent?: unknown }).StorageEvent ??= class extends Event {
  constructor(type: string, init: object) {
    super(type);
    Object.assign(this, init);
  }
};

const handles: IDBDatabase[] = [];
let broken = false;
let transactions = 0;

const factory = {
  open: (name: string, version?: number) => {
    const request = indexedDB.open(name, version);
    request.addEventListener("success", () => {
      const opened = request.result;
      const transaction = opened.transaction.bind(opened);
      opened.transaction = ((...args: Parameters<IDBDatabase["transaction"]>) => {
        transactions++;
        if (broken) throw new DOMException("disk unavailable", "UnknownError");
        return transaction(...args);
      }) as IDBDatabase["transaction"];
      handles.push(opened);
    });
    return request;
  },
} as unknown as IDBFactory;

const values = new Map<string, string>();
const target = {
  localStorage: {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  },
  indexedDB: factory,
  navigator: {},
  location: { href: "http://localhost/" },
  addEventListener: (type: string, listener: (event: unknown) => void) =>
    void listeners.set(type, listener),
  removeEventListener: () => undefined,
  dispatchEvent: () => true,
} as unknown as Window;

function persisted(key: string): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("l8db.storage", 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const read = request.result.transaction("entries").objectStore("entries").get(key);
      read.onsuccess = () => {
        request.result.close();
        resolve(read.result);
      };
    };
  });
}

async function eventually(key: string, value: string, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while ((await persisted(key)) !== value && Date.now() < deadline) await Bun.sleep(10);
  return persisted(key);
}

const toastError = spyOn(toast, "error").mockImplementation(() => "");
spyOn(console, "warn").mockImplementation(() => {});

test("a closed IndexedDB connection is reopened and the pending batch is written", async () => {
  expect(await initAppStorage(target)).toBe("indexeddb");
  appStorage.setItem("l8db.draft", "first");
  await flushAppStorage();
  expect(await persisted("l8db.draft")).toBe("first");

  handles[0].close();
  appStorage.setItem("l8db.draft", "second");
  expect(await eventually("l8db.draft", "second")).toBe("second");
  expect(handles).toHaveLength(2);

  handles[1].close();
  handles[1].onclose?.call(handles[1], new Event("close"));
  await Bun.sleep(20);
  expect(handles).toHaveLength(3);
  appStorage.setItem("l8db.draft", "third");
  expect(await eventually("l8db.draft", "third")).toBe("third");
  expect(toastError).not.toHaveBeenCalled();
});

test("writes during a reconnect wait for it instead of counting as failures", async () => {
  handles.at(-1)?.close();
  const before = handles.length;
  for (let index = 0; index < 6; index++) {
    appStorage.setItem(`l8db.burst.${index}`, String(index));
    await Promise.resolve();
  }
  expect(await eventually("l8db.burst.5", "5")).toBe("5");
  expect(await persisted("l8db.burst.0")).toBe("0");
  expect(handles.length).toBe(before + 1);
  expect(toastError).not.toHaveBeenCalled();
});

function writeElsewhere(key: string, value: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("l8db.storage", 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const transaction = request.result.transaction("entries", "readwrite");
      transaction.objectStore("entries").put(value, key);
      transaction.oncomplete = () => {
        request.result.close();
        resolve();
      };
    };
  });
}

test("a lasting failure is reported once, stops retrying while idle and keeps the batch", async () => {
  broken = true;
  appStorage.setItem("l8db.unsaved", "kept");
  appStorage.setItem("l8db.contested", "stale");
  await Bun.sleep(2300);
  expect(toastError).toHaveBeenCalledTimes(1);
  expect(toastError.mock.calls[0][0]).toBe("Lokaler Speicher nicht erreichbar");

  const attempts = transactions;
  await Bun.sleep(1200);
  expect(transactions).toBe(attempts);

  broken = false;
  await writeElsewhere("l8db.contested", "newer");
  listeners.get("storage")?.({
    key: STORAGE_CHANGED_KEY,
    newValue: JSON.stringify({ keys: ["l8db.contested"] }),
  });
  await Bun.sleep(20);
  expect(appStorage.getItem("l8db.contested")).toBe("newer");
  appStorage.setItem("l8db.later", "next");
  expect(await eventually("l8db.later", "next")).toBe("next");
  expect(await persisted("l8db.unsaved")).toBe("kept");
  expect(await persisted("l8db.contested")).toBe("newer");
});

test("a connection the browser keeps closing is not reopened forever", async () => {
  const before = handles.length;
  for (let round = 0; round < 5; round++) {
    const handle = handles.at(-1);
    handle?.close();
    handle?.onclose?.call(handle, new Event("close"));
    await Bun.sleep(20);
  }
  expect(handles.length).toBe(before + 2);
});
