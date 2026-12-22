import { create } from "zustand";
import { persist, type StorageValue } from "zustand/middleware";
import {
  createBufferedJsonStorage,
  createQuotaSafeStorage,
  reportStorageFailure,
} from "@/lib/buffered-storage";
import { isMainWindow } from "@/lib/window-role";
import { syncAcrossWindows } from "@/lib/window-sync";

export type TaskStatus =
  "running" | "cancelling" | "success" | "error" | "cancelled" | "interrupted";

export interface AppTask {
  id: string;
  title: string;
  connectionId?: string;
  connectionName?: string;
  database?: string | null;
  startedAt: number;
  finishedAt?: number;
  status: TaskStatus;
  progress?: number;
  total?: number;
  detail?: string;
  error?: string;
  result?: unknown;
  cancellable: boolean;
  owner?: string;
  tabId?: string;
  txId?: string;
  cancelledAt?: number;
  forceAt?: number;
  stuck?: StuckReason;
}

export type StuckReason = "privileges" | "transaction" | "unresponsive";

interface TasksState {
  tasks: AppTask[];
  open: boolean;
}

export function isTaskActive(task: Pick<AppTask, "status">) {
  return task.status === "running" || task.status === "cancelling";
}

export function isQueryTask(task: Pick<AppTask, "title">): boolean {
  return task.title === "SQL-Abfrage" || task.title === "SQL-Skript";
}

const PERSISTED_TEXT_LIMIT = 2000;

function clip(text: string | undefined) {
  return text && text.length > PERSISTED_TEXT_LIMIT
    ? `${text.slice(0, PERSISTED_TEXT_LIMIT)}…`
    : text;
}

export const TASK_OWNER = crypto.randomUUID();

export function isOwnTask(task: Pick<AppTask, "owner">) {
  return task.owner === TASK_OWNER;
}

let hydrated = false;
let incoming: Partial<TasksState> | undefined;

export function mergeTasks(saved: AppTask[], current: AppTask[], initial: boolean, main: boolean) {
  const own = current.filter(isOwnTask);
  const ids = new Set(own.map((task) => task.id));
  const others = saved
    .filter((task) => !isOwnTask(task) && !ids.has(task.id))
    .map((task) =>
      isTaskActive(task) && (main || task.owner === undefined) && initial
        ? {
            ...task,
            status: "interrupted" as const,
            cancellable: false,
            detail: "App wurde beendet. Serverzustand vor erneutem Ausführen prüfen.",
          }
        : { ...task, cancellable: false },
    );
  return [...own, ...others].sort((a, b) => b.startedAt - a.startedAt);
}

export const TASKS_WRITE_DELAY_MS = 500;

type PersistedTasks = Pick<TasksState, "tasks">;

const quotaSafeTasks = createQuotaSafeStorage("tasks") as Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
>;

const tasksStorage = createBufferedJsonStorage<PersistedTasks>(
  () => quotaSafeTasks,
  TASKS_WRITE_DELAY_MS,
  (value): StorageValue<PersistedTasks> => ({
    ...value,
    state: {
      tasks: useTasksStore.getState().tasks.map(({ result: _result, ...task }) => ({
        ...task,
        detail: clip(task.detail),
        error: clip(task.error),
      })),
    },
  }),
);

export function flushTasks() {
  try {
    tasksStorage.flush();
  } catch (error) {
    reportStorageFailure("l8db.tasks", error);
  }
}

export const useTasksStore = create<TasksState>()(
  persist((): TasksState => ({ tasks: [], open: false }), {
    name: "l8db.tasks",
    storage: tasksStorage,
    partialize: (state): PersistedTasks => ({ tasks: state.tasks }),
    merge: (saved, current) => {
      const initial = !hydrated;
      hydrated = true;
      return {
        ...current,
        tasks: mergeTasks(
          (incoming ?? (saved as Partial<TasksState> | undefined))?.tasks ?? [],
          current.tasks,
          initial,
          isMainWindow,
        ),
      };
    },
  }),
);

syncAcrossWindows("l8db.tasks", (value) => {
  try {
    incoming = (JSON.parse(value ?? "null") as { state?: Partial<TasksState> } | null)?.state ?? {};
  } catch {
    return;
  }
  try {
    void useTasksStore.persist.rehydrate();
  } finally {
    incoming = undefined;
  }
});

const cancellations = new Map<string, () => Promise<boolean | void>>();

export function startTask(
  input: Pick<AppTask, "title" | "connectionId" | "connectionName" | "database" | "txId"> & {
    id?: string;
    total?: number;
  },
  cancel?: () => Promise<boolean | void>,
): string {
  const id = input.id ?? crypto.randomUUID();
  if (useTasksStore.getState().tasks.some((task) => task.id === id && isTaskActive(task))) {
    throw new Error("Aufgabe läuft bereits.");
  }
  if (cancel) cancellations.set(id, cancel);
  useTasksStore.setState((state) => ({
    tasks: [
      {
        ...input,
        id,
        startedAt: Date.now(),
        status: "running",
        cancellable: Boolean(cancel),
        owner: TASK_OWNER,
      },
      ...state.tasks.filter((task) => task.id !== id && isTaskActive(task)),
      ...state.tasks.filter((task) => task.id !== id && !isTaskActive(task)).slice(0, 99),
    ],
  }));
  flushTasks();
  return id;
}

export function updateTask(id: string, patch: Partial<AppTask>) {
  useTasksStore.setState((state) => ({
    tasks: state.tasks.map((task) => (task.id === id ? { ...task, ...patch, id } : task)),
  }));
}

export function finishTask(id: string, result?: unknown, error?: unknown) {
  cancellations.delete(id);
  const message =
    error == null ? undefined : error instanceof Error ? error.message : String(error);
  const cancelled = Boolean(
    message &&
      (/vom Server abgebrochen|bevor sie gestartet|vom Benutzer abgebrochen|zwischen den Statements abgebrochen|reagierte nicht auf den Abbruch/i.test(
        message,
      ) ||
        (/Abfrage( wurde)? abgebrochen/i.test(message) &&
          !/Query-Timeout|nicht bestätigt/.test(message))),
  );
  const preview =
    result && typeof result === "object" && "rows" in result && Array.isArray(result.rows)
      ? {
          ...result,
          rows: result.rows.slice(0, 20),
          preview: result.rows.length > 20 ? `20 von ${result.rows.length} Zeilen` : undefined,
        }
      : typeof result === "string"
        ? result.slice(0, 20000)
        : result;
  updateTask(id, {
    status: message ? (cancelled ? "cancelled" : "error") : "success",
    finishedAt: Date.now(),
    cancellable: false,
    error: message,
    result: preview,
  });
  flushTasks();
}

export async function cancelTask(id: string) {
  const cancel = cancellations.get(id);
  if (!cancel || !useTasksStore.getState().tasks.find((task) => task.id === id)?.cancellable)
    return;
  updateTask(id, {
    status: "cancelling",
    cancelledAt: Date.now(),
    detail: "Abbruch angefordert; Serverabschluss wird abgewartet.",
  });
  flushTasks();
  try {
    const accepted = await cancel();
    const task = useTasksStore.getState().tasks.find((entry) => entry.id === id);
    if (accepted === false && task && isTaskActive(task)) {
      updateTask(id, {
        status: "running",
        cancelledAt: undefined,
        forceAt: undefined,
        detail:
          "Aufgabe ist noch nicht gestartet oder bereits abgeschlossen. Bei Bedarf erneut abbrechen.",
      });
      flushTasks();
    }
  } catch (error) {
    const task = useTasksStore.getState().tasks.find((entry) => entry.id === id);
    if (task && isTaskActive(task)) {
      updateTask(id, {
        status: "running",
        cancelledAt: undefined,
        forceAt: undefined,
        detail: String(error),
      });
      flushTasks();
    }
    throw error;
  }
}

export function clearFinishedTasks() {
  useTasksStore.setState((state) => ({ tasks: state.tasks.filter(isTaskActive) }));
}
