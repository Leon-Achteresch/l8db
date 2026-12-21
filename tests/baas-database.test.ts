import { beforeEach, expect, test } from "bun:test";
import {
  baasDatabaseRows,
  baasStudioOf,
  baasWorkspaceTabs,
  convexDatabase,
  selfHostedConvexDeployment,
} from "@/features/baas/baas-database";
import type { BaasConnection } from "@/features/baas/use-baas-connections";
import { type SavedConnection, useConnectionsStore } from "@/lib/connections";

const ref = "abcdefghijklmnopqrst";
const project: BaasConnection = { provider: "supabase", id: ref, name: "Shop", detail: "eu" };
const open: BaasConnection = { ...project, id: "bcdefghijklmnopqrstu", name: "Offen" };
const team: BaasConnection = { provider: "convex", id: "team", name: "Team 7", detail: "Team 7" };
const hosted: BaasConnection = {
  provider: "convex",
  id: "hosted",
  name: "Convex (selbst gehostet)",
  detail: "http://127.0.0.1:3210",
  url: "http://127.0.0.1:3210/",
};
const firebase: BaasConnection = { provider: "firebase", id: "fb", name: "App", detail: "fb" };
const failed: BaasConnection = { provider: "supabase", id: "", name: "Supabase", detail: "Fehler" };
const baas = [project, open, team, hosted, firebase, failed];

function saved(id: string, kind: SavedConnection["kind"], connectionString: string) {
  return { id, name: id, kind, connectionString, sslMode: "disable" } as SavedConnection;
}

const postgres = saved(
  "pg",
  "postgres",
  `postgresql://postgres@db.${ref}.supabase.co:5432/postgres`,
);
const selfHosted = saved("cx", "convex", "convex://hosted/0/");
const cloud = saved("cloud", "convex", "convex://team/42/happy-otter-1");

beforeEach(() => useConnectionsStore.setState({ connections: [], activeId: null }));

test("Projekte und Deployments mit Datenbankverbindung stehen nur einmal in der Auswahl", () => {
  expect(baasDatabaseRows([], baas)).toEqual([project, open, team, hosted, failed]);
  expect(baasDatabaseRows([postgres, selfHosted, cloud], baas)).toEqual([open, team, failed]);
});

test("eine Datenbankverbindung führt zurück in das Studio ihres Projekts", () => {
  expect(baasStudioOf(postgres, baas)).toEqual({ provider: "supabase", id: ref });
  expect(baasStudioOf(selfHosted, baas)).toEqual({ provider: "convex", id: "hosted" });
  expect(baasStudioOf(cloud, baas)).toEqual({
    provider: "convex",
    id: "team",
    project: 42,
    deployment: "happy-otter-1",
  });
  expect(baasStudioOf(saved("x", "convex", "convex://fremd/1/a"), baas)).toBeNull();
  expect(baasStudioOf(saved("x", "convex", "convex://%E0/1/a"), baas)).toBeNull();
  expect(
    baasStudioOf(saved("x", "postgres", "postgresql://u@db.example.com/app"), baas),
  ).toBeNull();
  expect(baasStudioOf(saved("x", "mysql", `mysql://u@db.${ref}.supabase.co/app`), baas)).toBeNull();
  expect(baasStudioOf(postgres, [])).toBeNull();
});

test("ein Convex-Deployment wird einmal als gespeicherte Verbindung angelegt", () => {
  const deployment = selfHostedConvexDeployment(hosted);
  expect(selfHostedConvexDeployment(team)).toBeNull();
  expect(selfHostedConvexDeployment(project)).toBeNull();
  if (!deployment) throw Error("Deployment fehlt");
  const first = convexDatabase(deployment);
  expect(first).toMatchObject({
    name: "127.0.0.1:3210",
    kind: "convex",
    connectionString: "convex://hosted/0/",
  });
  expect(first.temporary).toBeUndefined();
  expect(convexDatabase(deployment)).toBe(first);
  expect(useConnectionsStore.getState().connections).toEqual([first]);
  expect(baasDatabaseRows([first], [hosted])).toEqual([]);
});

test("der Arbeitsplatz zeigt dieselben Studio-Reiter, Tabellen und SQL bleiben bedienbar", () => {
  const loading = baasWorkspaceTabs("supabase", { isError: false });
  expect(loading.map((tab) => tab.value)).toEqual([
    "tables",
    "sql",
    "database",
    "policies",
    "auth",
    "storage",
    "functions",
    "realtime",
    "payments",
    "logs",
    "settings",
  ]);
  expect(loading.filter((tab) => !tab.disabledReason).map((tab) => tab.value)).toEqual([
    "tables",
    "sql",
  ]);
  const keyOnly = baasWorkspaceTabs("supabase", {
    isError: false,
    data: { self_hosted: true, sql: false, data_api: true, service_key: false, management: false },
  });
  expect(keyOnly.filter((tab) => tab.disabledReason).map((tab) => tab.value)).toEqual([
    "database",
    "policies",
    "auth",
    "payments",
    "logs",
  ]);
  expect(baasWorkspaceTabs("convex", { isError: false }).map((tab) => tab.value)).toEqual([
    "data",
    "functions",
    "logs",
    "files",
    "schedules",
    "environment",
    "settings",
  ]);
});

test("2.048 Verbindungen und 256 Projekte bleiben beim Öffnen der Auswahl im Budget", () => {
  const projects: BaasConnection[] = Array.from({ length: 256 }, (_, i) => ({
    provider: "supabase",
    id: i.toString(36).padStart(20, "a"),
    name: `Projekt ${i}`,
    detail: "eu",
  }));
  const connections = Array.from({ length: 2048 }, (_, i) =>
    i % 16 === 0
      ? saved(
          `s${i}`,
          "postgres",
          `postgresql://postgres@db.${projects[i / 16].id}.supabase.co/postgres`,
        )
      : i % 16 === 1
        ? saved(`c${i}`, "convex", `convex://team/${i}/dep-${i}`)
        : saved(`p${i}`, "postgres", `postgresql://reader@db-${i}.example.com:5432/app`),
  );
  const samples: number[] = [];
  for (let run = 0; run < 22; run++) {
    const start = performance.now();
    const rows = baasDatabaseRows(connections, [...projects, team, hosted]);
    const studio = baasStudioOf(connections[16], projects);
    const tabs = baasWorkspaceTabs("supabase", { isError: false });
    if (run) samples.push(performance.now() - start);
    expect(rows).toHaveLength(256 - 128 + 2);
    expect(studio).toEqual({ provider: "supabase", id: projects[1].id });
    expect(tabs.length).toBeLessThanOrEqual(11);
  }
  samples.sort((a, b) => a - b);
  console.log("BaaS-Auswahl", {
    connections: connections.length,
    projects: projects.length,
    median: samples[10],
    p95: samples[19],
  });
  expect(samples[10]).toBeLessThan(6);
  expect(samples[19]).toBeLessThan(16);
});
