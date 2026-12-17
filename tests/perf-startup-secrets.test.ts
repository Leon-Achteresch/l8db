import { expect, mock, test } from "bun:test";
import { reportScenario } from "../scripts/performance-report";

const KEYCHAIN_LATENCY_MS = 2;
const lookups: string[] = [];
let inFlight = 0;
let maxInFlight = 0;

mock.module("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: Record<string, unknown> = {}) => {
    if (command !== "load_secret") return null;
    const account = String(args.account);
    lookups.push(account);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await Bun.sleep(KEYCHAIN_LATENCY_MS);
    inFlight--;
    return account.includes(":") ? null : `pw-${account}`;
  },
}));

const { SECRET_LOOKUP_CONCURRENCY, initActiveConnectionSecret, initConnectionSecrets } =
  await import("../src/lib/connections/secrets");
const { useConnectionsStore } = await import("../src/lib/connections/store");

const connections = Array.from({ length: 200 }, (_, index) => ({
  id: `c${index}`,
  name: `ORDERS ${index}`,
  kind: "postgres" as const,
  connectionString: `postgresql://scott@db${index}.example.com:5432/orders`,
  sslMode: "prefer" as const,
  ssh: null,
}));

test("200 saved connections load their keychain secrets in bounded chunks after the active one", async () => {
  useConnectionsStore.setState({ connections, activeId: "c7" });
  let storeWrites = 0;
  const unsubscribe = useConnectionsStore.subscribe(() => storeWrites++);

  const activeStart = performance.now();
  await initActiveConnectionSecret();
  const activeMs = performance.now() - activeStart;
  const activeLookups = [...lookups];
  expect(
    activeLookups.every((account) => account.startsWith("c7") && !account.startsWith("c70")),
  ).toBe(true);
  expect(activeLookups.length).toBeGreaterThan(0);
  expect(activeLookups.length).toBeLessThanOrEqual(2);
  expect(
    useConnectionsStore.getState().connections.find((entry) => entry.id === "c7")?.connectionString,
  ).toContain("pw-c7");
  const activeWrites = storeWrites;

  lookups.length = 0;
  maxInFlight = 0;
  storeWrites = 0;
  const allStart = performance.now();
  await initConnectionSecrets();
  const allMs = performance.now() - allStart;
  unsubscribe();

  const restored = useConnectionsStore.getState().connections;
  expect(restored.every((entry) => entry.connectionString.includes(`pw-${entry.id}@`))).toBe(true);
  expect(lookups.some((account) => account === "c7")).toBe(false);
  expect(new Set(lookups.filter((account) => !account.includes(":"))).size).toBe(199);

  await reportScenario("startup-secrets-chunked", {
    connections: connections.length,
    keychainLatencyMs: KEYCHAIN_LATENCY_MS,
    activeMs,
    activeLookups: activeLookups.length,
    activeStoreWrites: activeWrites,
    backgroundMs: allMs,
    backgroundLookups: lookups.length,
    maxInFlight,
    baselineMaxInFlight: connections.length,
    storeWrites,
    limits: { maxInFlight: SECRET_LOOKUP_CONCURRENCY, storeWrites: 1 },
  });
  expect(maxInFlight).toBeLessThanOrEqual(SECRET_LOOKUP_CONCURRENCY);
  expect(SECRET_LOOKUP_CONCURRENCY).toBe(8);
  expect(storeWrites).toBe(1);
  expect(activeWrites).toBe(1);
});
