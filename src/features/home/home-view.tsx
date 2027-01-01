import { Navigate } from "@tanstack/react-router";
import { Suspense } from "react";
import { providerFor } from "@/lib/connection-url";
import { useActiveConnection } from "@/lib/connections";
import { lazy } from "@/lib/lazy";
import { ConnectedDashboard } from "./connected-dashboard";

const StorageDashboard = lazy(() =>
  import("@/features/storage/storage-dashboard").then(({ StorageDashboard }) => ({
    default: StorageDashboard,
  })),
);

export function HomeView() {
  const activeConnection = useActiveConnection();
  if (!activeConnection) return <Navigate to="/connections" replace />;
  if (providerFor(activeConnection).capabilities.object_storage)
    return (
      <Suspense fallback={null}>
        <StorageDashboard key={activeConnection.id} connection={activeConnection} />
      </Suspense>
    );
  return <ConnectedDashboard key={activeConnection.id} connection={activeConnection} />;
}
