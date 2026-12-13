import {
  ArchiveRestoreIcon,
  CloudDownloadIcon,
  CloudUploadIcon,
  RefreshCwIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { PresenceButton } from "@/components/motion/presence-button";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { SettingsRow } from "@/features/settings/settings-row";
import { SyncAutoRow } from "@/features/settings/sync-auto-row";
import { SyncBackupsDialog } from "@/features/settings/sync-backups-dialog";
import { SyncConflictDialog } from "@/features/settings/sync-conflict-dialog";
import { SyncPreviewDialog } from "@/features/settings/sync-preview-dialog";
import { SyncProviderForm } from "@/features/settings/sync-provider-form";
import { SyncSecretConflictDialog } from "@/features/settings/sync-secret-conflict-dialog";
import { SyncSecurityRow } from "@/features/settings/sync-security-row";
import { presence } from "@/lib/motion-presets";
import { errorMessage, performSync } from "@/lib/sync/controller";
import {
  type DowngradeReason,
  type SecretConflict,
  type SyncDecision,
  SyncDowngradeError,
  type SyncMode,
} from "@/lib/sync/engine";
import { createInteractiveDecider, type InteractiveDecider } from "@/lib/sync/interactive-decider";
import type { SyncConflict } from "@/lib/sync/merge";
import { syncTarget, targetKey, useSyncStore } from "@/lib/sync/store";

type Preview = Extract<SyncDecision, { kind: "preview" }>;

const STATUS_LABELS: Record<string, string> = {
  idle: "Bereit",
  running: "Synchronisiert…",
  ok: "Erfolgreich",
  skipped: "Unverändert",
  error: "Fehler",
  conflict: "Konflikt",
};

export function SyncPanel() {
  const state = useSyncStore();
  const [running, setRunning] = useState(false);
  const [conflicts, setConflicts] = useState<SyncConflict[] | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirmUpload, setConfirmUpload] = useState(false);
  const [downgrade, setDowngrade] = useState<{
    mode: SyncMode;
    reason: DowngradeReason;
    token: string;
  } | null>(null);
  const [secretConflicts, setSecretConflicts] = useState<SecretConflict[] | null>(null);
  const [backupsOpen, setBackupsOpen] = useState(false);
  const interactive = useRef<InteractiveDecider | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const decisions = createInteractiveDecider({
      conflicts: setConflicts,
      preview: setPreview,
      secrets: setSecretConflicts,
    });
    interactive.current = decisions;
    return () => {
      controller.current?.abort();
      decisions.dispose();
      if (interactive.current === decisions) interactive.current = null;
    };
  }, []);
  const ready = syncTarget(state) !== null;
  const blocked =
    state.provider === "webdav" &&
    /^http:\/\//i.test(state.webdavUrl.trim()) &&
    !state.webdavAllowInsecure;
  const run = async (mode: SyncMode, confirmedRemote: string | null = null) => {
    const decisions = interactive.current;
    if (!decisions) return;
    const abort = new AbortController();
    controller.current = abort;
    setRunning(true);
    try {
      const outcome = await performSync(
        mode,
        decisions.decider,
        abort.signal,
        undefined,
        confirmedRemote,
      );
      if (outcome.status === "ok" || outcome.status === "skipped")
        toast.success(useSyncStore.getState().lastMessage ?? "Synchronisiert");
    } catch (error) {
      if (error instanceof SyncDowngradeError)
        setDowngrade({ mode, reason: error.reason, token: error.remoteToken });
      else if (!(error instanceof Error && error.name === "AbortError"))
        toast.error(errorMessage(error));
    } finally {
      controller.current = null;
      setRunning(false);
    }
  };
  const lastSync = state.lastSyncAt ? new Date(state.lastSyncAt).toLocaleString("de-DE") : "nie";
  return (
    <>
      <SettingsRow settingId="sync" featureId="settings.general.sync" stacked>
        <div className="space-y-3">
          <SyncProviderForm key={targetKey(state)} />
          {state.provider && (
            <>
              <p className="text-xs text-muted-foreground">
                Übertragen werden Verbindungen ohne Passwörter, Servergruppen, gespeicherte
                Abfragen, Snippets sowie Einstellungen, Tastenkürzel, Layouts, Favoriten und
                Tabellenansichten. Sicherheitsrelevante Einstellungen, temporäre Verbindungen und
                Befehls-Tunnel bleiben lokal.
              </p>
              <div className="flex items-center gap-2 text-xs">
                <Switch
                  checked={state.includeHistory}
                  onCheckedChange={(checked) => state.configure({ includeHistory: checked })}
                  aria-label="Query-Verlauf mitsynchronisieren"
                />
                <span>Query-Verlauf mitsynchronisieren</span>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  disabled={!ready || blocked || running}
                  onClick={() => void run("sync")}
                >
                  <RefreshCwIcon className={running ? "size-3.5 animate-spin" : "size-3.5"} />
                  Synchronisieren
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!ready || blocked || running}
                  onClick={() => setConfirmUpload(true)}
                >
                  <CloudUploadIcon className="size-3.5" />
                  Hochladen
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!ready || blocked || running}
                  onClick={() => void run("download")}
                >
                  <CloudDownloadIcon className="size-3.5" />
                  Herunterladen
                </Button>
                <AnimatePresence initial={false}>
                  {running && (
                    <PresenceButton
                      key="presence"
                      exit={false}
                      size="sm"
                      variant="ghost"
                      onClick={() => controller.current?.abort()}
                    >
                      Abbrechen
                    </PresenceButton>
                  )}
                </AnimatePresence>
                <Button size="sm" variant="ghost" onClick={() => setBackupsOpen(true)}>
                  <ArchiveRestoreIcon className="size-3.5" />
                  Sicherungen
                </Button>
              </div>
              <div className="space-y-1 text-xs" aria-live="polite">
                <div className="text-muted-foreground">
                  Letzte Synchronisierung: {lastSync} · Status:{" "}
                  {STATUS_LABELS[state.lastStatus] ?? state.lastStatus}
                  {state.lastRemoteEncrypted ? " · Server-Datei verschlüsselt" : ""}
                  {state.lastMessage ? ` · ${state.lastMessage}` : ""}
                </div>
                <AnimatePresence initial={false}>
                  {state.lastError && (
                    <motion.div key="presence" {...presence("drop")} className="text-destructive">
                      {state.lastError}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </>
          )}
        </div>
      </SettingsRow>
      {state.provider && <SyncSecurityRow />}
      {state.provider && <SyncAutoRow />}
      <SyncSecretConflictDialog
        conflicts={secretConflicts}
        onResolve={(resolutions) => interactive.current?.resolveSecrets(resolutions)}
      />
      <Dialog
        open={downgrade !== null}
        onOpenChange={(open) => {
          if (!open) setDowngrade(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {downgrade?.reason === "undecryptable"
                ? "Server-Datei kann nicht entschlüsselt werden"
                : "Verschlüsselung auf dem Server aufheben?"}
            </DialogTitle>
            <DialogDescription>
              {downgrade?.reason === "undecryptable"
                ? "Die Sync-Datei auf dem Server ist mit einer Passphrase verschlüsselt, die auf diesem Rechner fehlt oder nicht passt. Hinterlegen Sie unten die richtige Sync-Passphrase. Wenn Sie stattdessen überschreiben, gehen alle Daten anderer Rechner in der Server-Datei verloren."
                : "Die Sync-Datei auf dem Server ist vollständig verschlüsselt. Dieser Rechner hat die Verschlüsselung nicht aktiviert. Wenn Sie fortfahren, wird die Datei unverschlüsselt überschrieben und Verbindungen, Abfragen und Einstellungen sind auf dem Server lesbar. Empfohlen: zuerst die Verschlüsselung aktivieren."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDowngrade(null)}>
              Abbrechen
            </Button>
            <AnimatePresence initial={false}>
              {downgrade?.reason === "plain" && state.storedSecrets.passphrase && (
                <PresenceButton
                  key="presence"
                  onClick={() => {
                    const mode = downgrade.mode;
                    setDowngrade(null);
                    state.configure({ encryptAll: true });
                    void run(mode);
                  }}
                >
                  Verschlüsselung aktivieren
                </PresenceButton>
              )}
            </AnimatePresence>
            <Button
              variant="destructive"
              onClick={() => {
                if (!downgrade) return;
                setDowngrade(null);
                void run(downgrade.mode, downgrade.token);
              }}
            >
              {downgrade?.reason === "undecryptable"
                ? "Server-Datei überschreiben"
                : "Unverschlüsselt überschreiben"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <SyncConflictDialog
        conflicts={conflicts}
        onResolve={(strategy) => interactive.current?.resolveConflicts(strategy)}
      />
      <SyncPreviewDialog
        decision={preview}
        onDecide={(accepted) => interactive.current?.resolvePreview(accepted)}
      />
      <SyncBackupsDialog open={backupsOpen} onOpenChange={setBackupsOpen} />
      <Dialog open={confirmUpload} onOpenChange={setConfirmUpload}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remote-Daten ersetzen</DialogTitle>
            <DialogDescription>
              Der aktuelle Stand dieses Rechners überschreibt die Sync-Datei auf dem Server.
              Änderungen anderer Rechner, die noch nicht synchronisiert wurden, gehen dort verloren.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmUpload(false)}>
              Abbrechen
            </Button>
            <Button
              onClick={() => {
                setConfirmUpload(false);
                void run("upload");
              }}
            >
              Hochladen
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
