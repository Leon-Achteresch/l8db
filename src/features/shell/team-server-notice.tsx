import { useEffect } from "react";
import { toast } from "sonner";
import { useOrganizationStore } from "@/lib/organization-state";
import { teamServerHost } from "@/lib/team/server";
import { useTeamStore } from "@/lib/team/store";
import { signInTeam, teamErrorText } from "@/lib/team/sync";

const NOTICE = "team-server-sign-in";

export function TeamServerNotice() {
  const state = useTeamStore((store) => store.serverStatus?.state);
  const url = useTeamStore((store) => store.serverStatus?.url ?? "");
  const managed = useOrganizationStore((store) => Boolean(store.policy?.teamServer));
  const due = state === "expired" || (managed && state === "signedOut");

  useEffect(() => {
    if (!due) {
      toast.dismiss(NOTICE);
      return;
    }
    toast(state === "expired" ? "Team-Anmeldung abgelaufen" : "Am Team-Server anmelden", {
      id: NOTICE,
      description: teamServerHost(url),
      duration: Number.POSITIVE_INFINITY,
      action: {
        label: "Anmelden",
        onClick: (event) => {
          event.preventDefault();
          void signInTeam()
            .then((result) =>
              toast.success(
                `Angemeldet bei ${result.organization || teamServerHost(result.url)} als ${result.user?.email}`,
              ),
            )
            .catch((error) => toast.error(teamErrorText(error)));
        },
      },
    });
  }, [due, state, url]);

  return null;
}
