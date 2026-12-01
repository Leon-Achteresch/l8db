import { ArrowRightIcon, ExternalLinkIcon, ZapIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { findAction, type WidgetBlock } from "@/lib/dashboards";
import { cn } from "@/lib/utils";
import { useActionRunStore } from "../action-run-store";
import { useDashboardInteraction } from "../dashboard-interaction";
import { openBlockUrl } from "./open-block-url";

export function LinkBlock({ block }: { block: WidgetBlock }) {
  const interaction = useDashboardInteraction();
  const dashboardId = interaction?.dashboardId ?? null;
  const action = findAction(interaction?.actions, block.action);
  const external = !action && !block.page && Boolean(block.href);
  return (
    <div
      className={cn(
        "flex h-full items-center",
        block.align === "center" && "justify-center",
        block.align === "right" && "justify-end",
      )}
    >
      <Button
        className="dashboard-block-link max-w-full"
        data-action={action?.id}
        variant={
          action?.danger
            ? "destructive"
            : block.variant === "plain"
              ? "ghost"
              : block.variant === "card"
                ? "outline"
                : "default"
        }
        disabled={!action && !block.page && !block.href}
        onClick={() => {
          if (action && dashboardId)
            useActionRunStore.getState().open({ dashboardId, actionId: action.id, row: null });
          else if (block.page) interaction?.goToPage(block.page);
          else openBlockUrl(block.href);
        }}
      >
        <span className="truncate">{block.text || action?.name || "Button"}</span>
        {action ? <ZapIcon /> : external ? <ExternalLinkIcon /> : <ArrowRightIcon />}
      </Button>
    </div>
  );
}
