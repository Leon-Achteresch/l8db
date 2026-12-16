import { AnimatePresence, motion } from "motion/react";
import { useId, useMemo } from "react";
import { dashboardPages, themeCss, useDashboardsStore } from "@/lib/dashboards";
import { useElementSize } from "@/lib/hooks/use-element-size";
import { appear } from "@/lib/motion-presets";
import { DashboardCanvas } from "./dashboard-canvas";
import { DashboardDesignStyle } from "./dashboard-design-style";
import { DashboardInteractionContext } from "./dashboard-interaction";

const VIRTUAL_WIDTH = 1200;
const NO_ERROR = () => undefined;

export function DashboardChoicePreview({ mcpId }: { mcpId: string }) {
  const scopeId = useId();
  const { ref, width } = useElementSize<HTMLDivElement>();
  const dashboard = useDashboardsStore((s) => s.dashboards.find((d) => d.mcpId === mcpId));
  const design = useMemo(
    () => ({
      css: `${themeCss(dashboard?.theme ?? null)}${dashboard?.design?.enabled ? dashboard.design.css : ""}`,
      enabled: true,
    }),
    [dashboard?.theme, dashboard?.design],
  );
  const interaction = useMemo(
    () => ({ dashboardId: dashboard?.id ?? "", presenting: true, goToPage: () => undefined }),
    [dashboard?.id],
  );
  return (
    <div ref={ref} className="h-full overflow-y-auto overflow-x-hidden">
      <AnimatePresence initial={false}>
        {!dashboard && (
          <motion.div
            key="presence"
            {...appear("rise")}
            className="grid h-full place-items-center text-xs text-muted-foreground"
          >
            Wird geladen…
          </motion.div>
        )}
      </AnimatePresence>
      {dashboard && width > 0 && (
        <DashboardInteractionContext.Provider value={interaction}>
          <DashboardDesignStyle scopeId={scopeId} design={design} onError={NO_ERROR} />
          <div
            id={`dashboard-design-${scopeId}`}
            data-dashboard-design={scopeId}
            className="dashboard-surface pointer-events-none bg-background p-3"
            style={{ width: VIRTUAL_WIDTH, zoom: width / VIRTUAL_WIDTH }}
          >
            <DashboardCanvas dashboardId={dashboard.id} pageId={dashboardPages(dashboard)[0].id} />
          </div>
        </DashboardInteractionContext.Provider>
      )}
    </div>
  );
}
