import { LayoutGridIcon, Trash2Icon } from "lucide-react";
import type { FallbackProps } from "react-error-boundary";
import { PanelErrorFallback } from "@/components/error-boundary/panel-error-fallback";
import { Button } from "@/components/ui/button";

export function DashboardCrashFallback({
  name,
  onDelete,
  onOpenLibrary,
  ...props
}: FallbackProps & { name: string; onDelete: () => void; onOpenLibrary: () => void }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-1.5 p-6">
      <PanelErrorFallback {...props} label={`Dashboard „${name}“`} className="h-auto pb-1" />
      <div className="flex flex-wrap justify-center gap-1.5">
        <Button size="xs" variant="ghost" onClick={onOpenLibrary}>
          <LayoutGridIcon data-icon="inline-start" />
          Dashboards
        </Button>
        <Button
          size="xs"
          variant="ghost"
          className="text-destructive hover:text-destructive"
          onClick={() => {
            if (window.confirm(`Dashboard „${name}“ von diesem Gerät löschen?`)) onDelete();
          }}
        >
          <Trash2Icon data-icon="inline-start" />
          Löschen
        </Button>
      </div>
    </div>
  );
}
