import { beforeEach, expect, mock, test } from "bun:test";
import type { Dashboard } from "@/lib/dashboards";
import { measureScenario, reportScenario } from "./fixtures/usage-performance";

const calls: { command: string; args: Record<string, unknown> }[] = [];
let stored: { id: string; rev: number; name: string; data: unknown } | null = null;

mock.module("@tauri-apps/api/core", () => ({
  transformCallback: () => 1,
  invoke: async (command: string, args: Record<string, unknown>) => {
    calls.push({ command, args });
    if (command === "team_server_get") return stored;
    if (command === "team_server_put") {
      if ((stored?.rev ?? null) !== args.rev) return { conflict: stored?.rev ?? null };
      stored = {
        id: args.id as string,
        rev: (stored?.rev ?? 0) + 1,
        name: args.name as string,
        data: args.data,
      };
      return { rev: stored.rev };
    }
    return null;
  },
}));

const { loadTeamDashboard, publishTeamDashboard, TEAM_CONFLICT } = await import(
  "@/lib/team/dashboards"
);
const { useTeamStore } = await import("@/lib/team/store");
const { dashboardSqlParts } = await import("@/lib/dashboard-file");
const { useDashboardsStore } = await import("@/lib/dashboards");

const SERVER = "https://l8db.firma.de";

function dashboard(widgets = 2): Dashboard {
  return {
    id: "local",
    connectionId: "conn",
    database: "app",
    name: "Umsatz",
    datasets: [{ id: "d1", name: "Bestellungen", mode: "expert", sql: "select * from orders" }],
    widgets: Array.from({ length: widgets }, (_, index) => ({
      id: `w${index}`,
      chart: "bars",
      title: `Widget ${index}`,
      x: 0,
      y: index,
      w: 4,
      h: 3,
    })),
    refreshSec: 0,
    locked: false,
    createdAt: 1,
  } as unknown as Dashboard;
}

beforeEach(() => {
  calls.length = 0;
  stored = null;
  useTeamStore.setState({ server: SERVER });
});

test("publishing creates with rev null, updates with the read rev and never overwrites on a conflict", async () => {
  const first = await publishTeamDashboard(dashboard(), () => "team-1");
  expect(first).toEqual({ teamId: "team-1", teamRev: 1, teamServer: SERVER });
  expect(calls).toHaveLength(1);
  expect(calls[0].args).toMatchObject({ server: SERVER, kind: "dashboards", rev: null });
  expect(JSON.stringify(calls[0].args.data)).not.toContain("connectionId");
  const second = await publishTeamDashboard({ ...dashboard(), ...first }, () => "unused");
  expect(second).toEqual({ teamId: "team-1", teamRev: 2, teamServer: SERVER });
  const kept = structuredClone(stored);
  await expect(
    publishTeamDashboard({ ...dashboard(), ...first, name: "Veraltet" }, () => "unused"),
  ).rejects.toThrow(TEAM_CONFLICT);
  expect(stored).toEqual(kept);
  stored = null;
  const again = await publishTeamDashboard({ ...dashboard(), ...second }, () => "unused");
  expect(again).toEqual({ teamId: "team-1", teamRev: 1, teamServer: SERVER });
});

test("a dashboard linked to another team server is published there as a new dashboard", async () => {
  const link = { teamId: "team-1", teamRev: 1, teamServer: "https://alt.example.com" };
  const fresh = await publishTeamDashboard({ ...dashboard(), ...link }, () => "team-2");
  expect(fresh).toEqual({ teamId: "team-2", teamRev: 1, teamServer: SERVER });
  stored = null;
  const slash = await publishTeamDashboard(
    { ...dashboard(), teamId: "team-3", teamRev: null, teamServer: `${SERVER}/` },
    () => "unused",
  );
  expect(slash.teamId).toBe("team-3");
  expect(calls[0].args).toMatchObject({ server: SERVER, id: "team-2", rev: null });
});

test("a team dashboard is validated like a file and its foreign SQL is listed for confirmation", async () => {
  await publishTeamDashboard(dashboard(), () => "team-1");
  calls.length = 0;
  const loaded = await loadTeamDashboard("team-1");
  expect(calls.map((call) => call.command)).toEqual(["team_server_get"]);
  expect(loaded).toMatchObject({
    name: "Umsatz",
    teamId: "team-1",
    teamRev: 1,
    teamServer: SERVER,
  });
  expect(dashboardSqlParts(loaded)).toEqual(["Bestellungen:\nselect * from orders"]);
  stored = { id: "kaputt", rev: 1, name: "Kaputt", data: { widgets: "nein" } };
  await expect(loadTeamDashboard("kaputt")).rejects.toThrow("Ungültiges Dashboard-Format");
});

test("performance opening a team dashboard with 300 widgets costs one request", async () => {
  await publishTeamDashboard(dashboard(300), () => "gross");
  calls.length = 0;
  const timing = await measureScenario(async () => {
    expect((await loadTeamDashboard("gross")).widgets).toHaveLength(300);
  });
  expect(calls).toHaveLength(timing.runs + 2);
  reportScenario("team-dashboard-open", { widgets: 300, requestsPerOpen: 1, ...timing });
  expect(timing.p95Ms).toBeLessThan(10);
});

test("opening a team dashboard keeps the copies of other databases and servers", async () => {
  useDashboardsStore.setState({ dashboards: [], active: {} });
  const link = { teamId: "team-1", teamRev: 1, teamServer: SERVER };
  const store = useDashboardsStore.getState();
  const sales = store.importDashboard({ ...dashboard(), ...link }, "conn", "sales");
  const hr = store.importDashboard({ ...dashboard(), ...link }, "conn", "hr");
  const other = store.importDashboard(
    { ...dashboard(), ...link, teamServer: "https://alt.example.com" },
    "conn",
    "sales",
  );
  expect(new Set([sales, hr, other]).size).toBe(3);
  const again = store.importDashboard({ ...dashboard(), ...link, name: "Neu" }, "conn", "sales");
  expect(again).toBe(sales);
  expect(useDashboardsStore.getState().dashboards).toHaveLength(3);
});
