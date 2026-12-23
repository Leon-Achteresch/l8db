import type { SqlMarker } from "../sql-diagnostics/markers";
import { lintPlsql } from "../sql-diagnostics/plsql-lint";
import { type SqlFoldRange, sqlFoldingRanges } from "../sql-folding";
import { modelText } from "./model-text";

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

interface AnalysisJob {
  id: number;
  kind: AnalysisKind;
  text: string;
  stale: () => boolean;
  resolve: (result: unknown) => void;
}

const isNeverStale = () => false;

let analysisWorker: Worker | null = null;
let nextAnalysisId = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let activeJob: AnalysisJob | null = null;
let waitingJobs: AnalysisJob[] = [];

function endWhenIdle() {
  clearTimeout(idleTimer);
  if (!analysisWorker) return;
  idleTimer = setTimeout(() => {
    analysisWorker?.terminate();
    analysisWorker = null;
  }, SQL_ANALYSIS_IDLE_MS);
}

function runNextJob() {
  while (!activeJob) {
    const job = waitingJobs.shift();
    if (!job) return endWhenIdle();
    if (job.stale()) {
      job.resolve(null);
      continue;
    }
    clearTimeout(idleTimer);
    try {
      analysisWorker ??= startWorker();
      activeJob = job;
      analysisWorker.postMessage({ id: job.id, kind: job.kind, text: job.text });
    } catch {
      activeJob = null;
      job.resolve(analyze(job.kind, job.text));
    }
  }
}

function startWorker(): Worker {
  const worker = new Worker(new URL("./sql-analysis-worker.ts", import.meta.url), {
    type: "module",
  });
  worker.onmessage = (event: MessageEvent<{ id: number; result: unknown }>) => {
    const job = activeJob;
    if (job?.id !== event.data.id) return;
    activeJob = null;
    job.resolve(event.data.result);
    runNextJob();
  };
  worker.onerror = () => {
    if (analysisWorker !== worker) return;
    worker.terminate();
    analysisWorker = null;
    const failed = activeJob ? [activeJob, ...waitingJobs] : waitingJobs;
    activeJob = null;
    waitingJobs = [];
    for (const job of failed) job.resolve(job.stale() ? null : analyze(job.kind, job.text));
  };
  return worker;
}

function analyzeUnlessStale<K extends AnalysisKind>(
  kind: K,
  text: string,
  stale: () => boolean,
): Analyses[K] | Promise<Analyses[K] | null> {
  if (text.length < SQL_WORKER_MIN_CHARS || typeof Worker === "undefined")
    return analyze(kind, text);
  return new Promise((resolve) => {
    waitingJobs.push({
      id: ++nextAnalysisId,
      kind,
      text,
      stale,
      resolve: (result) => resolve(result as Analyses[K] | null),
    });
    runNextJob();
  });
}

export function analyzeSql<K extends AnalysisKind>(
  kind: K,
  text: string,
): Analyses[K] | Promise<Analyses[K]> {
  return analyzeUnlessStale(kind, text, isNeverStale) as Analyses[K] | Promise<Analyses[K]>;
}

export function lintPlsqlModel(model: AnalyzedModel): SqlMarker[] | Promise<SqlMarker[] | null> {
  const version = model.getVersionId();
  const stale = () => model.isDisposed() || model.getVersionId() !== version;
  const markers = analyzeUnlessStale("lint", modelText(model), stale);
  if (!(markers instanceof Promise)) return markers;
  return markers.then((result) => (stale() ? null : result));
}

export function foldSqlModel(
  model: Pick<AnalyzedModel, "getValue" | "getVersionId">,
  token: { isCancellationRequested: boolean },
): SqlFoldRange[] | null | Promise<SqlFoldRange[] | null> {
  const stale = () => token.isCancellationRequested;
  if (stale()) return null;
  const ranges = analyzeUnlessStale("fold", modelText(model), stale);
  if (!(ranges instanceof Promise)) return ranges;
  return ranges.then((result) => (stale() ? null : result));
}
