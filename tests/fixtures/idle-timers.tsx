import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { type ComponentType, useState } from "react";
import { createRoot } from "react-dom/client";
import { SidebarProvider } from "@/components/ui/sidebar";
import { RecapHost } from "@/features/discovery/recap/recap-host";
import { SpotlightHost } from "@/features/discovery/spotlight/spotlight-host";
import { TeamTipsHost } from "@/features/discovery/team-tips/team-tips-host";
import { useLiveMonitor } from "@/features/monitor/live-monitor/use-live-monitor";
import { useMonitorView } from "@/features/monitor/monitor-view/use-monitor-view";
import { SqlLogPanel } from "@/features/shell/sql-log-panel";
import { TasksDialog } from "@/features/shell/tasks-dialog";
import { SidebarConnectionPickerPanel } from "@/features/sidebar/app-sidebar-panel/sidebar-connection-picker-panel";
import { SidebarFavorites } from "@/features/sidebar/sidebar-favorites";
import { SidebarSynonymList } from "@/features/sidebar/sidebar-synonym-list";
import { useConnectionsStore } from "@/lib/connections";
import type { DatabaseKind } from "@/lib/db";
import type { SynonymInfo } from "@/lib/db/catalog";
import { useSpotlightStore } from "@/lib/discovery/spotlight/store";
import { useWriteModeRemaining, useWriteModeStore } from "@/lib/environments-core";
import { useFeatureVideos } from "@/lib/feature-videos/use-feature-videos";
import { useAppTour } from "@/lib/hooks/use-app-tour";
import { useNow } from "@/lib/hooks/use-now";
import { useTourTarget } from "@/lib/hooks/use-tour-target";
import { useWriteModeExpiry } from "@/lib/hooks/use-write-mode-expiry";
import { useObjectFavoritesStore } from "@/lib/object-favorites";
import { FALLBACK_PROVIDERS, useProvidersStore } from "@/lib/providers";
import { useServerOutputStore } from "@/lib/server-output";
import { useSettingsStore } from "@/lib/settings";
import { type AppTask, useTasksStore } from "@/lib/tasks";
import { useTeamStore } from "@/lib/team/store";
import { useTourStore } from "@/lib/tour/store";

const SYNONYMS = 12_000;
const TABLES = 12_000;
const CONNECTIONS = 500;
const NOW_ROWS = Array.from({ length: 200 }, (_, index) => index);
const DAY = 86_400_000;

const synonyms: SynonymInfo[] = Array.from({ length: SYNONYMS }, (_, index) => ({
  owner: "PUBLIC",
  name: `SYNONYM_${index}`,
  target_owner: index % 3 ? "SCOTT" : "PUBLIC",
  target_name: index % 3 ? `ORDERS_${index}` : `SYNONYM_${(index + 1) % SYNONYMS}`,
  target_type: "TABLE",
  db_link: null,
  status: "VALID",
}));

function tasks(running: number): AppTask[] {
  const result = Array.from({ length: 200 }, (_, row) => ({ id: row, name: `row_${row}` }));
  return Array.from({ length: 100 }, (_, index) => {
    const active = index < running;
    return {
      id: `task-${index}`,
      title: `Export ${index}`,
      startedAt: Date.now() - 60_000,
      finishedAt: active ? undefined : Date.now() - 30_000,
      status: active ? "running" : "success",
      cancellable: active,
      result: active ? undefined : result,
    };
  });
}

function WriteMode() {
  useWriteModeExpiry();
  const remaining = useWriteModeRemaining("c1");
  return <output>{remaining === null ? "gesperrt" : Math.ceil(remaining / 1000)}</output>;
}

function WriteModeExpiryOnly() {
  useWriteModeExpiry();
  return null;
}

function Videos() {
  return <output>{useFeatureVideos().items.length}</output>;
}

function Hosts() {
  return (
    <>
      <RecapHost />
      <TeamTipsHost />
      <SpotlightHost />
    </>
  );
}

function NowRow() {
  return <li>{useNow()}</li>;
}

function NowRows() {
  return (
    <ul>
      {NOW_ROWS.map((id) => (
        <NowRow key={id} />
      ))}
    </ul>
  );
}

function TourTarget() {
  const rect = useTourTarget("[data-target]");
  return (
    <>
      <div data-target style={{ width: 120, height: 40 }}>
        Ziel
      </div>
      <output data-rect>{rect ? `${rect.left}:${rect.top}:${rect.width}` : "none"}</output>
    </>
  );
}

function TourWait() {
  useAppTour();
  const waiting = useTourStore((state) => state.waiting);
  return <output data-waiting={waiting}>{String(waiting)}</output>;
}

function Synonyms() {
  return (
    <SidebarProvider>
      <div data-slot="sidebar-content" style={{ height: 700, width: 280, overflow: "auto" }}>
        <SidebarSynonymList items={synonyms} isLoading={false} isError={false} error={null} />
      </div>
    </SidebarProvider>
  );
}

function Favorites() {
  return (
    <SidebarProvider>
      <SidebarFavorites />
    </SidebarProvider>
  );
}

function LiveMonitor() {
  useLiveMonitor();
  return null;
}

function MonitorView() {
  useMonitorView();
  return null;
}

function connect(kind: DatabaseKind, connectionString: string) {
  useProvidersStore.setState({
    loaded: true,
    providers: [{ ...FALLBACK_PROVIDERS[0], id: kind, kind }],
  });
  useConnectionsStore.setState({
    connections: [{ id: "c1", name: "Demo", kind, connectionString } as never],
    activeId: "c1",
  });
}

const ignore = () => undefined;

function Picker() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" data-open onClick={() => setOpen(true)}>
        Öffnen
      </button>
      {open && (
        <SidebarConnectionPickerPanel
          activeConnection={null}
          activeId="connection-3"
          busyId={null}
          isSwitching={false}
          onSelect={ignore}
          onConnectSupabase={ignore}
          onClose={ignore}
          onCloseAndFocus={ignore}
          onPanelHeight={ignore}
        />
      )}
    </>
  );
}

const scenarios: Record<string, { seed?: () => void; Component: ComponentType }> = {
  tasks: {
    seed: () => useTasksStore.setState({ tasks: tasks(0), open: true }),
    Component: TasksDialog,
  },
  "tasks-running": {
    seed: () => useTasksStore.setState({ tasks: tasks(1), open: true }),
    Component: TasksDialog,
  },
  "sql-log": { Component: SqlLogPanel },
  "write-mode": {
    seed: () => useWriteModeStore.getState().unlock("c1", 15),
    Component: WriteMode,
  },
  "write-mode-expiry": {
    seed: () => useWriteModeStore.getState().unlock("c1", 15),
    Component: WriteModeExpiryOnly,
  },
  videos: { Component: Videos },
  hosts: {
    seed: () => {
      useSettingsStore.setState({ onboardingDone: true });
      useTeamStore.setState({
        exists: true,
        tips: [{ id: "tip", title: "Tipp", body: "Text" }],
      });
      useSpotlightStore.setState({ seenVersion: "0.16.0", lastActive: Date.now() - DAY });
    },
    Component: Hosts,
  },
  now: { Component: NowRows },
  "tour-target": { Component: TourTarget },
  "tour-wait": {
    seed: () =>
      useTourStore.setState({
        active: true,
        chapterIndex: Number(new URLSearchParams(location.search).get("chapter") ?? 1),
        stepIndex: Number(new URLSearchParams(location.search).get("step") ?? 1),
      }),
    Component: TourWait,
  },
  "live-monitor": {
    seed: () => connect("postgres", "postgresql://demo@localhost:5432/demo"),
    Component: LiveMonitor,
  },
  "server-output": {
    seed: () => {
      connect("oracle", "oracle://demo@localhost:1521/DEMO");
      useServerOutputStore.setState({ enabled: { c1: true } });
    },
    Component: MonitorView,
  },
  synonyms: { Component: Synonyms },
  picker: {
    seed: () =>
      useConnectionsStore.setState({
        connections: Array.from(
          { length: CONNECTIONS },
          (_, index) =>
            ({
              id: `connection-${index}`,
              name: `Verbindung ${index}`,
              kind: "postgres",
              connectionString: `postgresql://demo@db-${index % 50}.example.com:5432/demo_${index}`,
              favorite: index % 25 === 0,
            }) as never,
        ),
      }),
    Component: Picker,
  },
  favorites: {
    seed: () => {
      connect("postgres", "postgresql://demo@localhost:5432/demo");
      useObjectFavoritesStore.setState({
        favorites: Array.from({ length: 8 }, (_, index) => ({
          connectionId: "c1",
          database: "demo",
          schema: "public",
          name: `table_${index * 1500}`,
          type: "table" as const,
          addedAt: 1,
        })),
      });
    },
    Component: Favorites,
  },
};

const name = new URLSearchParams(location.search).get("scenario") ?? "tasks";
const scenario = scenarios[name];
scenario.seed?.();

const root = createRootRoute({ component: Outlet });
const router = createRouter({
  routeTree: root.addChildren([
    createRoute({ getParentRoute: () => root, path: "/", component: scenario.Component }),
    createRoute({ getParentRoute: () => root, path: "$", component: scenario.Component }),
  ]),
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

Object.assign(window, {
  l8dbIdle: {
    tasks: useTasksStore,
    writeMode: useWriteModeStore,
    tour: useTourStore,
    connections: useConnectionsStore,
    tables: TABLES,
  },
});

createRoot(document.getElementById("root") as HTMLElement).render(
  <QueryClientProvider client={new QueryClient()}>
    <RouterProvider router={router as never} />
  </QueryClientProvider>,
);
