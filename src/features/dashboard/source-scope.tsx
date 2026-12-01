import { useContext, useMemo } from "react";
import { ConnectionScopeContext } from "@/lib/connections";
import { WorkbenchDatabaseContext } from "@/lib/workbench-context";
import { DashboardInteractionContext } from "./dashboard-interaction";
import type { ResolvedSource } from "./use-chart-sources";

export function SourceScope({
  source,
  children,
}: {
  source: Pick<ResolvedSource, "home" | "connectionId" | "database"> | null | undefined;
  children: React.ReactNode;
}) {
  const outerConnection = useContext(ConnectionScopeContext);
  const outerDatabase = useContext(WorkbenchDatabaseContext);
  const outerInteraction = useContext(DashboardInteractionContext);
  const database = useMemo(() => ({ database: source?.database ?? null }), [source?.database]);
  const scoped = Boolean(source && !source.home);
  const interaction = useMemo(
    () =>
      scoped && outerInteraction?.actions
        ? { ...outerInteraction, actions: undefined }
        : outerInteraction,
    [scoped, outerInteraction],
  );
  return (
    <ConnectionScopeContext.Provider
      value={scoped && source ? source.connectionId : outerConnection}
    >
      <WorkbenchDatabaseContext.Provider value={scoped ? database : outerDatabase}>
        <DashboardInteractionContext.Provider value={interaction}>
          {children}
        </DashboardInteractionContext.Provider>
      </WorkbenchDatabaseContext.Provider>
    </ConnectionScopeContext.Provider>
  );
}
