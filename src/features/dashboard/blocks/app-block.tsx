import { RotateCwIcon, SparklesIcon, XIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { IconButton } from "@/components/icon-button";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useAiEnabled } from "@/lib/ai/access";
import { useAiStore } from "@/lib/ai/store";
import type { AppCall, AppState } from "@/lib/dashboard-app/protocol";
import {
  dashboardPages,
  isHttpsUrl,
  isPeriod,
  type Period,
  useDashboardsStore,
  useVariableValuesStore,
  type WidgetBlock,
} from "@/lib/dashboards";
import { useInView } from "@/lib/hooks/use-in-view";
import { useDashboardInteraction } from "../dashboard-interaction";
import { useDashboardPeriod } from "../dashboard-period";
import { useDashboardScope } from "../dashboard-scope";
import { AppSource } from "./app-source";
import { openBlockUrl } from "./open-block-url";
import { useAppFrame } from "./use-app-frame";

const MAX_FILTER_CHARS = 4000;

export function AppBlock({
  dashboardId,
  title,
  block,
  period: ownPeriod,
  pageId,
}: {
  dashboardId: string;
  title: string;
  block: WidgetBlock;
  period: Period;
  pageId: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const near = useInView(container, null, "100% 0px");
  const [seen, setSeen] = useState(false);
  if (near && !seen) setSeen(true);
  const dashboard = useDashboardsStore((s) => s.dashboards.find((d) => d.id === dashboardId));
  const pages = dashboard?.pages;
  const scope = useDashboardScope();
  const interaction = useDashboardInteraction();
  const shared = useDashboardPeriod();
  const period = shared ?? ownPeriod;
  const presenting = interaction?.presenting ?? false;
  const ai = useAiEnabled();
  const state = useMemo<AppState>(
    () => ({
      filters: scope.variables.map((variable) => ({
        name: variable.name,
        label: variable.label,
        type: variable.type,
        options: variable.options,
        multiple: variable.multiple,
        value: scope.values[variable.name] ?? variable.defaultValue ?? "",
      })),
      period,
      page: pageId,
      pages: dashboardPages({ pages })
        .filter((page) => !page.hidden || page.id === pageId)
        .map(({ id, name }) => ({ id, name })),
      presenting,
    }),
    [scope, period, pageId, pages, presenting],
  );
  const onCall = (call: AppCall) => {
    if (call.method === "setFilter") {
      if (
        scope.variables.some((variable) => variable.name === call.name) &&
        typeof call.value === "string"
      )
        useVariableValuesStore
          .getState()
          .set(dashboardId, call.name, call.value.slice(0, MAX_FILTER_CHARS));
    } else if (call.method === "setPeriod") {
      if (call.period === null) interaction?.setPeriod?.(null);
      else if (isPeriod(call.period)) interaction?.setPeriod?.(call.period);
    } else if (call.method === "goToPage") {
      const target = dashboardPages({ pages }).find(
        (page) => page.id === call.page || page.name === call.page,
      );
      if (target) interaction?.goToPage(target.id);
    } else if (call.method === "openUrl") {
      if (isHttpsUrl(call.url) && window.confirm(`Adresse im Browser öffnen?\n\n${call.url}`))
        openBlockUrl(call.url);
    }
  };
  const data = block.data ?? {};
  const names = Object.keys(data).sort().join(",");
  const frame = useAppFrame({
    container,
    active: seen,
    code: block.code ?? "",
    names,
    state,
    onCall,
  });
  const broken = frame.status === "failed" || frame.status === "stuck";
  const message =
    frame.status === "stuck" ? "Diese App hat zuletzt nicht mehr reagiert." : frame.error;
  return (
    <div className="dashboard-block-app relative h-full overflow-hidden rounded-[inherit]">
      <div ref={container} className="h-full" inert={broken || undefined} />
      {seen &&
        Object.entries(data).map(([name, id]) => {
          const dataset = dashboard?.datasets.find((entry) => entry.id === id);
          return dataset ? (
            <AppSource
              key={name}
              dashboardId={dashboardId}
              name={name}
              dataset={dataset}
              period={period}
              refreshMs={(dashboard?.refreshSec ?? 0) * 1000}
              onData={frame.setData}
            />
          ) : null;
        })}
      {(frame.status === "waiting" || frame.status === "loading") && (
        <Skeleton className="absolute inset-0 rounded-[inherit]" />
      )}
      {broken && (
        <div
          role="alert"
          className="absolute inset-0 grid place-content-center justify-items-center gap-3 bg-background p-6 text-center"
        >
          <p className="max-w-lg text-sm break-words">{message}</p>
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={frame.restart}>
              <RotateCwIcon /> Neu starten
            </Button>
            {ai && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() =>
                  useAiStore
                    .getState()
                    .draft(
                      `Repariere die App „${title || "App"}“ im Dashboard „${dashboard?.name ?? ""}“. Den Fehler zeigt das Dashboard-Tool mit action=run.`,
                    )
                }
              >
                <SparklesIcon /> KI reparieren lassen
              </Button>
            )}
          </div>
        </div>
      )}
      {frame.status === "ready" && message && (
        <div
          role="alert"
          className="absolute bottom-2 left-2 flex max-w-[calc(100%-1rem)] items-center gap-1 rounded-lg bg-destructive/10 py-1 pr-1 pl-3 text-xs text-destructive backdrop-blur"
        >
          <span className="truncate" title={message}>
            {message}
          </span>
          <IconButton
            variant="ghost"
            size="icon-xs"
            aria-label="Fehler ausblenden"
            onClick={frame.dismiss}
          >
            <XIcon />
          </IconButton>
        </div>
      )}
    </div>
  );
}
