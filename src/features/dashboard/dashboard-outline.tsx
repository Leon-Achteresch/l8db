import { PaletteIcon, PresentationIcon } from "lucide-react";
import { useMemo, useRef } from "react";
import { Button } from "@/components/ui/button";
import { CHARTS, type Dashboard, dashboardPages, widgetsOnPage } from "@/lib/dashboards";
import { CHART_ICONS } from "./chart-palette";
import { DashboardRefreshSelect } from "./dashboard-refresh-select";
import { useUpdatedAt } from "./use-updated-at";

const META = "font-mono text-[10px] tracking-widest text-muted-foreground uppercase";
const ROW = "grid h-8 grid-cols-[96px_minmax(0,1fr)] items-center gap-2 text-xs";

export function DashboardOutline({
  dashboard,
  pageId,
  database,
  onUpdate,
  onPresent,
  onDesign,
}: {
  dashboard: Dashboard;
  pageId: string;
  database: string | null;
  onUpdate: (patch: Partial<Dashboard>) => void;
  onPresent: () => void;
  onDesign: () => void;
}) {
  const root = useRef<HTMLElement>(null);
  const { fetching, updatedAt } = useUpdatedAt();
  const widgets = useMemo(
    () =>
      widgetsOnPage(dashboard.widgets, dashboardPages(dashboard), pageId)
        .filter((widget) => !widget.block)
        .sort((a, b) => a.y - b.y || a.x - b.x),
    [dashboard, pageId],
  );
  const reveal = (id: string) => {
    const target = root.current?.parentElement?.querySelector(
      `[data-widget-id="${CSS.escape(id)}"]`,
    );
    if (!target) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ block: "nearest", behavior: still ? "auto" : "smooth" });
    target.animate(
      [
        { outline: "2px solid var(--dash-accent)", outlineOffset: "-2px", borderRadius: "8px" },
        { outline: "2px solid transparent", outlineOffset: "-2px", borderRadius: "8px" },
      ],
      { duration: 1200, easing: "ease-in" },
    );
  };
  return (
    <aside
      ref={root}
      aria-label="Dashboard-Übersicht"
      className="dashboard-outline hidden w-72 shrink-0 flex-col px-4 @[960px]/dashboard:flex"
    >
      <div className="-mx-2 min-h-0 flex-1 overflow-y-auto px-2 pt-3 pb-4">
        <div className={ROW}>
          <span className="text-muted-foreground">Datenbank</span>
          <span className="truncate">{database ?? "–"}</span>
        </div>
        <div className={ROW}>
          <span className="text-muted-foreground">Stand</span>
          <span className="tabular-nums">{fetching ? "lädt …" : updatedAt}</span>
        </div>
        <div className={ROW}>
          <span className="text-muted-foreground">Neu laden</span>
          <DashboardRefreshSelect
            value={dashboard.refreshSec}
            onChange={(refreshSec) => onUpdate({ refreshSec })}
            className="w-full border-transparent bg-muted/60 shadow-none hover:bg-muted [&>svg:first-child]:hidden"
          />
        </div>
        <div className={`mt-5 flex justify-between ${META}`}>
          <span>Auf dieser Seite</span>
          <span>{widgets.length}</span>
        </div>
        <ul className="-mx-2 mt-1">
          {widgets.map((widget) => {
            const Icon = CHART_ICONS[widget.chart];
            const kind = CHARTS[widget.chart].label;
            const dataset = dashboard.datasets.find((entry) => entry.id === widget.datasetId);
            return (
              <li key={widget.id}>
                <button
                  type="button"
                  onClick={() => reveal(widget.id)}
                  className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-xs transition-colors hover:bg-muted active:bg-muted/70"
                >
                  <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">
                    {widget.title || dataset?.name || kind}
                  </span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">{kind}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      <div className="flex shrink-0 gap-1.5 pb-4">
        <Button size="sm" variant="secondary" className="h-7 rounded-full" onClick={onPresent}>
          <PresentationIcon /> Präsentieren
        </Button>
        <Button size="sm" variant="secondary" className="h-7 rounded-full" onClick={onDesign}>
          <PaletteIcon /> Design
        </Button>
      </div>
    </aside>
  );
}
