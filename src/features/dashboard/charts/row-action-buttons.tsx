import { Button } from "@/components/ui/button";
import type { ActionRow, DashboardAction } from "@/lib/dashboards";
import { cn } from "@/lib/utils";
import { useActionRunStore } from "../action-run-store";

export function RowActionButtons({
  dashboardId,
  actions,
  row,
}: {
  dashboardId: string;
  actions: DashboardAction[];
  row: ActionRow;
}) {
  return (
    <td
      className="dashboard-row-actions px-1.5 py-1 text-right whitespace-nowrap"
      onKeyDown={(event) => event.stopPropagation()}
    >
      {actions.map((action) => (
        <Button
          key={action.id}
          type="button"
          variant="ghost"
          size="sm"
          className={cn(
            "h-6 px-2 text-xs",
            action.danger && "text-destructive hover:bg-destructive/10 hover:text-destructive",
          )}
          onClick={(event) => {
            event.stopPropagation();
            useActionRunStore.getState().open({ dashboardId, actionId: action.id, row });
          }}
        >
          {action.name}
        </Button>
      ))}
    </td>
  );
}
