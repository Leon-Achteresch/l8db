import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import {
  persistConnectionSnapshots,
  restoreConnectionSnapshot,
  SNAPSHOT_KEY,
  saveConnectionSnapshot,
} from "../src/lib/connection-snapshot";
import { useConnectionsStore } from "../src/lib/connections/store";
import type { SavedConnection } from "../src/lib/connections/types";

const TABLES = 20_000;
const COLUMNS = 30_000;

function memoryStorage() {
  const items = new Map<string, string>();
  const counts = { writes: 0 };
  const storage = {
    get length() {
      return items.size;
    },
    key: (index: number) => [...items.keys()][index] ?? null,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      counts.writes++;
      items.set(key, value);
    },
    removeItem: (key: string) => void items.delete(key),
    clear: () => items.clear(),
  } satisfies Storage;
  return { storage, counts };
}

function activate(activeId: string) {
  useConnectionsStore.setState({
    connections: ["pg", "other"].map(
      (id) =>
        ({
          id,
          name: id,
          kind: "postgres",
          connectionString: `postgresql://user@db.example.com/${id}`,
        }) as SavedConnection,
    ),
    activeId,
  });
}

const tableName = (index: number) => `table_${String(index).padStart(5, "0")}_orders`;
const catalog = () => ({
  tables: Array.from({ length: TABLES }, (_, index) => ({
    schema: `schema_${Math.floor(index / 2500)}`,
    name: tableName(index),
    comment: index % 3 ? null : "Stammdaten",
  })),
  columns: Array.from({ length: COLUMNS }, (_, index) => ({
    schema: `schema_${Math.floor(index / 3750)}`,
    table: tableName(Math.floor(index / 15)),
    name: `column_${index % 60}`,
    data_type: index % 3 ? "character varying" : "timestamp without time zone",
  })),
});

test("repeated catalog values are stored once and restored unchanged", async () => {
  activate("pg");
  const { tables, columns } = catalog();
  const source = new QueryClient();
  source.setQueryData(["tables", "pg", "app", "schema_0"], tables);
  source.setQueryData(["all-columns", "pg", "app"], columns);
  const { storage } = memoryStorage();
  const save = await measureScenario(() => {
    expect(saveConnectionSnapshot(source, storage)).toBe(2);
  }, 15);
  const raw = storage.getItem(SNAPSHOT_KEY) ?? "";
  const plainChars = JSON.stringify([tables, columns]).length;
  const restore = await measureScenario(() => {
    const target = new QueryClient();
    expect(restoreConnectionSnapshot(target, storage)).toBe(2);
    target.clear();
  }, 15);
  const target = new QueryClient();
  restoreConnectionSnapshot(target, storage);
  expect(target.getQueryData<unknown>(["tables", "pg", "app", "schema_0"])).toEqual(tables);
  expect(target.getQueryData<unknown>(["all-columns", "pg", "app"])).toEqual(columns);
  await reportScenario("startup-snapshot-dictionary", {
    tables: TABLES,
    columns: COLUMNS,
    plainChars,
    snapshotChars: raw.length,
    save,
    restore,
    databaseRequests: 0,
    limits: { snapshotShare: 0.3, saveP95Ms: 80, restoreP95Ms: 60 },
  });
  expect(raw.length).toBeLessThan(plainChars * 0.3);
  expect(save.p95Ms).toBeLessThan(80);
  expect(restore.p95Ms).toBeLessThan(60);
});

test("snapshots of earlier versions still restore and earlier versions skip the new layout", () => {
  activate("pg");
  const rows = catalog().tables.slice(0, 20);
  const entry = (data: unknown) => ({
    queryKey: ["tables", "pg", "app", "schema_0"],
    queryHash: '["tables","pg","app","schema_0"]',
    state: { data, status: "success", fetchStatus: "idle", dataUpdatedAt: 1 },
  });
  const columnar = {
    __l8c: 1,
    k: ["schema", "name", "comment"],
    c: [rows.map((row) => row.schema), rows.map((row) => row.name), rows.map((row) => row.comment)],
  };
  for (const data of [rows, columnar]) {
    const { storage } = memoryStorage();
    storage.setItem(SNAPSHOT_KEY, JSON.stringify({ connectionId: "pg", queries: [entry(data)] }));
    const client = new QueryClient();
    expect(restoreConnectionSnapshot(client, storage)).toBe(1);
    expect(client.getQueryData<unknown>(["tables", "pg", "app", "schema_0"])).toEqual(rows);
  }
  const { storage } = memoryStorage();
  const source = new QueryClient();
  source.setQueryData(["tables", "pg", "app", "schema_0"], rows);
  saveConnectionSnapshot(source, storage);
  expect(JSON.parse(storage.getItem(SNAPSHOT_KEY) ?? "{}").queries).toBeUndefined();
});

test("refetching unchanged metadata writes no snapshot until data or connection change", async () => {
  activate("pg");
  const client = new QueryClient();
  const { storage, counts } = memoryStorage();
  const dispose = persistConnectionSnapshots(client, storage, 5);
  const refetch = async (id: string, names: string[]) => {
    for (const root of ["tables", "views", "sequences"])
      client.setQueryData(
        [root, id, "app", "public"],
        names.map((name) => ({ schema: "public", name })),
      );
    await Bun.sleep(15);
  };
  try {
    await refetch("pg", ["a", "b"]);
    expect(counts.writes).toBe(1);
    for (let index = 0; index < 5; index++) await refetch("pg", ["a", "b"]);
    expect(counts.writes).toBe(1);
    await refetch("pg", ["a", "b", "c"]);
    expect(counts.writes).toBe(2);

    activate("other");
    await refetch("other", ["x"]);
    expect(counts.writes).toBe(3);
    activate("pg");
    await refetch("pg", ["a", "b", "c"]);
    expect(counts.writes).toBe(4);
    expect(storage.getItem(SNAPSHOT_KEY)).toStartWith('{"connectionId":"pg"');
  } finally {
    dispose();
    client.clear();
  }
});

test("a snapshot that still waits is saved when the window closes", () => {
  activate("pg");
  const client = new QueryClient();
  const { storage, counts } = memoryStorage();
  const dispose = persistConnectionSnapshots(client, storage, 60_000);
  try {
    client.setQueryData(["tables", "pg", "app", "public"], [{ schema: "public", name: "a" }]);
    expect(counts.writes).toBe(0);
    dispatchEvent(new Event("pagehide"));
    dispatchEvent(new Event("pagehide"));
    expect(counts.writes).toBe(1);
    expect(storage.getItem(SNAPSHOT_KEY)).toContain('"tables"');
  } finally {
    dispose();
    client.clear();
  }
});
