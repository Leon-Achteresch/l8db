import { TeamServerAdmin } from "@/features/settings/team-server-admin";
import { TeamServerPanel } from "@/features/settings/team-server-panel";

export function SettingsCloudTab() {
  return (
    <>
      <TeamServerPanel />
      <TeamServerAdmin />
    </>
  );
}
