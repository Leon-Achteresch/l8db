import { toast } from "sonner";
import { useConnectionsStore } from "@/lib/connections";
import { NETWORK_SECRET_SUFFIXES } from "@/lib/connections/store";
import { teamConnections } from "@/lib/db/team";
import type { TeamServerStatus } from "@/lib/db/team-server";
import { useOrganizationStore } from "@/lib/organization-state";
import { deleteSecret } from "@/lib/secrets";
import { useSettingsStore } from "@/lib/settings";
import { findTeamDuplicates } from "./duplicates";
import { applyTeamHostGroups } from "./host-groups";
import { mergeTeamConnections, type TeamMerge } from "./merge";
import { signInTeamServer, signOutTeamServer, teamServerAddress } from "./server";
import { useTeamStore } from "./store";
import { parseTeamTips } from "./tips";

export const TEAM_HUB = "file";
export const FOCUS_SYNC_MS = 60_000;
export const MISSING_GRACE_MS = FOCUS_SYNC_MS;

let running: Promise<TeamMerge> | null = null;

export function teamErrorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function pull(cached: boolean): Promise<TeamMerge> {
  try {
    const file = await teamConnections(teamServerAddress(), cached);
    if (!Array.isArray(file?.connections))
      throw new Error("Ungültige Antwort beim Lesen der Team-Datei.");
    if (file.organization) {
      useOrganizationStore.setState({ policy: file.organization, error: null });
      useSettingsStore.setState({});
    }
    if (file.server) useTeamStore.setState({ serverStatus: file.server });
    const store = useConnectionsStore.getState();
    const legacy = store.connections
      .filter((connection) => connection.team && connection.team.hub !== TEAM_HUB)
      .map((connection) => connection.id);
    const merge = mergeTeamConnections(store.connections, TEAM_HUB, file.connections);
    const missingSince =
      file.exists === false || file.missing
        ? (useTeamStore.getState().missingSince ?? Date.now())
        : null;
    const missingGrace = missingSince !== null && Date.now() - missingSince < MISSING_GRACE_MS;
    if (file.server?.unknown || file.unreadable || missingGrace) {
      const held = new Set(merge.removed);
      merge.connections.push(...store.connections.filter((entry) => held.has(entry.id)));
      merge.removed = [];
    }
    merge.removed.push(...legacy);
    if (merge.added || merge.updated || merge.removed.length)
      useConnectionsStore.setState({
        connections: merge.connections.filter((connection) => !legacy.includes(connection.id)),
      });
    if (!file.server?.unknown) applyTeamHostGroups(file.hostGroups);
    for (const id of merge.removed) store.removeConnection(id);
    if (merge.added) hintDuplicates(new Set(store.connections.map((connection) => connection.id)));
    for (const id of merge.retargeted)
      for (const suffix of ["", ...NETWORK_SECRET_SUFFIXES])
        void deleteSecret(`${id}${suffix}`).catch(() => undefined);
    const names = new Map(merge.connections.map((connection) => [connection.id, connection.name]));
    useTeamStore.setState({
      path: file.path,
      exists: file.exists,
      missingSince,
      tips: parseTeamTips(file.tips),
      warnings: [
        ...(file.warnings ?? []),
        ...(legacy.length
          ? [
              `${legacy.length} Verbindungen aus dem früheren Team-Hub bzw. Microsoft 365 wurden entfernt, samt gespeicherter Passwörter.`,
            ]
          : []),
        ...merge.warnings,
        ...merge.retargeted.map(
          (id) =>
            `„${names.get(id) ?? id}“ zeigt jetzt auf ein anderes Ziel. Gespeicherte Passwörter wurden gelöscht; beim nächsten Verbinden fragt l8db neu.`,
        ),
      ],
      lastSyncAt: Date.now(),
      lastError: null,
    });
    return merge;
  } catch (error) {
    useTeamStore.setState({ lastError: teamErrorText(error), lastSyncAt: Date.now() });
    throw error;
  }
}

export const TEAM_DUPLICATES_HINT = "Doppelte Verbindungen: Verbindungen → „Durch Team ersetzen“";

function hintDuplicates(known: Set<string>): void {
  const fresh = findTeamDuplicates(useConnectionsStore.getState().connections).filter(
    (pair) => !known.has(pair.team.id),
  );
  if (fresh.length) toast.info(TEAM_DUPLICATES_HINT, { id: "team-duplicates" });
}

export function syncTeam(cached = false): Promise<TeamMerge> {
  if (running) return running;
  const current = pull(cached).finally(() => {
    if (running === current) running = null;
  });
  running = current;
  return current;
}

export async function freshTeamSync(): Promise<void> {
  await running?.catch(() => undefined);
  await syncTeam().catch(() => undefined);
}

export async function signInTeam(found?: string): Promise<TeamServerStatus> {
  const status = await signInTeamServer(found);
  await freshTeamSync();
  return status;
}

export async function signOutTeam(): Promise<void> {
  await signOutTeamServer();
  await freshTeamSync();
}

let watching = false;

function watchFocus(): void {
  if (watching || typeof window.addEventListener !== "function") return;
  watching = true;
  window.addEventListener("focus", () => {
    if (Date.now() - (useTeamStore.getState().lastSyncAt ?? 0) > FOCUS_SYNC_MS)
      void syncTeam().catch(() => undefined);
  });
}

export async function initTeam(main = true): Promise<void> {
  if (!main) return;
  watchFocus();
  await syncTeam(true).catch(() => undefined);
  if (teamServerAddress()) void syncTeam().catch(() => undefined);
}
