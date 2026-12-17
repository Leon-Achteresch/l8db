import { expect, test } from "bun:test";
import { reportScenario } from "../scripts/performance-report";

const storage = new Map<string, string>();
let taskWrites = 0;
let taskBytes = 0;
const localStorageMock = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    if (key === "l8db.tasks") {
      taskWrites++;
      taskBytes += value.length;
    }
    storage.set(key, value);
  },
  removeItem: (key: string) => void storage.delete(key),
};
const windowMock = Object.assign(new EventTarget(), { localStorage: localStorageMock });
Object.defineProperty(globalThis, "window", { value: windowMock, configurable: true });
Object.defineProperty(globalThis, "localStorage", { value: localStorageMock, configurable: true });

const { cancelTask, finishTask, startTask, TASKS_WRITE_DELAY_MS, updateTask, useTasksStore } =
  await import("../src/lib/tasks.ts?perf-tasks-storage");

type StoredTask = { id: string; status: string; progress?: number };

function storedTasks(): StoredTask[] {
  return (
    (JSON.parse(storage.get("l8db.tasks") ?? "{}") as { state?: { tasks?: StoredTask[] } }).state
      ?.tasks ?? []
  );
}

function storedTask(id: string) {
  return storedTasks().find((task) => task.id === id);
}

test("1,000 progress events over 100 finished tasks write the task list a handful of times", async () => {
  for (let index = 0; index < 100; index++) {
    const id = startTask({ title: `Export ORDERS ${index}`, connectionId: "c1", total: 10 });
    updateTask(id, { detail: "x".repeat(1_500) });
    finishTask(id, { rows: Array.from({ length: 50 }, (_, row) => ({ row })) });
  }
  expect(storedTasks()).toHaveLength(100);

  taskWrites = 0;
  taskBytes = 0;
  const id = startTask({ title: "SQL-Skript", connectionId: "c1", total: 1_000 }, async () => true);
  expect(taskWrites).toBe(1);
  expect(storedTask(id)?.status).toBe("running");

  const latencies: number[] = [];
  const started = performance.now();
  for (let event = 0; event < 1_000; event++) {
    const start = performance.now();
    updateTask(id, { progress: event + 1, detail: `Statement ${event + 1} von 1000` });
    latencies.push(performance.now() - start);
    if (event % 250 === 249) await Bun.sleep(TASKS_WRITE_DELAY_MS / 4);
  }
  const progressWrites = taskWrites - 1;
  expect(useTasksStore.getState().tasks[0].progress).toBe(1_000);

  const cancelling = cancelTask(id);
  expect(storedTask(id)?.status).toBe("cancelling");
  await cancelling;

  const beforeFinish = taskWrites;
  finishTask(id, undefined);
  expect(taskWrites).toBe(beforeFinish + 1);
  expect(storedTask(id)?.status).toBe("success");
  expect(storedTask(id)?.progress).toBe(1_000);
  const duration = performance.now() - started;

  await Bun.sleep(TASKS_WRITE_DELAY_MS + 50);
  const totalWrites = taskWrites;
  latencies.sort((left, right) => left - right);
  await reportScenario("tasks-storage-buffered", {
    finishedTasks: 100,
    progressEvents: 1_000,
    durationMs: duration,
    progressWrites,
    totalWrites,
    baselineWrites: 1_002,
    writtenBytes: taskBytes,
    persistedBytes: storage.get("l8db.tasks")?.length ?? 0,
    medianMs: latencies[Math.floor(latencies.length / 2)],
    p95Ms: latencies[Math.ceil(latencies.length * 0.95) - 1],
    limits: { totalWrites: 5 },
  });
  expect(totalWrites).toBeLessThanOrEqual(5);
  expect(storedTasks()).toHaveLength(100);
});

test("a pending progress write never hides a task another window started", () => {
  const id = startTask({ title: "Import ORDERS", connectionId: "c1" });
  updateTask(id, { progress: 1 });
  const other = {
    id: "other-window-task",
    title: "Export SCOTT",
    startedAt: Date.now() + 1,
    status: "running",
    cancellable: true,
    owner: "other-window",
  };
  const value = JSON.stringify({ state: { tasks: [other, ...storedTasks()] }, version: 0 });
  storage.set("l8db.tasks", value);
  window.dispatchEvent(Object.assign(new Event("storage"), { key: "l8db.tasks", newValue: value }));
  expect(useTasksStore.getState().tasks.some((task) => task.id === other.id)).toBe(true);
  window.dispatchEvent(new Event("pagehide"));
  expect(storedTask(other.id)?.status).toBe("running");
  expect(storedTask(id)?.progress).toBe(1);
});
