import { expect, spyOn, test } from "bun:test";
import { toast } from "sonner";
import { appStorage, flushAppStorage, initAppStorage } from "../src/lib/app-storage";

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
  addEventListener: () => undefined,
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

test("a lasting failure is reported once, stops retrying while idle and keeps the batch", async () => {
  broken = true;
  appStorage.setItem("l8db.unsaved", "kept");
  await Bun.sleep(2300);
  expect(toastError).toHaveBeenCalledTimes(1);
  expect(toastError.mock.calls[0][0]).toBe("Lokaler Speicher nicht erreichbar");

  const attempts = transactions;
  await Bun.sleep(1200);
  expect(transactions).toBe(attempts);

  broken = false;
  appStorage.setItem("l8db.later", "next");
  expect(await eventually("l8db.later", "next")).toBe("next");
  expect(await persisted("l8db.unsaved")).toBe("kept");
});
