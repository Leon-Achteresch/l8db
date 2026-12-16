import { LogInIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AppLogo } from "@/components/app-logo";
import { Button } from "@/components/ui/button";
import { teamServerCancelSignIn } from "@/lib/db/team-server";
import { useOrganizationStore } from "@/lib/organization-state";
import { teamServerHost } from "@/lib/team/server";
import { useTeamStore } from "@/lib/team/store";
import { signInTeam, teamErrorText } from "@/lib/team/sync";

export function TeamServerGate() {
  const state = useTeamStore((store) => store.serverStatus?.state);
  const organization = useTeamStore((store) => store.serverStatus?.organization ?? "");
  const managed = useOrganizationStore((store) => store.policy?.teamServer ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gate = useRef<HTMLDivElement>(null);
  const locked = Boolean(managed) && (state === "signedOut" || state === "expired");

  useEffect(() => {
    if (!locked) return;
    const block = (event: Event) => {
      if (!gate.current?.contains(event.target as Node)) {
        event.stopImmediatePropagation();
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", block, true);
    return () => window.removeEventListener("keydown", block, true);
  }, [locked]);

  if (!locked) return null;

  const signIn = async () => {
    setBusy(true);
    setError(null);
    try {
      await signInTeam();
    } catch (failure) {
      setError(teamErrorText(failure));
    }
    setBusy(false);
  };

  return (
    <div
      ref={gate}
      role="dialog"
      aria-modal="true"
      aria-labelledby="team-server-gate-title"
      data-tauri-drag-region
      className="fixed inset-0 z-[10000003] flex flex-col items-center justify-center gap-6 bg-background text-foreground"
    >
      <AppLogo className="size-14" />
      <div className="space-y-1 text-center">
        <h1 id="team-server-gate-title" className="font-semibold text-xl">
          {state === "expired" ? "Anmeldung abgelaufen" : "Anmelden"}
        </h1>
        <p className="text-muted-foreground text-sm">{organization || teamServerHost(managed)}</p>
      </div>
      <div className="flex items-center gap-2">
        <Button size="lg" autoFocus disabled={busy} onClick={() => void signIn()}>
          <LogInIcon />
          {busy ? "Warte auf Browser …" : "Mit Firmenkonto anmelden"}
        </Button>
        {busy && (
          <Button size="lg" variant="ghost" onClick={() => void teamServerCancelSignIn()}>
            Abbrechen
          </Button>
        )}
      </div>
      {error && <p className="max-w-md text-center text-destructive text-sm">{error}</p>}
    </div>
  );
}
