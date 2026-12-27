import type { Widget } from "@/lib/dashboards";
import { BlockCard } from "./blocks/block-card";

export function DashboardAppPage({ dashboardId, widget }: { dashboardId: string; widget: Widget }) {
  return (
    <div
      data-widget-id={widget.id}
      data-block-type="app"
      className="dashboard-canvas relative min-h-0 flex-1 overflow-hidden px-2 pb-2"
    >
      <BlockCard key={widget.id} dashboardId={dashboardId} widgetId={widget.id} />
    </div>
  );
}
