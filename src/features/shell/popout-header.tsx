import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { SquareArrowDownLeftIcon } from "lucide-react";
import { useEffect } from "react";
import { Tooltip } from "@/components/motion/tooltip";
import { EnvironmentBadge } from "@/features/shell/environment-badge";
import { ReadOnlyBadge } from "@/features/shell/read-only-badge";
import { tabVisual } from "@/features/shell/table-tabs-sortable-tab";
import { WindowControls } from "@/features/shell/window-controls";
import { IS_MAC, USE_CUSTOM_WINDOW_CONTROLS } from "@/lib/platform";
import { tabLabel } from "@/lib/tab-navigation";
import { usePopoutTab } from "@/lib/tab-windows";
import { useTransactionStore } from "@/lib/transactions";
import { cn } from "@/lib/utils";

export function PopoutHeader() {
  const tab = usePopoutTab();
  const label = tab ? tabLabel(tab) : "";
  const visual = tab ? tabVisual(tab) : null;
  const syncWithBackend = useTransactionStore((state) => state.syncWithBackend);

  useEffect(() => {
    void syncWithBackend();
  }, [syncWithBackend]);

  useEffect(() => {
    if (label && isTauri())
      void getCurrentWindow()
        .setTitle(label)
        .catch(() => undefined);
  }, [label]);

  return (
    <header
      data-tauri-drag-region="deep"
      className={cn(
        "relative z-20 flex h-[var(--app-header-height)] shrink-0 select-none items-center gap-2 bg-sidebar px-3",
        IS_MAC && "pl-[84px]",
        USE_CUSTOM_WINDOW_CONTROLS && "pr-[152px]",
      )}
    >
      {visual && (
        <span
          className={cn(
            "relative grid size-5 shrink-0 place-items-center rounded-full before:absolute before:inset-0 before:rounded-full before:bg-current before:opacity-10",
            visual.iconColor,
          )}
        >
          <visual.Icon className="relative size-3" />
        </span>
      )}
      <span className="min-w-0 truncate text-sm font-medium">{label}</span>
      <EnvironmentBadge />
      <ReadOnlyBadge />
      <span className="flex-1" />
      <Tooltip content="Zurück ins Hauptfenster" side="bottom">
        <button
          type="button"
          aria-label="Zurück ins Hauptfenster"
          onClick={() => void getCurrentWindow().close()}
          className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <SquareArrowDownLeftIcon className="size-4" strokeWidth={1.75} />
        </button>
      </Tooltip>
      {USE_CUSTOM_WINDOW_CONTROLS ? <WindowControls /> : null}
    </header>
  );
}
