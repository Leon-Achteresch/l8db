import type { AiProfile } from "@/lib/db/ai";
import {
  buildProblemPayload,
  PROBLEM_SYSTEM_PROMPT,
  type ProblemContext,
  parseProblemVerdict,
} from "./context";
import type { ProblemSignal } from "./detector";
import type { ProblemReportEntry } from "./settings";

export const PROBLEM_COOLDOWN_MS = 10 * 60_000;
export const PROBLEM_SEEN_LIMIT = 50;
const MAX_TOKENS = 2000;

export interface ProblemCompletion {
  text: string;
  model: string;
  input: number;
  output: number;
}

export interface ProblemReporterDeps {
  now: () => number;
  id: () => string;
  enabled: (kind: ProblemSignal["kind"]) => boolean;
  profile: () => AiProfile | null;
  context: (signal: ProblemSignal<string>) => Omit<ProblemContext, "signal" | "now">;
  complete: (
    profile: AiProfile,
    system: string,
    payload: string,
    maxTokens: number,
    signal: AbortSignal,
  ) => Promise<ProblemCompletion>;
  submit: (title: string, body: string, kind: string) => Promise<string>;
  record: (entry: ProblemReportEntry) => void;
}

export function createProblemReporter(deps: ProblemReporterDeps) {
  const seen = new Set<string>();
  let lastRun = Number.NEGATIVE_INFINITY;
  let running: AbortController | null = null;

  return {
    get busy() {
      return running !== null;
    },
    get remembered() {
      return seen.size;
    },
    cancel() {
      running?.abort();
    },
    async handle(signal: ProblemSignal<string>, signature: string): Promise<boolean> {
      const now = deps.now();
      const key = `${signal.kind}:${signature}`;
      if (running || now - lastRun < PROBLEM_COOLDOWN_MS || seen.has(key)) return false;
      if (!deps.enabled(signal.kind)) return false;
      const profile = deps.profile();
      if (!profile) return false;
      if (seen.size >= PROBLEM_SEEN_LIMIT) seen.clear();
      seen.add(key);
      lastRun = now;
      const abort = new AbortController();
      running = abort;
      const entry: ProblemReportEntry = {
        id: deps.id(),
        at: Date.now(),
        kind: signal.kind,
        outcome: "failed",
        detail: "",
        provider: profile.provider,
        model: profile.model,
        payload: "",
        input: 0,
        output: 0,
      };
      try {
        entry.payload = buildProblemPayload({ ...deps.context(signal), signal, now });
        const answer = await deps.complete(
          profile,
          PROBLEM_SYSTEM_PROMPT,
          entry.payload,
          MAX_TOKENS,
          abort.signal,
        );
        entry.model = answer.model || entry.model;
        entry.input = answer.input;
        entry.output = answer.output;
        if (abort.signal.aborted) throw new Error("Abgebrochen");
        const verdict = parseProblemVerdict(answer.text);
        if (!verdict) throw new Error("KI-Antwort nicht lesbar");
        if (!verdict.report) {
          entry.outcome = "dismissed";
          entry.detail = verdict.reason;
        } else {
          if (!deps.enabled(signal.kind)) throw new Error("Abgebrochen");
          entry.detail = await deps.submit(verdict.title, verdict.body, signal.kind);
          entry.outcome = "reported";
        }
      } catch (error) {
        entry.detail = String(error instanceof Error ? error.message : error).slice(0, 300);
        seen.delete(key);
      } finally {
        running = null;
      }
      deps.record(entry);
      return entry.outcome === "reported";
    },
  };
}
