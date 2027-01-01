import { isTauri } from "@tauri-apps/api/core";
import { getAllWindows, getCurrentWindow } from "@tauri-apps/api/window";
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
import { flushAppStorage } from "@/lib/app-storage";
import { useConnectionsStore } from "@/lib/connections";
import { type Closing, startupClose, startupLeaving } from "@/lib/db/windows";
import { saveQueryTabFile } from "@/lib/hooks/use-query-file";
import { appear } from "@/lib/motion-presets";
import { IS_MAC } from "@/lib/platform";
import { releaseTemporaryConnections } from "@/lib/ssh";
import { commitStagedTable, isUserCancel, useStagedEdits } from "@/lib/staged-edits";
import { capturingStart, restartForCapture } from "@/lib/startup-view";
import { type Tab, useTableTabs } from "@/lib/table-tabs";
import { dirtyQueryFiles } from "@/lib/table-tabs-dirty-files";
import { isOwnTask, isTaskActive, useTasksStore } from "@/lib/tasks";
import { useTransactionStore } from "@/lib/transactions";
import { isMainWindow, popoutTabKey } from "@/lib/window-role";

const NO_TABS: Tab[] = [];
const NO_GROUPS: Record<string, Tab[]> = {};
const NO_TRANSACTIONS: ReturnType<typeof useTransactionStore.getState>["transactions"] = [];

let lastWindow = popoutTabKey === null;

async function isLastWindow() {
  const windows = await getAllWindows();
  const reachable = await Promise.all(
    windows.map(async (entry) =>
      IS_MAC
        ? (await entry.isVisible()) || (await entry.isMinimized())
        : (await entry.isVisible()) && (await entry.isEnabled()),
    ),
  );
  return reachable.filter(Boolean).length <= 1;
}

async function closing(blocked: boolean, force: boolean): Promise<Closing> {
  const answer = blocked ? "stay" : "leave";
  return isMainWindow ? startupClose(blocked, force).catch(() => answer) : answer;
}

function hasCloseBlockers() {
  const state = useTableTabs.getState();
  return (
    (popoutTabKey === null &&
      dirtyQueryFiles(
        state.tabs,
        state.tabsByConnection,
        useConnectionsStore.getState().activeId ?? null,
      ).length > 0) ||
    (lastWindow && useTransactionStore.getState().transactions.length > 0) ||
    Object.keys(useStagedEdits.getState().tables).length > 0 ||
    useTasksStore.getState().tasks.some((task) => isOwnTask(task) && isTaskActive(task))
  );
}

export function WindowCloseGuard() {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const allowClose = useRef(false);
  const listFiles = open && popoutTabKey === null;
  const tabs = useTableTabs((state) => (listFiles ? state.tabs : NO_TABS));
  const groups = useTableTabs((state) => (listFiles ? state.tabsByConnection : NO_GROUPS));
  const connections = useConnectionsStore((state) => state.connections);
  const activeId = useConnectionsStore((state) => state.activeId ?? null);
  const files = dirtyQueryFiles(tabs, groups, activeId);
  const dirty = files.filter((file) => file.active);
  const connectionName = (id: string | null) =>
    connections.find((connection) => connection.id === id)?.name ?? "Ohne Verbindung";
  const transactions = useTransactionStore((state) =>
    lastWindow ? state.transactions : NO_TRANSACTIONS,
  );
  const stagedTables = useStagedEdits((state) => state.tables);
  const stagedCount = Object.values(stagedTables).reduce(
    (sum, entry) => sum + entry.changes.length,
    0,
  );
  const activeTasks = useTasksStore((state) =>
    open ? state.tasks.filter((task) => isOwnTask(task) && isTaskActive(task)).length : 0,
  );
  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void getCurrentWindow()
      .onCloseRequested(async (event) => {
        if (capturingStart) return;
        if (popoutTabKey !== null) lastWindow = await isLastWindow().catch(() => true);
        const force = allowClose.current;
        const blocked = !force && hasCloseBlockers();
        const next = await closing(blocked, force);
        if (next !== "leave") event.preventDefault();
        if (blocked) setOpen(true);
        else if (next === "stay") await flushAppStorage();
        else {
          window.dispatchEvent(new Event("pagehide"));
          await Promise.all([flushAppStorage(), releaseTemporaryConnections()]);
          if (next === "picture" && (await startupLeaving())) restartForCapture();
        }
      })
      .then((cleanup) => {
        if (disposed) cleanup();
        else unlisten = cleanup;
      })
      .catch((error) =>
        toast.error(`Schließschutz konnte nicht aktiviert werden: ${String(error)}`),
      );
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
  const closeWindow = () => {
    allowClose.current = true;
    void getCurrentWindow()
      .close()
      .catch((error) => {
        allowClose.current = false;
        toast.error(String(error));
      });
  };
  const saveFiles = async () => {
    setSaving(true);
    try {
      for (const file of dirty) if (!(await saveQueryTabFile(file.id))) return;
      if (!hasCloseBlockers()) {
        closeWindow();
        return;
      }
      toast.success("Dateien der aktiven Verbindung gespeichert");
    } finally {
      setSaving(false);
    }
  };
  const commitStaged = async () => {
    setSaving(true);
    try {
      for (const key of Object.keys(useStagedEdits.getState().tables)) await commitStagedTable(key);
      if (!hasCloseBlockers()) closeWindow();
      else toast.success("Änderungen übernommen");
    } catch (error) {
      if (!isUserCancel(error)) toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Fenster schließen?</DialogTitle>
          <DialogDescription>
            Es gibt ungespeicherte Dateien, offene Transaktionen oder laufende Aufgaben.
            SQL-Entwürfe bleiben in der Arbeitsumgebung erhalten; externe Dateien werden dadurch
            nicht gespeichert.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          <p>
            {files.length} ungespeicherte Dateien · {transactions.length} offene Transaktionen ·{" "}
            {activeTasks} laufende Aufgaben
            {stagedCount > 0 && ` · ${stagedCount} nicht übernommene Änderungen`}
          </p>
          <AnimatePresence initial={false}>
            {files.length > 0 && (
              <motion.ul
                key="presence"
                {...appear("rise")}
                className="max-h-40 space-y-0.5 overflow-y-auto rounded-md border p-2 text-xs"
              >
                {files.map((file) => (
                  <li key={file.id} className="flex min-w-0 gap-2">
                    <span className="truncate font-medium">{file.title}</span>
                    <span className="shrink-0 text-muted-foreground">
                      {connectionName(file.connectionId)}
                      {file.active ? " (aktiv)" : ""}
                    </span>
                  </li>
                ))}
              </motion.ul>
            )}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {files.length > dirty.length && (
              <motion.p key="presence" {...appear("rise")} className="text-muted-foreground">
                Dateien anderer Verbindungen speichern Sie nach einem Wechsel zu dieser Verbindung.
              </motion.p>
            )}
          </AnimatePresence>
          <p className="text-muted-foreground">
            Beim Schließen gehen offene Transaktionen und laufende Ergebnisse möglicherweise
            verloren.
          </p>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setOpen(false);
                useTransactionStore.getState().setPanelOpen(true);
              }}
            >
              Transaktionen prüfen
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setOpen(false);
                useTasksStore.setState({ open: true });
              }}
            >
              Aufgaben prüfen
            </Button>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Abbrechen
          </Button>
          <AnimatePresence initial={false}>
            {dirty.length > 0 && (
              <PresenceButton key="presence" disabled={saving} onClick={() => void saveFiles()}>
                Dateien speichern
              </PresenceButton>
            )}
          </AnimatePresence>
          <AnimatePresence initial={false}>
            {stagedCount > 0 && (
              <PresenceButton key="presence" disabled={saving} onClick={() => void commitStaged()}>
                Übernehmen
              </PresenceButton>
            )}
          </AnimatePresence>
          <Button variant="destructive" disabled={saving} onClick={closeWindow}>
            Trotzdem schließen
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
