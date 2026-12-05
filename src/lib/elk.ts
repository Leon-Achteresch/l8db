import ElkConstructor, { type ELK, type ElkNode } from "elkjs/lib/elk-api.js";
import elkWorkerUrl from "elkjs/lib/elk-worker.min.js?url";

export const ELK_IDLE_MS = 30_000;

let elk: ELK | null = null;
let running = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function stop() {
  clearTimeout(idleTimer);
  elk?.terminateWorker();
  elk = null;
}

function release() {
  running--;
  if (running === 0) idleTimer = setTimeout(stop, ELK_IDLE_MS);
}

export async function layoutElk(graph: ElkNode, signal?: AbortSignal): Promise<ElkNode> {
  signal?.throwIfAborted();
  clearTimeout(idleTimer);
  elk ??= new ElkConstructor({ workerUrl: elkWorkerUrl });
  running++;
  const pending = elk.layout(graph);
  if (!signal) return pending.finally(release);
  return new Promise((resolve, reject) => {
    const abort = () => {
      running--;
      if (running === 0) stop();
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    pending.then(
      (laid) => {
        if (signal.aborted) return;
        signal.removeEventListener("abort", abort);
        release();
        resolve(laid);
      },
      (error) => {
        if (signal.aborted) return;
        signal.removeEventListener("abort", abort);
        release();
        reject(error);
      },
    );
  });
}
