import { createRootRoute } from "@tanstack/react-router";
import { MotionConfig } from "motion/react";
import { ThemeProvider } from "next-themes";
import { lazy, Suspense, startTransition, useEffect, useState } from "react";
import { TeamServerNotice } from "@/features/shell/team-server-notice";
import { WindowCloseGuard } from "@/features/shell/window-close-guard";
import { WorkbenchHost } from "@/features/shell/workbench-host";
import { isMainWindow, popoutTabKey } from "@/lib/window-role";
import "../index.css";

import { DbThemeRoot } from "@/components/db-theme-root";
import { SleighLayer } from "@/components/seasonal/sleigh-layer";
import { SpiderLayer } from "@/components/seasonal/spider-layer";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { PasswordPromptDialog } from "@/features/connections/password-prompt-dialog";
import { OnboardingHost } from "@/features/onboarding/onboarding-host";
import { SqlConfirmationDialog } from "@/features/query/sql-confirmation-dialog";
import { AppFrame } from "@/features/shell/app-frame";
import { AppHeader } from "@/features/shell/app-header";
import { AppHotkeys } from "@/features/shell/app-hotkeys";
import { PopoutHeader } from "@/features/shell/popout-header";
import { RouteErrorView } from "@/features/shell/route-error-view";
import { RouteNotFoundView } from "@/features/shell/route-not-found-view";
import { SqlFileDrop } from "@/features/shell/sql-file-drop";
import { AppTourHost } from "@/features/tour/app-tour-host";
import { UpdateAvailableGate } from "@/features/updates/update-available-gate";
import { UsageConsentHost } from "@/features/usage-consent/usage-consent-host";
import { useDashboardChoiceStore } from "@/lib/dashboards/choice";
import { useFeatureVideoStore } from "@/lib/feature-videos/store";
import { useTasksStore } from "@/lib/tasks";

const TeamServerGate = lazy(() =>
  import("@/features/shell/team-server-gate").then(({ TeamServerGate }) => ({
    default: TeamServerGate,
  })),
);

const FeatureVideoHost = lazy(() =>
  import("@/features/updates/feature-video-host").then(({ FeatureVideoHost }) => ({
    default: FeatureVideoHost,
  })),
);

const BlogSuggestionHost = lazy(() =>
  import("@/features/updates/blog-suggestion-host").then(({ BlogSuggestionHost }) => ({
    default: BlogSuggestionHost,
  })),
);

const DiscoveryHost = lazy(() =>
  import("@/features/discovery/discovery-host").then(({ DiscoveryHost }) => ({
    default: DiscoveryHost,
  })),
);

const TasksDialog = lazy(() =>
  import("@/features/shell/tasks-dialog").then(({ TasksDialog }) => ({ default: TasksDialog })),
);

const DashboardChoiceDialog = lazy(() =>
  import("@/features/dashboard/dashboard-choice-dialog").then(({ DashboardChoiceDialog }) => ({
    default: DashboardChoiceDialog,
  })),
);

const AutoSyncHost = lazy(() =>
  import("@/features/shell/auto-sync-host").then(({ AutoSyncHost }) => ({
    default: AutoSyncHost,
  })),
);

function RootComponent() {
  const activeFeatureVideo = useFeatureVideoStore((state) => state.activeId);
  const tasksOpen = useTasksStore((state) => state.open);
  const choosing = useDashboardChoiceStore((state) => state.request !== null);
  const [backgroundReady, setBackgroundReady] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => startTransition(() => setBackgroundReady(true)), 1000);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <MotionConfig reducedMotion="user">
      <ThemeProvider attribute="class" defaultTheme="system" disableTransitionOnChange>
        <TooltipProvider>
          <DbThemeRoot className="h-dvh">
            <WorkbenchHost />
            <AppHotkeys />
            <SqlFileDrop />
            {popoutTabKey === null ? <AppHeader /> : <PopoutHeader />}
            <AppFrame />
            <SpiderLayer />
            <SleighLayer />
          </DbThemeRoot>
          <UpdateAvailableGate />
          <PasswordPromptDialog />
          <SqlConfirmationDialog />
          {(backgroundReady || tasksOpen) && (
            <Suspense fallback={null}>
              <TasksDialog />
            </Suspense>
          )}
          {choosing && (
            <Suspense fallback={null}>
              <DashboardChoiceDialog />
            </Suspense>
          )}
          <WindowCloseGuard />
          <AppTourHost />
          <OnboardingHost />
          {backgroundReady && <UsageConsentHost />}
          {backgroundReady && (
            <Suspense fallback={null}>
              <AutoSyncHost />
            </Suspense>
          )}
          {(backgroundReady || activeFeatureVideo) && (
            <Suspense fallback={null}>
              <FeatureVideoHost />
            </Suspense>
          )}
          {backgroundReady && (
            <Suspense fallback={null}>
              <BlogSuggestionHost />
            </Suspense>
          )}
          {backgroundReady && (
            <Suspense fallback={null}>
              <DiscoveryHost />
            </Suspense>
          )}
          {isMainWindow && <TeamServerNotice />}
          <Suspense fallback={null}>
            <TeamServerGate />
          </Suspense>
          <Toaster />
        </TooltipProvider>
      </ThemeProvider>
    </MotionConfig>
  );
}

export const Route = createRootRoute({
  component: RootComponent,
  errorComponent: RouteErrorView,
  notFoundComponent: RouteNotFoundView,
});
