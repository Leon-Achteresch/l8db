import { appRouter } from "@/lib/app-router";
import { initAiActivity } from "@/lib/automation/ai-activity";
import { initAutomationSync } from "@/lib/automation/sync";
import { initCliPathCheck } from "@/lib/cli-path";
import { initMcpDashboardSync } from "@/lib/dashboards/mcp-sync";
import { initMcpSync } from "@/lib/mcp";
import { initMcpOpen } from "@/lib/mcp-open";
import { initProblemReports } from "@/lib/problem-reports";

export function startBackgroundServices(main: boolean) {
  const services = [
    initMcpDashboardSync,
    initMcpSync,
    initAutomationSync,
    initAiActivity,
    initProblemReports,
  ];
  if (main) services.push(initMcpOpen);
  services.push(() => initCliPathCheck(main && !import.meta.env.DEV));
  for (const start of services) {
    try {
      start();
    } catch {}
  }
  const router = appRouter();
  if (!router) return;
  const warm = (
    id:
      | "/_app/_workspace/tables/$schema/$table"
      | "/_app/_workspace/query"
      | "/_app/_workspace/query/$id",
  ) => router.loadRouteChunk(router.routesById[id])?.catch(() => undefined);
  void warm("/_app/_workspace/tables/$schema/$table")?.then(() =>
    (window.requestIdleCallback ?? setTimeout)(() => {
      void warm("/_app/_workspace/query");
      void warm("/_app/_workspace/query/$id");
    }),
  );
}
