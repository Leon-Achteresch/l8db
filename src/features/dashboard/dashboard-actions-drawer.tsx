import { PlusIcon } from "lucide-react";
import { useState } from "react";
import { ResizableDrawer } from "@/components/resizable-drawer";
import { Button } from "@/components/ui/button";
import { useDashboardWorkspaceStore } from "@/lib/dashboard-workspace";
import {
  actionKey,
  blockWidget,
  createId,
  type Dashboard,
  type DashboardAction,
  dashboardPages,
  MAX_ACTIONS,
  rowActionIds,
  useActionApprovals,
} from "@/lib/dashboards";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { ActionEditor } from "./action-editor";
import { ActionItem } from "./action-item";

const NO_ACTIONS: DashboardAction[] = [];

export function DashboardActionsDrawer({
  open,
  onOpenChange,
  dashboard,
  connectionId,
  database,
  editing,
  pageId,
  onUpdate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dashboard: Dashboard;
  connectionId: string;
  database: string | null;
  editing: boolean;
  pageId: string;
  onUpdate: (patch: (d: Dashboard) => Partial<Dashboard>) => void;
}) {
  const width = useDashboardWorkspaceStore((s) => s.drawerWidths.actions ?? 440);
  const [draft, setDraft] = useState<DashboardAction | null>(null);
  const feature = useNewFeatureVisibility<HTMLDivElement>("dashboard.actions");
  const actions = dashboard.actions ?? NO_ACTIONS;
  const tables = dashboard.widgets.filter((widget) => widget.chart === "table" && !widget.block);
  const save = (action: DashboardAction) => {
    useActionApprovals.getState().approve(actionKey(connectionId, database, action));
    onUpdate((d) => {
      const list = d.actions ?? [];
      return {
        actions: list.some((entry) => entry.id === action.id)
          ? list.map((entry) => (entry.id === action.id ? action : entry))
          : [...list, action],
      };
    });
    setDraft(null);
  };
  return (
    <ResizableDrawer
      open={open}
      onOpenChange={onOpenChange}
      side="right"
      title="Aktionen"
      description="Schreibende Aktionen für Buttons und Tabellenzeilen."
      width={width}
      onWidthChange={(value) =>
        useDashboardWorkspaceStore.getState().setDrawerWidth("actions", value)
      }
    >
      <div ref={feature.ref} className="grid gap-3 p-4">
        <ul className="grid gap-2">
          {actions.map((action) =>
            draft?.id === action.id ? (
              <li key={action.id}>
                <ActionEditor
                  action={draft}
                  variables={dashboard.variables ?? []}
                  onSave={save}
                  onCancel={() => setDraft(null)}
                />
              </li>
            ) : (
              <ActionItem
                key={action.id}
                action={action}
                tables={tables}
                connectionId={connectionId}
                database={database}
                editing={editing}
                onEdit={() => setDraft(action)}
                onRemove={() =>
                  onUpdate((d) => ({
                    actions: (d.actions ?? []).filter((entry) => entry.id !== action.id),
                    widgets: d.widgets.map((widget) =>
                      rowActionIds(widget.options?.rowActions).includes(action.id)
                        ? {
                            ...widget,
                            options: {
                              ...widget.options,
                              rowActions: rowActionIds(widget.options?.rowActions).filter(
                                (id) => id !== action.id,
                              ),
                            },
                          }
                        : widget.block?.action === action.id
                          ? { ...widget, block: { ...widget.block, action: undefined } }
                          : widget,
                    ),
                  }))
                }
                onToggleTable={(widgetId, on) =>
                  onUpdate((d) => ({
                    widgets: d.widgets.map((widget) => {
                      if (widget.id !== widgetId) return widget;
                      const current = rowActionIds(widget.options?.rowActions).filter(
                        (id) => id !== action.id,
                      );
                      const rowActions = on ? [...current, action.id] : current;
                      return {
                        ...widget,
                        options: {
                          ...widget.options,
                          rowActions: rowActions.length ? rowActions : null,
                        },
                      };
                    }),
                  }))
                }
                onAddButton={() =>
                  onUpdate((d) => {
                    const pages = dashboardPages(d);
                    const widget = blockWidget("link", pageId, d.widgets, pages);
                    const block = {
                      ...widget.block,
                      type: "link" as const,
                      text: action.name,
                      action: action.id,
                    };
                    return {
                      widgets: [
                        ...d.widgets,
                        { ...widget, page: d.pages?.length ? widget.page : undefined, block },
                      ],
                    };
                  })
                }
              />
            ),
          )}
        </ul>
        {draft && !actions.some((action) => action.id === draft.id) && (
          <ActionEditor
            action={draft}
            variables={dashboard.variables ?? []}
            onSave={save}
            onCancel={() => setDraft(null)}
          />
        )}
        {editing && !draft && actions.length < MAX_ACTIONS && (
          <Button
            size="sm"
            variant="outline"
            className="justify-self-start"
            onClick={() => setDraft({ id: createId(), name: "", sql: "" })}
          >
            <PlusIcon /> Aktion
          </Button>
        )}
        {!editing && actions.length === 0 && (
          <p className="text-xs text-muted-foreground">Keine Aktionen</p>
        )}
      </div>
    </ResizableDrawer>
  );
}
