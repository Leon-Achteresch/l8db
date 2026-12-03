import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createSafeJsonStorage } from "@/lib/buffered-storage";
import { syncAcrossWindows } from "@/lib/window-sync";
import type { ProblemKind } from "./detector";

export type ProblemOutcome = "reported" | "dismissed" | "failed";

export interface ProblemReportEntry {
  id: string;
  at: number;
  kind: ProblemKind;
  outcome: ProblemOutcome;
  detail: string;
  provider: string;
  model: string;
  payload: string;
  input: number;
  output: number;
}

export interface ProblemReportSettings {
  enabled: boolean;
  profileId: string;
  model: string;
  modelProfileId: string;
  labels: boolean;
  signals: Record<ProblemKind, boolean>;
  history: ProblemReportEntry[];
}

export const PROBLEM_HISTORY_LIMIT = 20;
export const PROBLEM_PAYLOAD_LIMIT = 3000;

export const PROBLEM_REPORT_DEFAULTS: ProblemReportSettings = {
  enabled: false,
  profileId: "",
  model: "",
  modelProfileId: "",
  labels: false,
  signals: { error: true, "dead-click": true, "rage-click": true },
  history: [],
};

interface ProblemReportState extends ProblemReportSettings {
  update: (patch: Partial<Omit<ProblemReportSettings, "history">>) => void;
  record: (entry: ProblemReportEntry) => void;
  clearHistory: () => void;
}

const text = (value: unknown, limit: number) =>
  typeof value === "string" ? value.slice(0, limit) : "";
const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
const KINDS: ProblemKind[] = ["error", "dead-click", "rage-click"];
const OUTCOMES: ProblemOutcome[] = ["reported", "dismissed", "failed"];

function cleanEntry(value: unknown): ProblemReportEntry | null {
  if (!value || typeof value !== "object") return null;
  const entry = value as Record<string, unknown>;
  const kind = KINDS.find((known) => known === entry.kind);
  const outcome = OUTCOMES.find((known) => known === entry.outcome);
  if (!kind || !outcome || typeof entry.id !== "string") return null;
  return {
    id: entry.id.slice(0, 64),
    at: count(entry.at),
    kind,
    outcome,
    detail: text(entry.detail, 300),
    provider: text(entry.provider, 40),
    model: text(entry.model, 120),
    payload: text(entry.payload, PROBLEM_PAYLOAD_LIMIT),
    input: count(entry.input),
    output: count(entry.output),
  };
}

export const useProblemReports = create<ProblemReportState>()(
  persist(
    (set) => ({
      ...PROBLEM_REPORT_DEFAULTS,
      update: (patch) => set(patch),
      record: (entry) =>
        set((state) => {
          const clean = cleanEntry(entry);
          return clean
            ? { history: [clean, ...state.history].slice(0, PROBLEM_HISTORY_LIMIT) }
            : state;
        }),
      clearHistory: () => set({ history: [] }),
    }),
    {
      name: "l8db.problem-reports",
      storage: createSafeJsonStorage(),
      version: 1,
      partialize: ({ enabled, profileId, model, modelProfileId, labels, signals, history }) => ({
        enabled,
        profileId,
        model,
        modelProfileId,
        labels,
        signals,
        history,
      }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<ProblemReportSettings>;
        const signals = (saved.signals ?? {}) as Partial<Record<ProblemKind, unknown>>;
        return {
          ...current,
          enabled: saved.enabled === true,
          profileId: text(saved.profileId, 64),
          model: text(saved.model, 120),
          modelProfileId: text(saved.modelProfileId, 64),
          labels: saved.labels === true,
          signals: {
            error: signals.error !== false,
            "dead-click": signals["dead-click"] !== false,
            "rage-click": signals["rage-click"] !== false,
          },
          history: Array.isArray(saved.history)
            ? saved.history
                .map(cleanEntry)
                .filter((entry): entry is ProblemReportEntry => entry !== null)
                .slice(0, PROBLEM_HISTORY_LIMIT)
            : [],
        };
      },
    },
  ),
);

syncAcrossWindows("l8db.problem-reports", () => void useProblemReports.persist.rehydrate());
