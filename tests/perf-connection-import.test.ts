import { expect, test } from "bun:test";
import {
  countExternalImport,
  parseDbeaverConfig,
  parseNavicatExport,
} from "../src/lib/connection-import";
import {
  CONNECTIONS,
  dbeaverFixture,
  navicatFixture,
  RETAINED_ROUNDS,
  RUNS,
  scenario,
} from "./fixtures/connection-import-perf";
import { measureScenario, reportScenario } from "./fixtures/usage-performance";

test("DBeaver import of 2,000 connections with encrypted credentials stays within budget", async () => {
  const fixture = await dbeaverFixture();
  const { candidates, resolved } = await scenario("connection-import-dbeaver", () =>
    parseDbeaverConfig(fixture.dataSources, fixture.credentials),
  );
  expect(candidates.filter((candidate) => candidate.skipReason)).toHaveLength(CONNECTIONS / 4);
  expect(candidates.filter((candidate) => candidate.duplicateOf)).toHaveLength(
    CONNECTIONS / 4 - CONNECTIONS / 20,
  );
  expect(resolved.summary.missingPassword).toBe(0);
  const selected = new Set(candidates.map((candidate) => candidate.index));
  const counting = await measureScenario(() => {
    for (let toggle = 0; toggle < 50; toggle++) {
      selected.delete(toggle);
      countExternalImport(candidates, selected, toggle % 2 ? "copy" : "skip");
    }
  }, RUNS);
  reportScenario("connection-import-count", { candidates: CONNECTIONS, toggles: 50, ...counting });
  expect(counting.p95Ms).toBeLessThan(50);
});

test("Navicat import of 2,000 connections batches legacy decryption into one request", async () => {
  const text = await navicatFixture();
  let requests = 0;
  let legacyValues = 0;
  const { candidates } = await scenario("connection-import-navicat", () =>
    parseNavicatExport(text, async (values) => {
      requests++;
      legacyValues += values.length;
      return values.map(() => "legacyPw123");
    }),
  );
  const parses = 1 + 2 + RUNS + RETAINED_ROUNDS;
  expect(requests).toBe(parses);
  expect(legacyValues).toBe(parses * (CONNECTIONS / 50));
  expect(candidates.filter((candidate) => candidate.password).length).toBe(
    candidates.filter((candidate) => !candidate.skipReason).length,
  );
});

test("parsing 5,000 Navicat connections with differently cased attributes stays within budget", async () => {
  const rows = Array.from({ length: 5000 }, (_, index) => {
    const host = index % 2 ? "Host" : "HOST";
    return `<Connection ConnectionName="Navicat ${index}" ConnType="${index % 2 ? "MYSQL" : "POSTGRESQL"}" ${host}="db-${index}.example.com" Port="${index % 2 ? 3306 : 5432}" Database="app_${index}" UserName="user_${index}" SavePassword="false" SSH="false" SSL="false"/>`;
  });
  const text = `<Connections Ver="1.5">${rows.join("")}</Connections>`;
  let decryptions = 0;
  const parse = () =>
    parseNavicatExport(text, async (values) => {
      decryptions += values.length;
      return values.map(() => "");
    });
  const { connections } = await parse();
  expect(connections).toHaveLength(5000);
  expect(connections[0].host).toBe("db-0.example.com");
  expect(connections[4999].host).toBe("db-4999.example.com");
  const timing = await measureScenario(async () => {
    await parse();
  }, RUNS);
  reportScenario("connection-import-navicat-5000", {
    connections: connections.length,
    characters: text.length,
    ...timing,
  });
  expect(decryptions).toBe(0);
  expect(timing.medianMs).toBeLessThan(200);
  expect(timing.p95Ms).toBeLessThan(500);
});
