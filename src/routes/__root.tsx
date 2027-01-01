import { createRootRoute } from "@tanstack/react-router";
import { MotionConfig } from "motion/react";
import { ThemeProvider } from "next-themes";
import { Suspense, startTransition, useEffect, useState } from "react";
import { WindowCloseGuard } from "@/features/shell/window-close-guard";
import { WorkbenchHost } from "@/features/shell/workbench-host";
import { lazy } from "@/lib/lazy";
import { isMainWindow, popoutTabKey } from "@/lib/window-role";
import "../index.css";

import { DbThemeRoot } from "@/components/db-theme-root";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { OnboardingHost } from "@/features/onboarding/onboarding-host";
import { AppFrame } from "@/features/shell/app-frame";
import { AppHeader } from "@/features/shell/app-header";
import { AppHotkeys } from "@/features/shell/app-hotkeys";
import { PopoutHeader } from "@/features/shell/popout-header";
import { RouteErrorView } from "@/features/shell/route-error-view";
import { RouteNotFoundView } from "@/features/shell/route-not-found-view";
import { SqlFileDrop } from "@/features/shell/sql-file-drop";
import { useConnectionLinkRequest } from "@/lib/connection-link-request";
import { useDashboardChoiceStore } from "@/lib/dashboards/choice";
import { useFeatureVideoStore } from "@/lib/feature-videos/store";
import { useSettingsStore } from "@/lib/settings";
import { revealWhenSettled } from "@/lib/startup-services";
import { capturingStart } from "@/lib/startup-view";
import { useTasksStore } from "@/lib/tasks";

const SleighLayer = lazy(() =>
  import("@/components/seasonal/sleigh-layer").then(({ SleighLayer }) => ({
    default: SleighLayer,
  })),
);

const SpiderLayer = lazy(() =>
  import("@/components/seasonal/spider-layer").then(({ SpiderLayer }) => ({
    default: SpiderLayer,
  })),
);

const PasswordPromptDialog = lazy(() =>
  import("@/features/connections/password-prompt-dialog").then(({ PasswordPromptDialog }) => ({
    default: PasswordPromptDialog,
  })),
);

const ConnectionLinkDialog = lazy(() =>
  import("@/features/connections/connection-link-dialog").then(({ ConnectionLinkDialog }) => ({
    default: ConnectionLinkDialog,
  })),
);

const SqlConfirmationDialog = lazy(() =>
  import("@/features/query/sql-confirmation-dialog").then(({ SqlConfirmationDialog }) => ({
    default: SqlConfirmationDialog,
  })),
);

const AppTourHost = lazy(() =>
  import("@/features/tour/app-tour-host").then(({ AppTourHost }) => ({
    default: AppTourHost,
  })),
);

const UpdateAvailableGate = lazy(() =>
  import("@/features/updates/update-available-gate").then(({ UpdateAvailableGate }) => ({
    default: UpdateAvailableGate,
  })),
);

const UsageConsentHost = lazy(() =>
  import("@/features/usage-consent/usage-consent-host").then(({ UsageConsentHost }) => ({
    default: UsageConsentHost,
  })),
);

const TeamServerNotice = lazy(() =>
  import("@/features/shell/team-server-notice").then(({ TeamServerNotice }) => ({
    default: TeamServerNotice,
  })),
);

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
  const linking = useConnectionLinkRequest((state) => state.pending !== null);
  const [backgroundReady, setBackgroundReady] = useState(false);

  useEffect(() => {
    if (capturingStart) {
      void import("@/lib/startup-memory").then(({ captureStart }) => captureStart());
      return;
    }
    revealWhenSettled();
    const timer = window.setTimeout(
      () => startTransition(() => setBackgroundReady(true)),
      useSettingsStore.getState().onboardingDone ? 1000 : 7000,
    );
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <MotionConfig reducedMotion="user">
      <ThemeProvider
        attribute="class"
        defaultTheme="system"
        disableTransitionOnChange
        scriptProps={{ type: "application/json" }}
      >
        <TooltipProvider>
          <DbThemeRoot className="h-dvh">
            <WorkbenchHost />
            <AppHotkeys />
            <SqlFileDrop />
            {popoutTabKey === null ? <AppHeader /> : <PopoutHeader />}
            <AppFrame />
            <Suspense fallback={null}>
              <SpiderLayer />
              <SleighLayer />
            </Suspense>
          </DbThemeRoot>
          <OnboardingHost />
          <Suspense fallback={null}>
            <UpdateAvailableGate />
            <PasswordPromptDialog />
            <SqlConfirmationDialog />
            <AppTourHost />
            {isMainWindow && <TeamServerNotice />}
            <TeamServerGate />
          </Suspense>
          {(backgroundReady || tasksOpen) && (
            <Suspense fallback={null}>
              <TasksDialog />
            </Suspense>
          )}
          {linking && (
            <Suspense fallback={null}>
              <ConnectionLinkDialog />
            </Suspense>
          )}
          {choosing && (
            <Suspense fallback={null}>
              <DashboardChoiceDialog />
            </Suspense>
          )}
          <WindowCloseGuard />
          {backgroundReady && (
            <Suspense fallback={null}>
              <UsageConsentHost />
            </Suspense>
          )}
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
