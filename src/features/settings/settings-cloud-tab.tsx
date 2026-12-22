import { PortableWorkspacePanel } from "@/features/settings/portable-workspace-panel";
import { SettingsGroup } from "@/features/settings/settings-group";
import { SyncPanel } from "@/features/settings/sync-panel";
import { TeamPanel } from "@/features/settings/team-panel";
import { TeamServerAdmin } from "@/features/settings/team-server-admin";
import { TeamServerPanel } from "@/features/settings/team-server-panel";
import { TeamWorkspacesRow } from "@/features/settings/team-workspaces-row";

export function SettingsCloudTab() {
  return (
    <div className="@container space-y-6">
      <h2 className="text-base font-semibold tracking-tight">Team & Sync</h2>
      <SettingsGroup title="Eigene Rechner">
        <SyncPanel />
        <PortableWorkspacePanel />
      </SettingsGroup>
      <SettingsGroup title="Team">
        <TeamServerPanel />
        <TeamServerAdmin />
        <TeamPanel />
        <TeamWorkspacesRow />
      </SettingsGroup>
    </div>
  );
}
