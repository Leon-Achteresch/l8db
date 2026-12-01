import { useEffect } from "react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { findAction, useDashboardsStore } from "@/lib/dashboards";
import { ActionRunForm } from "./action-run-form";
import { useActionRunStore } from "./action-run-store";

export function ActionRunDialog({
  dashboardId,
  connectionId,
  database,
}: {
  dashboardId: string;
  connectionId: string;
  database: string | null;
}) {
  const stored = useActionRunStore((state) => state.request);
  const close = useActionRunStore((state) => state.close);
  const request = stored?.dashboardId === dashboardId ? stored : null;
  const action = useDashboardsStore((state) =>
    findAction(
      state.dashboards.find((dashboard) => dashboard.id === dashboardId)?.actions,
      request?.actionId,
    ),
  );
  useEffect(
    () => () => {
      const store = useActionRunStore.getState();
      if (store.request?.dashboardId === dashboardId) store.close();
    },
    [dashboardId],
  );
  return (
    <Dialog open={Boolean(request && action)} onOpenChange={(open) => !open && close()}>
      <DialogContent className="gap-4 sm:max-w-lg">
        {request && action && (
          <ActionRunForm
            key={`${action.id}:${action.sql}`}
            action={action}
            row={request.row}
            connectionId={connectionId}
            database={database}
            onDone={close}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
