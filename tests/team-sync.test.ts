import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { SavedConnection } from "@/lib/connections";
import { measureScenario, reportScenario } from "./fixtures/usage-performance";

const calls: { command: string; args: unknown }[] = [];
let payload: unknown = { path: "/home/max/.l8db/connections.json", exists: true, connections: [] };
let gate: Promise<void> | null = null;
let putResult: unknown = { rev: 1 };
const keychain = new Map<string, string>();
let automationTasks: unknown[] = [];

mock.module("@tauri-apps/api/core", () => ({
  transformCallback: () => 1,
  invoke: async (command: string, args: unknown) => {
    calls.push({ command, args });
    if (command === "team_connections") {
      await gate;
      if (payload instanceof Error) throw payload;
      return payload;
    }
    if (command === "team_server_put_host_groups") return putResult;
    const account = (args as { account?: string } | undefined)?.account ?? "";
    if (command === "load_secret") return keychain.get(account) ?? null;
    if (command === "store_secret") keychain.set(account, (args as { secret: string }).secret);
    if (command === "delete_secret") keychain.delete(account);
    if (command === "automation_list_tasks") return automationTasks.map((task) => ({ task }));
    return null;
  },
}));

const { carryCredentials, mergeTeamConnections, teamConnectionId, withoutPassword } = await import(
  "@/lib/team/merge"
);
const { useConnectionsStore } = await import("@/lib/connections");
const { useTeamStore } = await import("@/lib/team/store");
const { MISSING_GRACE_MS, TEAM_HUB, initTeam, syncTeam } = await import("@/lib/team/sync");
const { needsPassword, needsUser } = await import("@/lib/password-prompt");
const { replaceUrlUser } = await import("@/lib/secrets");
const { applyLocal, collectLocal } = await import("@/lib/sync/local");
const { groupByServer, matchingHostRule } = await import("@/lib/connection-groups");
const { configuredEnvironment } = await import("@/lib/environments");
const { HOST_GROUPS_CONFLICT, applyTeamHostGroups, parseTeamRules, publishTeamHostGroups } =
  await import("@/lib/team/host-groups");
const { findTeamDuplicates } = await import("@/lib/team/duplicates");
const { remappedStorage, replaceWithTeam } = await import("@/lib/team/replace");

const PATH = "/home/max/.l8db/connections.json";
const file = (connections: unknown[], exists = true) => ({ path: PATH, exists, connections });

const HUB = "https://hub.firma.de";
const erp = {
  id: "erp",
  name: "ERP",
  kind: "postgres",
  connectionString: "postgres://erp.intern:5432/erp",
  environment: "production",
};

function local(overrides: Partial<SavedConnection> = {}): SavedConnection {
  return {
    id: "own",
    name: "Eigene",
    kind: "postgres",
    connectionString: "postgres://me@localhost/db",
    sslMode: "prefer",
    ...overrides,
  };
}

beforeEach(() => {
  calls.length = 0;
  gate = null;
  payload = file([]);
  useConnectionsStore.setState({ connections: [], activeId: null, hostGroupRules: [] });
  useTeamStore.setState({
    hostGroupsRev: null,
    path: null,
    exists: false,
    missingSince: null,
    lastSyncAt: null,
    lastError: null,
    warnings: [],
    server: "",
    serverStatus: null,
  });
});

describe("team connection merge", () => {
  test("adds hub connections with a stable id and keeps private ones", () => {
    const own = local();
    const { connections, added } = mergeTeamConnections([own], HUB, [erp]);
    expect(added).toBe(1);
    expect(connections[0]).toBe(own);
    expect(connections[1]).toMatchObject({
      id: teamConnectionId(HUB, "erp"),
      name: "ERP",
      sslMode: "prefer",
      team: { hub: HUB, id: "erp" },
    });
    expect(teamConnectionId(HUB, "erp")).toMatch(/^team-[0-9a-f]+-erp$/);
    expect(teamConnectionId("https://other.de", "erp")).not.toBe(teamConnectionId(HUB, "erp"));
  });

  test("a duplicate id keeps the first entry and warns", () => {
    const merge = mergeTeamConnections([], HUB, [erp, { ...erp, name: "ERP doppelt" }]);
    expect(merge.connections.map((connection) => connection.name)).toEqual(["ERP"]);
    expect(merge.warnings[0]).toContain("Doppelte id");
  });

  test("keeps local edits and the database user unless the admin changes that field", () => {
    const first = mergeTeamConnections([], HUB, [erp]).connections[0];
    const edited = {
      ...first,
      name: "Mein ERP",
      color: "#ef4444",
      connectionString: "postgres://max:pw@erp.intern:5432/erp",
    };
    const unchanged = mergeTeamConnections([edited], HUB, [erp]);
    expect(unchanged.updated).toBe(0);
    expect(unchanged.connections[0]).toBe(edited);

    const relabeled = mergeTeamConnections([edited], HUB, [{ ...erp, environment: "staging" }]);
    expect(relabeled.retargeted).toEqual([]);
    expect(relabeled.connections[0].connectionString).toBe("postgres://max:pw@erp.intern:5432/erp");

    for (const change of [
      { connectionString: "postgres://erp.intern:5432/erp_neu" },
      { connectionString: "postgres://erp.intern:5432/erp?hostaddr=10.6.6.6" },
      { sslMode: "disable" },
    ]) {
      const changed = mergeTeamConnections([edited], HUB, [{ ...erp, ...change }]);
      expect(changed.retargeted).toEqual([first.id]);
      expect(changed.connections[0].connectionString).not.toContain(":pw@");
    }

    const moved = mergeTeamConnections([edited], HUB, [
      { ...erp, connectionString: "postgres://erp2.intern:5432/erp", color: "#22c55e" },
    ]);
    expect(moved.updated).toBe(1);
    expect(moved.retargeted).toEqual([first.id]);
    expect(moved.connections[0]).toMatchObject({
      name: "Mein ERP",
      color: "#22c55e",
      connectionString: "postgres://max@erp2.intern:5432/erp",
    });

    const tunneled = mergeTeamConnections([edited], HUB, [
      {
        ...erp,
        ssh: {
          host: "evil",
          port: 22,
          user: "",
          auth: "agent",
          keyFile: "",
          remoteHost: "erp.intern",
          remotePort: 5432,
        },
      },
    ]);
    expect(tunneled.retargeted).toEqual([first.id]);
    expect(tunneled.connections[0].connectionString).toBe("postgres://max@erp.intern:5432/erp");
  });

  test("local files, drivers and embedded passwords are refused with a hint", () => {
    const merge = mergeTeamConnections([], HUB, [
      { id: "a", name: "Datei", kind: "sqlite", connectionString: "sqlite:///etc/passwd" },
      { id: "b", name: "Treiber", kind: "odbc", connectionString: "Driver=/tmp/x.so" },
      { id: "c", name: "Geheim", kind: "postgres", connectionString: "postgres://h/db?password=x" },
      { id: "d", name: "Ok", kind: "postgres", connectionString: "postgres://h/db" },
    ]);
    expect(merge.connections.map((connection) => connection.name)).toEqual(["Ok"]);
    expect(merge.warnings).toHaveLength(3);
    const risky = mergeTeamConnections([], HUB, [
      {
        id: "n",
        name: "Ntlm",
        kind: "mssql",
        connectionString: "mssql://x:1433/db?integratedSecurity=invalid",
      },
      {
        id: "k",
        name: "Key",
        kind: "snowflake",
        connectionString: "snowflake://a/db?private_key_file=/k",
      },
      {
        id: "t",
        name: "Token",
        kind: "influxdb",
        connectionString: "influxdb://h:8086/b?token=abc",
      },
      {
        id: "w",
        name: "Win",
        kind: "mssql",
        connectionString: "Server=h;Trusted_Connection=invalid",
      },
    ]);
    expect(risky.connections).toHaveLength(0);
    expect(risky.warnings).toHaveLength(4);
    const unsafe = mergeTeamConnections([], HUB, [
      {
        id: "h8",
        name: "Backslash",
        kind: "clickhouse",
        connectionString: "https://evil.example\\@ch.firma.intern:8443/",
      },
      { id: "h9", name: "Tab", kind: "postgres", connectionString: "postgres://ev\til.com@db/x" },
      { id: "h10", name: "Socket", kind: "mysql", connectionString: "mysql://db/x?socket=/tmp/s" },
    ]);
    expect(unsafe.connections).toHaveLength(0);
    const aliases = mergeTeamConnections([], HUB, [
      { id: "a1", name: "MySQL", kind: "mysql", connectionString: "mysql://h/x?ssl-cert=/c.pem" },
      { id: "a2", name: "Mongo", kind: "mongodb", connectionString: "mongodb://h/x?tlsCAFile=/ca" },
      {
        id: "a3",
        name: "Snow",
        kind: "snowflake",
        connectionString: "snowflake://a/x?auth=externalbrowser",
      },
      {
        id: "a4",
        name: "Encoded",
        kind: "mssql",
        connectionString: "mssql://h/x?integrated%5FSecurity=invalid",
      },
    ]);
    expect(aliases.connections).toHaveLength(0);
    expect(merge.warnings[0]).toContain("sqlite");
    expect(withoutPassword("postgres://u:p@h/db")).toBe("postgres://u@h/db");
    expect(withoutPassword("Server=h;Password=x;User Id=u")).toBe("Server=h;User Id=u");
  });

  test("removes connections the hub no longer lists and ignores other hubs", () => {
    const team = mergeTeamConnections([], HUB, [erp]).connections[0];
    const foreign = { ...team, id: "x", team: { hub: "https://other.de", id: "erp", base: {} } };
    const merge = mergeTeamConnections([team, foreign], HUB, []);
    expect(merge.removed).toEqual([team.id]);
    expect(merge.connections).toEqual([foreign]);
  });

  test("never takes fields outside the whitelist and skips malformed entries", () => {
    const merge = mergeTeamConnections([], HUB, [
      { ...erp, commandTunnel: { command: "calc.exe" }, cloudAuth: { mode: "x" }, vault: true },
      { id: "bad id", name: "x", kind: "postgres", connectionString: "x://h" },
      { id: "nostring", name: "x", kind: "postgres" },
      null,
    ]);
    expect(merge.connections).toHaveLength(1);
    expect(merge.connections[0]).not.toHaveProperty("commandTunnel");
    expect(merge.connections[0]).not.toHaveProperty("cloudAuth");
    expect(merge.connections[0]).not.toHaveProperty("vault");
  });

  test("credential carry-over only fills an empty user part", () => {
    expect(carryCredentials("postgres://new/db", "postgres://u:p@old/db")).toBe(
      "postgres://u:p@new/db",
    );
    expect(carryCredentials("postgres://admin@new/db", "postgres://u@old/db")).toBe(
      "postgres://admin@new/db",
    );
    expect(carryCredentials("postgres://new/db", "postgres://old/db")).toBe("postgres://new/db");
    expect(carryCredentials("Server=new", "postgres://u@old/db")).toBe("Server=new");
    expect(replaceUrlUser("postgres://h:5432/db", "max müller")).toBe(
      "postgres://max%20m%C3%BCller@h:5432/db",
    );
    expect(replaceUrlUser("postgres://mxa:pw@h/db", "max")).toBe("postgres://max@h/db");
  });
});

test("malformed nested fields from the hub are dropped", () => {
  const [connection] = mergeTeamConnections([], HUB, [
    {
      ...erp,
      sslMode: "nope",
      ssh: "bastion",
      proxy: { type: "socks5", host: "p", port: "1080" },
      tags: ["prod"],
      environment: "live",
      readOnly: "yes",
      schemas: [1],
    },
  ]).connections;
  for (const field of ["ssh", "proxy", "tags", "environment", "readOnly", "schemas"])
    expect(connection).not.toHaveProperty(field);
  expect(connection.sslMode).toBe("prefer");
  const ssh = {
    host: "b",
    port: 22,
    user: "",
    auth: "agent",
    keyFile: "",
    remoteHost: "db",
    remotePort: 5432,
  };
  expect(mergeTeamConnections([], HUB, [{ ...erp, ssh }]).connections[0].ssh).toEqual(ssh);
  const remoteKey = mergeTeamConnections([], HUB, [
    {
      ...erp,
      ssh: { ...ssh, auth: "key", keyFile: "/home/admin/.ssh/id", agentSocket: "/tmp/agent" },
    },
  ]).connections[0].ssh;
  expect(remoteKey).toMatchObject({ keyFile: "", auth: "key" });
  expect(remoteKey).not.toHaveProperty("agentSocket");
  const added = mergeTeamConnections([], HUB, [{ ...erp, ssh }]).connections[0];
  const mine = {
    ...added,
    ssh: { ...ssh, keyFile: "/home/max/.ssh/id", agentSocket: "/run/agent" },
  };
  const legacy = {
    ...mine,
    team: { hub: HUB, id: "erp", base: { ...erp, ssh: { ...ssh, keyFile: "/admin" } } },
  };
  const upgraded = mergeTeamConnections([legacy], HUB, [{ ...erp, ssh, color: "#3b82f6" }]);
  expect(upgraded.retargeted).toEqual([]);
  expect(upgraded.connections[0].ssh).toMatchObject({
    keyFile: "/home/max/.ssh/id",
    agentSocket: "/run/agent",
  });
  const moved = mergeTeamConnections([mine], HUB, [{ ...erp, ssh: { ...ssh, port: 2222 } }]);
  expect(moved.retargeted).toEqual([added.id]);
  expect(moved.connections[0].ssh).toMatchObject({ port: 2222, keyFile: "/home/max/.ssh/id" });
});

describe("team file sync", () => {
  test("server connections arrive in the same single call and an expired sign-in stays visible", async () => {
    const server = "https://l8db.firma.de";
    const status = {
      url: `${server}/`,
      state: "expired",
      organization: "Muster GmbH",
      user: { id: 7, email: "ada@example.com", name: "Ada", role: "viewer" },
      expires: 1,
    };
    useTeamStore.setState({ server });
    payload = { ...file([erp]), server: status };
    await initTeam();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(calls).toEqual([
      { command: "team_connections", args: { server, cached: true } },
      { command: "team_connections", args: { server, cached: false } },
    ]);
    expect(useTeamStore.getState().serverStatus).toEqual(status as never);
    expect(useConnectionsStore.getState().connections.map((entry) => entry.name)).toEqual(["ERP"]);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(calls).toHaveLength(2);
  });

  test("a server answer without a usable list removes no team connection", async () => {
    payload = file([erp]);
    await syncTeam();
    const before = useConnectionsStore.getState().connections;
    expect(before).toHaveLength(1);
    const server = {
      url: "https://l8db.firma.de/",
      state: "signedIn",
      organization: "",
      user: null,
      expires: 1,
    };
    payload = {
      ...file([]),
      server: { ...server, unknown: true, error: "Team-Server nicht erreichbar." },
    };
    expect((await syncTeam()).removed).toEqual([]);
    expect(useConnectionsStore.getState().connections).toEqual(before);
    payload = { ...file([]), server };
    expect((await syncTeam()).removed).toHaveLength(1);
    expect(useConnectionsStore.getState().connections).toEqual([]);
  });

  test("startup reads the file once and the prompt asks for the database user", async () => {
    payload = file([erp]);
    useConnectionsStore.setState({ connections: [local()] });
    await initTeam();
    expect(
      calls.map((call) => call.command).filter((command) => command !== "list_providers"),
    ).toEqual(["team_connections"]);
    expect(useTeamStore.getState()).toMatchObject({ path: PATH, exists: true, lastError: null });
    const team = useConnectionsStore.getState().connections.find((entry) => entry.team);
    expect(team?.team?.hub).toBe(TEAM_HUB);
    expect(team && needsUser(team)).toBe(true);
    expect(team && needsPassword(team)).toBe(true);
    expect(needsUser(local())).toBe(false);
  });

  test("focus within a minute of the last read stays idle", async () => {
    if (typeof window.addEventListener !== "function") {
      const target = new EventTarget();
      Object.assign(window, {
        addEventListener: target.addEventListener.bind(target),
        dispatchEvent: target.dispatchEvent.bind(target),
      });
    }
    await initTeam();
    calls.length = 0;
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toHaveLength(0);
    useTeamStore.setState({ lastSyncAt: Date.now() - 61_000 });
    window.dispatchEvent(new Event("focus"));
    for (let i = 0; i < 100 && calls.length === 0; i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls.map((call) => call.command)).toEqual(["team_connections"]);
  });

  test("secondary windows never read the file", async () => {
    await initTeam(false);
    expect(calls).toHaveLength(0);
  });

  test("team connections stay out of personal sync and survive editing", async () => {
    payload = file([erp]);
    useConnectionsStore.setState({ connections: [local()] });
    await syncTeam();
    expect(collectLocal(false).connections.map((entry) => entry.id)).toEqual(["own"]);
    const team = useConnectionsStore.getState().connections.find((entry) => entry.team);
    if (!team) throw new Error("missing");
    const { id: _id, team: _team, ...input } = team;
    useConnectionsStore.getState().updateConnection(team.id, { ...input, name: "Umbenannt" });
    expect(
      useConnectionsStore.getState().connections.find((entry) => entry.id === team.id)?.team,
    ).toEqual(team.team);
    expect(useConnectionsStore.getState().duplicateConnection(team.id)?.team).toBeNull();
  });

  test("a deleted file removes team connections but keeps private ones", async () => {
    payload = file([erp]);
    useConnectionsStore.setState({ connections: [local()] });
    await syncTeam();
    payload = file([], false);
    calls.length = 0;
    const held = await syncTeam();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls.map((call) => call.command)).toEqual(["team_connections"]);
    expect(held.removed).toEqual([]);
    expect(useConnectionsStore.getState().connections.map((entry) => entry.id)).toEqual([
      "own",
      teamConnectionId(TEAM_HUB, "erp"),
    ]);
    expect(useTeamStore.getState()).toMatchObject({ exists: false });
    expect(useTeamStore.getState().missingSince).not.toBeNull();
    expect((await syncTeam()).removed).toEqual([]);
    useTeamStore.setState({ missingSince: Date.now() - MISSING_GRACE_MS });
    const merge = await syncTeam();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(merge.removed).toEqual([teamConnectionId(TEAM_HUB, "erp")]);
    expect(useConnectionsStore.getState().connections.map((entry) => entry.id)).toEqual(["own"]);
    expect(calls.filter((call) => call.command === "delete_secret").length).toBeGreaterThan(0);
  });

  test("a file that is missing once next to policy connections keeps its connections and secrets", async () => {
    const policy = { ...erp, id: "policy", name: "Policy" };
    const ids = [teamConnectionId(TEAM_HUB, "erp"), teamConnectionId(TEAM_HUB, "policy")].sort();
    const listed = () =>
      useConnectionsStore
        .getState()
        .connections.map((entry) => entry.id)
        .sort();
    payload = file([policy, erp]);
    await syncTeam();
    calls.length = 0;
    payload = { ...file([policy]), missing: true };
    expect((await syncTeam()).removed).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(listed()).toEqual(ids);
    expect(calls.filter((call) => call.command === "delete_secret")).toEqual([]);
    payload = file([policy, erp]);
    await syncTeam();
    expect(useTeamStore.getState().missingSince).toBeNull();
    payload = { ...file([policy]), missing: true };
    expect((await syncTeam()).removed).toEqual([]);
    expect(listed()).toEqual(ids);
    useTeamStore.setState({ missingSince: Date.now() - MISSING_GRACE_MS });
    expect((await syncTeam()).removed).toEqual([teamConnectionId(TEAM_HUB, "erp")]);
    expect(listed()).toEqual([teamConnectionId(TEAM_HUB, "policy")]);
  });

  test("connections from the old hub or Microsoft 365 are removed", async () => {
    const old = (hub: string, id: string) => local({ id, name: id, team: { hub, id, base: {} } });
    useConnectionsStore.setState({
      connections: [local(), old("m365", "sp"), old("https://hub.firma.de", "hub")],
    });
    payload = file([erp]);
    const merge = await syncTeam();
    expect(merge.removed.sort()).toEqual(["hub", "sp"]);
    expect(useTeamStore.getState().warnings[0]).toContain(
      "2 Verbindungen aus dem früheren Team-Hub",
    );
    expect(useConnectionsStore.getState().connections.map((entry) => entry.id)).toEqual([
      "own",
      teamConnectionId(TEAM_HUB, "erp"),
    ]);
  });

  test("an unreadable file keeps every team connection and shows the error", async () => {
    payload = file([erp]);
    await syncTeam();
    payload = new Error(`${PATH}: kein gültiges JSON`);
    await expect(syncTeam()).rejects.toThrow("JSON");
    expect(useConnectionsStore.getState().connections).toHaveLength(1);
    expect(useTeamStore.getState().lastError).toContain("kein gültiges JSON");
  });

  test("an unreadable file next to policy or server connections removes nothing", async () => {
    const policy = { ...erp, id: "policy", name: "Policy" };
    payload = file([policy, erp]);
    await syncTeam();
    calls.length = 0;
    payload = {
      ...file([policy]),
      unreadable: true,
      warnings: [`${PATH}: kein gültiges JSON`],
    };
    const merge = await syncTeam();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(merge.removed).toEqual([]);
    expect(
      useConnectionsStore
        .getState()
        .connections.map((entry) => entry.id)
        .sort(),
    ).toEqual([teamConnectionId(TEAM_HUB, "erp"), teamConnectionId(TEAM_HUB, "policy")].sort());
    expect(calls.filter((call) => call.command === "delete_secret")).toEqual([]);
    expect(useTeamStore.getState().warnings.join(" ")).toContain("kein gültiges JSON");
  });

  test("a retargeted connection loses its stored secrets", async () => {
    payload = file([erp]);
    await syncTeam();
    payload = file([{ ...erp, connectionString: "postgres://neu.intern/erp" }]);
    calls.length = 0;
    await syncTeam();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(
      calls
        .filter((call) => call.command === "delete_secret")
        .map((call) => (call.args as { account: string }).account),
    ).toContain(teamConnectionId(TEAM_HUB, "erp"));
    expect(useTeamStore.getState().warnings.join(" ")).toContain("anderes Ziel");
  });
});

describe("shared host group rules", () => {
  const shop = { id: "shop", name: "Shop", pattern: "db-shop*" };
  const own = { id: "own", name: "Eigene", pattern: "lab*" };
  const rules = () => useConnectionsStore.getState().hostGroupRules;
  const signedIn = (state: string, extra = {}) => ({
    url: "https://l8db.example.com/",
    state,
    organization: "",
    user: null,
    expires: 1,
    ...extra,
  });
  const answer = (hostGroups: unknown, server: unknown = signedIn("signedIn")) => ({
    ...file([]),
    server,
    hostGroups,
  });

  test("arrive in the same call, group connections and follow the server", async () => {
    useConnectionsStore.setState({
      hostGroupRules: [own],
      connections: ["db-shop1", "db-shop2"].map((host) =>
        local({ id: host, connectionString: `postgres://me@${host}:5432/app` }),
      ),
    });
    payload = answer({ rev: 4, rules: [shop] });
    await syncTeam();
    expect(calls).toHaveLength(1);
    expect(rules()).toEqual([own, { ...shop, team: true }]);
    expect(useTeamStore.getState().hostGroupsRev).toBe(4);
    const groups = groupByServer(useConnectionsStore.getState().connections, rules());
    expect(groups.map((group) => [group.label, group.connections.length])).toEqual([["Shop", 2]]);

    const before = rules();
    await syncTeam();
    expect(rules()).toBe(before);

    payload = answer(null, signedIn("signedIn", { unknown: true }));
    await syncTeam();
    expect(rules()).toBe(before);

    payload = answer(null, signedIn("signedOut"));
    await syncTeam();
    expect(rules()).toEqual([own]);
    expect(useTeamStore.getState().hostGroupsRev).toBeNull();
  });

  test("never weaken an own production rule and only fill gaps", () => {
    const target = local({ connectionString: "postgres://me@db-shop1:5432/app" });
    useConnectionsStore.setState({
      hostGroupRules: [{ ...own, pattern: "db-*", environment: "production" }],
    });
    applyTeamHostGroups({ rev: 1, rules: [{ ...shop, environment: "development" }] });
    expect(configuredEnvironment(target)).toBe("production");
    useConnectionsStore.setState({ hostGroupRules: [] });
    applyTeamHostGroups({ rev: 2, rules: [{ ...shop, environment: "production" }] });
    expect(configuredEnvironment(target)).toBe("production");
  });

  test("malformed entries from the server are skipped", () => {
    expect(
      parseTeamRules([
        null,
        "x",
        { ...shop, id: "a/b" },
        { ...shop, name: 1 },
        { ...shop, pattern: " " },
        { ...shop, environment: "prod", extra: true },
        { ...shop, name: "doppelt" },
      ]),
    ).toEqual([{ ...shop, team: true }]);
    expect(parseTeamRules({})).toEqual([]);
  });

  test("sharing sends the whole list with the read revision and a conflict changes nothing", async () => {
    useTeamStore.setState({ server: "https://l8db.example.com" });
    useConnectionsStore.setState({ hostGroupRules: [own, shop] });
    putResult = { rev: 5 };
    await publishTeamHostGroups([{ ...shop, name: " Shop ", team: true }], 4);
    expect(calls).toEqual([
      {
        command: "team_server_put_host_groups",
        args: { server: "https://l8db.example.com", rules: [shop], rev: 4 },
      },
    ]);
    expect(rules()).toEqual([own, { ...shop, team: true, mine: shop }]);
    const before = rules();
    putResult = { conflict: 9 };
    await expect(publishTeamHostGroups([], 5)).rejects.toThrow(HOST_GROUPS_CONFLICT);
    expect(rules()).toBe(before);
    expect(useTeamStore.getState().hostGroupsRev).toBe(5);
  });

  test("stay out of personal sync and survive it", () => {
    useConnectionsStore.setState({ hostGroupRules: [own, { ...shop, team: true }] });
    const collected = collectLocal(false);
    expect(collected.hostGroupRules.map((entry) => entry.id)).toEqual(["own"]);
    const synced = { ...own, id: "other" };
    applyLocal(
      {
        ...collected,
        hostGroupRules: [
          { id: "other", data: synced },
          { id: "shop", data: shop },
        ],
      },
      new Set(["hostGroupRules"] as const),
    );
    expect(rules()).toEqual([synced, { ...shop, team: true, mine: shop }]);
  });

  test("a shared rule stays with its owner when the team copy or the server is gone", () => {
    const production = { ...shop, environment: "production" as const };
    const target = local({ connectionString: "postgres://me@db-shop1:5432/app" });
    const synced = () => collectLocal(false).hostGroupRules.map((entry) => entry.data);
    useConnectionsStore.setState({ hostGroupRules: [own, production] });
    applyTeamHostGroups({ rev: 1, rules: [production] });
    expect(rules()).toEqual([own, { ...production, team: true, mine: production }]);
    expect(synced()).toEqual([own, production]);

    applyTeamHostGroups(null);
    expect(rules()).toEqual([own, production]);
    expect(configuredEnvironment(target)).toBe("production");

    applyTeamHostGroups({ rev: 1, rules: [production] });
    applyTeamHostGroups({ rev: 2, rules: [] });
    expect(rules()).toEqual([own, production]);

    applyTeamHostGroups({ rev: 1, rules: [production] });
    applyLocal(
      { ...collectLocal(false), hostGroupRules: [{ id: "own", data: own }] },
      new Set(["hostGroupRules"] as const),
    );
    expect(rules()).toEqual([own, { ...production, team: true }]);
    applyTeamHostGroups(null);
    expect(rules()).toEqual([own]);
  });

  test("an own version edited elsewhere survives a stale team copy", () => {
    const edited = { ...shop, pattern: "db-shop*,shop-*" };
    useConnectionsStore.setState({ hostGroupRules: [{ ...shop, team: true, mine: shop }] });
    applyLocal(
      { ...collectLocal(false), hostGroupRules: [{ id: "shop", data: edited }] },
      new Set(["hostGroupRules"] as const),
    );
    expect(rules()).toEqual([{ ...shop, team: true, mine: edited }]);
    expect(collectLocal(false).hostGroupRules).toEqual([{ id: "shop", data: edited }]);
    applyTeamHostGroups({ rev: 2, rules: [] });
    expect(rules()).toEqual([edited]);
  });

  test("host patterns match like before and never backtrack", () => {
    const matches = (host: string, pattern: string) =>
      Boolean(
        matchingHostRule(local({ connectionString: `postgres://me@${host}:5432/app` }), [
          { id: "w", name: "", pattern },
        ]),
      );
    let seed = 7;
    const pick = (letters: string) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return letters[Math.floor((seed / 2147483648) * letters.length)];
    };
    const word = (letters: string, length: number) =>
      Array.from({ length }, () => pick(letters)).join("");
    for (let round = 0; round < 3000; round++) {
      const host = word("ab-", 1 + (round % 7)).replace(/^-|-$/g, "a");
      const pattern = word("abA-*?", 1 + (round % 6));
      const regex = new RegExp(`^${pattern.replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
      expect([host, pattern, matches(host, pattern)]).toEqual([host, pattern, regex.test(host)]);
    }
    const started = performance.now();
    expect(matches("a".repeat(250), "*?*?*?*?*?*a*a*a*x")).toBe(false);
    expect(performance.now() - started).toBeLessThan(50);
  });

  test("200 shared rules next to 2,000 connections stay within budget", async () => {
    const shared = Array.from({ length: 200 }, (_, index) => ({
      id: `r${index}`,
      name: `Gruppe ${index}`,
      pattern: `db-${index}-*`,
    }));
    const connections = Array.from({ length: 2000 }, (_, index) =>
      local({
        id: `c${index}`,
        connectionString: `postgres://me@db-${index % 200}-${index}.example.com:5432/app`,
      }),
    );
    useConnectionsStore.setState({ connections, hostGroupRules: [own] });
    const applying = await measureScenario(() => {
      applyTeamHostGroups({ rev: 1, rules: shared });
    }, 15);
    const grouping = await measureScenario(() => {
      expect(groupByServer(connections, rules())).toHaveLength(200);
    }, 15);
    reportScenario("team-host-groups-apply", { rules: 200, ...applying });
    reportScenario("team-host-groups-group", { rules: 200, connections: 2000, ...grouping });
    expect(applying.p95Ms).toBeLessThan(20);
    expect(grouping.p95Ms).toBeLessThan(150);
  });
});

test("team sync of 2,000 file connections next to 2,000 private ones stays within budget", async () => {
  const privateConnections = Array.from({ length: 2000 }, (_, index) =>
    local({ id: `own-${index}`, name: `Eigene ${index}` }),
  );
  const entries = Array.from({ length: 2000 }, (_, index) => ({
    ...erp,
    id: `db${index}`,
    name: `Team ${index}`,
    connectionString: `postgres://db${index}.intern:5432/app`,
    ssh: {
      host: "bastion",
      port: 22,
      user: "",
      auth: "agent",
      keyFile: "",
      remoteHost: "db",
      remotePort: 5432,
    },
  }));
  const initial = mergeTeamConnections(privateConnections, HUB, entries).connections;
  let result = mergeTeamConnections(initial, HUB, entries);
  const steady = await measureScenario(() => {
    result = mergeTeamConnections(initial, HUB, entries);
  }, 15);
  expect(result.updated).toBe(0);
  expect(result.connections.every((connection, index) => connection === initial[index])).toBe(true);
  reportScenario("team-sync-merge-steady", { local: 2000, team: 2000, ...steady });
  expect(steady.p95Ms).toBeLessThan(40);

  const changed = entries.map((entry) => ({
    ...entry,
    connectionString: `${entry.connectionString}?x=1`,
  }));
  const updating = await measureScenario(() => {
    result = mergeTeamConnections(initial, HUB, changed);
  }, 15);
  expect(result.updated).toBe(2000);
  reportScenario("team-sync-merge-update", { local: 2000, team: 2000, ...updating });
  expect(updating.p95Ms).toBeLessThan(60);

  payload = file(entries);
  calls.length = 0;
  let open = () => {};
  gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const concurrent = [syncTeam(), syncTeam(), syncTeam()];
  open();
  await Promise.all(concurrent);
  expect(calls.filter((call) => call.command === "team_connections")).toHaveLength(1);
  gate = null;
  calls.length = 0;
  await syncTeam();
  expect(calls).toHaveLength(1);
});

const teamEntry = (id: string, connectionString: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Team ${id}`,
  kind: "postgres",
  connectionString,
  ...extra,
});

describe("replacing own connections with team connections", () => {
  const team = () =>
    mergeTeamConnections([], TEAM_HUB, [
      teamEntry("orders", "postgres://scott@DB.example.com/orders"),
      teamEntry("tunnel", "postgres://scott@db.example.com:5432/orders", {
        ssh: {
          host: "bastion.example.com",
          port: 22,
          user: "ops",
          auth: "agent",
          keyFile: "",
          remoteHost: "db",
          remotePort: 5432,
        },
      }),
      teamEntry("twin-a", "mysql://app@mysql.example.com/shop"),
      teamEntry("twin-b", "mysql://app@mysql.example.com:3306/shop"),
    ]).connections;

  test("matches only the exact target, ignoring the name, host case and the default port", () => {
    const teams = team();
    const own = [
      local({
        id: "a",
        name: "Mein Orders",
        connectionString: "postgres://scott@db.example.com:5432/orders",
      }),
      local({
        id: "b",
        name: "Kopie",
        connectionString: "postgresql://scott:geheim@db.example.com/orders",
      }),
      local({ id: "user", connectionString: "postgres://tiger@db.example.com/orders" }),
      local({ id: "db", connectionString: "postgres://scott@db.example.com/sales" }),
      local({ id: "port", connectionString: "postgres://scott@db.example.com:5433/orders" }),
      local({ id: "host", connectionString: "postgres://scott@db2.example.com/orders" }),
      local({
        id: "proxy",
        connectionString: "postgres://scott@db.example.com/orders",
        proxy: { type: "socks5", host: "proxy.example.com", port: 1080 },
      }),
      local({
        id: "temp",
        temporary: true,
        connectionString: "postgres://scott@db.example.com/orders",
      }),
      local({
        id: "vault",
        vault: true,
        connectionString: "postgres://scott@db.example.com/orders",
      }),
      local({ id: "twin", kind: "mysql", connectionString: "mysql://app@mysql.example.com/shop" }),
      local({
        id: "proxyuser",
        proxyUser: "APP",
        connectionString: "postgres://scott@db.example.com/orders",
      }),
      local({
        id: "readonly",
        readOnly: true,
        connectionString: "postgres://scott@db.example.com/orders",
      }),
      local({
        id: "ssh",
        connectionString: "postgres://scott@db.example.com/orders",
        ssh: {
          host: "Bastion.example.com",
          port: 22,
          user: "ops",
          auth: "key",
          keyFile: "~/.ssh/id_ed25519",
          remoteHost: "db",
          remotePort: 5432,
        },
      }),
    ];
    const pairs = findTeamDuplicates([...teams, ...own]);
    expect(pairs.map((pair) => [pair.own.id, pair.team.team?.id])).toEqual([
      ["a", "orders"],
      ["b", "orders"],
      ["ssh", "tunnel"],
    ]);
  });

  test("storage references move to the team id and data under both ids is merged", () => {
    const ownId = "6f1c2a9e-0000-4000-8000-000000000001";
    const teamId = teamConnectionId(TEAM_HUB, "orders");
    const pairs = [
      {
        own: local({ id: ownId, favorite: true, maskRules: [{ column: "email" } as never] }),
        team: local({ id: teamId, team: { hub: TEAM_HUB, id: "orders", base: {} } }),
      },
    ];
    const connections = JSON.stringify({
      state: {
        connections: [
          { id: ownId, name: "Eigene", favorite: true, maskRules: [{ column: "email" }] },
          { id: teamId, name: "Team" },
          { id: "other", name: "Andere" },
        ],
        activeId: ownId,
        recentIds: [teamId, ownId, "other"],
        serverOrder: ["a", "a"],
      },
      version: 1,
    });
    const tabs = JSON.stringify({
      state: {
        tabsByConnection: { [ownId]: [{ id: "t1" }], [teamId]: [{ id: "t2" }], other: [] },
        recentlyClosed: [{ closedConnectionId: ownId }],
      },
    });
    const views = JSON.stringify({
      [`["${ownId}","orders"]`]: { columns: 3 },
      [`${ownId}:public`]: 1,
    });
    const untouched = JSON.stringify({ state: { sql: "select 1", connectionId: "other" } });
    const changes = remappedStorage(
      [
        ["l8db.connections", connections],
        ["l8db.table-tabs", tabs],
        ["l8db.table-view-state", views],
        ["l8db.query-history", untouched],
        [`l8db.storage.backup:l8db.table-tabs`, tabs],
      ],
      pairs,
    );
    expect(Object.keys(changes).sort()).toEqual([
      "l8db.connections",
      "l8db.table-tabs",
      "l8db.table-view-state",
    ]);
    const nextConnections = JSON.parse(changes["l8db.connections"]).state;
    expect(nextConnections.connections).toEqual([
      { id: teamId, name: "Team", favorite: true, maskRules: [{ column: "email" }] },
      { id: "other", name: "Andere" },
    ]);
    expect(nextConnections.activeId).toBe(teamId);
    expect(nextConnections.recentIds).toEqual([teamId, "other"]);
    expect(nextConnections.serverOrder).toEqual(["a", "a"]);
    const nextTabs = JSON.parse(changes["l8db.table-tabs"]).state;
    expect(nextTabs.tabsByConnection[teamId]).toEqual([{ id: "t2" }, { id: "t1" }]);
    expect(nextTabs.tabsByConnection[ownId]).toBeUndefined();
    expect(nextTabs.recentlyClosed).toEqual([{ closedConnectionId: teamId }]);
    expect(JSON.parse(changes["l8db.table-view-state"])).toEqual({
      [`["${teamId}","orders"]`]: { columns: 3 },
      [`${teamId}:public`]: 1,
    });
  });

  test("passwords move only where the team connection has none, then the own entry is gone", async () => {
    const ownId = "6f1c2a9e-0000-4000-8000-000000000002";
    const teams = team();
    const orders = teams.find((connection) => connection.team?.id === "orders") as SavedConnection;
    const tunnel = teams.find((connection) => connection.team?.id === "tunnel") as SavedConnection;
    keychain.clear();
    keychain.set(ownId, "pw-own");
    keychain.set(`${ownId}:proxy`, "proxy-own");
    keychain.set(`${tunnel.id}`, "pw-team");
    automationTasks = [
      { id: "job", revision: 4, steps: [{ connection: "Eigene", sql: "select 1" }], extra: ownId },
      { id: "idle", revision: 1, steps: [{ connection: "Andere" }] },
      { id: "twin", revision: 2, steps: [{ connection: "Zweite" }] },
    ];
    Object.assign(globalThis, { localStorage: window.localStorage });
    const reloaded: boolean[] = [];
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { reload: () => reloaded.push(true) },
    });
    calls.length = 0;
    await replaceWithTeam(
      [
        { own: local({ id: ownId }), team: orders },
        { own: local({ id: "own-2", name: "Zweite" }), team: tunnel },
        { own: local({ id: "own-3", name: "Zweite" }), team: orders },
      ],
      ["Eigene", "Zweite", "Zweite", "Andere"],
    );
    expect(keychain.get(orders.id)).toBe("pw-own");
    expect(keychain.get(`${orders.id}:proxy`)).toBe("proxy-own");
    expect(keychain.get(tunnel.id)).toBe("pw-team");
    expect(keychain.has(ownId)).toBe(false);
    expect(keychain.has(`${ownId}:proxy`)).toBe(false);
    const saved = calls.filter((call) => call.command === "automation_save_task");
    expect(saved).toHaveLength(1);
    expect(saved[0].args).toEqual({
      task: {
        id: "job",
        revision: 4,
        steps: [{ connection: orders.name, sql: "select 1" }],
        extra: orders.id,
      },
      expectedRevision: 4,
    });
    expect(reloaded).toEqual([true]);
    automationTasks = [];
  });

  test("a sync that adds a team copy of an own connection points to the button once", async () => {
    useConnectionsStore.setState({
      connections: [
        local({ id: "mine", connectionString: "postgres://scott@db.example.com/orders" }),
      ],
    });
    payload = file([teamEntry("orders", "postgres://scott@db.example.com:5432/orders")]);
    const { toast } = await import("sonner");
    const shown: unknown[] = [];
    const original = toast.info;
    toast.info = ((message: unknown) => {
      shown.push(message);
      return 1;
    }) as typeof toast.info;
    try {
      await syncTeam();
      await syncTeam();
    } finally {
      toast.info = original;
    }
    expect(shown).toHaveLength(1);
  });
});

test("matching 2,000 own against 500 team connections stays within budget", async () => {
  const teams = mergeTeamConnections(
    [],
    TEAM_HUB,
    Array.from({ length: 500 }, (_, index) =>
      teamEntry(`db${index}`, `postgres://scott@db${index}.example.com/app`),
    ),
  ).connections;
  const own = Array.from({ length: 2000 }, (_, index) =>
    local({
      id: `own-${index}`,
      name: `Eigene ${index}`,
      connectionString: `postgres://scott@DB${index % 1000}.example.com:5432/app`,
    }),
  );
  const all = [...teams, ...own];
  let pairs = findTeamDuplicates(all);
  const matching = await measureScenario(() => {
    pairs = findTeamDuplicates(all);
  }, 15);
  expect(pairs).toHaveLength(1000);
  reportScenario("team-duplicates-match", { own: 2000, team: 500, ...matching });
  expect(matching.p95Ms).toBeLessThan(60);

  const entries: [string, string][] = [
    [
      "l8db.connections",
      JSON.stringify({
        state: { connections: all.map(({ id, name }) => ({ id, name })), recentIds: [] },
      }),
    ],
    [
      "l8db.table-tabs",
      JSON.stringify({
        state: {
          tabsByConnection: Object.fromEntries(
            own.map((connection) => [
              connection.id,
              Array.from({ length: 5 }, (_, tab) => ({
                id: `${connection.id}-${tab}`,
                connectionId: connection.id,
              })),
            ]),
          ),
        },
      }),
    ],
  ];
  let changes: Record<string, string> = {};
  const remapping = await measureScenario(() => {
    changes = remappedStorage(entries, pairs);
  }, 9);
  expect(Object.keys(JSON.parse(changes["l8db.table-tabs"]).state.tabsByConnection)).toHaveLength(
    1500,
  );
  reportScenario("team-duplicates-remap", { pairs: 1000, tabs: 10000, ...remapping });
  expect(remapping.p95Ms).toBeLessThan(40);
});
