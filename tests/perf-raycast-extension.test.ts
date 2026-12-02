import { heapStats } from "bun:jsc";
import { expect, test } from "bun:test";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { keywords, parseConnections } from "../raycast/src/lib/connections";
import { measureScenario, reportScenario } from "../scripts/performance-report";

const COUNT = 5_000;
const KINDS = ["oracle", "postgres", "mssql", "mongodb", "clickhouse", "s3"];
const ENVIRONMENTS = [null, "development", "test", "staging", "production"];

const output = JSON.stringify(
  Array.from({ length: COUNT }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    name: `USER_${index}@DB_${index % 400}`,
    kind: KINDS[index % KINDS.length],
    environment: ENVIRONMENTS[index % ENVIRONMENTS.length],
    address: `USER_${index}@host-${index % 400}.example.test:1521/DB_${index % 400}.example.test`,
    tunnel: index % 9 === 0 ? "ssh" : "",
    readOnly: index % 4 === 0,
    tags: index % 3 === 0 ? ["erp", `team-${index % 12}`] : [],
    default: index === 0,
  })),
);

test("5,000 connections are parsed and indexed for search within budget", async () => {
  let items = 0;
  let words = 0;
  const run = () => {
    const connections = parseConnections(output);
    items = connections.length;
    words = 0;
    for (const connection of connections) words += keywords(connection).length;
  };
  const listing = await measureScenario(run, 30);
  Bun.gc(true);
  const before = heapStats().heapSize;
  for (let index = 0; index < 10; index++) run();
  Bun.gc(true);
  const retainedBytes = Math.max(0, heapStats().heapSize - before);
  await reportScenario("raycast-connection-list", {
    connections: COUNT,
    outputBytes: output.length,
    keywords: words,
    listing,
    retainedBytes,
    dbRequests: 0,
    cliCalls: 1,
    environment: {
      os: platform(),
      release: release(),
      arch: arch(),
      cpu: cpus()[0]?.model,
      ramBytes: totalmem(),
      bun: Bun.version,
    },
  });
  expect(items).toBe(COUNT);
  expect(words).toBeGreaterThan(COUNT * 5);
  expect(listing.medianMs).toBeLessThan(40);
  expect(listing.p95Ms).toBeLessThan(80);
  expect(retainedBytes).toBeLessThan(8 * 1024 * 1024);
});
