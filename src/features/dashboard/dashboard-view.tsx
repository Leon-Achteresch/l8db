import { Link } from "@tanstack/react-router";
import { DatabaseIcon } from "lucide-react";
import { useState } from "react";
import { ErrorBoundary } from "react-error-boundary";
import { Button } from "@/components/ui/button";
import { useActiveConnection } from "@/lib/connections";
import { reportCrash } from "@/lib/crash-reporting";
import { useDashboardsStore } from "@/lib/dashboards";
import { useActiveDatabase, useDbSelectionStore } from "@/lib/db-selection";
import { recordDiagnosticError } from "@/lib/diagnostics";
import { errorMessageOf } from "@/lib/error-details";
import { DashboardCrashFallback } from "./dashboard-crash-fallback";
import { DashboardEditor } from "./dashboard-editor";
import { DashboardLibraryDrawer } from "./dashboard-library-drawer";
import { DashboardWelcome } from "./dashboard-welcome";
import { useDashboardDatabase } from "./use-dashboard-database";

export function DashboardView() {
  const [libraryOpen, setLibraryOpen] = useState(false);
  const connection = useActiveConnection();
  const database = useActiveDatabase();
  const store = useDashboardsStore();
  const mine = store.dashboards.filter((d) => d.connectionId === connection?.id);
  const activeId = connection ? store.active[connection.id] : undefined;
  const dashboard = mine.find((d) => d.id === activeId) ?? mine[0] ?? null;
  const switching = useDashboardDatabase(connection?.id ?? null, dashboard, database);

  if (!connection)
    return (
      <div className="grid flex-1 place-items-center p-8 text-center">
        <div>
          <DatabaseIcon className="mx-auto mb-3 size-8 text-muted-foreground" />
          <p className="text-sm font-medium">Keine Verbindung aktiv</p>
          <Button asChild variant="outline" size="sm" className="mt-3">
            <Link to="/">Verbindung wählen</Link>
          </Button>
        </div>
      </div>
    );

  const library = (
    <DashboardLibraryDrawer
      open={libraryOpen}
      onOpenChange={setLibraryOpen}
      dashboard={null}
      dashboards={mine}
      connectionId={connection.id}
      database={database}
    />
  );

  if (!dashboard)
    return (
      <>
        {library}
        <DashboardWelcome
          connectionName={connection.name}
          onCreate={() => store.add(connection.id, database)}
          onOpen={() => setLibraryOpen(true)}
        />
      </>
    );

  if (switching) return null;

  return (
    <ErrorBoundary
      resetKeys={[dashboard]}
      onError={(error) => {
        recordDiagnosticError("panel.dashboard", errorMessageOf(error));
        reportCrash(error);
      }}
      fallbackRender={(props) => (
        <>
          {library}
          <DashboardCrashFallback
            {...props}
            dashboard={dashboard}
            siblings={mine}
            database={database}
            onSelect={(id) => {
              const target = mine.find((item) => item.id === id);
              if (target?.database)
                useDbSelectionStore.getState().setDatabase(connection.id, target.database);
              store.setActive(connection.id, id);
            }}
            onCreate={() => store.add(connection.id, database)}
            onDelete={() => store.remove(dashboard.id)}
            onOpenLibrary={() => setLibraryOpen(true)}
          />
        </>
      )}
    >
      <DashboardEditor
        key={dashboard.id}
        dashboard={dashboard}
        siblings={mine}
        connectionId={connection.id}
        database={database}
      />
    </ErrorBoundary>
  );
}
