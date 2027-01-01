import { initAppMenu } from "@/lib/app-menu";
import { appRouter } from "@/lib/app-router";
import { initAiActivity } from "@/lib/automation/ai-activity";
import { initAutomationSync } from "@/lib/automation/sync";
import { initCliPathCheck } from "@/lib/cli-path";
import { initMcpDashboardSync } from "@/lib/dashboards/mcp-sync";
import { initMcpSync } from "@/lib/mcp";
import { initMcpOpen } from "@/lib/mcp-open";
import { initProblemReports } from "@/lib/problem-reports";
import { startProcessMetrics } from "@/lib/process-metrics";
import { startResponsivenessMetrics } from "@/lib/ui-responsiveness";
import { startUserIdle } from "@/lib/user-idle";

export function startBackgroundServices(main: boolean) {
  const services = [
    initMcpDashboardSync,
    initMcpSync,
    initAutomationSync,
    initAiActivity,
    initProblemReports,
    startUserIdle,
    startResponsivenessMetrics,
    initAppMenu,
  ];
  if (main) services.push(initMcpOpen, startProcessMetrics);
  services.push(() => initCliPathCheck(main && !import.meta.env.DEV));
  for (const start of services) {
    try {
      start();
    } catch {}
  }
  const router = appRouter();
  if (router)
    void router
      .loadRouteChunk(router.routesById["/_app/_workspace/tables/$schema/$table"])
      ?.catch(() => undefined);
}
