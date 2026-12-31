import { commitStorageAndReload } from "@/lib/app-storage";
import { deleteDashboardFile } from "@/lib/db/dashboard-files";
import { dashboardsRemovedBy } from "./store";

export function commitStorageEdits(changes: Record<string, string | null>): Promise<void> {
  const files = dashboardsRemovedBy(changes).flatMap((dashboard) => dashboard.mcpId ?? []);
  return commitStorageAndReload(changes, async () => {
    await Promise.allSettled(files.map(deleteDashboardFile));
  });
}
