import { useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SettingsRow } from "@/features/settings/settings-row";
import { useTeamStore } from "@/lib/team/store";
import { TeamServerAudit } from "./team-server-audit";
import { TeamServerUsers } from "./team-server-users";

export function TeamServerAdmin() {
  const status = useTeamStore((state) => state.serverStatus);
  const [tab, setTab] = useState("");
  if (status?.state !== "signedIn" || status.user?.role !== "admin") return null;
  return (
    <SettingsRow title="Team-Verwaltung" featureId="settings.general.team-server-admin" stacked>
      <Tabs value={tab} onValueChange={setTab} className="w-full text-xs">
        <TabsList>
          <TabsTrigger value="users">Benutzer</TabsTrigger>
          <TabsTrigger value="audit">Protokoll</TabsTrigger>
        </TabsList>
        <TabsContent value="users">
          {tab === "users" && <TeamServerUsers server={status.url} />}
        </TabsContent>
        <TabsContent value="audit">
          {tab === "audit" && <TeamServerAudit server={status.url} />}
        </TabsContent>
      </Tabs>
    </SettingsRow>
  );
}
