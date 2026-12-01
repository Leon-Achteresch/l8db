import {
  PencilIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
  SquareMousePointerIcon,
  Trash2Icon,
} from "lucide-react";
import { IconButton } from "@/components/icon-button";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  actionKey,
  type DashboardAction,
  MAX_ROW_ACTIONS,
  rowActionIds,
  useActionApprovals,
  type Widget,
} from "@/lib/dashboards";
import { cn } from "@/lib/utils";

export function ActionItem({
  action,
  tables,
  connectionId,
  database,
  editing,
  onEdit,
  onRemove,
  onToggleTable,
  onAddButton,
}: {
  action: DashboardAction;
  tables: Widget[];
  connectionId: string;
  database: string | null;
  editing: boolean;
  onEdit: () => void;
  onRemove: () => void;
  onToggleTable: (widgetId: string, on: boolean) => void;
  onAddButton: () => void;
}) {
  const key = actionKey(connectionId, database, action);
  const approved = useActionApprovals((state) => Object.hasOwn(state.approved, key));
  return (
    <li className="group/action grid gap-2 rounded-lg bg-muted/40 p-3" data-action-id={action.id}>
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-sm font-medium",
            action.danger && "text-destructive",
          )}
        >
          {action.name}
        </span>
        <Button
          size="sm"
          variant={approved ? "ghost" : "outline"}
          className={cn("h-7", approved && "text-emerald-600 dark:text-emerald-400")}
          aria-pressed={approved}
          onClick={() => {
            const store = useActionApprovals.getState();
            if (approved) store.revoke(key);
            else store.approve(key);
          }}
        >
          {approved ? <ShieldCheckIcon /> : <ShieldOffIcon />}
          {approved ? "Freigegeben" : "Freigeben"}
        </Button>
        {editing && (
          <>
            <IconButton
              variant="ghost"
              size="icon-sm"
              aria-label="Aktion bearbeiten"
              onClick={onEdit}
            >
              <PencilIcon />
            </IconButton>
            <IconButton
              variant="ghost"
              size="icon-sm"
              aria-label="Aktion löschen"
              onClick={onRemove}
            >
              <Trash2Icon />
            </IconButton>
          </>
        )}
      </div>
      <pre className="max-h-28 overflow-auto font-mono text-[11px] whitespace-pre-wrap text-muted-foreground">
        {action.sql}
      </pre>
      {editing && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          {tables.map((table) => {
            const ids = rowActionIds(table.options?.rowActions);
            const on = ids.includes(action.id);
            return (
              <label
                key={table.id}
                htmlFor={`row-action-${action.id}-${table.id}`}
                className="flex cursor-pointer items-center gap-1.5 text-xs"
              >
                <Checkbox
                  id={`row-action-${action.id}-${table.id}`}
                  checked={on}
                  disabled={!on && ids.length >= MAX_ROW_ACTIONS}
                  onCheckedChange={(checked) => onToggleTable(table.id, checked === true)}
                />
                {table.title || "Tabelle"}
              </label>
            );
          })}
          <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={onAddButton}>
            <SquareMousePointerIcon /> Als Button
          </Button>
        </div>
      )}
    </li>
  );
}
