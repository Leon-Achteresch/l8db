import { lazy } from "@/lib/lazy";

export const ViewDefinitionPanel = lazy(() =>
  import("@/features/table/view-definition-panel").then((module) => ({
    default: module.ViewDefinitionPanel,
  })),
);
export const TableHistoryPanel = lazy(() =>
  import("@/features/table/table-history-panel").then((module) => ({
    default: module.TableHistoryPanel,
  })),
);
export const TablePerfPanel = lazy(() =>
  import("@/features/table/table-perf-panel").then((module) => ({
    default: module.TablePerfPanel,
  })),
);
