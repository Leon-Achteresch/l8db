import { type DehydratedState, dehydrate, hydrate, type QueryClient } from "@tanstack/react-query";
import { useConnectionsStore } from "@/lib/connections/store";

export const SNAPSHOT_KEY = "l8db.snapshot";
export const SNAPSHOT_MAX_BYTES = 4_000_000;

const SNAPSHOT_ID_PREFIX = /^\{"connectionId":("(?:[^"\\]|\\.)*"),/;

type DictionaryColumn = { d: unknown[]; i: number[] };

type ColumnarPack = {
  __l8c: 1;
  k: string[];
  c: (unknown[] | DictionaryColumn)[];
};

function encodeColumn(column: unknown[]): unknown[] | DictionaryColumn {
  const limit = column.length >> 2;
  const positions = new Map<unknown, number>();
  const index = new Array<number>(column.length);
  for (let row = 0; row < column.length; row++) {
    const value = column[row];
    if (typeof value !== "string" && value !== null) return column;
    let position = positions.get(value);
    if (position === undefined) {
      position = positions.size;
      if (position >= limit) return column;
      positions.set(value, position);
    }
    index[row] = position;
  }
  return { d: [...positions.keys()], i: index };
}

function decodeColumn(column: unknown[] | DictionaryColumn): unknown[] {
  if (Array.isArray(column)) return column;
  const { d, i } = column;
  return i.map((position) => d[position]);
}

function minimumRowChars(row: unknown) {
  return row && typeof row === "object"
    ? Object.keys(row).reduce((chars, key) => chars + Math.min(key.length, 4) + 2, 2)
    : 3;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function packData(data: unknown): unknown {
  if (!Array.isArray(data) || data.length < 16 || !isPlainRecord(data[0])) return data;
  const keys = Object.keys(data[0]);
  const keyCount = keys.length;
  if (keyCount === 0 || keyCount > 16) return data;
  const len = data.length;
  const cols: unknown[][] = Array.from({ length: keyCount }, () => new Array(len));
  for (let i = 0; i < len; i++) {
    const row = data[i];
    if (!isPlainRecord(row)) return data;
    const rowKeys = Object.keys(row);
    if (rowKeys.length !== keyCount) return data;
    for (let k = 0; k < keyCount; k++) {
      const key = keys[k];
      if (!(key in row)) return data;
      cols[k][i] = row[key];
    }
  }
  return { __l8c: 1, k: keys, c: cols.map(encodeColumn) } satisfies ColumnarPack;
}

function isColumnarPack(value: unknown): value is ColumnarPack {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value as ColumnarPack).__l8c === 1 &&
    Array.isArray((value as ColumnarPack).k) &&
    Array.isArray((value as ColumnarPack).c)
  );
}

function unpackData(data: unknown): unknown {
  if (!isColumnarPack(data)) return data;
  const { k } = data;
  const c = data.c.map(decodeColumn);
  const keyCount = k.length;
  if (keyCount === 0 || c.length !== keyCount) return [];
  const len = c[0].length;
  const out = new Array<Record<string, unknown>>(len);
  if (keyCount === 2 && k[0] === "schema" && k[1] === "name") {
    const c0 = c[0];
    const c1 = c[1];
    for (let i = 0; i < len; i++) out[i] = { schema: c0[i], name: c1[i] };
  } else if (
    keyCount === 4 &&
    k[0] === "schema" &&
    k[1] === "table" &&
    k[2] === "name" &&
    k[3] === "data_type"
  ) {
    const c0 = c[0];
    const c1 = c[1];
    const c2 = c[2];
    const c3 = c[3];
    for (let i = 0; i < len; i++)
      out[i] = { schema: c0[i], table: c1[i], name: c2[i], data_type: c3[i] };
  } else if (
    keyCount === 6 &&
    k[0] === "schema" &&
    k[1] === "name" &&
    k[2] === "identity_args" &&
    k[3] === "return_type" &&
    k[4] === "language" &&
    k[5] === "oid"
  ) {
    const [c0, c1, c2, c3, c4, c5] = c;
    for (let i = 0; i < len; i++)
      out[i] = {
        schema: c0[i],
        name: c1[i],
        identity_args: c2[i],
        return_type: c3[i],
        language: c4[i],
        oid: c5[i],
      };
  } else {
    for (let i = 0; i < len; i++) {
      const obj: Record<string, unknown> = {};
      for (let j = 0; j < keyCount; j++) obj[k[j]] = c[j][i];
      out[i] = obj;
    }
  }
  return out;
}

const ROOTS = new Set([
  "databases",
  "schemas",
  "tables",
  "views",
  "matviews",
  "functions",
  "procedures",
  "package-members",
  "sequences",
  "synonyms",
  "extensions",
  "schema-map",
  "overview",
  "all-tables",
  "all-views",
  "all-matviews",
  "all-columns",
  "all-objects",
]);

type Snapshot = {
  connectionId: string;
  packed?: DehydratedState["queries"];
  queries?: DehydratedState["queries"];
};

function activeConnectionId() {
  const { connections, activeId } = useConnectionsStore.getState();
  return connections.find((entry) => entry.id === activeId && !entry.temporary)?.id;
}

export function restoreConnectionSnapshot(client: QueryClient, storage: Storage = localStorage) {
  const raw = storage.getItem(SNAPSHOT_KEY);
  if (!raw) return 0;
  const prefix = SNAPSHOT_ID_PREFIX.exec(raw);
  if (prefix) {
    let quickId: unknown;
    try {
      quickId = JSON.parse(prefix[1]);
    } catch {
      quickId = undefined;
    }
    if (typeof quickId === "string") {
      const { connections } = useConnectionsStore.getState();
      if (!connections.some((entry) => entry.id === quickId)) {
        storage.removeItem(SNAPSHOT_KEY);
        return 0;
      }
      if (quickId !== activeConnectionId()) return 0;
    }
  }
  let snapshot: Snapshot;
  try {
    snapshot = JSON.parse(raw);
  } catch {
    storage.removeItem(SNAPSHOT_KEY);
    return 0;
  }
  const { connections } = useConnectionsStore.getState();
  if (!connections.some((entry) => entry.id === snapshot.connectionId)) {
    storage.removeItem(SNAPSHOT_KEY);
    return 0;
  }
  const queries = snapshot.packed ?? snapshot.queries;
  if (snapshot.connectionId !== activeConnectionId() || !Array.isArray(queries)) return 0;
  for (const query of queries) {
    if (query?.state && isColumnarPack(query.state.data)) {
      query.state.data = unpackData(query.state.data);
    }
  }
  hydrate(client, { mutations: [], queries });
  return queries.length;
}

export function saveConnectionSnapshot(
  client: QueryClient,
  storage: Storage = localStorage,
  maxBytes = SNAPSHOT_MAX_BYTES,
) {
  const connectionId = activeConnectionId();
  if (!connectionId) return 0;
  const { queries } = dehydrate(client, {
    shouldDehydrateQuery: (query) =>
      query.state.status === "success" &&
      query.queryKey[1] === connectionId &&
      ROOTS.has(String(query.queryKey[0])),
  });
  const head = `{"connectionId":${JSON.stringify(connectionId)},"packed":[`;
  const parts: string[] = [];
  let bytes = head.length + 2;
  for (const query of queries) {
    const data = query.state.data;
    if (Array.isArray(data) && data.length * minimumRowChars(data[0]) > maxBytes) continue;
    const packed = packData(data);
    const state = packed === data ? query.state : { ...query.state, data: packed };
    const part = JSON.stringify({
      queryKey: query.queryKey,
      queryHash: query.queryHash,
      state,
    });
    if (bytes + part.length + 1 > maxBytes) continue;
    parts.push(part);
    bytes += part.length + 1;
  }
  if (parts.length === 0) return 0;
  storage.setItem(SNAPSHOT_KEY, `${head}${parts.join(",")}]}`);
  return parts.length;
}

export function persistConnectionSnapshots(
  client: QueryClient,
  storage: Storage = localStorage,
  delayMs = 2000,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let savedId: string | undefined;
  const seen = new WeakMap<object, unknown>();
  const save = () => {
    timer = undefined;
    savedId = undefined;
    try {
      if (saveConnectionSnapshot(client, storage) > 0) savedId = activeConnectionId();
    } catch {}
  };
  const flush = () => {
    if (!timer) return;
    clearTimeout(timer);
    save();
  };
  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "success") return;
    if (!ROOTS.has(String(event.query.queryKey[0]))) return;
    const { data } = event.query.state;
    const unchanged = seen.get(event.query) === data && savedId === activeConnectionId();
    seen.set(event.query, data);
    if (unchanged || timer) return;
    timer = setTimeout(save, delayMs);
  });
  globalThis.addEventListener?.("pagehide", flush);
  return () => {
    unsubscribe();
    globalThis.removeEventListener?.("pagehide", flush);
    clearTimeout(timer);
  };
}
