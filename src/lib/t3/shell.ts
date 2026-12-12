import { useEffect, useRef, useState } from "react";
import {
  type T3Project,
  type T3ShellEvent,
  type T3ThreadSummary,
  t3OlderThreads,
  t3Unwatch,
  t3WatchShell,
} from "@/lib/db/t3";

export const T3_MAX_THREADS = 2000;

export interface T3Shell {
  ready: boolean;
  projects: T3Project[];
  threads: T3ThreadSummary[];
  older: { settledAt: string; threadId?: string } | null;
}

export const EMPTY_T3_SHELL: T3Shell = { ready: false, projects: [], threads: [], older: null };

function sortThreads(threads: T3ThreadSummary[]) {
  return threads
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        Number(b.waiting) - Number(a.waiting) ||
        Number(b.running) - Number(a.running) ||
        b.updatedAt.localeCompare(a.updatedAt),
    )
    .slice(0, T3_MAX_THREADS);
}

function upsertProjects(current: T3Project[], next: T3Project[]) {
  const map = new Map(current.map((project) => [project.id, project]));
  for (const project of next) map.set(project.id, project);
  return [...map.values()].sort((a, b) => a.title.localeCompare(b.title));
}

export function applyT3Shell(state: T3Shell, event: T3ShellEvent): T3Shell {
  switch (event.kind) {
    case "snapshot":
      return {
        ready: true,
        projects: upsertProjects([], event.projects),
        threads: sortThreads([...event.threads]),
        older: event.older ? { settledAt: event.older } : null,
      };
    case "projects":
      return { ...state, projects: upsertProjects(state.projects, event.projects) };
    case "projectRemoved":
      return { ...state, projects: state.projects.filter((project) => project.id !== event.id) };
    case "thread":
      return {
        ...state,
        threads: sortThreads([
          ...state.threads.filter((thread) => thread.id !== event.thread.id),
          event.thread,
        ]),
      };
    case "removed":
      return { ...state, threads: state.threads.filter((thread) => thread.id !== event.id) };
    default:
      return state;
  }
}

export function appendOlderT3Threads(state: T3Shell, threads: T3ThreadSummary[]): T3Shell {
  const known = new Set(state.threads.map((thread) => thread.id));
  return {
    ...state,
    threads: sortThreads([...state.threads, ...threads.filter((thread) => !known.has(thread.id))]),
  };
}

let watchCounter = 0;

export function useT3Shell(active: boolean) {
  const [shell, setShell] = useState<T3Shell>(EMPTY_T3_SHELL);
  const [error, setError] = useState("");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const failures = useRef(0);
  useEffect(() => {
    if (!active) return;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const watchId = `t3-shell-${++watchCounter}-${attempt}`;
    void t3WatchShell(watchId, (event) => {
      if (!live) return;
      if (event.kind === "resync") {
        void t3Unwatch(watchId);
        setAttempt((value) => value + 1);
        return;
      }
      failures.current = 0;
      setError("");
      setShell((state) => applyT3Shell(state, event));
    })
      .then(() => {
        if (live) setError("Verbindung zu T3 Code beendet.");
      })
      .catch((reason) => {
        if (!live) return;
        setError(String(reason));
        failures.current += 1;
        if (failures.current <= 5)
          retry = setTimeout(() => setAttempt((value) => value + 1), 1500 * failures.current);
      });
    return () => {
      live = false;
      if (retry) clearTimeout(retry);
      void t3Unwatch(watchId).catch(() => undefined);
    };
  }, [active, attempt]);
  const loadOlder = async () => {
    if (!shell.older || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await t3OlderThreads(shell.older.settledAt, shell.older.threadId);
      setShell((state) => ({
        ...appendOlderT3Threads(state, page.threads),
        older: page.more && page.next ? page.next : null,
      }));
    } catch (reason) {
      setError(String(reason));
    } finally {
      setLoadingOlder(false);
    }
  };
  return {
    shell,
    error,
    loadingOlder,
    loadOlder,
    retry: () => {
      failures.current = 0;
      setAttempt((value) => value + 1);
    },
  };
}
