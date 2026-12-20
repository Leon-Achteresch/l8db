import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useConnectionsStore } from "@/lib/connections";
import { activateConnectionWithToast } from "@/lib/ssh";
import { convexDatabase } from "../baas-database";
import type { ConvexStudioDeployment } from "./convex-studio-sections";
import { convexConnectionString } from "./data/convex-data-utils";

export type ConvexWorkspaceTarget = { name: string } | "sql" | "home";

export function useConvexWorkspace(deployment?: ConvexStudioDeployment) {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  async function open(target: ConvexWorkspaceTarget, from = deployment) {
    if (!from) return false;
    const connectionString = convexConnectionString(from);
    const existed = useConnectionsStore
      .getState()
      .connections.some(
        (entry) => entry.kind === "convex" && entry.connectionString === connectionString,
      );
    const connection = convexDatabase(from);
    if (!(await activateConnectionWithToast(connection.id))) {
      if (!existed) useConnectionsStore.getState().removeConnection(connection.id);
      setError(`Convex-Deployment „${from.title}“ konnte nicht geöffnet werden.`);
      return false;
    }
    setError(null);
    if (target === "sql") await navigate({ to: "/query" });
    else if (target === "home") await navigate({ to: "/" });
    else
      await navigate({
        to: "/tables/$schema/$table",
        params: { schema: "convex", table: target.name },
        search: { type: "table" },
      });
    return true;
  }

  return { open, error };
}
