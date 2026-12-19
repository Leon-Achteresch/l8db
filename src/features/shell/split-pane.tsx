import { useDraggable } from "@dnd-kit/react";
import { useNavigate } from "@tanstack/react-router";
import { warn as splitDebug } from "@tauri-apps/plugin-log";
import { XIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { lazy, Suspense, useMemo } from "react";
import { toast } from "sonner";
import { PanelErrorBoundary } from "@/components/error-boundary/panel-error-boundary";
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";
import { EnvironmentBanner } from "@/features/shell/environment-banner";
import { SplitDropPreview } from "@/features/shell/split-workspace/split-drop-preview";
import { TabPaneContent } from "@/features/shell/tab-pane-content";
import {
  ConnectionScopeContext,
  useActiveConnection,
  useConnectionsStore,
  usesTunnel,
} from "@/lib/connections";
import { useConnectionEnvironment } from "@/lib/environments-core";
import {
  MasterSelectionContext,
  masterDetailKey,
  useMasterDetail,
  usePaneSourceKey,
} from "@/lib/master-detail";
import { appear } from "@/lib/motion-presets";
import { ensurePassword } from "@/lib/password-prompt";
import { sameTable } from "@/lib/split-links";
import { usePaneConnectionId, usePaneTabs, useSplitView } from "@/lib/split-view";
import { ensureSshTunnel } from "@/lib/ssh";
import { navigateToTab } from "@/lib/tab-navigation";
import { tabKey, useTableTabs } from "@/lib/table-tabs";
import { cn } from "@/lib/utils";
import { WorkspacePaneContext } from "@/lib/workspace-pane";

import { ColorDot } from "./split-pane/color-dot";
import { MasterSelect } from "./split-pane/master-select";
import { PaneNumber } from "./split-pane/pane-number";
import { PaneSnapAssist } from "./split-pane/pane-snap-assist";
import { PaneTabStrip } from "./split-pane/pane-tab-strip";
import { ScopedTableContent } from "./split-pane/scoped-table-content";

const MasterDetailResult = lazy(() =>
  import("@/features/shell/master-detail-result").then((module) => ({
    default: module.MasterDetailResult,
  })),
);

const ACTIVE_VALUE = "__active__";

export function SplitPane({ index, focused }: { index: number; focused: boolean }) {
  const navigate = useNavigate();
  const paneTabs = usePaneTabs();
  const tab = paneTabs[index];
  const focusPane = useSplitView((state) => state.focusPane);
  const closePane = useSplitView((state) => state.closePane);
  const connections = useConnectionsStore((state) => state.connections);
  const setPaneConnection = useSplitView((state) => state.setPaneConnection);
  const setPaneTab = useSplitView((state) => state.setPaneTab);
  const openTab = useTableTabs((state) => state.openTab);
  const remote = Boolean(tab?.connectionId);
  const key = tab ? tabKey(tab) : `split-detail:${index}`;
  const masterKey = useSplitView((state) => {
    const master = state.masters[index];
    return master == null ? null : (state.panes[master] ?? `split-detail:${master}`);
  });
  const source = usePaneSourceKey(masterKey);
  const target = usePaneSourceKey(key);
  const linkKey = masterKey ? masterDetailKey(source, target) : null;
  const detailSql = useMasterDetail((state) => (linkKey ? state.scripts[linkKey] : undefined));
  const sourceColumn = useMasterDetail((state) =>
    linkKey ? state.sourceColumns[linkKey] : undefined,
  );
  const synced = paneTabs.some((other, pane) => pane !== index && sameTable(tab, other));
  const overrideId = usePaneConnectionId(key);
  const override = connections.find((entry) => entry.id === overrideId) ?? null;
  const activeConnection = useActiveConnection();
  const paneConnection = override ?? activeConnection;
  const environment = useConnectionEnvironment(paneConnection);
  const productionColor = environment?.value === "production" ? environment.color : null;
  const paneContext = useMemo(() => ({ index, focused }), [index, focused]);
  const { ref: dragRef } = useDraggable({
    id: `pane-drag:${index}`,
    type: "pane",
    data: { index },
  });

  const selectConnection = async (value: string) => {
    const id =
      value === ACTIVE_VALUE || value === useConnectionsStore.getState().activeId ? null : value;
    void splitDebug(
      `[split-debug] select index=${index} value=${value} id=${id} tab=${tab ? tabKey(tab) : "none"} kind=${tab?.kind} remote=${remote} focused=${focused}`,
    ).catch(() => undefined);
    if (id) {
      const connection = connections.find((entry) => entry.id === id);
      if (!connection) return;
      const passwordOk = await ensurePassword(id);
      void splitDebug(
        `[split-debug] password=${passwordOk} tunnel=${usesTunnel(connection)}`,
      ).catch(() => undefined);
      if (!passwordOk) return;
      if (usesTunnel(connection) && !connection.tunnelPort) {
        const outcome = await ensureSshTunnel(
          useConnectionsStore.getState().connections.find((entry) => entry.id === id) ?? connection,
        );
        if (!outcome.ok) {
          toast.error(outcome.error ?? "SSH-Tunnel konnte nicht geöffnet werden.");
          return;
        }
      }
    }
    if (tab?.kind !== "table" && !remote) {
      setPaneConnection(key, id);
      if (!focused && tab) navigateToTab(navigate, tab);
      focusPane(index);
      return;
    }
    if (tab?.kind !== "table") {
      setPaneTab(index, null, null);
      setPaneConnection(`split-detail:${index}`, id);
      return;
    }
    focusPane(index);
    if (!id) openTab(tab);
    setPaneTab(index, id, tab);
    void splitDebug(
      `[split-debug] after setPaneTab ${JSON.stringify({ panes: useSplitView.getState().panes, focused: useSplitView.getState().focusedPane })}`,
    ).catch(() => undefined);
    if (!id) navigateToTab(navigate, { ...tab, connectionId: undefined });
  };

  return (
    <WorkspacePaneContext.Provider value={paneContext}>
      <section
        data-split-pane={index}
        aria-label={`Bereich ${index + 1}`}
        onMouseDown={(event) => {
          const { target } = event;
          if (!(target instanceof Element) || !event.currentTarget.contains(target)) return;
          if (target.closest("[data-tab-key]")) return;
          if (!focused && tab && !remote) navigateToTab(navigate, tab);
          focusPane(index);
        }}
        data-environment={environment?.value}
        style={productionColor ? { boxShadow: `inset 0 0 0 2px ${productionColor}` } : undefined}
        className={cn(
          "relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-background",
          "after:pointer-events-none after:absolute after:z-30",
          productionColor ? "after:inset-[2px]" : "after:inset-0",
          focused
            ? "after:ring-2 after:ring-inset after:ring-primary"
            : "after:ring-1 after:ring-inset after:ring-border/80",
        )}
      >
        <div
          className={cn(
            "@container flex h-8 shrink-0 items-center gap-1 border-b border-border/70 bg-muted/40",
            synced ? "px-3" : "px-1",
          )}
          style={override ? { backgroundColor: `${override.color ?? "#64748b"}1a` } : undefined}
        >
          <span
            ref={dragRef}
            title="Bereich verschieben"
            className="grid shrink-0 cursor-grab place-items-center rounded-sm active:cursor-grabbing"
          >
            <PaneNumber index={index} />
          </span>
          <AnimatePresence initial={false}>
            {!tab && detailSql && (
              <motion.span
                key="presence"
                {...appear("fade")}
                className="shrink-0 px-1 text-xs font-medium text-muted-foreground"
              >
                SQL-Abfrage
              </motion.span>
            )}
          </AnimatePresence>
          <PaneTabStrip index={index} focused={focused} />
          <MasterSelect index={index} />
          <EnvironmentBanner connection={paneConnection} />
          <Select value={overrideId ?? ACTIVE_VALUE} onValueChange={selectConnection}>
            <SelectTrigger
              size="sm"
              onMouseDown={(event) => event.stopPropagation()}
              aria-label="Verbindung für diesen Bereich"
              title={override ? `Verbindung: ${override.name}` : "Aktive Verbindung"}
              className="h-5 max-w-36 shrink-0 gap-1 border-0 px-1 py-0 text-xs shadow-none dark:bg-transparent dark:hover:bg-foreground/10"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <ColorDot color={override?.color} />
                <span className="hidden truncate @3xl:inline">
                  {override ? override.name : "Aktive Verbindung"}
                </span>
              </span>
            </SelectTrigger>
            <SelectContent searchable onMouseDown={(event) => event.stopPropagation()}>
              <SelectItem value={ACTIVE_VALUE} className="text-xs">
                Aktive Verbindung
              </SelectItem>
              {connections.map((connection) => (
                <SelectItem key={connection.id} value={connection.id} className="text-xs">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <ColorDot color={connection.color} />
                    <span className="truncate">{connection.name}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <button
            type="button"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              const next = closePane(index);
              const shown = useTableTabs.getState().tabs.find((entry) => tabKey(entry) === next);
              if (shown) navigateToTab(navigate, shown);
            }}
            aria-label="Bereich schließen"
            title="Bereich schließen – die Tabs bleiben oben in der Tab-Leiste geöffnet"
            className="grid size-5 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
        <div
          data-drop-zone={`pane:${index}`}
          className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          {tab || detailSql ? (
            <ConnectionScopeContext.Provider value={overrideId}>
              <PanelErrorBoundary
                label="Diese Ansicht"
                source="split-pane"
                resetKeys={[target, linkKey]}
              >
                <Suspense
                  fallback={
                    <div role="status" className="p-4 text-sm text-muted-foreground">
                      Ansicht wird geladen…
                    </div>
                  }
                >
                  <MasterSelectionContext.Provider value={target}>
                    {detailSql && source ? (
                      <MasterDetailResult
                        key={linkKey}
                        source={source}
                        sql={detailSql}
                        column={sourceColumn}
                      />
                    ) : tab ? (
                      overrideId && tab.kind === "table" ? (
                        <ScopedTableContent key={target} tab={tab} />
                      ) : (
                        <TabPaneContent key={target} tab={tab} />
                      )
                    ) : null}
                  </MasterSelectionContext.Provider>
                </Suspense>
              </PanelErrorBoundary>
            </ConnectionScopeContext.Provider>
          ) : (
            <PaneSnapAssist index={index} override={override?.name ?? null} />
          )}
          <SplitDropPreview pane={index} />
        </div>
      </section>
    </WorkspacePaneContext.Provider>
  );
}
