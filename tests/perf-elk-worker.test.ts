import { afterEach, expect, jest, mock, test } from "bun:test";
import type { ElkNode } from "elkjs/lib/elk-api.js";

type Request = { graph: ElkNode; resolve: (laid: ElkNode) => void; reject: (error: Error) => void };

const workers: FakeElk[] = [];
let autoResolve = false;

class FakeElk {
  requests: Request[] = [];
  terminated = false;
  constructor() {
    workers.push(this);
  }
  layout(graph: ElkNode) {
    return new Promise<ElkNode>((resolve, reject) => {
      if (autoResolve) queueMicrotask(() => resolve({ ...graph, x: 1 }));
      else this.requests.push({ graph, resolve, reject });
    });
  }
  terminateWorker() {
    this.terminated = true;
  }
}

mock.module("elkjs/lib/elk-api.js", () => ({ default: FakeElk }));
mock.module("elkjs/lib/elk-worker.min.js?url", () => ({ default: "elk-worker.js" }));

const { ELK_IDLE_MS, layoutElk } = await import("@/lib/elk");

const alive = () => workers.filter((worker) => !worker.terminated).length;
const graph = (id: string): ElkNode => ({ id, children: [] });
const flush = () => new Promise((resolve) => setImmediate(resolve));

afterEach(() => {
  jest.useRealTimers();
  autoResolve = false;
});

test("starts no worker before the first layout and shares one worker", async () => {
  expect(workers).toHaveLength(0);
  jest.useFakeTimers();
  const layouts = ["plan", "step", "er"].map((id) => layoutElk(graph(id)));
  expect(workers).toHaveLength(1);
  for (const request of workers[0].requests) request.resolve({ ...request.graph, x: 5 });
  expect((await Promise.all(layouts)).map((laid) => laid.id)).toEqual(["plan", "step", "er"]);
  jest.advanceTimersByTime(ELK_IDLE_MS - 1);
  expect(alive()).toBe(1);
  jest.advanceTimersByTime(1);
  expect(alive()).toBe(0);
  const next = layoutElk(graph("again"));
  expect(workers).toHaveLength(2);
  workers[1].requests[0].resolve(graph("again"));
  await next;
  jest.advanceTimersByTime(ELK_IDLE_MS);
  expect(alive()).toBe(0);
});

test("idle shutdown waits for every running layout", async () => {
  jest.useFakeTimers();
  const first = layoutElk(graph("first"));
  const second = layoutElk(graph("second"));
  const worker = workers.at(-1) as FakeElk;
  worker.requests[0].resolve(graph("first"));
  await first;
  jest.advanceTimersByTime(ELK_IDLE_MS * 2);
  expect(worker.terminated).toBe(false);
  worker.requests[1].resolve(graph("second"));
  await second;
  jest.advanceTimersByTime(ELK_IDLE_MS);
  expect(worker.terminated).toBe(true);
});

test("aborted layouts reject at once and stop the worker only when it is otherwise idle", async () => {
  jest.useFakeTimers();
  const created = workers.length;
  const early = new AbortController();
  early.abort();
  await expect(layoutElk(graph("early"), early.signal)).rejects.toThrow();
  expect(workers).toHaveLength(created);

  const stale = new AbortController();
  const sole = layoutElk(graph("sole"), stale.signal);
  const worker = workers.at(-1) as FakeElk;
  stale.abort();
  await expect(sole).rejects.toMatchObject({ name: "AbortError" });
  expect(worker.terminated).toBe(true);
  worker.requests[0].resolve(graph("sole"));
  await flush();

  const shared = new AbortController();
  const kept = layoutElk(graph("kept"));
  const dropped = layoutElk(graph("dropped"), shared.signal);
  const current = workers.at(-1) as FakeElk;
  expect(current).not.toBe(worker);
  shared.abort();
  await expect(dropped).rejects.toMatchObject({ name: "AbortError" });
  expect(current.terminated).toBe(false);
  current.requests[0].resolve(graph("kept"));
  current.requests[1].resolve(graph("dropped"));
  await expect(kept).resolves.toMatchObject({ id: "kept" });

  const late = new AbortController();
  const done = layoutElk(graph("done"), late.signal);
  current.requests[2].resolve(graph("done"));
  await expect(done).resolves.toMatchObject({ id: "done" });
  late.abort();
  expect(current.terminated).toBe(false);
  jest.advanceTimersByTime(ELK_IDLE_MS);
  expect(current.terminated).toBe(true);
});

test("many layouts keep one worker, bounded listeners and low overhead", async () => {
  autoResolve = true;
  const created = workers.length;
  const controller = new AbortController();
  let listeners = 0;
  const add = controller.signal.addEventListener.bind(controller.signal);
  const remove = controller.signal.removeEventListener.bind(controller.signal);
  controller.signal.addEventListener = (...args: Parameters<typeof add>) => {
    listeners++;
    add(...args);
  };
  controller.signal.removeEventListener = (...args: Parameters<typeof remove>) => {
    listeners--;
    remove(...args);
  };
  const times: number[] = [];
  for (let index = 0; index < 2_000; index++) {
    const begin = performance.now();
    await layoutElk(graph(`g${index}`), index % 2 ? controller.signal : undefined);
    times.push(performance.now() - begin);
  }
  await Promise.all(Array.from({ length: 200 }, (_, index) => layoutElk(graph(`p${index}`))));
  times.sort((a, b) => a - b);
  const median = times[1_000];
  const p95 = times[1_900];
  console.log(
    `elk-worker layouts=2200 workers=${workers.length - created} alive=${alive()} listeners=${listeners} overhead-ms median=${median.toFixed(4)} p95=${p95.toFixed(4)}`,
  );
  expect(workers.length - created).toBe(1);
  expect(alive()).toBe(1);
  expect(listeners).toBe(0);
  expect(median).toBeLessThan(0.1);
  expect(p95).toBeLessThan(0.5);
});
