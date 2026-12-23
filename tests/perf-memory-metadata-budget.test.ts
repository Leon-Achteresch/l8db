import { expect, test } from "bun:test";
import { QueryObserver } from "@tanstack/react-query";
import { measureScenario, reportScenario } from "../scripts/performance-report";
import { estimatedCatalogBytes, INACTIVE_METADATA_MAX_BYTES } from "../src/lib/query-cache-budget";
import { createAppQueryClient } from "../src/lib/query-client";

const CONNECTIONS = 8;
const columns = Array.from({ length: 60_000 }, (_, index) => ({
  schema: `schema_${index % 8}`,
  table: `table_${index % 5000}_orders`,
  name: `column_name_${index % 60}`,
  data_type: "character varying",
}));
const tables = columns.slice(0, 5000);
const id = (index: number) => `connection-${index}`;

test("switching between large databases keeps inactive metadata bounded", async () => {
  let active = id(0);
  let retainedBytes = 0;
  let retained = 0;
  const timing = await measureScenario(() => {
    active = id(0);
    const client = createAppQueryClient(() => active);
    const observer = new QueryObserver(client, {
      queryKey: ["schemas", id(0), "app"],
      enabled: false,
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      client.setQueryData(["schemas", id(0), "app"], ["public"]);
      for (let index = 0; index < CONNECTIONS; index++) {
        active = id(index);
        client.setQueryData(["tables", active, "app", "public"], [...tables]);
        client.setQueryData(["all-columns", active, "app"], [...columns]);
      }
      const queries = client.getQueryCache().getAll();
      retained = queries.length;
      retainedBytes = queries.reduce(
        (sum, query) => sum + estimatedCatalogBytes(query.state.data),
        0,
      );
      expect(client.getQueryData<unknown>(["schemas", id(0), "app"])).toEqual(["public"]);
      expect(client.getQueryData(["all-columns", active, "app"])).toHaveLength(columns.length);
      expect(client.getQueryData(["all-columns", id(CONNECTIONS - 2), "app"])).toBeDefined();
      expect(client.getQueryData(["all-columns", id(0), "app"])).toBeUndefined();
    } finally {
      unsubscribe();
      client.clear();
    }
  }, 9);
  await reportScenario("metadata-cache-budget", {
    ...timing,
    connections: CONNECTIONS,
    columnsPerConnection: columns.length,
    retained,
    retainedBytes,
    unboundedBytes: CONNECTIONS * (estimatedCatalogBytes(columns) + estimatedCatalogBytes(tables)),
    databaseRequests: 0,
    limits: { retainedBytes: INACTIVE_METADATA_MAX_BYTES, p95Ms: 60 },
  });
  expect(retainedBytes).toBeLessThanOrEqual(INACTIVE_METADATA_MAX_BYTES);
  expect(timing.p95Ms).toBeLessThan(60);
});

test("the active connection keeps catalogs above the budget and loses them after a switch", () => {
  let active = id(0);
  const client = createAppQueryClient(() => active);
  const huge = Array.from({ length: 6 }, () => columns).flat();
  try {
    expect(estimatedCatalogBytes(huge)).toBeGreaterThan(INACTIVE_METADATA_MAX_BYTES);
    client.setQueryData(["tables", id(0), "app", "public"], tables);
    client.setQueryData(["all-columns", id(0), "app"], huge);
    client.setQueryData(["views", id(0), "app", "public"], []);
    expect(client.getQueryCache().getAll()).toHaveLength(3);
    active = id(1);
    client.setQueryData(["tables", id(1), "app", "public"], tables);
    expect(client.getQueryData(["all-columns", id(0), "app"])).toBeUndefined();
    expect(client.getQueryData(["tables", id(1), "app", "public"])).toBeDefined();
  } finally {
    client.clear();
  }
});

test("catalog sizes are sampled instead of walking every row", async () => {
  let reads = 0;
  const row = {
    get schema() {
      reads++;
      return "public";
    },
    name: "orders",
  };
  const rows = Array.from({ length: 200_000 }, () => row);
  const timing = await measureScenario(() => {
    reads = 0;
    estimatedCatalogBytes(rows);
  }, 25);
  expect(reads).toBeLessThanOrEqual(65);
  expect(timing.p95Ms).toBeLessThan(5);
  const exact = columns.reduce((sum, entry) => sum + 8 + estimatedCatalogBytes(entry), 16);
  expect(Math.abs(estimatedCatalogBytes(columns) - exact) / exact).toBeLessThan(0.05);
});
