import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { safeSetItem } from "@/lib/buffered-storage";
import type { CompareSideSelection } from "@/lib/compare-types";
import { useConnectionsStore } from "@/lib/connections";
import { versioningRepository } from "@/lib/db";
import { useVersioningPanel } from "@/lib/versioning/panel";
import {
  pollRepositoryStatus,
  statusFingerprint,
  VERSIONING_POLL_CLOSED_MS,
  VERSIONING_POLL_OPEN_MS,
} from "@/lib/versioning/poll";
import {
  loadReleases,
  loadRepository,
  readTargets,
  saveTargets,
} from "@/lib/versioning/repository";
import { pendingVersioningCount } from "@/lib/versioning/status";
import { ensureTeamConnection } from "@/lib/versioning/team";
import type {
  DatabaseRelease,
  RepositoryStatus,
  TargetStore,
  VersioningProject,
} from "@/lib/versioning/types";

export function useVersioning() {
  const [repo, setRepo] = useState(() => localStorage.getItem("l8db.versioning.repo") ?? "");
  const [status, setStatus] = useState<RepositoryStatus | null>(null);
  const [project, setProject] = useState<VersioningProject | null>(null);
  const [projectText, setProjectText] = useState<string | null>(null);
  const [releases, setReleases] = useState<DatabaseRelease[]>([]);
  const [targets, setTargets] = useState<TargetStore | null>(null);
  const [branchTargetId, updateBranchTargetId] = useState("");
  const [requestedReleaseId, setRequestedReleaseId] = useState("");
  const [requestedTargetIds, setRequestedTargetIds] = useState<string[]>([]);
  const [requestedRollbackId, setRequestedRollbackId] = useState("");
  const [dirty, updateDirty] = useState(false);
  const dirtyRef = useRef(false);
  const setDirty = useCallback((value: boolean) => {
    dirtyRef.current = value;
    updateDirty(value);
  }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const refreshRevision = useRef(0);
  const fingerprint = useRef<string | null>(null);
  const stale = useRef(true);
  const open = useVersioningPanel(
    (state) => state.open || (state.mode === "tab" && state.tabHost !== null),
  );
  const [message, setMessage] = useState("");
  const refresh = useCallback(
    async (path = repo, known?: RepositoryStatus) => {
      if (dirtyRef.current)
        throw new Error("Ungespeicherten Entwurf zuerst speichern oder verwerfen.");
      const request = ++refreshRevision.current;
      const loaded = await loadRepository(path, known);
      const nextReleases = loaded.project
        ? await loadReleases(loaded.status.repo, loaded.project, undefined, loaded.status.files)
        : [];
      const nextTargets = loaded.project
        ? (await readTargets(loaded.status.repo, loaded.project.id)).store
        : null;
      if (request !== refreshRevision.current || dirtyRef.current) return;
      fingerprint.current = statusFingerprint(loaded.status);
      setRepo(loaded.status.repo);
      safeSetItem(localStorage, "l8db.versioning.repo", loaded.status.repo);
      setStatus(loaded.status);
      setProject(loaded.project);
      setProjectText(loaded.projectText);
      setReleases(nextReleases);
      setTargets(nextTargets);
      updateBranchTargetId(
        loaded.project && loaded.status.branch
          ? (nextTargets?.branches?.[loaded.status.branch]?.targetId ??
              (nextTargets?.teamConfigured
                ? ""
                : localStorage.getItem(
                    `l8db.versioning.branch-target.${loaded.project.id}.${loaded.status.branch}`,
                  )) ??
              "")
          : "",
      );
    },
    [repo],
  );
  useEffect(() => {
    if (!repo || busy || dirty) {
      stale.current = true;
      return;
    }
    let active = true;
    let loading = false;
    let ticks = 0;
    const check = async (force: boolean) => {
      if (
        loading ||
        document.visibilityState === "hidden" ||
        document.documentElement.hasAttribute("data-user-idle")
      )
        return;
      loading = true;
      try {
        const full = force || fingerprint.current === null;
        if (full) ticks = 0;
        let reloaded = true;
        if (full) await refresh();
        else
          reloaded = await pollRepositoryStatus(repo, fingerprint.current, (status) =>
            refresh(repo, status),
          );
        if (full) stale.current = false;
        if (reloaded && active) setStatusError(null);
      } catch (cause) {
        fingerprint.current = null;
        if (active) setStatusError(String(cause));
      } finally {
        loading = false;
      }
    };
    void check(stale.current);
    const interval = window.setInterval(
      () => void check(++ticks % 4 === 0),
      open ? VERSIONING_POLL_OPEN_MS : VERSIONING_POLL_CLOSED_MS,
    );
    const focus = () => void check(true);
    window.addEventListener("focus", focus);
    return () => {
      active = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", focus);
    };
  }, [repo, busy, dirty, open, refresh]);
  useEffect(() => {
    useVersioningPanel
      .getState()
      .setAttention(
        pendingVersioningCount(status, releases, targets, dirty),
        Boolean(error || statusError),
      );
  }, [status, releases, targets, dirty, error, statusError]);
  useEffect(() => {
    useVersioningPanel.setState({ branch: status?.repo === repo ? status.branch : null });
    return () => useVersioningPanel.setState({ branch: null });
  }, [status, repo]);
  const run = async (action: () => Promise<void>, success?: string) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      if (success) {
        setMessage(success);
        toast.success(success);
      }
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  };
  const git = async (
    action: "branch" | "checkout" | "commit",
    name: string,
    paths?: string[],
    revision?: string,
  ) => {
    if (dirty) throw new Error("Ungespeicherten Entwurf zuerst speichern oder verwerfen.");
    await versioningRepository({ action, repo, name, paths, revision });
    await refresh();
  };
  const setBranchTargetId = async (id: string) => {
    if (!project || !status?.branch) return;
    const { store, text } = await readTargets(repo, project.id);
    const target = store.targets.find((target) => target.id === id && !target.production);
    if (!target) throw new Error("Eine Development-Umgebung zuordnen.");
    store.branches ??= {};
    store.branches[status.branch] = { ...store.branches[status.branch], targetId: id };
    await saveTargets(repo, store, text);
    await refresh();
  };
  const setDevelopmentSource = async (source: CompareSideSelection) => {
    if (!project || !status?.branch) return;
    const connection = useConnectionsStore
      .getState()
      .connections.find((entry) => entry.id === source.connectionId);
    if (!connection || connection.kind !== project.kind || !source.schema)
      throw new Error("Passende Entwicklungsverbindung und Schema auswählen.");
    const { store, text } = await readTargets(repo, project.id);
    const connectionRef = ensureTeamConnection(store, connection);
    store.branches ??= {};
    store.branches[status.branch] = {
      ...store.branches[status.branch],
      source: { connectionRef, database: source.database, schema: source.schema },
    };
    await saveTargets(repo, store, text);
    await refresh();
  };
  return {
    repo,
    dirty,
    setDirty,
    setRepo,
    status,
    project,
    projectText,
    releases,
    targets,
    branchTargetId,
    setBranchTargetId,
    setDevelopmentSource,
    requestedReleaseId,
    setRequestedReleaseId,
    requestedTargetIds,
    setRequestedTargetIds,
    requestedRollbackId,
    setRequestedRollbackId,
    busy,
    error: error ?? statusError,
    message,
    setMessage,
    refresh,
    run,
    git,
  };
}

export type VersioningWorkspace = ReturnType<typeof useVersioning>;
