import { create } from "zustand";
import type { DatabaseKind } from "@/lib/db/providers";

export interface SessionView {
  name: string;
  sql: string;
  columns: string[];
  createdAt: number;
}

const NATIVE_TEMP_VIEW_KINDS = new Set<DatabaseKind>(["sqlite", "duckdb"]);
const EMULATED_KINDS = new Set<DatabaseKind>([
  "postgres",
  "mysql",
  "mssql",
  "oracle",
  "clickhouse",
  "athena",
  "bigquery",
  "snowflake",
]);

export type TemporaryViewMode = "native" | "emulated";

export function temporaryViewMode(kind: DatabaseKind | null | undefined): TemporaryViewMode | null {
  if (!kind) return null;
  if (NATIVE_TEMP_VIEW_KINDS.has(kind)) return "native";
  if (EMULATED_KINDS.has(kind)) return "emulated";
  return null;
}

export function scopeKey(connectionId: string, database: string | null | undefined): string {
  return `${connectionId}\n${database ?? ""}`;
}

interface SessionViewsState {
  views: Record<string, SessionView[]>;
  add: (scope: string, view: SessionView) => void;
  remove: (scope: string, name: string) => void;
  clearConnection: (connectionId: string) => void;
}

const EMPTY: SessionView[] = [];
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const useSessionViewsStore = create<SessionViewsState>()((set) => ({
  views: {},
  add: (scope, view) =>
    set((state) => ({
      views: {
        ...state.views,
        [scope]: [...(state.views[scope] ?? []).filter((v) => !sameName(v.name, view.name)), view],
      },
    })),
  remove: (scope, name) =>
    set((state) => ({
      views: {
        ...state.views,
        [scope]: (state.views[scope] ?? []).filter((v) => !sameName(v.name, name)),
      },
    })),
  clearConnection: (connectionId) =>
    set((state) => ({
      views: Object.fromEntries(
        Object.entries(state.views).filter(([key]) => !key.startsWith(`${connectionId}\n`)),
      ),
    })),
}));

export function sessionViewsFor(
  connectionId: string | null | undefined,
  database: string | null | undefined,
): SessionView[] {
  if (!connectionId) return EMPTY;
  return useSessionViewsStore.getState().views[scopeKey(connectionId, database)] ?? EMPTY;
}

export function useSessionViews(
  connectionId: string | null | undefined,
  database: string | null | undefined,
): SessionView[] {
  return useSessionViewsStore((state) =>
    connectionId ? (state.views[scopeKey(connectionId, database)] ?? EMPTY) : EMPTY,
  );
}
