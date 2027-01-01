import { Suspense } from "react";
import { AiIsland } from "@/features/ai/ai-island";
import { AppNavRail } from "@/features/shell/app-nav-rail";
import { EasyModeOutlet } from "@/features/shell/easy-mode-outlet";
import { useAiAccess, useAiEnabled } from "@/lib/ai/access";
import { useAiStore } from "@/lib/ai/store";
import { useRouterSelect } from "@/lib/hooks/use-router-select";
import { lazy } from "@/lib/lazy";
import { useSettingsStore } from "@/lib/settings";
import { cn } from "@/lib/utils";
import { popoutTabKey } from "@/lib/window-role";

const AiConsentDialog = lazy(() =>
  import("@/features/ai/ai-consent-dialog").then(({ AiConsentDialog }) => ({
    default: AiConsentDialog,
  })),
);

export function AppFrame() {
  const fullAiPage = useRouterSelect((state) => state.location.pathname === "/ai");
  const aiEnabled = useAiEnabled();
  const aiOpen = useAiStore((state) => state.open && !state.minimized) && !fullAiPage && aiEnabled;
  const hasAiConsentPending = useAiAccess((state) => state.pending !== null);
  const navInHeader = useSettingsStore((state) => state.navInHeader);
  return (
    <div
      data-startup="box"
      className="flex min-h-0 w-full min-w-0 flex-1 overflow-hidden bg-sidebar"
    >
      {!navInHeader && popoutTabKey === null && <AppNavRail />}
      <div
        data-startup="box"
        data-slot="app-workspace-shell"
        className={cn(
          "relative flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-tl-xl border-t border-l bg-background shadow-lg shadow-black/10 dark:shadow-black/40 has-data-[slot=sidebar-inset]:rounded-none has-data-[slot=sidebar-inset]:border-0 has-data-[slot=sidebar-inset]:bg-sidebar has-data-[slot=sidebar-inset]:shadow-none",
          aiOpen &&
            "my-2 !rounded-xl !border !bg-background has-data-[slot=sidebar-inset]:!border-0 has-data-[slot=sidebar-inset]:!bg-sidebar",
        )}
      >
        <EasyModeOutlet />
      </div>
      {aiEnabled && popoutTabKey === null && <AiIsland />}
      {hasAiConsentPending && (
        <Suspense fallback={null}>
          <AiConsentDialog />
        </Suspense>
      )}
    </div>
  );
}
