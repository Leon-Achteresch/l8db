import { LockIcon, LogInIcon, LogOutIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { PresenceButton } from "@/components/motion/presence-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SettingsRow } from "@/features/settings/settings-row";
import { TeamServerSearch } from "@/features/settings/team-server-search";
import { teamServerCancelSignIn } from "@/lib/db/team-server";
import { appear } from "@/lib/motion-presets";
import { useOrganizationStore } from "@/lib/organization-state";
import { setTeamServer, TEAM_ROLES, teamServerHost } from "@/lib/team/server";
import { useTeamStore } from "@/lib/team/store";
import { freshTeamSync, signInTeam, signOutTeam, teamErrorText } from "@/lib/team/sync";

export function TeamServerPanel() {
  const server = useTeamStore((state) => state.server);
  const status = useTeamStore((state) => state.serverStatus);
  const managed = useOrganizationStore((state) => state.policy?.teamServer ?? "");
  const address = managed || server;
  const [draft, setDraft] = useState(address);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setDraft(address), [address]);

  const run = async (work: () => Promise<unknown>) => {
    setError(null);
    try {
      await work();
    } catch (failure) {
      setError(teamErrorText(failure));
    }
  };

  const saving = useRef<Promise<void>>(Promise.resolve());

  const save = () => {
    if (managed || draft.trim() === useTeamStore.getState().server) return;
    saving.current = run(async () => {
      await setTeamServer(draft);
      await freshTeamSync();
    });
  };

  const signingIn = useRef(false);

  const signIn = async (found?: string) => {
    if (signingIn.current) return;
    signingIn.current = true;
    setBusy(true);
    await saving.current;
    await run(async () => {
      const result = await signInTeam(found);
      toast.success(
        `Angemeldet bei ${result.organization || teamServerHost(result.url)} als ${result.user?.email}`,
      );
    });
    signingIn.current = false;
    setBusy(false);
  };

  const user = status?.state === "signedIn" ? status.user : null;

  return (
    <SettingsRow settingId="team-server" featureId="settings.cloud.team-server" stacked>
      <div className="w-full space-y-3 text-xs">
        <div className="flex items-center gap-2">
          <Input
            aria-label="Adresse des Team-Servers"
            className="h-8 max-w-md font-mono text-xs"
            placeholder="https://l8db.firma.de"
            spellCheck={false}
            value={draft}
            disabled={Boolean(managed) || busy}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={save}
            onKeyDown={(event) => event.key === "Enter" && save()}
          />
          {managed && (
            <Badge variant="secondary" className="gap-1">
              <LockIcon className="size-3" />
              Von IT vorgegeben
            </Badge>
          )}
        </div>
        {user && status ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-muted/40 px-3 py-2">
            <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
            <span className="font-medium">{status.organization || teamServerHost(status.url)}</span>
            <span className="text-muted-foreground">{teamServerHost(status.url)}</span>
            <span className="min-w-0 truncate">{user.email}</span>
            <Badge variant="secondary">{TEAM_ROLES[user.role]}</Badge>
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto"
              onClick={() => void run(signOutTeam)}
            >
              <LogOutIcon className="size-3.5" />
              <span>Abmelden</span>
            </Button>
          </div>
        ) : address ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy} onClick={() => void signIn()}>
              <LogInIcon className="size-3.5" />
              <span>{busy ? "Warte auf Browser…" : "Anmelden"}</span>
            </Button>
            <AnimatePresence initial={false}>
              {busy && (
                <PresenceButton
                  key="presence"
                  exit={false}
                  size="sm"
                  variant="ghost"
                  onClick={() => void teamServerCancelSignIn()}
                >
                  Abbrechen
                </PresenceButton>
              )}
            </AnimatePresence>
            <AnimatePresence initial={false}>
              {status?.state === "expired" && !busy && (
                <motion.span
                  key="presence"
                  {...appear("fade")}
                  className="text-amber-600 dark:text-amber-400"
                >
                  Anmeldung abgelaufen{status.user ? ` (${status.user.email})` : ""}
                </motion.span>
              )}
            </AnimatePresence>
          </div>
        ) : null}
        {!managed && !user && (
          <TeamServerSearch auto={!address} disabled={busy} onPick={(url) => void signIn(url)} />
        )}
        <AnimatePresence initial={false}>
          {(error ?? status?.error) && (
            <motion.p key="presence" {...appear("drop")} role="alert" className="text-destructive">
              {error ?? status?.error}
            </motion.p>
          )}
        </AnimatePresence>
      </div>
    </SettingsRow>
  );
}
