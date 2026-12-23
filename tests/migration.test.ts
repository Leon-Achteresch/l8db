import { beforeEach, describe, expect, test } from "bun:test";
import { reportScenario } from "../scripts/performance-report";
import { connectionSummary } from "../src/lib/connection-url";
import { useConnectionsStore } from "../src/lib/connections";
import type { TnsFile } from "../src/lib/db";
import {
  aliasOf,
  betterFile,
  enterAddress,
  looksLikeProduction,
  missingAliases,
  settleConflicts,
  startAddresses,
  switchFile,
} from "../src/lib/migration/addresses";
import {
  addNewSuggestions,
  migrationEntry,
  readMigrationExport,
  saveMigration,
  suggestProduction,
} from "../src/lib/migration/import";

const descriptor = (host: string, service: string) =>
  `(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=${host})(PORT=1521))(CONNECT_DATA=(SERVICE_NAME=${service})))`;

const file = (
  path: string,
  names: Record<string, string>,
  more: Partial<TnsFile> = {},
): TnsFile => ({
  path,
  active: false,
  domain: null,
  directory: false,
  entries: Object.entries(names).map(([alias, host]) => ({
    alias,
    address: `${host}:1521/ORCL`,
    descriptor: descriptor(host, "ORCL"),
  })),
  ...more,
});

const toad = (rows: [string, string][]) =>
  `<ToadOracle>${rows
    .map(
      ([user, server]) =>
        `<Connection type="Oracle"><User><![CDATA[${user}]]></User><Server>${server}</Server><Host/><Sid/><Port/></Connection>`,
    )
    .join("")}</ToadOracle>`;

const saved = () => useConnectionsStore.getState().connections;
const sourceOf = (value: string) => new URL(value).searchParams.get("connect_string");

beforeEach(() => useConnectionsStore.setState({ connections: [], hostGroupRules: [] }));

describe("toad migration", () => {
  test("keeps names Oracle resolves itself and stores the full address otherwise", () => {
    const { entries } = readMigrationExport(
      toad([
        ["SCOTT", "ORCL_PROD"],
        ["SCOTT", "ORCL_TEST"],
        ["SCOTT", "ORCL_DEV"],
        ["SCOTT", "NOWHERE"],
      ]),
      [],
    );
    const aliases = entries.map(({ alias }) => alias as string);
    const active = file("/oracle/tnsnames.ora", { orcl_prod: "db.example.com" }, { active: true });
    const other = file("/toad/tnsnames.ora", { ORCL_TEST: "test.example.com" });
    let state = startAddresses(aliases, [active, other]);
    expect(missingAliases(state, aliases)).toEqual(["ORCL_TEST", "ORCL_DEV", "NOWHERE"]);
    expect(betterFile(state, aliases, [active, other])).toEqual({ file: other, hits: 1 });
    state = switchFile(state, aliases, other);
    expect(
      switchFile(state, aliases, file("/c", { orcl_prod: "db.example.com" })).found.orcl_prod,
    ).toEqual(state.found.orcl_prod);
    state = enterAddress(state, "ORCL_DEV", "dev.example.com/DEV");
    expect(() => enterAddress(state, "NOWHERE", "kaputt")).toThrow();
    const production = suggestProduction(entries, state);
    expect(production.size).toBe(1);
    saveMigration(entries, state, production);
    const [prod, test, dev, nowhere] = saved();
    expect(sourceOf(prod.connectionString)).toBe("ORCL_PROD");
    expect(prod.environment).toBe("production");
    expect(sourceOf(test.connectionString)).toBe(descriptor("test.example.com", "ORCL"));
    expect(test.environment).toBeNull();
    expect(dev.connectionString).toBe("oracle://SCOTT@dev.example.com:1521/DEV");
    expect(sourceOf(nowhere.connectionString)).toBe("NOWHERE");
  });

  test("a name that moves to another database waits for a decision", () => {
    const a = file("/a/tnsnames.ora", { ORCL: "old.example.com", SAME: "x.example.com" });
    const b = file("/b/tnsnames.ora", { ORCL: "new.example.com", SAME: "X.example.com" });
    const started = startAddresses(["ORCL", "SAME"], [a, b]);
    expect(Object.keys(started.conflicts)).toEqual(["orcl"]);
    expect(started.found.orcl.address).toBe("old.example.com:1521/ORCL");
    const kept = settleConflicts(started, "before", "orcl");
    expect(kept.conflicts).toEqual({});
    const switched = switchFile(kept, ["ORCL", "SAME"], b);
    expect(switched.conflicts.orcl.before.address).toBe("old.example.com:1521/ORCL");
    expect(settleConflicts(switched, "after").found.orcl.address).toBe("new.example.com:1521/ORCL");
  });

  test("follows the default domain and never trusts a name Oracle would not find", () => {
    const names = { "ORCL.WORLD": "a.example.com", PLAIN: "b.example.com" };
    const state = startAddresses(
      ["ORCL", "PLAIN"],
      [file("/t/tnsnames.ora", names, { active: true, domain: "world" })],
    );
    expect(state.found.orcl.descriptor).toBeNull();
    expect(state.found.plain.descriptor).toContain("b.example.com");
  });

  test("a second import adds nothing twice", () => {
    const text = toad([["SCOTT", "ORCL_TEST"]]);
    const first = readMigrationExport(text, []);
    saveMigration(first.entries, startAddresses([], []), new Set());
    expect(readMigrationExport(text, saved())).toEqual({ entries: [], known: 1, errors: [] });
    expect(() => readMigrationExport('{"format":"l8db-connections"}', [])).toThrow();
  });

  test("reads SQL Developer names, services, SIDs and roles", () => {
    const info = (more: object) => ({
      user: "SCOTT",
      hostname: "db.example.com",
      port: "1522",
      ...more,
    });
    const { entries, errors } = readMigrationExport(
      JSON.stringify({
        connections: [
          { name: "a", type: "jdbc", info: info({ serviceName: "ORCL" }) },
          { name: "b", type: "jdbc", info: info({ sid: "OLD", role: "SYSDBA" }) },
          {
            name: "c",
            type: "jdbc",
            info: { user: "SCOTT", OracleConnectionType: "TNS", customUrl: "ORCL_TEST" },
          },
          { name: "d", type: "jdbc", info: { hostname: "db.example.com" } },
        ],
      }),
      [],
    );
    expect(entries.map(({ profile }) => profile.connectionString)).toEqual([
      "oracle://SCOTT@db.example.com:1522/ORCL",
      "oracle://SCOTT@db.example.com:1522/?sid=OLD&privilege=SYSDBA",
      "oracle://SCOTT@ORCL_TEST/?connect_string=ORCL_TEST",
    ]);
    expect(aliasOf(entries[2].profile.connectionString)).toBe("ORCL_TEST");
    expect(errors).toEqual(["d: Benutzer fehlt."]);
  });

  test("suggests production only from whole words", () => {
    expect(["ORCL_PROD", "BILLING-LIVE", "prd1"].every(looksLikeProduction)).toBe(true);
    expect(["PRODUCTS", "DELIVERY", "ORCL_TEST"].some(looksLikeProduction)).toBe(false);
  });

  test("500 connections against three files with 5000 names stay fast", () => {
    const names = Object.fromEntries(
      Array.from({ length: 5000 }, (_, i) => [`ORCL_${i}`, `db${i}.example.com`]),
    );
    const files = ["/a", "/b", "/c"].map((path) => file(path, names));
    const fresh = () => files.map((entry) => ({ ...entry }));
    const text = toad(Array.from({ length: 500 }, (_, i) => ["SCOTT", `ORCL_${i * 11}`]));
    const samples: number[] = [];
    for (let run = 0; run < 20; run++) {
      const loaded = fresh();
      const start = performance.now();
      const { entries } = readMigrationExport(text, []);
      const aliases = entries.map(({ alias }) => alias as string);
      const state = startAddresses(aliases, loaded);
      betterFile(state, aliases, loaded);
      suggestProduction(entries, state);
      samples.push(performance.now() - start);
      expect(entries.length).toBe(500);
    }
    samples.sort((a, b) => a - b);
    const median = samples[10];
    const p95 = samples[18];
    reportScenario("toad-migration-500x5000x3", { median_ms: median, p95_ms: p95 });
    expect(median).toBeLessThan(100);
    expect(p95).toBeLessThan(300);
  }, 30_000);
});

test("a stored descriptor is shown as host and service", () => {
  const descriptor =
    "(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=db.example.com)(PORT=1522))(CONNECT_DATA=(SERVICE_NAME=ORCL)))";
  expect(
    connectionSummary(
      `oracle://SCOTT@ARCHIV/?connect_string=${encodeURIComponent(descriptor)}`,
      "oracle",
    ),
  ).toEqual({ host: "db.example.com", port: "1522", database: "ORCL", user: "SCOTT" });
});

test("a file without the name keeps an open question open", () => {
  const start = startAddresses(
    ["ORCL", "ARCHIV"],
    [file("a", { ORCL: "a.example.com" }), file("b", { ORCL: "b.example.com" })],
  );
  expect(Object.keys(start.conflicts)).toEqual(["orcl"]);
  const next = switchFile(start, ["ORCL", "ARCHIV"], file("c", { ARCHIV: "c.example.com" }));
  expect(Object.keys(next.conflicts)).toEqual(["orcl"]);
  expect(next.found.archiv?.address).toContain("c.example.com");
});

test("the same name for another database is imported under its own name", () => {
  const entry = (host: string) =>
    JSON.stringify({
      connections: [
        {
          name: "Test",
          type: "jdbc",
          info: { user: "SCOTT", hostname: host, port: "1521", serviceName: "ORCL" },
        },
      ],
    });
  const stored = {
    id: "x",
    name: "Test",
    kind: "oracle",
    connectionString: "oracle://SCOTT@a.example.com:1521/ORCL",
  } as never;
  expect(readMigrationExport(entry("a.example.com"), [stored])).toMatchObject({
    entries: [],
    known: 1,
  });
  const other = readMigrationExport(entry("b.example.com"), [stored]);
  expect(other.entries.map(({ profile }) => profile.name)).toEqual([
    "Test (b.example.com:1521/ORCL)",
  ]);
});

test("an address entered later adds its production suggestion and keeps manual choices", () => {
  const { entries } = readMigrationExport(
    toad([
      ["SCOTT", "ERP"],
      ["SCOTT", "OTHER"],
    ]),
    [],
  );
  const start = startAddresses(["ERP", "OTHER"], []);
  const before = suggestProduction(entries, start);
  expect(before.size).toBe(0);
  const after = suggestProduction(entries, enterAddress(start, "ERP", "erp-prod.example.com/ORCL"));
  expect(addNewSuggestions(new Set([entries[1].id]), before, after)).toEqual(
    new Set([entries[1].id, entries[0].id]),
  );
  expect(addNewSuggestions(new Set(), after, after).size).toBe(0);
});

test("a SID counts as the database of an address", () => {
  const entry = migrationEntry({
    id: "sid",
    name: "ERP",
    kind: "oracle",
    connectionString: "oracle://SCOTT@db.example.com:1522/?sid=PROD",
  } as Parameters<typeof migrationEntry>[0]);
  expect(entry.address).toBe("db.example.com:1522/PROD");
  expect(suggestProduction([entry], startAddresses([], [])).size).toBe(1);
});
