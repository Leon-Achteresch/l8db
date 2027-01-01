import { useNavigate } from "@tanstack/react-router";
import { Pin, Plus, RefreshCw } from "lucide-react";
import { IconButton } from "@/components/icon-button";
import { NewBadge } from "@/components/new-badge";
import { Button } from "@/components/ui/button";
import { DisconnectButton } from "@/features/connections/disconnect-button";
import { useActiveCapabilities } from "@/lib/db-selection";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { useRefreshConnection } from "@/lib/queries";
import { useTableTabs } from "@/lib/table-tabs";
import { cn } from "@/lib/utils";

export function HomeActions({ editing, onEdit }: { editing: boolean; onEdit: () => void }) {
  const navigate = useNavigate();
  const caps = useActiveCapabilities();
  const { refresh, isRefreshing } = useRefreshConnection();
  const customize = useNewFeatureVisibility<HTMLButtonElement>("home.customize");

  function newQuery() {
    const id = useTableTabs.getState().openQueryTab();
    void navigate({ to: "/query/$id", params: { id } });
  }

  return (
    <div
      data-startup=""
      className="flex shrink-0 items-center gap-0.5"
      data-tour="dashboard-actions"
    >
      <DisconnectButton
        variant="ghost"
        size="icon-sm"
        showLabel={false}
        className="rounded-full text-muted-foreground"
      />
      <IconButton
        variant="ghost"
        size="icon-sm"
        className="rounded-full text-muted-foreground"
        aria-label="Übersicht aktualisieren"
        disabled={isRefreshing}
        onClick={() => void refresh()}
      >
        <RefreshCw className={cn("size-3.5", isRefreshing && "animate-spin")} />
      </IconButton>
      <IconButton
        ref={customize.ref}
        variant="ghost"
        size="icon-sm"
        className={cn("rounded-full text-muted-foreground", editing && "bg-muted text-foreground")}
        aria-label="Pinnwand anpassen"
        aria-pressed={editing}
        onClick={onEdit}
      >
        <Pin className="size-3.5" />
      </IconButton>
      {customize.isNew && <NewBadge />}
      <Button size="sm" className="ml-2 rounded-full px-3.5" onClick={newQuery}>
        <Plus className="size-3.5" />
        {caps.query_language === "sql" ? "SQL-Abfrage" : "Abfrage"}
      </Button>
    </div>
  );
}
