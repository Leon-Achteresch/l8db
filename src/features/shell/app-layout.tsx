import { AnimatePresence } from "motion/react";
import { Suspense } from "react";
import { PanelErrorBoundary } from "@/components/error-boundary/panel-error-boundary";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { ConnectionAuthGuard } from "@/features/connections/connection-auth-guard";
import { DeferredOutlet } from "@/features/shell/deferred-outlet";
import { AppSidebar } from "@/features/sidebar/app-sidebar";
import { useAiEnabled } from "@/lib/ai/access";
import { useAiStore } from "@/lib/ai/store";
import { useRouterSelect } from "@/lib/hooks/use-router-select";
import { lazy } from "@/lib/lazy";
import { useSettingsStore } from "@/lib/settings";
import { useSidebarPanel } from "@/lib/sidebar-panel";
import { useTransactionStore } from "@/lib/transactions";
import { cn } from "@/lib/utils";
import { popoutTabKey } from "@/lib/window-role";
import { ShortcutHint } from "./shortcut-hint";

const TransactionPanel = lazy(() =>
  import("./transaction-panel").then(({ TransactionPanel }) => ({ default: TransactionPanel })),
);

const VersioningPanel = lazy(() =>
  import("@/features/versioning/versioning-panel").then(({ VersioningPanel }) => ({
    default: VersioningPanel,
  })),
);

export function AppLayout() {
  const fullAiPage = useRouterSelect((state) => state.location.pathname === "/ai");
  const aiEnabled = useAiEnabled();
  const aiSplit = useAiStore((state) => state.open) && !fullAiPage && aiEnabled;
  const easyMode = useSettingsStore((state) => state.easyMode);
  const panelWidth = useSidebarPanel((s) => s.width);
  const panelOpen = useTransactionStore((s) => s.panelOpen);

  return (
    <SidebarProvider
      style={
        {
          "--sidebar-width": `${panelWidth}px`,
        } as React.CSSProperties
      }
      className="min-h-0 flex-1"
    >
      <ConnectionAuthGuard />
      <ShortcutHint />
      {popoutTabKey === null && (
        <PanelErrorBoundary
          label="Die Seitenleiste"
          source="sidebar"
          className="w-(--sidebar-width) shrink-0"
        >
          <AppSidebar />
        </PanelErrorBoundary>
      )}
      <SidebarInset
        data-startup="box"
        className={cn(
          "overflow-hidden rounded-tl-xl border-t border-l shadow-lg shadow-black/10 dark:shadow-black/40",
          aiSplit && "!rounded-xl !border !shadow-none",
        )}
      >
        <div className="relative flex min-h-0 flex-1 overflow-hidden">
          <div
            data-focus-region="content"
            style={{ paddingRight: "var(--tx-dock, 0px)" }}
            className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
          >
            <DeferredOutlet />
          </div>
          <AnimatePresence initial={false}>
            {panelOpen && (
              <PanelErrorBoundary
                key="transactions"
                label="Das Transaktions-Panel"
                source="transaction-panel"
                className="absolute inset-y-0 right-0 z-30 w-[380px] max-w-full"
              >
                <Suspense fallback={null}>
                  <TransactionPanel />
                </Suspense>
              </PanelErrorBoundary>
            )}
          </AnimatePresence>
          {!easyMode && popoutTabKey === null && (
            <PanelErrorBoundary
              label="Das Versionierungs-Panel"
              source="versioning-panel"
              className="w-80 shrink-0 border-l"
            >
              <Suspense fallback={null}>
                <VersioningPanel />
              </Suspense>
            </PanelErrorBoundary>
          )}
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
