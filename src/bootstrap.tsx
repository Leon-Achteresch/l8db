import { HotkeysProvider } from "@tanstack/react-hotkeys";
import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import React from "react";
import ReactDOM from "react-dom/client";
import { ExtensionPrompts } from "@/features/extensions/extension-prompts";
import { afterFirstPaint } from "@/lib/after-first-paint";
import { freezeAppStorage } from "@/lib/app-storage";
import { initAppearance } from "@/lib/appearance";
import { initBootPaint } from "@/lib/boot-paint";
import { persistConnectionSnapshots, restoreConnectionSnapshot } from "@/lib/connection-snapshot";
import {
  initActiveConnectionSecret,
  initConnectionSecrets,
  isMainWindow,
  useConnectionsStore,
  usesTunnel,
  windowConnectionId,
} from "@/lib/connections";
import { initCrashReporting } from "@/lib/crash-reporting";
import { reportStartup } from "@/lib/db/windows";
import { installDiagnosticsErrorCapture } from "@/lib/diagnostics";
import { initExecutionSettings } from "@/lib/execution-settings";
import { createExtensionHost } from "@/lib/extensions/host";
import { ExtensionHostContext } from "@/lib/extensions/react-context";
import { installNativeGuards } from "@/lib/native-guards";
import { initOrganization } from "@/lib/organization";
import { loadProviders } from "@/lib/providers";
import { createAppQueryClient } from "@/lib/query-client";
import { resolveSettingsTab, useSettingsViewState } from "@/lib/settings-view-state";
import { activateConnectionWithToast, restoreSshTunnel } from "@/lib/ssh";
import { holdStartupView, revealWhenSettled, startRevealed } from "@/lib/startup-services";
import { capturingStart } from "@/lib/startup-view";
import { initTeam } from "@/lib/team/sync";
import {
  finishViewLoad,
  recordPerformance,
  recordStartup,
  startupNativeSample,
  startupShellSample,
  startViewLoad,
  trackRoute,
} from "@/lib/telemetry";
import { initUsageTracking } from "@/lib/usage-tracking";
import { initWindowIntegration } from "@/lib/window-integration";
import { initWindowSwitch } from "@/lib/window-switch";
import { router } from "./router";

performance.mark("l8db.modules");
installDiagnosticsErrorCapture();
holdStartupView();
if (capturingStart) {
  freezeAppStorage();
  onlineManager.setOnline(false);
}
if (!("registerProperty" in CSS)) document.documentElement.classList.add("tw-no-property");
const disposeNativeGuards = installNativeGuards();
if (import.meta.hot) import.meta.hot.dispose(disposeNativeGuards);
const disposeAppearance = initAppearance();
const executionSettings = initExecutionSettings();
if (import.meta.hot) import.meta.hot.dispose(executionSettings.dispose);
if (import.meta.hot) import.meta.hot.dispose(disposeAppearance);
const organizationReady = initOrganization();
void organizationReady
  .then(() => {
    if (capturingStart) return;
    const disposeCrashReporting = initCrashReporting();
    if (import.meta.hot) import.meta.hot.dispose(disposeCrashReporting);
  })
  .catch(() => undefined);

const usageTracking = initUsageTracking();
if (import.meta.hot) import.meta.hot.dispose(usageTracking.dispose);
const unsubscribeUsageRoute = router.subscribe("onResolved", () => {
  const route = router.state.matches.at(-1)?.routeId;
  const tab = (router.state.location.search as { tab?: string }).tab;
  if (!route) return;
  const view = route.endsWith("/settings")
    ? `/settings/${tab ? resolveSettingsTab(tab) : useSettingsViewState.getState().category}`
    : route;
  trackRoute(route, view);
  usageTracking.view(view);
});
if (import.meta.hot) import.meta.hot.dispose(unsubscribeUsageRoute);
const unsubscribeViewLoad = router.subscribe("onBeforeNavigate", (event) => {
  if (event.fromLocation && event.pathChanged) startViewLoad();
});
const unsubscribeViewRendered = router.subscribe("onRendered", finishViewLoad);
if (import.meta.hot) import.meta.hot.dispose(unsubscribeViewLoad);
if (import.meta.hot) import.meta.hot.dispose(unsubscribeViewRendered);

const queryClient = createAppQueryClient(() => useConnectionsStore.getState().activeId);
const extensionHost = createExtensionHost();

for (const match of router.matchRoutes(router.state.location))
  void router
    .loadRouteChunk(router.routesById[match.routeId as keyof typeof router.routesById])
    ?.catch(() => undefined);

const container = document.getElementById("root") as HTMLElement;
const root = ReactDOM.createRoot(container);
function render() {
  root.render(
    <React.StrictMode>
      <HotkeysProvider defaultOptions={{ hotkey: { preventDefault: true, stopPropagation: true } }}>
        <QueryClientProvider client={queryClient}>
          <ExtensionHostContext.Provider value={extensionHost.manager}>
            <RouterProvider router={router} />
            <ExtensionPrompts />
          </ExtensionHostContext.Provider>
        </QueryClientProvider>
      </HotkeysProvider>
    </React.StrictMode>,
  );
}

let startupReady = false;

Promise.all([
  organizationReady,
  executionSettings.ready,
  capturingStart ? undefined : initActiveConnectionSecret(windowConnectionId),
  loadProviders(),
])
  .then(async () => {
    await initTeam(isMainWindow && !capturingStart);
    startupReady = true;
    if (!capturingStart) restoreTunnelInBackground();
  })
  .catch(() => undefined)
  .finally(async () => {
    performance.mark("l8db.gate");
    if (startupReady && isMainWindow) restoreConnectionSnapshot(queryClient);
    await router.load().catch(() => undefined);
    if (capturingStart) {
      render();
      const { captureStart } = await import("@/lib/startup-memory");
      await captureStart(container);
      return;
    }
    new MutationObserver((_, observer) => {
      observer.disconnect();
      performance.mark("l8db.app");
      if (!isMainWindow) return;
      revealWhenSettled();
      const shell = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0;
      void reportStartup(performance.timeOrigin, shell, performance.now())
        .then((native) => {
          const nativeSample = startupNativeSample(native ?? 0);
          if (nativeSample) recordPerformance([nativeSample]);
        })
        .catch(() => undefined);
      const shellSample = startupShellSample(shell);
      if (shellSample) recordPerformance([shellSample]);
    }).observe(container, { childList: true });
    render();
    recordStartup(performance.now(), startupReady);
    if (isMainWindow) {
      const disposeSnapshots = persistConnectionSnapshots(queryClient);
      if (import.meta.hot) import.meta.hot.dispose(disposeSnapshots);
    }
    const disposeBootPaint = initBootPaint();
    if (import.meta.hot) import.meta.hot.dispose(disposeBootPaint);
    const disposeWindowIntegration = initWindowIntegration();
    if (import.meta.hot) import.meta.hot.dispose(disposeWindowIntegration);
    const disposeWindowSwitch = initWindowSwitch();
    if (import.meta.hot) import.meta.hot.dispose(disposeWindowSwitch);
    if (startupReady && windowConnectionId) void activateConnectionWithToast(windowConnectionId);
    void startRevealed.then(() =>
      afterFirstPaint(() =>
        whenIdle(() => {
          if (isMainWindow)
            void import("@/lib/startup-memory")
              .then(({ forgetStart }) => forgetStart())
              .catch(() => undefined);
          void initConnectionSecrets().catch(() => undefined);
          void import("@/lib/app-menu")
            .then(({ initAppMenu }) => initAppMenu())
            .catch(() => undefined);
          if (!startupReady) return;
          void import("@/lib/background-services")
            .then(({ startBackgroundServices }) => startBackgroundServices(isMainWindow))
            .catch(() => undefined);
          void extensionHost
            .start()
            .catch((error) => extensionHost.manager.log("host", "error", String(error)));
        }),
      ),
    );
    if (startupReady && !import.meta.env.DEV && isMainWindow) scheduleAutoUpdater();
  });

function restoreTunnelInBackground() {
  const { connections, activeId } = useConnectionsStore.getState();
  const active = connections.find((entry) => entry.id === activeId);
  if (!usesTunnel(active) || active?.tunnelPort) return;
  onlineManager.setOnline(false);
  const release = window.setTimeout(() => onlineManager.setOnline(true), 15_000);
  void restoreSshTunnel()
    .catch(() => undefined)
    .finally(() => {
      window.clearTimeout(release);
      onlineManager.setOnline(true);
    });
}

function whenIdle(run: () => void) {
  if (typeof window.requestIdleCallback === "function")
    window.requestIdleCallback(run, { timeout: 1000 });
  else setTimeout(run, 0);
}

function scheduleAutoUpdater() {
  const schedule = () =>
    whenIdle(() => {
      void import("@/lib/auto-updater")
        .then(({ initAutoUpdater }) => initAutoUpdater())
        .catch(() => undefined);
    });
  if (document.readyState === "complete") schedule();
  else window.addEventListener("load", schedule, { once: true });
}
