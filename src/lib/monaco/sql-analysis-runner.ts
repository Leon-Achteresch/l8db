import type { SqlMarker } from "../sql-diagnostics/markers";
import { lintPlsql } from "../sql-diagnostics/plsql-lint";
import { type SqlFoldRange, sqlFoldingRanges } from "../sql-folding";

export const SQL_WORKER_MIN_CHARS = 200_000;
export const SQL_ANALYSIS_IDLE_MS = 30_000;

interface Analyses {
  lint: SqlMarker[];
  fold: SqlFoldRange[];
}

type AnalysisKind = keyof Analyses;

export interface AnalyzedModel {
  getValue(): string;
  getVersionId(): number;
  isDisposed(): boolean;
}

function analyze<K extends AnalysisKind>(kind: K, text: string): Analyses[K] {
  return (kind === "lint" ? lintPlsql(text) : sqlFoldingRanges(text)) as Analyses[K];
}

let analysisWorker: Worker | null = null;
let nextAnalysisId = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
const pendingAnalyses = new Map<
  number,
  { resolve: (result: unknown) => void; fallback: () => void }
>();

function endWhenIdle(worker: Worker) {
  if (pendingAnalyses.size > 0) return;
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (analysisWorker !== worker || pendingAnalyses.size > 0) return;
    worker.terminate();
    analysisWorker = null;
  }, SQL_ANALYSIS_IDLE_MS);
}

function startWorker(): Worker {
  const worker = new Worker(new URL("./sql-analysis-worker.ts", import.meta.url), {
    type: "module",
  });
  worker.onmessage = (event: MessageEvent<{ id: number; result: unknown }>) => {
    const pending = pendingAnalyses.get(event.data.id);
    if (!pending) return;
    pendingAnalyses.delete(event.data.id);
    pending.resolve(event.data.result);
    endWhenIdle(worker);
  };
  worker.onerror = () => {
    if (analysisWorker !== worker) return;
    worker.terminate();
    analysisWorker = null;
    const failed = [...pendingAnalyses.values()];
    pendingAnalyses.clear();
    for (const pending of failed) pending.fallback();
  };
  return worker;
}

export function analyzeSql<K extends AnalysisKind>(
  kind: K,
  text: string,
): Analyses[K] | Promise<Analyses[K]> {
  if (text.length < SQL_WORKER_MIN_CHARS || typeof Worker === "undefined")
    return analyze(kind, text);
  clearTimeout(idleTimer);
  let worker: Worker;
  try {
    analysisWorker ??= startWorker();
    worker = analysisWorker;
  } catch {
    return analyze(kind, text);
  }
  const id = ++nextAnalysisId;
  return new Promise((resolve) => {
    pendingAnalyses.set(id, {
      resolve: (result) => resolve(result as Analyses[K]),
      fallback: () => resolve(analyze(kind, text)),
    });
    try {
      worker.postMessage({ id, kind, text });
    } catch {
      pendingAnalyses.delete(id);
      resolve(analyze(kind, text));
      endWhenIdle(worker);
    }
  });
}

export function lintPlsqlModel(model: AnalyzedModel): SqlMarker[] | Promise<SqlMarker[] | null> {
  const version = model.getVersionId();
  const markers = analyzeSql("lint", model.getValue());
  if (!(markers instanceof Promise)) return markers;
  return markers.then((result) =>
    model.isDisposed() || model.getVersionId() !== version ? null : result,
  );
}

export function foldSqlModel(
  model: Pick<AnalyzedModel, "getValue">,
  token: { isCancellationRequested: boolean },
): SqlFoldRange[] | null | Promise<SqlFoldRange[] | null> {
  if (token.isCancellationRequested) return null;
  const ranges = analyzeSql("fold", model.getValue());
  if (!(ranges instanceof Promise)) return ranges;
  return ranges.then((result) => (token.isCancellationRequested ? null : result));
}
