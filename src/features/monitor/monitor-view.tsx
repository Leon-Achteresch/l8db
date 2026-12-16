import {
  ActivityIcon,
  CpuIcon,
  GaugeIcon,
  HardDriveIcon,
  LayersIcon,
  ListChecksIcon,
  LockIcon,
  type LucideIcon,
  MonitorIcon,
  NetworkIcon,
  ScrollTextIcon,
  UsersIcon,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { startTransition, useDeferredValue } from "react";
import { NewBadge } from "@/components/new-badge";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { LiveConnectionsTab } from "@/features/monitor/live-monitor/live-connections-tab";
import { LiveIoTab } from "@/features/monitor/live-monitor/live-io-tab";
import { LiveLocksTab } from "@/features/monitor/live-monitor/live-locks-tab";
import { LiveMonitorFooter } from "@/features/monitor/live-monitor/live-monitor-footer";
import { LiveMonitorToolbar } from "@/features/monitor/live-monitor/live-monitor-toolbar";
import { LiveOverviewTab } from "@/features/monitor/live-monitor/live-overview-tab";
import { LiveReplicationTab } from "@/features/monitor/live-monitor/live-replication-tab";
import { LiveResourcesTab } from "@/features/monitor/live-monitor/live-resources-tab";
import { LiveSessionsTab } from "@/features/monitor/live-monitor/live-sessions-tab";
import { useLiveMonitor } from "@/features/monitor/live-monitor/use-live-monitor";
import { LogsTab } from "@/features/monitor/monitor-view/logs-tab";
import { PerformanceTab } from "@/features/monitor/monitor-view/performance-tab";
import type { MonitorTab } from "@/features/monitor/monitor-view/types";
import { useMonitorView } from "@/features/monitor/monitor-view/use-monitor-view";
import { WorkloadTab } from "@/features/monitor/monitor-view/workload-tab";
import type { Capabilities } from "@/lib/db";
import { useActiveCapabilities } from "@/lib/db-selection";
import { useNewFeatureVisibility } from "@/lib/hooks/use-new-feature-visibility";
import { appear } from "@/lib/motion-presets";
import { useHasNewFeatures } from "@/lib/new-features";

const PRIMARY_TABS: { value: MonitorTab; label: string; icon: LucideIcon }[] = [
  { value: "live", label: "Live-Monitor", icon: MonitorIcon },
  { value: "sessions", label: "Sessions", icon: UsersIcon },
  { value: "connections", label: "Clients", icon: NetworkIcon },
  { value: "resources", label: "Ressourcen", icon: CpuIcon },
  { value: "locks", label: "Locks", icon: LockIcon },
  { value: "io", label: "I/O", icon: HardDriveIcon },
  { value: "replication", label: "Replikation", icon: LayersIcon },
  { value: "logs", label: "Logs", icon: ScrollTextIcon },
];

const TAB_CAPABILITY: Partial<Record<MonitorTab, keyof Capabilities>> = {
  sessions: "sessions",
  connections: "sessions",
  resources: "live_monitor",
  locks: "locks",
  io: "live_monitor",
  replication: "replication",
};

const SECONDARY_TABS: { value: MonitorTab; label: string; icon: LucideIcon }[] = [
  { value: "performance", label: "Query-Verlauf", icon: GaugeIcon },
  { value: "workload", label: "Workload", icon: ListChecksIcon },
];

export function MonitorView() {
  const m = useMonitorView();
  const live = useLiveMonitor();
  const caps = useActiveCapabilities();
  const primaryTabs = PRIMARY_TABS.filter(({ value }) => {
    const capability = TAB_CAPABILITY[value];
    return !capability || Boolean(caps[capability]);
  });
  const { ref: liveTabRef, isNew: liveTabIsNew } =
    useNewFeatureVisibility<HTMLButtonElement>("monitor.live");
  const hasSessionNews = useHasNewFeatures("monitor.sessions");
  const { connection, setTab, scopedServerOutput } = m;
  const hasNewIndexProgress =
    hasSessionNews &&
    connection?.kind === "postgres" &&
    live.sessions.some((session) => session.index_progress);
  const tab = useDeferredValue(m.tab);

  if (!connection) {
    return (
      <main className="flex flex-1 items-center justify-center p-8">
        <div className="text-center">
          <ActivityIcon className="mx-auto size-8 text-muted-foreground" />
          <h1 className="mt-3 text-lg font-semibold">Monitor</h1>
          <p className="mt-1 text-sm text-muted-foreground">Keine Verbindung aktiv.</p>
        </div>
      </main>
    );
  }

  const changeTab = (value: MonitorTab) => startTransition(() => setTab(value));
  const secondary = SECONDARY_TABS.find((entry) => entry.value === tab);
  const tabLabel =
    [...PRIMARY_TABS, ...SECONDARY_TABS].find((entry) => entry.value === tab)?.label ?? "Monitor";

  return (
    <main className="workspace-canvas flex flex-1 flex-col overflow-auto" data-tour="monitor">
      <Tabs
        value={tab}
        onValueChange={(value) => changeTab(value as MonitorTab)}
        className="flex-1 gap-0"
      >
        <div className="sticky top-0 z-20 border-b bg-background/90 backdrop-blur">
          <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-6 py-2 lg:px-9">
            <TabsList variant="line" className="h-10 flex-wrap" aria-label="Monitor-Bereiche">
              {primaryTabs.map(({ value, label, icon: Icon }) => (
                <TabsTrigger
                  key={value}
                  value={value}
                  ref={value === "live" ? liveTabRef : undefined}
                  className="gap-1.5 text-xs"
                >
                  <Icon className="size-3.5" />
                  {label}
                  {value === "live" && liveTabIsNew && <NewBadge />}
                  {value === "sessions" && hasNewIndexProgress && <NewBadge />}
                  {value === "locks" && live.waitingLocks > 0 && (
                    <Badge variant="destructive" className="h-4 px-1 text-[10px]">
                      {live.waitingLocks}
                    </Badge>
                  )}
                  {value === "logs" && scopedServerOutput.length > 0 && (
                    <Badge variant="secondary" className="h-4 px-1 text-[10px]">
                      {scopedServerOutput.length}
                    </Badge>
                  )}
                </TabsTrigger>
              ))}
              {secondary && (
                <TabsTrigger value={secondary.value} className="gap-1.5 text-xs">
                  <secondary.icon className="size-3.5" />
                  {secondary.label}
                </TabsTrigger>
              )}
            </TabsList>
            <LiveMonitorToolbar
              m={live}
              onOpenHistory={() => changeTab("performance")}
              onOpenWorkload={() => changeTab("workload")}
            />
          </div>
        </div>

        <div className="mx-auto w-full max-w-[1600px] flex-1 px-6 pb-6 lg:px-9">
          <AnimatePresence initial={false}>
            {!live.live && tab !== "performance" && tab !== "workload" && tab !== "logs" && (
              <motion.p
                key="presence"
                {...appear("rise")}
                className="mt-4 flex items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
              >
                <ActivityIcon className="size-3.5" />
                Live-Kennzahlen (TPS, CPU, I/O, Replikation) sind für diese Datenbank nicht
                verfügbar. Sessions und Locks werden angezeigt, soweit unterstützt.
              </motion.p>
            )}
          </AnimatePresence>
          {tab === "live" && <LiveOverviewTab m={live} />}
          {tab === "sessions" && <LiveSessionsTab m={live} />}
          {tab === "connections" && <LiveConnectionsTab m={live} />}
          {tab === "resources" && <LiveResourcesTab m={live} />}
          {tab === "locks" && (
            <LiveLocksTab
              m={live}
              onOpenSession={(pid) => {
                live.selectSession(pid);
                changeTab("sessions");
              }}
            />
          )}
          {tab === "io" && <LiveIoTab m={live} />}
          {tab === "replication" && <LiveReplicationTab m={live} />}
          {tab === "logs" && <LogsTab m={m} connection={connection} />}
          {tab === "performance" && <PerformanceTab m={m} />}
          <WorkloadTab m={m} active={tab === "workload"} />
        </div>
      </Tabs>
      <LiveMonitorFooter m={live} connectionName={connection.name} tabLabel={tabLabel} />
    </main>
  );
}
