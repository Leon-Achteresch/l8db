import { expect, mock, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { OrganizationPolicy } from "@/lib/db/organization";
import type { TeamServerStatus } from "@/lib/db/team-server";

mock.module("@tauri-apps/api/core", () => ({
  transformCallback: () => 1,
  invoke: async () => null,
}));

const { TeamServerGate } = await import("@/features/shell/team-server-gate");
const { useOrganizationStore } = await import("@/lib/organization-state");
const { useTeamStore } = await import("@/lib/team/store");

function render(teamServer: string, state: TeamServerStatus["state"]) {
  Object.assign(useOrganizationStore.getInitialState(), {
    policy: { teamServer } as unknown as OrganizationPolicy,
  });
  Object.assign(useTeamStore.getInitialState(), {
    serverStatus: { url: teamServer, state, organization: "", user: null, expires: null },
  });
  return renderToStaticMarkup(createElement(TeamServerGate));
}

test("Verwalteter Team-Server sperrt die App bis zur Anmeldung", () => {
  expect(render("https://team.example.com", "signedOut")).toContain("Mit Firmenkonto anmelden");
  expect(render("https://team.example.com", "expired")).toContain("Anmeldung abgelaufen");
  expect(render("https://team.example.com", "signedIn")).toBe("");
  expect(render("", "signedOut")).toBe("");
});

test("Sperrbildschirm rendert schnell", () => {
  const times: number[] = [];
  for (let index = 0; index < 200; index++) {
    const start = performance.now();
    render("https://team.example.com", "signedOut");
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  console.log(`team-server-gate: median ${times[100].toFixed(2)}ms p95 ${times[190].toFixed(2)}ms`);
  expect(times[100]).toBeLessThan(5);
  expect(times[190]).toBeLessThan(15);
});
