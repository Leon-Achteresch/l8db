import type { DashboardVariable, Period } from "@/lib/dashboards/model";

export interface AppData {
  columns: string[];
  rows: Record<string, unknown>[];
  loading: boolean;
  error: string | null;
  truncated: boolean;
}

export type AppFilter = Pick<
  DashboardVariable,
  "name" | "label" | "type" | "options" | "multiple"
> & {
  value: string;
};

export interface AppState {
  filters: AppFilter[];
  period: Period | null;
  page: string;
  pages: { id: string; name: string }[];
  presenting: boolean;
}

export interface AppTheme {
  dark: boolean;
  css: string;
}

export interface AppProgram {
  kind: "react" | "html";
  code: string;
  html: string;
  bodyClass: string;
  bodyStyle: string;
  icons: boolean;
  warnings: string[];
}

export interface AppInit {
  program: AppProgram;
  css: string;
  theme: AppTheme;
  state: AppState;
  data: Record<string, AppData>;
}

export interface AppReport {
  text: string;
  elements: number;
  height: number;
  overflow: string[];
}

export type HostMessage =
  | { type: "data"; name: string; value: AppData }
  | { type: "state"; state: AppState }
  | { type: "theme"; theme: AppTheme }
  | { type: "css"; css: string }
  | { type: "inspect" };

export type AppCall =
  | { method: "setFilter"; name: string; value: string }
  | { method: "setPeriod"; period: string | null }
  | { method: "goToPage"; page: string }
  | { method: "openUrl"; url: string };

export type FrameMessage =
  | { type: "rendered" }
  | { type: "moved" }
  | { type: "error"; message: string; fatal: boolean }
  | { type: "classes"; classes: string[] }
  | { type: "call"; call: AppCall }
  | { type: "report"; report: AppReport };

export const EMPTY_STATE: AppState = {
  filters: [],
  period: null,
  page: "",
  pages: [],
  presenting: false,
};
