import { Trash2Icon } from "lucide-react";
import type { FallbackProps } from "react-error-boundary";
import { PanelErrorFallback } from "@/components/error-boundary/panel-error-fallback";
import { Button } from "@/components/ui/button";
import type { Dashboard } from "@/lib/dashboards";
import { DashboardToolbar } from "./dashboard-toolbar";

const noop = () => {};

export function DashboardCrashFallback({
  dashboard,
  siblings,
  database,
  onSelect,
  onCreate,
  onDelete,
  onOpenLibrary,
  ...props
}: FallbackProps & {
  dashboard: Dashboard;
  siblings: Dashboard[];
  database: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onDelete: () => void;
  onOpenLibrary: () => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      <DashboardToolbar
        dashboard={dashboard}
        siblings={siblings}
        database={database}
        editing={false}
        compact
        canUndo={false}
        canRedo={false}
        hasNew={false}
        period={null}
        onPeriod={noop}
        onSelect={onSelect}
        onCreate={onCreate}
        onUpdate={noop}
        onNewChart={noop}
        onAddBlock={noop}
        onPresent={noop}
        onReload={noop}
        onDesign={noop}
        onDrawer={onOpenLibrary}
      />
      <div className="flex flex-1 flex-col items-center justify-center gap-1.5 p-6">
        <PanelErrorFallback
          {...props}
          label={`Dashboard „${dashboard.name}“`}
          className="h-auto pb-1"
        />
        <Button
          size="xs"
          variant="ghost"
          className="text-destructive hover:text-destructive"
          onClick={() => {
            if (window.confirm(`Dashboard „${dashboard.name}“ von diesem Gerät löschen?`))
              onDelete();
          }}
        >
          <Trash2Icon data-icon="inline-start" />
          Löschen
        </Button>
      </div>
    </div>
  );
}
