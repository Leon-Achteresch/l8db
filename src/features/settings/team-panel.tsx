import { ClipboardCopyIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { toast } from "sonner";
import { PresenceButton } from "@/components/motion/presence-button";
import { Button } from "@/components/ui/button";
import { SettingsDetails } from "@/features/settings/settings-details";
import { SettingsRow } from "@/features/settings/settings-row";
import { copyText } from "@/lib/clipboard";
import { useConnectionsStore } from "@/lib/connections";
import { presence } from "@/lib/motion-presets";
import { useTeamStore } from "@/lib/team/store";
import { syncTeam, TEAM_HUB, teamErrorText } from "@/lib/team/sync";
import { TeamGettingStarted } from "./team-getting-started";

export function TeamPanel() {
  const { path, exists, lastSyncAt, lastError, warnings } = useTeamStore();
  const count = useConnectionsStore(
    (state) => state.connections.filter((connection) => connection.team?.hub === TEAM_HUB).length,
  );
  const [busy, setBusy] = useState(false);

  const reload = async () => {
    setBusy(true);
    try {
      const result = await syncTeam();
      toast.success(
        `Team-Verbindungen neu geladen: ${result.added} neu, ${result.updated} geändert, ${result.removed.length} entfernt`,
      );
    } catch (error) {
      toast.error(teamErrorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsRow settingId="team" featureId="settings.general.team" stacked>
      <div className="space-y-2 text-xs">
        <p className="text-muted-foreground">
          {exists
            ? `${count} Team-Verbindungen, zuletzt gelesen ${lastSyncAt ? new Date(lastSyncAt).toLocaleString("de-DE") : "nie"}`
            : "Auf diesem Rechner nicht vorhanden"}
          {" · "}
          <code className="break-all">
            {path ?? "%APPDATA%\\.l8db\\connections.json bzw. ~/.l8db/connections.json"}
          </code>
        </p>
        <SettingsDetails label="So arbeitest du sicher im Team">
          <div className="space-y-3 pb-2">
            <p className="text-muted-foreground">
              Die Datei legt deine IT ab, Passwörter stehen nicht darin. Beim ersten Verbinden fragt
              l8db nach Benutzer und Passwort.
            </p>
            <TeamGettingStarted />
          </div>
        </SettingsDetails>
        <AnimatePresence initial={false}>
          {lastError && (
            <motion.p
              key="presence"
              {...presence("drop")}
              role="alert"
              className="flex gap-1.5 text-destructive"
            >
              <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
              <span>{lastError}</span>
            </motion.p>
          )}
        </AnimatePresence>
        {warnings.length > 0 && (
          <SettingsDetails label={`Hinweise für die IT (${warnings.length})`}>
            <ul aria-label="Hinweise für die IT" className="space-y-1 pb-2 text-muted-foreground">
              {warnings.map((warning) => (
                <li key={warning} className="flex gap-1.5">
                  <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
                  <span>{warning}</span>
                </li>
              ))}
            </ul>
          </SettingsDetails>
        )}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void reload()}>
            <RefreshCwIcon className="size-3.5" />
            <span>{busy ? "Lese…" : "Neu laden"}</span>
          </Button>
          <AnimatePresence initial={false}>
            {path && (
              <PresenceButton
                key="presence"
                size="sm"
                variant="ghost"
                onClick={() => void copyText(path, "Pfad kopiert")}
              >
                <ClipboardCopyIcon className="size-3.5" />
                <span>Pfad kopieren</span>
              </PresenceButton>
            )}
          </AnimatePresence>
        </div>
      </div>
    </SettingsRow>
  );
}
