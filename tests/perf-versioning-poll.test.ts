import { expect, mock, test } from "bun:test";
import { reportScenario } from "../scripts/performance-report";
import type {
  DatabaseRelease,
  RepositoryRequest,
  RepositoryStatus,
  VersioningProject,
} from "../src/lib/versioning/types";

const RELEASES = 200;
const calls: Record<string, number> = {};
let inFlight = 0;
let maxInFlight = 0;

const project: VersioningProject = {
  format: 1,
  id: "p",
  name: "ORDERS",
  kind: "postgres",
  objects: [],
};
const releaseFiles = new Map<string, string>();
for (let index = 0; index < RELEASES; index++) {
  const release: DatabaseRelease = {
    format: 1,
    id: `v${index}`,
    projectId: project.id,
    kind: "postgres",
    parent: index ? `v${index - 1}` : null,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    objects: [],
    migrations: [],
  };
  releaseFiles.set(`database/releases/v${index}.json`, JSON.stringify(release));
}
const status: RepositoryStatus = {
  repo: "/repo",
  head: "a".repeat(40),
  branch: "main",
  branches: ["main"],
  files: ["database/project.json", ...releaseFiles.keys()],
  changes: "",
  history: "",
};

mock.module("@tauri-apps/api/core", () => ({
  invoke: async (_command: string, args: { request: RepositoryRequest }) => {
    const { action, path } = args.request;
    calls[action] = (calls[action] ?? 0) + 1;
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 0));
    inFlight--;
    if (action === "status") return { ...status, files: [...status.files] };
    if (action === "read" && path === "database/project.json") return JSON.stringify(project);
    if (action === "read" && path) return releaseFiles.get(path) ?? null;
    return null;
  },
}));

const { loadReleases, loadRepository } = await import("../src/lib/versioning/repository");
const { pollRepositoryStatus, statusFingerprint } = await import("../src/lib/versioning/poll");

const reset = () => {
  for (const key of Object.keys(calls)) delete calls[key];
  maxInFlight = 0;
};

test("unchanged versioning polls only read the repository status", async () => {
  let fingerprint: string | null = null;
  let commits = 0;
  let releases: DatabaseRelease[] = [];
  const reload = async (known: RepositoryStatus) => {
    const loaded = await loadRepository(known.repo, known);
    if (!loaded.project) throw new Error("project missing");
    releases = await loadReleases(known.repo, loaded.project, undefined, known.files);
    fingerprint = statusFingerprint(known);
    commits++;
  };

  await pollRepositoryStatus(status.repo, fingerprint, reload);
  expect(releases).toHaveLength(RELEASES);
  reset();
  commits = 0;

  const latencies: number[] = [];
  for (let tick = 0; tick < 10; tick++) {
    const start = performance.now();
    await pollRepositoryStatus(status.repo, fingerprint, reload);
    latencies.push(performance.now() - start);
  }
  latencies.sort((left, right) => left - right);
  const unchanged = { ...calls, commits };
  expect(calls.status).toBe(10);
  expect(calls.read ?? 0).toBe(0);
  expect(commits).toBe(0);

  reset();
  status.head = "b".repeat(40);
  const reloadStart = performance.now();
  await pollRepositoryStatus(status.repo, fingerprint, reload);
  const reloadMs = performance.now() - reloadStart;
  const changed = { ...calls, commits, maxInFlight };
  expect(calls.status).toBe(1);
  expect(calls.read).toBe(RELEASES + 1);
  expect(commits).toBe(1);
  expect(maxInFlight).toBeLessThanOrEqual(8);
  expect(releases).toHaveLength(RELEASES);
  expect(releases.map((release) => release.id)).toEqual(
    Array.from({ length: RELEASES }, (_, index) => `v${index}`),
  );

  reportScenario("versioning poll", {
    releases: RELEASES,
    unchangedTicks: 10,
    unchanged,
    medianMs: latencies[Math.floor(latencies.length / 2)],
    p95Ms: latencies[Math.ceil(latencies.length * 0.95) - 1],
    changed,
    reloadMs,
  });
});
