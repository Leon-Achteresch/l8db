import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { connectionSummary } from "@/lib/connection-url";
import type { SavedConnection } from "@/lib/connections";
import { presence } from "@/lib/motion-presets";
import { asksTeamUser, needsUser, usePasswordPrompt } from "@/lib/password-prompt";

function currentUser(connection: SavedConnection): string {
  try {
    return connectionSummary(connection.connectionString, connection.kind).user ?? "";
  } catch {
    return "";
  }
}

function targetOf(connection: SavedConnection): string {
  try {
    if (connection.ssh?.host)
      return `${connection.ssh.remoteHost}:${connection.ssh.remotePort} über ${connection.ssh.host}`;
    const { host, port } = connectionSummary(connection.connectionString, connection.kind);
    return port ? `${host}:${port}` : host;
  } catch {
    return "";
  }
}

export function PasswordPromptDialog() {
  const connection = usePasswordPrompt((state) => state.connection);
  const message = usePasswordPrompt((state) => state.message);
  const resolve = usePasswordPrompt((state) => state.resolve);
  const store = usePasswordPrompt((state) => state.store);
  const [user, setUser] = useState("");
  const [password, setPassword] = useState("");
  const [save, setSave] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);
  const userRef = useRef<HTMLInputElement>(null);
  const askUser =
    connection !== null &&
    (needsUser(connection) || (Boolean(message) && asksTeamUser(connection)));

  useEffect(() => {
    if (!connection || !resolve) return;
    setUser(currentUser(connection));
    setPassword("");
    setSave(Boolean(message) || needsUser(connection));
    (askUser ? userRef : passwordRef).current?.focus();
  }, [connection, message, resolve, askUser]);

  function finish(answer: { user?: string; password: string; save: boolean } | null) {
    resolve?.(answer);
    setUser("");
    setPassword("");
    setSave(false);
  }

  return (
    <Dialog open={connection !== null} onOpenChange={(open) => !open && finish(null)}>
      <DialogContent
        className="z-[120] sm:max-w-md"
        overlayClassName="z-[120]"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (askUser ? userRef : passwordRef).current?.focus();
        }}
      >
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            finish({ user: askUser ? user : undefined, password, save: save || store });
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {askUser ? "Anmeldung erforderlich" : "Passwort erforderlich"}
            </DialogTitle>
            <DialogDescription>
              {askUser
                ? `Melde dich mit deinem Datenbank-Benutzer für „${connection?.name}“ an.`
                : message
                  ? `Das gespeicherte Passwort für „${connection?.name}“ wurde abgelehnt.`
                  : `Für „${connection?.name}“ ist kein Passwort hinterlegt.`}
            </DialogDescription>
            <AnimatePresence initial={false}>
              {connection?.team && targetOf(connection) && (
                <motion.p
                  key="presence"
                  {...presence("rise")}
                  className="text-xs text-muted-foreground"
                >
                  Von deiner Organisation bereitgestellt. Ziel: {targetOf(connection)}
                </motion.p>
              )}
            </AnimatePresence>
          </DialogHeader>
          <div className="grid gap-3 py-2">
            <AnimatePresence initial={false}>
              {askUser && (
                <motion.div key="presence" {...presence("rise")} className="grid gap-1.5">
                  <Label htmlFor="prompt-user">Benutzer</Label>
                  <Input
                    ref={userRef}
                    id="prompt-user"
                    autoComplete="username"
                    value={user}
                    onChange={(event) => setUser(event.target.value)}
                  />
                </motion.div>
              )}
            </AnimatePresence>
            <div className="grid gap-1.5">
              <Label htmlFor="prompt-password">Passwort</Label>
              <Input
                ref={passwordRef}
                id="prompt-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
            <div className={store ? "hidden" : "flex items-center gap-2"}>
              <Checkbox
                id="prompt-save"
                tabIndex={0}
                checked={save}
                onCheckedChange={(value) => setSave(value === true)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  setSave((value) => !value);
                }}
              />
              <Label htmlFor="prompt-save">Passwort speichern</Label>
            </div>
            <AnimatePresence initial={false}>
              {message && (
                <motion.p
                  key="presence"
                  {...presence("drop")}
                  className="whitespace-pre-wrap break-words text-destructive text-sm"
                >
                  {message}
                </motion.p>
              )}
            </AnimatePresence>
          </div>
          <DialogFooter>
            <Button type="button" tabIndex={0} variant="outline" onClick={() => finish(null)}>
              Abbrechen
            </Button>
            <Button
              type="submit"
              tabIndex={0}
              disabled={askUser && !user.trim()}
              disabledReason="Kein Benutzername eingegeben"
            >
              Verbinden
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
